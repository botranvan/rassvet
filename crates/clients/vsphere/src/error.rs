use reqwest::StatusCode;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("transport error: {0}")]
    Http(#[from] reqwest::Error),

    /// The user name or password was refused, or the session is no longer valid.
    #[error("{0}")]
    Unauthorized(String),

    /// Any other error answer of vCenter / ESXi.
    #[error("vSphere API error {status}: {message}")]
    Api { status: StatusCode, message: String },

    #[error("invalid response: {0}")]
    InvalidResponse(String),
}

impl Error {
    pub fn status(&self) -> Option<StatusCode> {
        match self {
            Error::Unauthorized(_) => Some(StatusCode::UNAUTHORIZED),
            Error::Api { status, .. } => Some(*status),
            Error::Http(e) => e.status(),
            Error::InvalidResponse(_) => None,
        }
    }
}

/// Turn a non-2xx answer of the vCenter REST API into an [`Error`]. Its error bodies look
/// like `{"error_type": "UNAUTHENTICATED", "messages": [{"default_message": "…"}]}`.
pub(crate) async fn check(resp: reqwest::Response) -> Result<reqwest::Response> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body = read_text(resp, 64 * 1024).await.unwrap_or_default();
    let message = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| {
            v["messages"][0]["default_message"]
                .as_str()
                .or_else(|| v["error_type"].as_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| {
            let t = body.trim();
            if t.is_empty() {
                status.canonical_reason().unwrap_or("error").to_owned()
            } else {
                t.chars().take(300).collect()
            }
        });
    Err(match status {
        StatusCode::UNAUTHORIZED => Error::Unauthorized(message),
        _ => Error::Api { status, message },
    })
}

/// Largest answer body read from the endpoint: a bigger one is an error, not a memory spike.
pub const MAX_BODY: usize = 32 * 1024 * 1024;

/// The body of `resp`, at most `max` bytes.
pub(crate) async fn read_bytes(mut resp: reqwest::Response, max: usize) -> Result<Vec<u8>> {
    let too_big =
        || Error::InvalidResponse(format!("the answer is larger than {} KiB", max / 1024));
    if resp.content_length().is_some_and(|n| n > max as u64) {
        return Err(too_big());
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if buf.len() + chunk.len() > max {
            return Err(too_big());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// The body of `resp` as text, at most `max` bytes.
pub(crate) async fn read_text(resp: reqwest::Response, max: usize) -> Result<String> {
    Ok(String::from_utf8_lossy(&read_bytes(resp, max).await?).into_owned())
}

/// The JSON body of `resp` (at most [`MAX_BODY`]); `what` names it in errors.
pub(crate) async fn read_json<T: serde::de::DeserializeOwned>(
    resp: reqwest::Response,
    what: &str,
) -> Result<T> {
    let text = read_text(resp, MAX_BODY).await?;
    serde_json::from_str(&text).map_err(|e| Error::InvalidResponse(format!("{what}: {e}")))
}
