//! Standard key provider (KMIP server) routes and native provider restore, merged into the
//! `/api/platform/vim` router. Changes are audited; passwords and private keys are only sent
//! to vCenter, never answered or logged.
//!
//! * `POST   /{vc}/key-providers/{provider}/servers` (add a KMIP server; a new provider if
//!   none), `PUT /{vc}/key-providers/{provider}/servers/{server}`, `DELETE` (remove)
//! * `DELETE /{vc}/key-providers/{provider}` (a standard provider and its servers)
//! * `GET    /{vc}/key-providers/{provider}/status` (connection and trust of each server)
//! * `GET    /{vc}/key-providers/{provider}/servers/{server}/certificate` (what it presents)
//! * `POST   /{vc}/key-providers/{provider}/servers/{server}/trust` `{fingerprint}` (vCenter
//!   trusts the presented certificate if it is still the one the user confirmed)
//! * `POST   /{vc}/key-providers/{provider}/trusted-certificates` `{certificate}` (a CA)
//! * `POST   /{vc}/key-providers/{provider}/client-trust` `{method, ...}` (the KMIP server
//!   trusts vCenter: current certificate, self-signed, CSR, signed CSR, certificate and key)
//! * `POST   /{vc}/key-provider-restore` `{file (base64), password, dry_run}` (native backup)

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{Method, StatusCode},
    routing::{delete, get, post, put},
};
use base64::Engine as _;
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{
    crypto::provider_id_ok,
    kmip::{
        ClientTrust, ImportResult, KmipServerInput, KmipStatus, MAX_IMPORT, ServerCert,
        server_name_ok,
    },
};
use serde::{Deserialize, Serialize};

use super::vim::{Sel, Sid, bad, with, with_status};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{vc}/key-providers/{provider}", delete(remove_provider))
        .route("/{vc}/key-providers/{provider}/servers", post(add_server))
        .route(
            "/{vc}/key-providers/{provider}/servers/{server}",
            put(update_server).delete(remove_server),
        )
        .route("/{vc}/key-providers/{provider}/status", get(status))
        .route(
            "/{vc}/key-providers/{provider}/servers/{server}/certificate",
            get(server_cert),
        )
        .route(
            "/{vc}/key-providers/{provider}/servers/{server}/trust",
            post(trust_server),
        )
        .route(
            "/{vc}/key-providers/{provider}/trusted-certificates",
            post(trust_certificate),
        )
        .route(
            "/{vc}/key-providers/{provider}/client-trust",
            post(client_trust),
        )
        .route("/{vc}/key-provider-restore", post(restore))
}

fn provider_ok(p: &str) -> Result<(), ApiError> {
    if provider_id_ok(p) {
        Ok(())
    } else {
        Err(bad("invalid key provider"))
    }
}

fn names_ok(p: &str, s: &str) -> Result<(), ApiError> {
    provider_ok(p)?;
    if server_name_ok(s) {
        Ok(())
    } else {
        Err(bad("invalid KMIP server name"))
    }
}

async fn add_server(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider)): Path<(String, String)>,
    Json(b): Json<KmipServerInput>,
) -> Result<StatusCode, ApiError> {
    names_ok(&provider, &b.name)?;
    with_status(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::POST,
            format!(
                "RegisterKmipServer {:?} ({}:{}) in key provider {provider:?}",
                b.name, b.address, b.port
            ),
        )),
        StatusCode::CREATED,
        async |c, s| c.add_kmip_server(&s, &provider, &b).await,
    )
    .await
    .map(|()| StatusCode::CREATED)
}

async fn update_server(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider, server)): Path<(String, String, String)>,
    Json(b): Json<KmipServerInput>,
) -> Result<StatusCode, ApiError> {
    names_ok(&provider, &server)?;
    if b.name != server {
        return Err(bad("a KMIP server cannot be renamed"));
    }
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::PUT,
            format!(
                "UpdateKmipServer {server:?} ({}:{}) in key provider {provider:?}",
                b.address, b.port
            ),
        )),
        async |c, s| c.update_kmip_server(&s, &provider, &b).await,
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

