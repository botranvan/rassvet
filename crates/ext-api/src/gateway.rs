//! Building blocks for an extension's allowlisted gateway (`/api/ext/<id>/os/{*path}`).
//!
//! An extension describes its service once ([`Service`]: catalog type, API version segment,
//! highest microversion it is written against) and the requests it allows ([`Rule`]s), then
//! hands every request to [`proxy`]. The gateway checks the allowlist and the admin role,
//! adds the session's token and the negotiated microversion, and can follow pagination
//! (`?all_pages=1`, `<key>_links`, a top-level `next` link or `links.next`, all with markers).

use std::{
    collections::HashMap,
    sync::{OnceLock, RwLock},
};

use axum::{
    Json,
    body::Bytes,
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
};
use rassvet_os_client::{Microversion, microversion};
use serde_json::{Value, json};

use crate::{ApiError, RequestContext};

/// Upper bound of items gathered when following pages.
pub const PAGE_CAP: usize = 5000;
/// Most follow-up pages one `all_pages` request makes.
pub const MAX_PAGES: usize = 100;
/// Smallest page size used to follow pages: a `limit=1` from the browser must not turn one
/// request into thousands of upstream calls (services clamp it to their own maximum).
pub const MIN_PAGE: u64 = 1000;

/// The query for the next page: the caller's, with the marker replaced and a small `limit`
/// raised to [`MIN_PAGE`].
pub fn next_page_query(query: &[(String, String)], marker: String) -> Vec<(String, String)> {
    let mut q: Vec<(String, String)> = query
        .iter()
        .filter(|(k, _)| k != "marker")
        .map(|(k, v)| match k.as_str() {
            "limit" => {
                let n = v.parse::<u64>().unwrap_or(0).max(MIN_PAGE);
                (k.clone(), n.to_string())
            }
            _ => (k.clone(), v.clone()),
        })
        .collect();
    q.push(("marker".into(), marker));
    q
}

/// The OpenStack service behind an extension gateway.
#[derive(Debug, Clone, Copy)]
pub struct Service {
    /// Catalog service type, e.g. `load-balancer` or `container-infra`.
    pub service_type: &'static str,
    /// API version segment appended to the catalog endpoint when missing, e.g. `v2`.
    pub version: &'static str,
    /// Highest microversion the extension is written against; the session uses
    /// `min(target, server max)`. `None` = the service has no microversions.
    pub microversion: Option<Microversion>,
}

impl Service {
    /// API base: the catalog endpoint when it already ends with the version segment (or its
    /// `.0` alias, e.g. `/v2.0`), otherwise the endpoint plus `/<version>`.
    pub fn base_url(&self, endpoint: &str) -> String {
        let e = endpoint.trim_end_matches('/');
        let v = self.version;
        if e.ends_with(&format!("/{v}")) || e.ends_with(&format!("/{v}.0")) {
            e.to_owned()
        } else {
            format!("{e}/{v}")
        }
    }
}

// ---------------------------------------------------------------------------- rules

/// One allowed request: method + path pattern relative to the API base.
pub struct Rule {
    pub method: Method,
    /// Segments; `{id}` = resource id, `{name}` = name (provider, availability zone, …).
    pub path: &'static str,
    pub admin: bool,
}

/// A rule open to every authenticated user (the service's own policy still applies).
pub const fn rule(method: Method, path: &'static str) -> Rule {
    Rule {
        method,
        path,
        admin: false,
    }
}

/// A rule that also requires the admin role in Rassvet.
pub const fn admin(method: Method, path: &'static str) -> Rule {
    Rule {
        method,
        path,
        admin: true,
    }
}

/// Resource ids: UUIDs (and anything made of the same characters).
pub fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 255
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Names such as providers, availability zones or quota resources.
pub fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 255
        && s != "."
        && s != ".."
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || " _-.:".contains(c))
}

pub fn find_rule<'a>(rules: &'a [Rule], method: &Method, path: &str) -> Option<&'a Rule> {
    let segs: Vec<&str> = path.trim_matches('/').split('/').collect();
    rules.iter().find(|rule| {
        let pat: Vec<&str> = rule.path.split('/').collect();
        rule.method == *method
            && pat.len() == segs.len()
            && pat.iter().zip(&segs).all(|(p, s)| match *p {
                "{id}" => valid_id(s),
                "{name}" => valid_name(s),
                lit => lit == *s,
            })
    })
}

