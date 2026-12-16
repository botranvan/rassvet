//! Datastore file transfer through vSphere's datastore HTTP access
//! (`https://<vcenter>/folder/<path>?dcPath=<datacenter>&dsName=<datastore>`), with the vim25
//! session cookie: `GET` downloads a file, `PUT` writes one. Rassvet streams both ways, so
//! the browser never holds a vCenter session.

use reqwest::{StatusCode, Url};

use crate::{
    Error, Result, Session, Vsphere,
    soap::SOAP_COOKIE,
    vim::{DatastoreListing, datastore_path_ok},
};

/// Largest file an upload takes.
pub const MAX_FILE: u64 = 64 * 1024 * 1024 * 1024;

/// How long one transfer may stream before it is cut.
pub const TRANSFER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(6 * 3600);

fn bad(m: &str) -> Error {
    Error::Api {
        status: StatusCode::BAD_REQUEST,
        message: m.into(),
    }
}

/// A file path in a datastore: [`datastore_path_ok`], not empty, not ending in `/`.
pub fn file_path_ok(p: &str) -> bool {
    !p.is_empty() && !p.ends_with('/') && datastore_path_ok(p) && !p.split('/').any(str::is_empty)
}

/// The `/folder` URL of `path` (each segment percent-encoded).
pub fn folder_url(base: &str, path: &str, dc_path: &str, ds_name: &str) -> Result<Url> {
    let mut url = Url::parse(&format!("{base}/folder"))
        .map_err(|_| Error::InvalidResponse("bad vCenter URL".into()))?;
    url.path_segments_mut()
        .map_err(|_| Error::InvalidResponse("bad vCenter URL".into()))?
        .extend(path.split('/'));
    url.query_pairs_mut()
        .append_pair("dcPath", dc_path)
        .append_pair("dsName", ds_name);
    Ok(url)
}

impl Vsphere {
    async fn file_url(&self, s: &Session, datastore: &str, path: &str) -> Result<(Url, String)> {
        if !file_path_ok(path) {
            return Err(bad("invalid file path"));
        }
        let (ds_name, dc) = self.datastore_place(s, datastore).await?;
        let dc_path = self.datacenter_path(s, &dc).await?;
        let cookie = self.vim(s)?.cookie.clone();
        Ok((folder_url(&self.base, path, &dc_path, &ds_name)?, cookie))
    }

    /// Starts downloading file `path` of `datastore`: the answer, to stream on.
    pub async fn download_datastore_file(
        &self,
        s: &Session,
        datastore: &str,
        path: &str,
    ) -> Result<reqwest::Response> {
        self.download_datastore_file_within(s, datastore, path, TRANSFER_TIMEOUT)
            .await
    }

    /// `download_datastore_file` that gives up after `timeout`.
    pub(crate) async fn download_datastore_file_within(
        &self,
        s: &Session,
        datastore: &str,
        path: &str,
        timeout: std::time::Duration,
    ) -> Result<reqwest::Response> {
        let (url, cookie) = self.file_url(s, datastore, path).await?;
        let resp = self
            .http
            .get(url)
            .header(reqwest::header::COOKIE, format!("{SOAP_COOKIE}={cookie}"))
            .timeout(timeout)
            .send()
            .await?;
        crate::error::check(resp).await
    }

    /// Writes `body` (`size` bytes) to file `path` of `datastore`. An existing file is only
    /// replaced with `overwrite`; its folder must exist.
    #[allow(clippy::too_many_arguments)]
    pub async fn upload_datastore_file(
        &self,
        s: &Session,
        datastore: &str,
        path: &str,
        size: u64,
        overwrite: bool,
        body: reqwest::Body,
    ) -> Result<()> {
        if size > MAX_FILE {
            return Err(bad("the file is larger than 64 GiB"));
        }
        let (url, cookie) = self.file_url(s, datastore, path).await?;
        let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
        let listing: DatastoreListing = match self.browse_datastore(s, datastore, dir).await {
            Err(Error::Api { message, .. }) if message.contains("was not found") => {
                return Err(Error::Api {
                    status: StatusCode::NOT_FOUND,
                    message: format!("the folder {dir} doesn't exist on this datastore"),
                });
            }
            other => other?,
        };
        if let Some(f) = listing.files.iter().find(|f| f.name == name) {
            if f.kind == "folder" {
                return Err(Error::Api {
                    status: StatusCode::CONFLICT,
                    message: format!("{name} is a folder"),
                });
            }
            if !overwrite {
                return Err(Error::Api {
                    status: StatusCode::CONFLICT,
                    message: format!("{name} already exists in this folder"),
                });
            }
        }
        let resp = self
            .http
            .put(url)
            .header(reqwest::header::COOKIE, format!("{SOAP_COOKIE}={cookie}"))
            .header(reqwest::header::CONTENT_LENGTH, size)
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .timeout(TRANSFER_TIMEOUT)
            .body(body)
            .send()
            .await?;
        crate::error::check(resp).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_folder_urls() {
        let u = folder_url(
            "https://vc.example.com",
            "iso/my disk#1.iso",
            "DC 1/sfo",
            "ds-01",
        )
        .unwrap();
        assert_eq!(
            u.as_str(),
            "https://vc.example.com/folder/iso/my%20disk%231.iso?dcPath=DC+1%2Fsfo&dsName=ds-01"
        );
    }

    #[test]
    fn checks_file_paths() {
        assert!(file_path_ok("iso/a.iso"));
        for p in ["", "iso/", "a//b", "../a", "a/../b", "[ds] a", "/a"] {
            assert!(!file_path_ok(p), "{p:?}");
        }
    }
}
