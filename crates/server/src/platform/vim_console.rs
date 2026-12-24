//! Web console of a VM, merged into the `/api/platform/vim` router:
//!
//! * `GET /{vc}/vms/{vm}/console` (a WebSocket, subprotocol `binary`): RFB (VNC) between
//!   noVNC in the browser and the VM's ESXi host.
//!
//! The server asks vCenter for a one-time WebMKS ticket with the user's session, opens the
//! host's WebSocket itself and passes the messages on, so the browser needs neither a way to
//! the ESXi hosts nor trust in their certificates, and never sees the ticket. Rassvet needs
//! to reach the hosts on TCP 443.
//!
//! Browsers hide why a WebSocket was refused, so it is accepted first and a failure is told in
//! the close reason (codes 4000 and up).

use std::{sync::Arc, time::Duration};

use axum::{
    Router,
    extract::{
        Path, State,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, Method, StatusCode, header},
    response::Response,
    routing::get,
};
use futures_util::{SinkExt, StreamExt};
use rassvet_ext_api::ApiError;
use rassvet_vsphere_client::{console::ConsoleTicket, vim::moref_ok};
use rustls::{
    ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme,
    client::{
        WebPkiServerVerifier,
        danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    },
    crypto::{CryptoProvider, verify_tls12_signature, verify_tls13_signature},
    pki_types::{CertificateDer, ServerName, UnixTime, pem::PemObject},
};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{Message as HostMessage, client::IntoClientRequest},
};

use super::vim::{Sel, Sid, bad, with_status};
use crate::state::{AppState, Cloud};

/// The console could not be opened.
const CLOSE_FAILED: u16 = 4000;
/// The user's Rassvet session (or sign-in to this cloud) ended.
const CLOSE_SIGNED_OUT: u16 = 4001;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Pings keep an idle console open through proxies (nginx drops silent ones after 60 s).
const PING_EVERY: Duration = Duration::from_secs(25);
/// How often an open console checks that its user is still signed in.
const SESSION_CHECK: Duration = Duration::from_secs(20);
/// Largest message from the browser (keys, pointer, clipboard).
const MAX_FROM_BROWSER: usize = 1024 * 1024;

type HostStream = WebSocketStream<tokio_rustls::client::TlsStream<tokio::net::TcpStream>>;

pub fn router() -> Router<AppState> {
    Router::new().route("/{vc}/vms/{vm}/console", get(console))
}

/// Whether the WebSocket was opened by Rassvet's own page. CSRF headers can't be sent with a
/// WebSocket and other sites may open one, so its origin is checked here (on top of the
/// SameSite=Strict cookie): `Sec-Fetch-Site` where the browser sends it (HTTPS), else `Origin`
/// against the host asked for. No page script can forge either.
fn own_page(h: &HeaderMap) -> bool {
    let text = |name: &str| h.get(name).and_then(|v| v.to_str().ok());
    if let Some(site) = text("sec-fetch-site") {
        return site == "same-origin";
    }
    let Some(origin) = text("origin").and_then(|o| url::Url::parse(o).ok()) else {
        return false;
    };
    ["x-forwarded-host", header::HOST.as_str()]
        .into_iter()
        .filter_map(text)
        .filter_map(|host| url::Url::parse(&format!("{}://{host}", origin.scheme())).ok())
        .any(|u| u.origin() == origin.origin())
}

