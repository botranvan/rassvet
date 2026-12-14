//! The one vim25 SOAP call Rassvet needs: what the endpoint is (`RetrieveServiceContent`,
//! which needs no session).

use reqwest::{StatusCode, header};

use crate::{About, Error, Result};

fn envelope(body: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:urn="urn:vim25"><soapenv:Body>{body}</soapenv:Body></soapenv:Envelope>"#
    )
}

/// POST one SOAP call to `<base>/sdk`. Faults become errors: a refused login is
/// [`Error::Unauthorized`].
pub(crate) async fn call(http: &reqwest::Client, base: &str, body: &str) -> Result<String> {
    let req = http
        .post(format!("{base}/sdk"))
        .header(header::CONTENT_TYPE, "text/xml; charset=utf-8")
        .header("SOAPAction", "urn:vim25/8.0.0.0")
        .body(envelope(body));
    let resp = req.send().await?;
    let status = resp.status();
    let text = resp.text().await?;
    if status.is_success() {
        return Ok(text);
    }
    let fault = text_of(&text, "faultstring").unwrap_or_else(|| {
        status
            .canonical_reason()
            .unwrap_or("SOAP request failed")
            .to_owned()
    });
    Err(
        if status == StatusCode::UNAUTHORIZED
            || text.contains("InvalidLogin")
            || text.contains("NotAuthenticated")
        {
            Error::Unauthorized(fault)
        } else {
            Error::Api {
                status,
                message: fault,
            }
        },
    )
}

/// The ServiceContent fields Rassvet uses.
pub(crate) struct ServiceContent {
    pub about: About,
}

pub(crate) async fn service_content(http: &reqwest::Client, base: &str) -> Result<ServiceContent> {
    let xml = call(
        http,
        base,
        r#"<urn:RetrieveServiceContent><urn:_this type="ServiceInstance">ServiceInstance</urn:_this></urn:RetrieveServiceContent>"#,
    )
    .await?;
    let about_xml = text_of(&xml, "about")
        .ok_or_else(|| Error::InvalidResponse("ServiceContent without <about>".into()))?;
    let field = |name: &str| text_of(&about_xml, name).unwrap_or_default();
    Ok(ServiceContent {
        about: About {
            name: field("name"),
            full_name: field("fullName"),
            version: field("version"),
            build: field("build"),
            api_type: field("apiType"),
            api_version: field("apiVersion"),
            instance_uuid: text_of(&about_xml, "instanceUuid"),
        },
    })
}

/// Text content of the first `<tag …>…</tag>` (no namespace prefix), unescaped.
pub(crate) fn text_of(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}");
    let mut from = 0;
    while let Some(i) = xml[from..].find(&open) {
        let start = from + i + open.len();
        let rest = &xml[start..];
        // `<tag>` or `<tag attr="…">`, not `<tagOther>`.
        match rest.chars().next() {
            Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r') => {}
            Some('/') => return Some(String::new()),
            _ => {
                from = start;
                continue;
            }
        }
        let gt = rest.find('>')?;
        if rest[..gt].ends_with('/') {
            return Some(String::new());
        }
        let body = &rest[gt + 1..];
        let end = body.find(&format!("</{tag}>"))?;
        return Some(unescape(&body[..end]));
    }
    None
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_tags() {
        let xml = r#"<returnval><sessionManager type="SessionManager">SessionManager</sessionManager><about><name>VMware vCenter Server</name><fullName>VMware vCenter Server 8.0.3 build-24022515</fullName><nameExtra/></about></returnval>"#;
        assert_eq!(
            text_of(xml, "sessionManager").as_deref(),
            Some("SessionManager")
        );
        assert_eq!(
            text_of(xml, "name").as_deref(),
            Some("VMware vCenter Server")
        );
        assert_eq!(text_of(xml, "nameExtra").as_deref(), Some(""));
        assert!(text_of(xml, "missing").is_none());
        assert_eq!(unescape("a&lt;b&amp;c"), "a<b&c");
    }
}