async fn remove_server(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider, server)): Path<(String, String, String)>,
) -> Result<StatusCode, ApiError> {
    names_ok(&provider, &server)?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::DELETE,
            format!("RemoveKmipServer {server:?} from key provider {provider:?}"),
        )),
        async |c, s| c.remove_kmip_server(&s, &provider, &server).await,
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

async fn remove_provider(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    provider_ok(&provider)?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((Method::DELETE, format!("UnregisterKmsCluster {provider:?}"))),
        async |c, s| c.remove_standard_provider(&s, &provider).await,
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

async fn status(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider)): Path<(String, String)>,
) -> Result<Json<KmipStatus>, ApiError> {
    provider_ok(&provider)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.kmip_status(&s, &provider).await
    })
    .await
    .map(Json)
}

async fn server_cert(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider, server)): Path<(String, String, String)>,
) -> Result<Json<ServerCert>, ApiError> {
    names_ok(&provider, &server)?;
    with(&st, sid, sel, &vc, None, async |c, s| {
        c.kmip_server_cert(&s, &provider, &server).await
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct Trust {
    fingerprint: String,
}

async fn trust_server(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider, server)): Path<(String, String, String)>,
    Json(b): Json<Trust>,
) -> Result<StatusCode, ApiError> {
    names_ok(&provider, &server)?;
    let fp = b.fingerprint.trim();
    if fp.is_empty()
        || fp.len() > 200
        || !fp
            .chars()
            .all(|c| c.is_ascii_hexdigit() || matches!(c, ':' | ' '))
    {
        return Err(bad("invalid fingerprint"));
    }
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::POST,
            format!(
                "UploadKmipServerCert of {server:?} (fingerprint {fp}) in key provider {provider:?}"
            ),
        )),
        async |c, s| c.trust_kmip_server(&s, &provider, &server, fp).await,
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Certificate {
    certificate: String,
}

async fn trust_certificate(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider)): Path<(String, String)>,
    Json(b): Json<Certificate>,
) -> Result<StatusCode, ApiError> {
    provider_ok(&provider)?;
    with(
        &st,
        sid,
        sel,
        &vc,
        Some((
            Method::POST,
            format!("UploadKmipServerCert (given certificate) in key provider {provider:?}"),
        )),
        async |c, s| {
            c.trust_kmip_certificate(&s, &provider, &b.certificate)
                .await
        },
    )
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
pub struct Pem {
    pem: Option<String>,
}

async fn client_trust(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, provider)): Path<(String, String)>,
    Json(how): Json<ClientTrust>,
) -> Result<Json<Pem>, ApiError> {
    provider_ok(&provider)?;
    let change = match &how {
        ClientTrust::Current => None,
        ClientTrust::SelfSigned => Some("new self-signed client certificate"),
        ClientTrust::Csr => Some("new client CSR"),
        ClientTrust::SignedCsr { .. } => Some("KMS-signed client certificate"),
        ClientTrust::Upload { .. } => Some("uploaded client certificate and key"),
    };
    with_status(
        &st,
        sid,
        sel,
        &vc,
        change.map(|what| {
            (
                Method::POST,
                format!("{what} for key provider {provider:?}"),
            )
        }),
        StatusCode::OK,
        async |c, s| c.kmip_client_trust(&s, &provider, &how).await,
    )
    .await
    .map(|pem| Json(Pem { pem }))
}

#[derive(Deserialize)]
pub struct Restore {
    /// The backup file, base64.
    file: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    dry_run: bool,
}

async fn restore(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path(vc): Path<String>,
    Json(b): Json<Restore>,
) -> Result<Json<ImportResult>, ApiError> {
    if b.file.len() > MAX_IMPORT / 3 * 4 + 8 {
        return Err(bad("the backup file must be 1 byte to 1 MiB"));
    }
    let file = base64::engine::general_purpose::STANDARD
        .decode(b.file.trim())
        .map_err(|_| bad("the backup file is not valid base64"))?;
    let change = (!b.dry_run).then(|| {
        (
            Method::POST,
            format!("import key provider backup ({} bytes)", file.len()),
        )
    });
    with_status(&st, sid, sel, &vc, change, StatusCode::OK, async |c, s| {
        c.import_key_provider(&s, &file, &b.password, b.dry_run)
            .await
    })
    .await
    .map(Json)
}