/// Percent-encode every path segment.
/// Refuse `.` and `..` path segments: URL parsing would collapse them (even percent-encoded)
/// and the request would reach another API than the one checked.
pub fn check_dot_segments(path: &str) -> Result<(), ApiError> {
    if path.split('/').any(|s| s == "." || s == "..") {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid path"));
    }
    Ok(())
}

pub fn encode(path: &str) -> String {
    path.trim_matches('/')
        .split('/')
        .map(|s| {
            s.bytes()
                .map(|b| match b {
                    b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                        (b as char).to_string()
                    }
                    _ => format!("%{b:02X}"),
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/")
}

// ---------------------------------------------------------------------------- microversions

type VersionCache = RwLock<HashMap<String, Option<Microversion>>>;

fn versions() -> &'static VersionCache {
    static CACHE: OnceLock<VersionCache> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// Microversion negotiated for `svc` in the session's cloud and region (cached per process).
pub async fn negotiated(
    ctx: &RequestContext,
    svc: &Service,
    endpoint: &str,
) -> Option<Microversion> {
    let target = svc.microversion?;
    let key = format!(
        "{}|{}|{}",
        ctx.cloud_id,
        ctx.region.as_deref().unwrap_or(""),
        svc.service_type
    );
    if let Some(v) = versions().read().ok().and_then(|m| m.get(&key).copied()) {
        return v;
    }
    let found = microversion::discover(&ctx.http, endpoint, &ctx.token.value).await;
    let v = found.and_then(|r| Microversion::negotiate(target, r));
    tracing::info!(service = svc.service_type, region = ?ctx.region, microversion = ?v.map(|m| m.to_string()), "negotiated");
    if let Ok(mut m) = versions().write() {
        m.insert(key, v);
    }
    v
}

// ---------------------------------------------------------------------------- calls

/// Extra request headers, e.g. Designate's `X-Auth-All-Projects`.
pub type Headers<'a> = &'a [(&'static str, String)];

/// Send one request (no allowlist check: for an extension's own typed routes).
pub async fn call(
    ctx: &RequestContext,
    svc: &Service,
    method: Method,
    path: &str,
    query: &[(String, String)],
    body: Option<&Value>,
) -> Result<(StatusCode, Value), ApiError> {
    call_with(ctx, svc, method, path, query, body, &[]).await
}

/// [`call`] with extra headers.
pub async fn call_with(
    ctx: &RequestContext,
    svc: &Service,
    method: Method,
    path: &str,
    query: &[(String, String)],
    body: Option<&Value>,
    headers: Headers<'_>,
) -> Result<(StatusCode, Value), ApiError> {
    check_dot_segments(path)?;
    let endpoint = ctx.endpoint(svc.service_type)?;
    let url = format!("{}/{}", svc.base_url(&endpoint), encode(path));
    let mut req = ctx
        .request(method, &url)
        .header("Accept", "application/json")
        .query(query);
    for (name, value) in headers {
        req = req.header(*name, value);
    }
    if let Some(v) = negotiated(ctx, svc, &endpoint).await {
        let (name, value) = v.header(svc.service_type);
        req = req.header(name, value);
    }
    if let Some(b) = body {
        req = req.json(b);
    }
    let resp = rassvet_os_client::trace::send(svc.service_type, req).await?;
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let bytes =
        rassvet_os_client::rest::read_limited(resp, rassvet_os_client::rest::MAX_JSON).await?;
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    Ok((status, value))
}

/// Whether a list page says there is a next one: a `<key>_links` entry with `rel: next`
/// (Octavia, Nova style), a non-empty top-level `next` link (Magnum style) or a
/// `links: {next}` object (Designate style).
fn has_next(page: &Value, key: &str) -> bool {
    page[format!("{key}_links")]
        .as_array()
        .is_some_and(|l| l.iter().any(|x| x["rel"] == "next"))
        || page["next"].as_str().is_some_and(|s| !s.is_empty())
        || page["links"]["next"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
}

/// Marker for the page after `page`: the last item's `id`, else its `uuid`.
fn marker(page: &Value, key: &str) -> Option<String> {
    let last = page[key].as_array()?.last()?;
    last["id"]
        .as_str()
        .or_else(|| last["uuid"].as_str())
        .map(str::to_owned)
}

/// GET a list and follow next pages with markers, up to [`PAGE_CAP`] items.
pub async fn call_all(
    ctx: &RequestContext,
    svc: &Service,
    path: &str,
    query: &[(String, String)],
) -> Result<Value, ApiError> {
    call_all_with(ctx, svc, path, query, &[]).await
}

/// [`call_all`] with extra headers.
pub async fn call_all_with(
    ctx: &RequestContext,
    svc: &Service,
    path: &str,
    query: &[(String, String)],
    headers: Headers<'_>,
) -> Result<Value, ApiError> {
    let (_, mut first) = call_with(ctx, svc, Method::GET, path, query, None, headers).await?;
    let Some(key) = first.as_object().and_then(|o| {
        o.iter()
            .find(|(k, v)| v.is_array() && !k.ends_with("_links"))
            .map(|(k, _)| k.clone())
    }) else {
        return Ok(first);
    };
    let mut items = first[&key].as_array().cloned().unwrap_or_default();
    let mut page = first.clone();
    let mut truncated = false;
    let mut pages = 0;
    while let (true, Some(marker)) = (has_next(&page, &key), marker(&page, &key)) {
        if items.len() >= PAGE_CAP || pages >= MAX_PAGES {
            truncated = true;
            break;
        }
        pages += 1;
        let q = next_page_query(query, marker);
        let (_, next) = call_with(ctx, svc, Method::GET, path, &q, None, headers).await?;
        let got = next[&key].as_array().cloned().unwrap_or_default();
        if got.is_empty() {
            break;
        }
        items.extend(got);
        page = next;
    }
    items.truncate(PAGE_CAP);
    if let Some(o) = first.as_object_mut() {
        o.insert(key.clone(), Value::Array(items));
        o.remove(&format!("{key}_links"));
        o.remove("next");
        if let Some(l) = o.get_mut("links").and_then(Value::as_object_mut) {
            l.remove("next");
        }
        o.insert("truncated".into(), json!(truncated));
    }
    Ok(first)
}

/// Checks a request body before it is forwarded; `Err` is returned to the browser as is.
pub type BodyCheck = fn(&Method, &str, &Value) -> Result<(), ApiError>;

/// Handle one gateway request: allowlist + admin check, optional body check, logging of
/// changes, `?all_pages=1`, then forward to the service.
#[allow(clippy::too_many_arguments)]
pub async fn proxy(
    ctx: &RequestContext,
    svc: &Service,
    rules: &[Rule],
    check_body: Option<BodyCheck>,
    method: Method,
    path: &str,
    raw_query: Vec<(String, String)>,
    body: Bytes,
) -> Result<Response, ApiError> {
    proxy_with(
        ctx,
        svc,
        rules,
        check_body,
        &[],
        method,
        path,
        raw_query,
        body,
    )
    .await
}

/// [`proxy`] with extra headers (the extension has already checked who may send them).
#[allow(clippy::too_many_arguments)]
pub async fn proxy_with(
    ctx: &RequestContext,
    svc: &Service,
    rules: &[Rule],
    check_body: Option<BodyCheck>,
    headers: Headers<'_>,
    method: Method,
    path: &str,
    raw_query: Vec<(String, String)>,
    body: Bytes,
) -> Result<Response, ApiError> {
    let rule = find_rule(rules, &method, path).ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            format!(
                "{method} {}/{path} is not available in Rassvet",
                svc.service_type
            ),
        )
    })?;
    if rule.admin && !ctx.is_admin() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "the admin role is required to use this API",
        ));
    }
    let mut all_pages = false;
    let mut query = Vec::new();
    for (k, v) in raw_query {
        if k == "all_pages" {
            all_pages = v == "1" || v == "true";
        } else if matches!(k.as_str(), "all_tenants" | "all_projects") && !ctx.is_admin() {
            // As in the core gateway: other projects' resources are for admins only, even
            // where the service's own policy would allow more.
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "the admin role is required to list other projects' resources",
            ));
        } else {
            query.push((k, v));
        }
    }
    let body: Option<Value> = if body.is_empty() {
        None
    } else {
        Some(serde_json::from_slice(&body).map_err(|e| {
            ApiError::new(StatusCode::BAD_REQUEST, format!("invalid JSON body: {e}"))
        })?)
    };
    if let (Some(check), Some(b)) = (check_body, &body) {
        check(&method, path, b)?;
    }
    if method != Method::GET {
        tracing::info!(user = %ctx.token.user.name, service = svc.service_type, %method, %path, "change");
    }
    if all_pages && method == Method::GET {
        return Ok(Json(call_all_with(ctx, svc, path, &query, headers).await?).into_response());
    }
    let (status, value) = call_with(ctx, svc, method, path, &query, body.as_ref(), headers).await?;
    Ok(if value.is_null() {
        status.into_response()
    } else {
        (status, Json(value)).into_response()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_page_raises_small_limits() {
        let q = vec![
            ("limit".to_owned(), "1".to_owned()),
            ("marker".to_owned(), "a".to_owned()),
            ("name".to_owned(), "x".to_owned()),
        ];
        let n = next_page_query(&q, "b".into());
        assert_eq!(
            n,
            vec![
                ("limit".to_owned(), MIN_PAGE.to_string()),
                ("name".to_owned(), "x".to_owned()),
                ("marker".to_owned(), "b".to_owned()),
            ]
        );
        let n = next_page_query(&[("limit".into(), "2000".into())], "c".into());
        assert_eq!(n[0].1, "2000");
    }

    const SVC: Service = Service {
        service_type: "load-balancer",
        version: "v2",
        microversion: None,
    };

    #[test]
    fn urls() {
        assert_eq!(SVC.base_url("http://h:9876"), "http://h:9876/v2");
        assert_eq!(
            SVC.base_url("http://h/load-balancer/"),
            "http://h/load-balancer/v2"
        );
        assert_eq!(SVC.base_url("http://h:9876/v2/"), "http://h:9876/v2");
        assert_eq!(SVC.base_url("http://h:9876/v2.0"), "http://h:9876/v2.0");
        assert_eq!(encode("a/az 1/"), "a/az%201");
    }

    #[test]
    fn rules() {
        static RULES: &[Rule] = &[
            rule(Method::GET, "things/{id}"),
            admin(Method::GET, "zones/{name}"),
        ];
        assert!(
            !find_rule(RULES, &Method::GET, "things/abc-1")
                .unwrap()
                .admin
        );
        assert!(find_rule(RULES, &Method::GET, "zones/az 1").unwrap().admin);
        assert!(find_rule(RULES, &Method::GET, "things/..").is_none());
        assert!(find_rule(RULES, &Method::GET, "things/a/b").is_none());
        assert!(find_rule(RULES, &Method::POST, "things/a").is_none());
    }

    #[test]
    fn pages() {
        let octavia =
            json!({"pools": [{"id": "a"}], "pools_links": [{"rel": "next", "href": "x"}]});
        assert!(has_next(&octavia, "pools"));
        assert_eq!(marker(&octavia, "pools").as_deref(), Some("a"));
        let magnum =
            json!({"clusters": [{"uuid": "u1"}], "next": "http://h/v1/clusters?marker=u1"});
        assert!(has_next(&magnum, "clusters"));
        assert_eq!(marker(&magnum, "clusters").as_deref(), Some("u1"));
        assert!(!has_next(&json!({"clusters": [], "next": ""}), "clusters"));
        let designate = json!({"zones": [{"id": "z1"}], "links": {"self": "s", "next": "n"}});
        assert!(has_next(&designate, "zones"));
        assert_eq!(marker(&designate, "zones").as_deref(), Some("z1"));
        assert!(!has_next(
            &json!({"zones": [], "links": {"self": "s"}}),
            "zones"
        ));
    }
}