async fn console(
    State(st): State<AppState>,
    sid: Sid,
    sel: Sel,
    Path((vc, vm)): Path<(String, String)>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    if !own_page(&headers) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "cross-site request refused",
        ));
    }
    if !moref_ok(&vm) {
        return Err(bad("invalid VM id"));
    }
    Ok(ws
        .protocols(["binary"])
        .max_message_size(MAX_FROM_BROWSER)
        .on_upgrade(async move |mut browser| {
            let (code, reason) = match open(&st, &sid, &sel, &vc, &vm).await {
                Ok(host) => {
                    let started = std::time::Instant::now();
                    let end = relay(&st, &sid, &sel, &mut browser, host).await;
                    tracing::info!(vc = %vc, vm = %vm, seconds = started.elapsed().as_secs(), "VM console closed");
                    end
                }
                Err(e) => {
                    tracing::warn!(vc = %vc, vm = %vm, error = %super::log_safe(&e.message), "VM console not opened");
                    let code = match e.status {
                        StatusCode::UNAUTHORIZED => CLOSE_SIGNED_OUT,
                        _ => CLOSE_FAILED,
                    };
                    (code, e.message)
                }
            };
            let _ = browser
                .send(Message::Close(Some(CloseFrame {
                    code,
                    reason: cut(&reason).into(),
                })))
                .await;
        }))
}

/// A close reason holds at most 123 bytes.
fn cut(s: &str) -> &str {
    let mut end = s.len().min(123);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Asks vCenter for a ticket (audited) and opens the host's WebSocket with it.
async fn open(
    st: &AppState,
    sid: &Sid,
    sel: &Sel,
    vc: &str,
    vm: &str,
) -> Result<HostStream, ApiError> {
    let ticket = with_status(
        st,
        sid.clone(),
        sel.clone(),
        vc,
        Some((Method::POST, format!("AcquireTicket {vm} webmks"))),
        StatusCode::OK,
        async |c, s| c.console_ticket(&s, vm).await,
    )
    .await?;
    let (_, _, cloud, _) = super::resolve(st, sid.clone(), sel.clone()).await?;
    let failed = |e: String| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            format!("ESXi host {}: {e}", ticket.authority()),
        )
    };
    tokio::time::timeout(CONNECT_TIMEOUT, connect(&cloud, &ticket))
        .await
        .map_err(|_| failed("no answer to Rassvet".into()))?
        .map_err(|e| failed(explain(&e)))
}

/// A connection error in few words (it goes into a close reason).
fn explain(e: &anyhow::Error) -> String {
    let tls = e
        .downcast_ref::<std::io::Error>()
        .and_then(|e| e.get_ref())
        .and_then(|e| e.downcast_ref::<rustls::Error>());
    match tls {
        Some(rustls::Error::InvalidCertificate(_)) => {
            "certificate not trusted (set ca_file to the VMCA root)".into()
        }
        _ => e.to_string(),
    }
}

async fn connect(cloud: &Cloud, t: &ConsoleTicket) -> anyhow::Result<HostStream> {
    let tls = tls_config(
        cloud.cfg.insecure_tls,
        cloud.ca_pem.as_deref(),
        t.thumbprints.clone(),
    )?;
    let tcp = tokio::net::TcpStream::connect((t.host.as_str(), t.port)).await?;
    tcp.set_nodelay(true)?;
    let name = ServerName::try_from(t.host.clone())?;
    let tls = tokio_rustls::TlsConnector::from(Arc::new(tls))
        .connect(name, tcp)
        .await?;
    let mut req = format!("wss://{}/ticket/{}", t.authority(), t.ticket).into_client_request()?;
    // ESXi refuses a WebSocket that doesn't ask for it.
    req.headers_mut()
        .insert(header::SEC_WEBSOCKET_PROTOCOL, "binary".parse()?);
    Ok(tokio_tungstenite::client_async(req, tls).await?.0)
}

/// ring, which reqwest uses too (deprecated by rustls only for lacking post-quantum key exchange,
/// which ESXi doesn't offer).
#[allow(deprecated)]
fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// TLS towards an ESXi host. Its certificate is accepted when it is the one vCenter names in
/// the ticket (hosts often have certificates no public CA signed), or when it verifies like
/// vCenter's own (`ca_file`, public CAs). `insecure_tls` accepts any.
fn tls_config(
    insecure: bool,
    ca_pem: Option<&[u8]>,
    thumbprints: Vec<Vec<u8>>,
) -> anyhow::Result<ClientConfig> {
    let provider = provider();
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    for cert in CertificateDer::pem_slice_iter(ca_pem.unwrap_or_default()) {
        roots.add(cert?)?;
    }
    let verifier = HostVerifier {
        insecure,
        thumbprints,
        ca: WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider.clone())
            .build()?,
        provider: provider.clone(),
    };
    Ok(ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth())
}

