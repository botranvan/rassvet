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
    // vCenter fetches the URL itself: don't let it be pointed at its own local services or
    // at link-local addresses (cloud metadata endpoints).
    let local = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_link_local() || ip.is_unspecified(),
        Some(url::Host::Ipv6(ip)) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || (ip.segments()[0] & 0xffc0) == 0xfe80
                || ip
                    .to_ipv4_mapped()
                    .is_some_and(|v4| v4.is_loopback() || v4.is_link_local())
        }
        Some(url::Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            d == "localhost" || d.ends_with(".localhost")
        }
        None => true,
    };
    if local {
        return Err(bad(
            "the URL points to a local or link-local address, which vCenter must not fetch",
        ));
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

/// Largest file an upload takes (vCenter's own limit for library files is higher; this bounds
/// what one request may stream through Rassvet).
pub const MAX_UPLOAD: u64 = 64 * 1024 * 1024 * 1024;

/// How long one upload may stream before it is cut.
pub const UPLOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(6 * 3600);

/// Checks the name of a file to upload: 1–255 characters, no path separators or control
/// characters, ending in `.ova` or `.iso`.
pub fn check_file_name(name: &str) -> Result<ImportKind> {
    if name.is_empty()
        || name.len() > 255
        || name
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
        || name.starts_with('.')
    {
        return Err(bad("the file name is not usable"));
    }
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".ova") {
        Ok(ImportKind::Ova)
    } else if lower.ends_with(".iso") {
        Ok(ImportKind::Iso)
    } else {
        Err(bad(
            "only .ova and .iso files can be uploaded (an .ovf needs its disks uploaded too)",
        ))
    }
}

/// The upload URI vCenter answers must be on vCenter itself: the same scheme, host and port
/// as the base URL Rassvet signs in to. Anything else is refused, so a crafted answer cannot
/// send the session or the file elsewhere.
pub fn upload_uri_ok(base: &str, uri: &str) -> bool {
    let (Ok(b), Ok(u)) = (Url::parse(base), Url::parse(uri)) else {
        return false;
    };
    b.scheme() == u.scheme()
        && b.host_str().map(str::to_ascii_lowercase) == u.host_str().map(str::to_ascii_lowercase)
        && b.port_or_known_default() == u.port_or_known_default()
        && u.username().is_empty()
        && u.password().is_none()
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

    /// Creates library item `name` in `library` and streams `body` (`size` bytes, the file
    /// `file`) into it through an update session (`source_type: PUSH`). The session is
    /// completed when the data is in; vCenter then checks it, and the session's state says
    /// how that went. On any failure the session is cancelled and the item deleted.
    #[allow(clippy::too_many_arguments)]
    pub async fn upload(
        &self,
        s: &Session,
        library: &str,
        name: &str,
        description: &str,
        file: &str,
        size: u64,
        body: reqwest::Body,
    ) -> Result<ImportStarted> {
        if !id_ok(library) {
            return Err(bad("invalid library id"));
        }
        let ty = match check_file_name(file)? {
            ImportKind::Ova => "ovf",
            ImportKind::Iso => "iso",
        };
        if size == 0 || size > MAX_UPLOAD {
            return Err(bad("the file is empty or larger than 64 GiB"));
        }
        let (_, v) = self
            .send(
                s,
                Method::POST,
                "/api/content/library/item",
                Some(json!({ "library_id": library, "name": name, "description": description, "type": ty })),
            )
            .await?;
        let item = as_id(&v, "library item")?;
        let done = async {
            let (_, v) = self
                .send(
                    s,
                    Method::POST,
                    "/api/content/library/item/update-session",
                    Some(json!({ "library_item_id": item })),
                )
                .await?;
            let session = as_id(&v, "update session")?;
            let pushed = async {
                let (_, f) = self
                    .send(
                        s,
                        Method::POST,
                        &format!(
                            "/api/content/library/item/updatesession/file/{session}?action=add"
                        ),
                        Some(json!({ "name": file, "source_type": "PUSH", "size": size })),
                    )
                    .await?;
                let uri = f["upload_endpoint"]["uri"].as_str().unwrap_or_default();
                if !upload_uri_ok(&self.base, uri) {
                    return Err(Error::InvalidResponse(
                        "vCenter answered an upload address that is not on vCenter".into(),
                    ));
                }
                let resp = self
                    .http
                    .put(uri)
                    .header(crate::SESSION_HEADER, &s.id)
                    .header(reqwest::header::CONTENT_LENGTH, size)
                    .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
                    .timeout(UPLOAD_TIMEOUT)
                    .body(body)
                    .send()
                    .await?;
                crate::error::check(resp).await?;
                self.send(
                    s,
                    Method::POST,
                    &format!("/api/content/library/item/update-session/{session}?action=complete"),
                    None,
                )
                .await
            }
            .await;
            if let Err(e) = pushed {
                let _ = self.cancel_import(s, &session).await;
                return Err(e);
            }
            Ok(session)
        }
        .await;
        match done {
            Ok(session) => Ok(ImportStarted { item, session }),
            Err(e) => {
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
    fn refuses_local_urls() {
        for u in [
            "http://127.0.0.1/a.iso",
            "http://localhost:5480/a.iso",
            "http://169.254.169.254/latest/a.iso",
            "http://[::1]/a.iso",
            "http://[fe80::1]/a.iso",
            "http://[::ffff:127.0.0.1]/a.iso",
            "http://0.0.0.0/a.iso",
            "http://x.localhost./a.iso",
        ] {
            assert!(check_url(u).is_err(), "{u}");
        }
        assert!(check_url("http://10.0.0.5/images/a.iso").is_ok());
    }

    #[test]
    fn checks_upload_file_names() {
        assert_eq!(check_file_name("ubuntu.ISO").unwrap(), ImportKind::Iso);
        assert_eq!(check_file_name("app 1.2.ova").unwrap(), ImportKind::Ova);
        for bad in [
            "", "x.ovf", "a/b.iso", "a\\b.iso", ".iso", "x.iso\n", "x.vmdk",
        ] {
            assert!(check_file_name(bad).is_err(), "{bad:?}");
        }
        assert!(check_file_name(&format!("{}.iso", "a".repeat(260))).is_err());
    }

    #[test]
    fn upload_uri_must_be_on_vcenter() {
        let base = "https://vc1.example.com";
        assert!(upload_uri_ok(
            base,
            "https://vc1.example.com:443/cls-data/abc/file.iso"
        ));
        assert!(upload_uri_ok(base, "https://VC1.example.com/x"));
        for bad in [
            "http://vc1.example.com/x",
            "https://vc1.example.com:8443/x",
            "https://evil.example.com/x",
            "https://user:pw@vc1.example.com/x",
            "",
            "not a url",
        ] {
            assert!(!upload_uri_ok(base, bad), "{bad:?}");
        }
    }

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
