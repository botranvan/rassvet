//! Content library import from a URL (vSphere Automation REST, `content/library/item` and its
//! update sessions): vCenter downloads the file itself (`source_type: PULL`), so it never
//! passes through Rassvet.
//!
//! The sequence is the one VMware's clients use: create the item, open an update session,
//! add the file with its URL, complete the session, then follow the session's `state`
//! (`ACTIVE` while vCenter downloads, then `DONE` or `ERROR`).

use reqwest::{Method, StatusCode, Url};
use serde::Serialize;
use serde_json::{Value, json};

use crate::{Error, Result, Session, Vsphere};

/// What a URL import makes: an OVF template from a single `.ova` file, or an ISO image.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImportKind {
    Ova,
    Iso,
}

/// State of an import (`UpdateSessionModel`).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportStatus {
    pub session: String,
    pub item: String,
    /// `ACTIVE`, `DONE`, `ERROR` or `CANCELED`.
    pub state: String,
    pub progress: Option<u8>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportStarted {
    pub item: String,
    pub session: String,
}

fn bad(m: &str) -> Error {
    Error::Api {
        status: StatusCode::BAD_REQUEST,
        message: m.into(),
    }
}

/// An id vCenter's REST API uses (library and item UUIDs, session ids).
pub fn id_ok(s: &str) -> bool {
    (1..=100).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.'))
}

/// Checks a download URL: http or https, a host, no user name or password (they would be
/// stored in vCenter's session), at most 2048 bytes, a path ending in `.ova` or `.iso`.
/// Answers the kind and the file name (the last path segment).
pub fn check_url(raw: &str) -> Result<(ImportKind, String)> {
    if raw.len() > 2048 {
        return Err(bad("the URL is too long"));
    }
    let url = Url::parse(raw).map_err(|_| bad("not a valid URL"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(bad("the URL must start with https:// or http://"));
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err(bad("the URL has no host"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(bad(
            "the URL must not carry a user name or password: use a pre-signed or public link",
        ));
    }
    let name = url
        .path_segments()
        .and_then(|mut s| s.next_back())
        .map(str::to_owned)
        .unwrap_or_default();
    let lower = name.to_ascii_lowercase();
    let kind = if lower.ends_with(".ova") {
        ImportKind::Ova
    } else if lower.ends_with(".iso") {
        ImportKind::Iso
    } else {
        return Err(bad(
            "the URL must point to an .ova or .iso file (an .ovf needs its disks uploaded too)",
        ));
    };
    if name.len() > 255
        || name
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
    {
        return Err(bad("the file name in the URL is not usable"));
    }
    Ok((kind, name))
}

fn as_id(v: &Value, what: &str) -> Result<String> {
    v.as_str()
        .filter(|s| id_ok(s))
        .map(str::to_owned)
        .ok_or_else(|| Error::InvalidResponse(format!("vCenter answered no {what} id")))
}

impl Vsphere {
    /// Creates library item `name` in `library` and starts vCenter downloading `url` into it.
    pub async fn import_from_url(
        &self,
        s: &Session,
        library: &str,
        name: &str,
        description: &str,
        url: &str,
    ) -> Result<ImportStarted> {
        if !id_ok(library) {
            return Err(bad("invalid library id"));
        }
        let (kind, file) = check_url(url)?;
        let ty = match kind {
            ImportKind::Ova => "ovf",
            ImportKind::Iso => "iso",
        };
        let (_, v) = self
            .send(
                s,
                Method::POST,
                "/api/content/library/item",
                Some(json!({ "library_id": library, "name": name, "description": description, "type": ty })),
            )
            .await?;
        let item = as_id(&v, "library item")?;
        let started = async {
            let (_, v) = self
                .send(
                    s,
                    Method::POST,
                    "/api/content/library/item/update-session",
                    Some(json!({ "library_item_id": item })),
                )
                .await?;
            let session = as_id(&v, "update session")?;
            let added = async {
                self.send(
                    s,
                    Method::POST,
                    &format!("/api/content/library/item/updatesession/file/{session}?action=add"),
                    Some(json!({ "name": file, "source_type": "PULL", "source_endpoint": { "uri": url } })),
                )
                .await?;
                self.send(
                    s,
                    Method::POST,
                    &format!("/api/content/library/item/update-session/{session}?action=complete"),
                    None,
                )
                .await
            }
            .await;
            if let Err(e) = added {
                let _ = self.cancel_import(s, &session).await;
                return Err(e);
            }
            Ok(session)
        }
        .await;
        match started {
            Ok(session) => Ok(ImportStarted { item, session }),
            Err(e) => {
                // Don't leave an empty item behind.
                let _ = self
                    .send(
                        s,
                        Method::DELETE,
                        &format!("/api/content/library/item/{item}"),
                        None,
                    )
                    .await;
                Err(e)
            }
        }
    }

    pub async fn import_status(&self, s: &Session, session: &str) -> Result<ImportStatus> {
        if !id_ok(session) {
            return Err(bad("invalid session id"));
        }
        let (_, v) = self
            .send(
                s,
                Method::GET,
                &format!("/api/content/library/item/update-session/{session}"),
                None,
            )
            .await?;
        Ok(ImportStatus {
            session: session.to_owned(),
            item: v["library_item_id"].as_str().unwrap_or_default().to_owned(),
            state: v["state"].as_str().unwrap_or_default().to_owned(),
            progress: v["client_progress"].as_u64().map(|p| p.min(100) as u8),
            error: v["error_message"]["default_message"]
                .as_str()
                .filter(|m| !m.is_empty())
                .map(str::to_owned),
        })
    }

    pub async fn cancel_import(&self, s: &Session, session: &str) -> Result<()> {
        if !id_ok(session) {
            return Err(bad("invalid session id"));
        }
        self.send(
            s,
            Method::POST,
            &format!("/api/content/library/item/update-session/{session}?action=cancel"),
            None,
        )
        .await
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_urls() {
        assert_eq!(
            check_url("https://images.example.com/ubuntu/noble-server-cloudimg-amd64.ova").unwrap(),
            (ImportKind::Ova, "noble-server-cloudimg-amd64.ova".into())
        );
        assert_eq!(
            check_url("http://10.0.0.5/iso/RHEL-9.5.ISO").unwrap().0,
            ImportKind::Iso
        );
        assert!(check_url("ftp://x/y.iso").is_err());
        assert!(check_url("https://user:pw@x/y.iso").is_err());
        assert!(check_url("https://x/y.ovf").is_err());
        assert!(check_url("https://x/").is_err());
        assert!(check_url("file:///etc/y.iso").is_err());
        assert!(id_ok("a8d2c6f0-1c7e-4e56-9d3e-5b1f2b0c9a11") && !id_ok("a/b") && !id_ok(""));
    }
}