#[derive(Debug)]
struct HostVerifier {
    insecure: bool,
    thumbprints: Vec<Vec<u8>>,
    ca: Arc<WebPkiServerVerifier>,
    provider: Arc<CryptoProvider>,
}

impl HostVerifier {
    fn pinned(&self, cert: &CertificateDer<'_>) -> bool {
        use ring::digest::{SHA1_FOR_LEGACY_USE_ONLY, SHA256, digest};
        self.thumbprints.iter().any(|t| {
            let alg = match t.len() {
                32 => &SHA256,
                // Older vCenters only know SHA-1 thumbprints. Copying a given one needs a
                // second preimage, which SHA-1 still resists.
                20 => &SHA1_FOR_LEGACY_USE_ONLY,
                _ => return false,
            };
            digest(alg, cert).as_ref() == t.as_slice()
        })
    }
}

impl ServerCertVerifier for HostVerifier {
    fn verify_server_cert(
        &self,
        cert: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        if self.insecure || self.pinned(cert) {
            return Ok(ServerCertVerified::assertion());
        }
        self.ca
            .verify_server_cert(cert, intermediates, name, ocsp, now)
    }

    // The host must still prove that it holds the certificate's key.
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// Whether an RFB client message is the user's doing (key, pointer, clipboard); noVNC asks for
/// screen updates by itself.
fn is_input(m: &[u8]) -> bool {
    matches!(m.first(), Some(4..=6))
}

/// Passes messages both ways until a side ends or the user is signed out; answers the close
/// code and reason for the browser.
async fn relay(
    st: &AppState,
    sid: &Sid,
    sel: &Sel,
    browser: &mut WebSocket,
    host: HostStream,
) -> (u16, String) {
    let (mut to_browser, mut from_browser) = browser.split();
    let (mut to_host, mut from_host) = host.split();
    let used = std::sync::atomic::AtomicBool::new(false);
    use std::sync::atomic::Ordering::Relaxed;

    let screen = async {
        let mut ping = tokio::time::interval(PING_EVERY);
        loop {
            let m = tokio::select! {
                m = from_host.next() => match m {
                    Some(Ok(HostMessage::Binary(b))) => Message::Binary(b),
                    Some(Ok(HostMessage::Close(_))) | None => {
                        return (1000, "the ESXi host closed the console".to_owned());
                    }
                    Some(Ok(_)) => continue,
                    Some(Err(e)) => return (CLOSE_FAILED, format!("ESXi connection lost: {e}")),
                },
                _ = ping.tick() => Message::Ping(Default::default()),
            };
            if to_browser.send(m).await.is_err() {
                return (1000, String::new());
            }
        }
    };
    let input = async {
        while let Some(Ok(m)) = from_browser.next().await {
            match m {
                Message::Binary(b) => {
                    if is_input(&b) {
                        used.store(true, Relaxed);
                    }
                    if let Err(e) = to_host.send(HostMessage::Binary(b)).await {
                        return (CLOSE_FAILED, format!("ESXi connection lost: {e}"));
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        (1000, String::new())
    };
    // Signing out (or the idle timeout) ends the console too; only the user's own input counts
    // as activity.
    let session = async {
        loop {
            tokio::time::sleep(SESSION_CHECK).await;
            if !signed_in(st, sid, sel, used.swap(false, Relaxed)).await {
                return (CLOSE_SIGNED_OUT, "you are signed out".to_owned());
            }
        }
    };
    let end = tokio::select! {
        e = screen => e,
        e = input => e,
        e = session => e,
    };
    let _ = tokio::time::timeout(Duration::from_secs(2), to_host.close()).await;
    end
}

/// Whether the console's session is still signed in to its cloud; `active` renews its idle timer.
async fn signed_in(st: &AppState, sid: &Sid, sel: &Sel, active: bool) -> bool {
    let (Some(sid), Some(sel)) = (sid, sel) else {
        return false;
    };
    let s = match active {
        true => st.sessions.get(&sid.0.0).await,
        false => st.sessions.peek(&sid.0.0).await,
    };
    s.is_some_and(|s| s.logins.contains_key(&sel.0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(h: &[(&'static str, &str)]) -> HeaderMap {
        h.iter()
            .map(|(k, v)| (header::HeaderName::from_static(k), v.parse().unwrap()))
            .collect()
    }

    #[test]
    fn only_its_own_page_opens_a_console() {
        let ok = |h: &[(&'static str, &str)]| own_page(&headers(h));
        assert!(ok(&[("sec-fetch-site", "same-origin")]));
        assert!(!ok(&[
            ("sec-fetch-site", "same-site"),
            ("origin", "https://a.lab"),
            ("host", "a.lab")
        ]));
        assert!(ok(&[
            ("origin", "http://10.0.0.5:8080"),
            ("host", "10.0.0.5:8080")
        ]));
        assert!(ok(&[("origin", "https://r.lab"), ("host", "r.lab:443")]));
        // Behind a proxy that names the server by its inner address.
        assert!(ok(&[
            ("origin", "https://r.lab"),
            ("host", "127.0.0.1:8080"),
            ("x-forwarded-host", "r.lab")
        ]));
        assert!(!ok(&[("origin", "https://evil.lab"), ("host", "r.lab")]));
        assert!(!ok(&[("origin", "null"), ("host", "r.lab")]));
        assert!(!ok(&[("host", "r.lab")]));
    }

    #[test]
    fn close_reasons_fit() {
        assert_eq!(cut("short"), "short");
        let s = "ệ".repeat(100);
        assert!(cut(&s).len() <= 123 && s.starts_with(cut(&s)));
    }

    /// A TLS handshake with a self-signed host: (its certificate's SHA-256, whether `tls` let it).
    async fn handshake(tls: impl FnOnce(&[u8], &str) -> ClientConfig) -> bool {
        let key = rcgen::generate_simple_self_signed(vec!["esx1.lab".into()]).unwrap();
        let cert = key.cert.der().clone();
        let server = rustls::ServerConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![cert.clone()],
                rustls::pki_types::PrivateKeyDer::Pkcs8(key.key_pair.serialize_der().into()),
            )
            .unwrap();
        let tls = tls(&cert, &key.cert.pem());
        let (a, b) = tokio::io::duplex(16 * 1024);
        let (_, client) = tokio::join!(
            tokio_rustls::TlsAcceptor::from(Arc::new(server)).accept(b),
            tokio_rustls::TlsConnector::from(Arc::new(tls))
                .connect(ServerName::try_from("esx1.lab").unwrap(), a),
        );
        client.is_ok()
    }

    #[tokio::test]
    async fn trusts_the_host_vcenter_names() {
        use ring::digest::{SHA1_FOR_LEGACY_USE_ONLY, SHA256, digest};
        for alg in [&SHA256, &SHA1_FOR_LEGACY_USE_ONLY] {
            assert!(
                handshake(
                    |c, _| tls_config(false, None, vec![digest(alg, c).as_ref().to_vec()]).unwrap()
                )
                .await
            );
        }
        assert!(!handshake(|_, _| tls_config(false, None, vec![vec![0; 32]]).unwrap()).await);
        assert!(!handshake(|_, _| tls_config(false, None, vec![]).unwrap()).await);
        assert!(handshake(|_, pem| tls_config(false, Some(pem.as_bytes()), vec![]).unwrap()).await);
        assert!(handshake(|_, _| tls_config(true, None, vec![]).unwrap()).await);
    }
}
