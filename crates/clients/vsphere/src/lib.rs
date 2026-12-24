//! Minimal VMware vSphere client used by the dashboard server.
//!
//! * **vCenter Server** (7.0 U2 and later): the vSphere Automation REST API under `/api`
//!   (`POST /api/session` → `vmware-api-session-id`, then `/api/vcenter/...`).
//! * **ESXi** (standalone host): no REST API, so sign-in uses the vim25 SOAP endpoint `/sdk`
//!   (`SessionManager.Login` → `vmware_soap_session` cookie).
//!
//! Both answer `RetrieveServiceContent` without a session, which tells what the endpoint is.
//!
//! On vCenter, sign-in also opens a vim25 SOAP session (best effort, see [`VimSession`]) for
//! what the Automation REST API lacks: snapshots, rename, disk extend ([`vim`]).

pub mod alarm_defs;
pub mod console;
pub mod crypto;
pub mod custom_fields;
pub mod customization;
pub mod datastore_files;
pub mod drs_groups;
pub mod dvs;
pub mod error;
pub mod host;
pub mod host_network;
pub mod host_storage;
pub mod kmip;
pub mod library;
pub mod passthrough;
pub mod pbm;
pub mod permissions;
pub mod scheduled_tasks;
mod soap;
pub mod storage_pods;
pub mod templates;
pub mod vim;
pub mod vm_admin;
pub mod vm_devices;
pub mod vm_register;
pub mod vsan;
pub mod xml;

use reqwest::{StatusCode, header};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

pub use error::{Error, Result};

/// Which vSphere product an endpoint is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Product {
    Vcenter,
    Esxi,
}

/// `ServiceContent.about` of a vCenter or ESXi endpoint.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct About {
    pub name: String,
    pub full_name: String,
    pub version: String,
    pub build: String,
    /// `VirtualCenter` (vCenter) or `HostAgent` (ESXi).
    pub api_type: String,
    pub api_version: String,
    #[serde(default)]
    pub instance_uuid: Option<String>,
}

/// A signed-in vSphere session. Holds a secret (`id`): keep it on the server.
#[derive(Clone, Serialize, Deserialize)]
pub struct Session {
    pub product: Product,
    /// vCenter: the `vmware-api-session-id`; ESXi: the `vmware_soap_session` cookie value.
    pub id: String,
    /// User name as the endpoint knows it, e.g. `VSPHERE.LOCAL\Administrator` or `root`.
    pub user: String,
    /// Whether `user` is the endpoint's own spelling (from its session), not the name typed at
    /// sign-in (an alias such as `CORP\bob` or a bare `bob` names the same account).
    #[serde(default)]
    pub user_verified: bool,
    pub about: About,
    /// ESXi: managed object id of the SessionManager (for logout).
    #[serde(default)]
    pub session_manager: Option<String>,
    /// vCenter: the vim25 SOAP session opened at sign-in, when it could be (a secret too).
    #[serde(default)]
    pub vim: Option<Box<VimSession>>,
}

/// A vim25 SOAP session of a vCenter (`SessionManager.Login`), for the calls in [`vim`].
#[derive(Clone, Serialize, Deserialize)]
pub struct VimSession {
    /// The `vmware_soap_session` cookie value.
    pub cookie: String,
    pub session_manager: String,
    pub property_collector: String,
    /// `about.apiVersion`, sent as the SOAPAction version.
    pub version: String,
    /// The inventory root (`group-d1`), whose triggered alarms cover the whole vCenter.
    #[serde(default)]
    pub root_folder: Option<String>,
    #[serde(default)]
    pub alarm_manager: Option<String>,
    #[serde(default)]
    pub task_manager: Option<String>,
    #[serde(default)]
    pub event_manager: Option<String>,
    #[serde(default)]
    pub perf_manager: Option<String>,
    #[serde(default)]
    pub file_manager: Option<String>,
    #[serde(default)]
    pub authorization_manager: Option<String>,
    #[serde(default)]
    pub scheduled_task_manager: Option<String>,
    #[serde(default)]
    pub customization_spec_manager: Option<String>,
    #[serde(default)]
    pub view_manager: Option<String>,
    #[serde(default)]
    pub custom_fields_manager: Option<String>,
    #[serde(default)]
    pub storage_resource_manager: Option<String>,
    #[serde(default)]
    pub crypto_manager: Option<String>,
}

// Written by hand so a debug print never shows the session secrets.
impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("product", &self.product)
            .field("id", &"(hidden)")
            .field("user", &self.user)
            .field("vim", &self.vim)
            .finish_non_exhaustive()
    }
}

impl std::fmt::Debug for VimSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VimSession")
            .field("cookie", &"(hidden)")
            .field("version", &self.version)
            .finish_non_exhaustive()
    }
}

/// Header carrying the vCenter REST session.
pub const SESSION_HEADER: &str = "vmware-api-session-id";

#[derive(Clone)]
pub struct Vsphere {
    http: reqwest::Client,
    base: String,
}

impl Vsphere {
    /// `url` is the endpoint's base, e.g. `https://vcenter.example.com` (a trailing `/sdk`
    /// or `/api` is ignored).
    pub fn new(http: reqwest::Client, url: &str) -> Self {
        let mut base = url.trim().trim_end_matches('/').to_owned();
        for suffix in ["/sdk", "/api", "/ui"] {
            if let Some(b) = base.strip_suffix(suffix) {
                base = b.to_owned();
            }
        }
        Self { http, base }
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    /// What the endpoint is (no session needed).
    pub async fn about(&self) -> Result<About> {
        Ok(soap::service_content(&self.http, &self.base).await?.about)
    }

    /// Sign in with a user name and password.
    pub async fn login(&self, product: Product, username: &str, password: &str) -> Result<Session> {
        match product {
            Product::Vcenter => self.login_vcenter(username, password).await,
            Product::Esxi => self.login_esxi(username, password).await,
        }
    }

    async fn login_vcenter(&self, username: &str, password: &str) -> Result<Session> {
        let resp = self
            .http
            .post(format!("{}/api/session", self.base))
            .basic_auth(username, Some(password))
            .send()
            .await?;
        let resp = error::check(resp).await?;
        let id: String = error::read_json(resp, "session id").await?;
        let mut session = Session {
            product: Product::Vcenter,
            id,
            user: username.to_owned(),
            user_verified: false,
            about: About::default(),
            session_manager: None,
            vim: None,
        };
        // Best effort: the user name as vCenter spells it, and the product details.
        if let Ok(info) = self.get::<SessionInfo>(&session, "/api/session").await {
            session.user = info.user;
            session.user_verified = true;
        }
        match soap::service_content(&self.http, &self.base).await {
            Ok(sc) => {
                // Best effort: without it only snapshots, rename and disk extend are missing.
                match (&sc.property_collector, sc.about.api_version.is_empty()) {
                    (Some(pc), false) => {
                        match soap::login(
                            &self.http,
                            &self.base,
                            &sc.session_manager,
                            username,
                            password,
                        )
                        .await
                        {
                            Ok((cookie, _)) => {
                                session.vim = Some(Box::new(VimSession {
                                    cookie,
                                    session_manager: sc.session_manager.clone(),
                                    property_collector: pc.clone(),
                                    version: sc.about.api_version.clone(),
                                    root_folder: sc.root_folder.clone(),
                                    alarm_manager: sc.alarm_manager.clone(),
                                    task_manager: sc.task_manager.clone(),
                                    event_manager: sc.event_manager.clone(),
                                    perf_manager: sc.perf_manager.clone(),
                                    file_manager: sc.file_manager.clone(),
                                    authorization_manager: sc.authorization_manager.clone(),
                                    scheduled_task_manager: sc.scheduled_task_manager.clone(),
                                    customization_spec_manager: sc
                                        .customization_spec_manager
                                        .clone(),
                                    view_manager: sc.view_manager.clone(),
                                    custom_fields_manager: sc.custom_fields_manager.clone(),
                                    storage_resource_manager: sc.storage_resource_manager.clone(),
                                    crypto_manager: sc.crypto_manager.clone(),
                                }))
                            }
                            Err(e) => {
                                tracing::warn!(error = %e, "vCenter vim25 sign-in failed: snapshots, rename and disk extend are unavailable")
                            }
                        }
                    }
                    _ => tracing::warn!(
                        "vCenter ServiceContent without propertyCollector / apiVersion"
                    ),
                }
                session.about = sc.about;
            }
            Err(e) => {
                tracing::debug!(error = %e, "vCenter about not available");
                session.about.name = "VMware vCenter Server".into();
                session.about.api_type = "VirtualCenter".into();
            }
        }
        Ok(session)
    }

    async fn login_esxi(&self, username: &str, password: &str) -> Result<Session> {
        let sc = soap::service_content(&self.http, &self.base).await?;
        let (cookie, user) = soap::login(
            &self.http,
            &self.base,
            &sc.session_manager,
            username,
            password,
        )
        .await?;
        Ok(Session {
            product: Product::Esxi,
            id: cookie,
            user,
            // From the SOAP UserSession, as ESXi spells it.
            user_verified: true,
            about: sc.about,
            session_manager: Some(sc.session_manager),
            vim: None,
        })
    }

    /// End the session on the endpoint.
    pub async fn logout(&self, s: &Session) -> Result<()> {
        match s.product {
            Product::Vcenter => {
                if let Some(v) = &s.vim
                    && let Err(e) =
                        soap::logout(&self.http, &self.base, &v.session_manager, &v.cookie).await
                {
                    tracing::debug!(error = %e, "vim25 logout failed");
                }
                let resp = self
                    .http
                    .delete(format!("{}/api/session", self.base))
                    .header(SESSION_HEADER, &s.id)
                    .send()
                    .await?;
                error::check(resp).await.map(|_| ())
            }
            Product::Esxi => {
                let sm = s.session_manager.as_deref().unwrap_or("ha-sessionmgr");
                soap::logout(&self.http, &self.base, sm, &s.id).await
            }
        }
    }

    /// Any vCenter REST call (`path` includes `/api` and the query string). The answer's
    /// body is returned as JSON (`null` when empty).
    pub async fn send(
        &self,
        s: &Session,
        method: reqwest::Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<(StatusCode, serde_json::Value)> {
        if s.product != Product::Vcenter {
            return Err(Error::Api {
                status: StatusCode::NOT_IMPLEMENTED,
                message: "standalone ESXi hosts have no REST API".into(),
            });
        }
        let mut req = self
            .http
            .request(method, format!("{}{path}", self.base))
            .header(SESSION_HEADER, &s.id)
            .header(header::ACCEPT, "application/json");
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = error::check(req.send().await?).await?;
        let status = resp.status();
        let text = error::read_text(resp, error::MAX_BODY).await?;
        let value = if text.trim().is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::from_str(&text).unwrap_or(serde_json::Value::String(text))
        };
        Ok((status, value))
    }

    /// GET a vCenter REST resource with the session.
    pub async fn get<T: DeserializeOwned>(&self, s: &Session, path: &str) -> Result<T> {
        if s.product != Product::Vcenter {
            return Err(Error::Api {
                status: StatusCode::NOT_IMPLEMENTED,
                message: "standalone ESXi hosts have no REST API".into(),
            });
        }
        let resp = self
            .http
            .get(format!("{}{path}", self.base))
            .header(SESSION_HEADER, &s.id)
            .header(header::ACCEPT, "application/json")
            .send()
            .await?;
        error::read_json(error::check(resp).await?, path).await
    }

    pub async fn vms(&self, s: &Session) -> Result<Vec<VmSummary>> {
        self.get(s, "/api/vcenter/vm").await
    }

    pub async fn hosts(&self, s: &Session) -> Result<Vec<HostSummary>> {
        self.get(s, "/api/vcenter/host").await
    }

    pub async fn clusters(&self, s: &Session) -> Result<Vec<ClusterSummary>> {
        self.get(s, "/api/vcenter/cluster").await
    }

    pub async fn datacenters(&self, s: &Session) -> Result<Vec<DatacenterSummary>> {
        self.get(s, "/api/vcenter/datacenter").await
    }

    pub async fn datastores(&self, s: &Session) -> Result<Vec<DatastoreSummary>> {
        self.get(s, "/api/vcenter/datastore").await
    }

    pub async fn networks(&self, s: &Session) -> Result<Vec<NetworkSummary>> {
        self.get(s, "/api/vcenter/network").await
    }
}

#[derive(Debug, Deserialize)]
struct SessionInfo {
    user: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VmSummary {
    pub vm: String,
    pub name: String,
    /// `POWERED_ON`, `POWERED_OFF` or `SUSPENDED`.
    pub power_state: String,
    #[serde(default)]
    pub cpu_count: Option<u32>,
    #[serde(default, rename = "memory_size_MiB")]
    pub memory_size_mib: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostSummary {
    pub host: String,
    pub name: String,
    /// `CONNECTED`, `DISCONNECTED` or `NOT_RESPONDING`.
    pub connection_state: String,
    #[serde(default)]
    pub power_state: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClusterSummary {
    pub cluster: String,
    pub name: String,
    #[serde(default)]
    pub ha_enabled: bool,
    #[serde(default)]
    pub drs_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatacenterSummary {
    pub datacenter: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatastoreSummary {
    pub datastore: String,
    pub name: String,
    #[serde(rename = "type", default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub free_space: Option<u64>,
    #[serde(default)]
    pub capacity: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkSummary {
    pub network: String,
    pub name: String,
    /// `STANDARD_PORTGROUP`, `DISTRIBUTED_PORTGROUP` or `OPAQUE_NETWORK`.
    #[serde(rename = "type", default)]
    pub kind: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{body_string_contains, header as h, method, path},
    };

    const SERVICE_CONTENT: &str = r#"<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><RetrieveServiceContentResponse xmlns="urn:vim25"><returnval><rootFolder type="Folder">ha-folder-root</rootFolder><about><name>VMware ESXi</name><fullName>VMware ESXi 8.0.3 build-24022510</fullName><vendor>VMware, Inc.</vendor><version>8.0.3</version><build>24022510</build><apiType>HostAgent</apiType><apiVersion>8.0.3.0</apiVersion></about><sessionManager type="SessionManager">ha-sessionmgr</sessionManager></returnval></RetrieveServiceContentResponse></soapenv:Body></soapenv:Envelope>"#;

    async fn soap_server() -> MockServer {
        let s = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/sdk"))
            .and(body_string_contains("RetrieveServiceContent"))
            .respond_with(ResponseTemplate::new(200).set_body_string(SERVICE_CONTENT))
            .mount(&s)
            .await;
        s
    }

    #[tokio::test]
    async fn esxi_login_and_logout() {
        let s = soap_server().await;
        Mock::given(method("POST"))
            .and(path("/sdk"))
            .and(body_string_contains("<urn:password>s3cret&amp;</urn:password>"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("Set-Cookie", r#"vmware_soap_session="abc123"; Path=/; HttpOnly"#)
                    .set_body_string("<LoginResponse><returnval><userName>root</userName></returnval></LoginResponse>"),
            )
            .mount(&s)
            .await;
        Mock::given(method("POST"))
            .and(path("/sdk"))
            .and(body_string_contains("<urn:Login>"))
            .respond_with(ResponseTemplate::new(500).set_body_string(
                "<soapenv:Fault><faultcode>ServerFaultCode</faultcode><faultstring>Cannot complete login due to an incorrect user name or password.</faultstring><detail><InvalidLoginFault/></detail></soapenv:Fault>",
            ))
            .mount(&s)
            .await;
        Mock::given(method("POST"))
            .and(path("/sdk"))
            .and(body_string_contains("<urn:Logout>"))
            .and(h("cookie", r#"vmware_soap_session="abc123""#))
            .respond_with(ResponseTemplate::new(200).set_body_string("<LogoutResponse/>"))
            .expect(1)
            .mount(&s)
            .await;

        let v = Vsphere::new(reqwest::Client::new(), &format!("{}/sdk/", s.uri()));
        let session = v.login(Product::Esxi, "root", "s3cret&").await.unwrap();
        assert_eq!(session.id, r#""abc123""#);
        assert_eq!(session.user, "root");
        assert_eq!(session.about.api_type, "HostAgent");
        assert_eq!(session.about.version, "8.0.3");
        assert_eq!(session.session_manager.as_deref(), Some("ha-sessionmgr"));
        v.logout(&session).await.unwrap();

        let err = v.login(Product::Esxi, "root", "wrong").await.unwrap_err();
        assert!(matches!(err, Error::Unauthorized(_)), "{err:?}");
        assert!(err.to_string().contains("incorrect user name"));
    }

    #[tokio::test]
    async fn vcenter_login_and_inventory() {
        let s = soap_server().await;
        Mock::given(method("POST"))
            .and(path("/api/session"))
            .and(h(
                "authorization",
                "Basic YWRtaW5pc3RyYXRvckB2c3BoZXJlLmxvY2FsOnB3",
            ))
            .respond_with(ResponseTemplate::new(201).set_body_json("sess-1"))
            .mount(&s)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/session"))
            .respond_with(ResponseTemplate::new(401).set_body_json(serde_json::json!({
                "error_type": "UNAUTHENTICATED",
                "messages": [{"id": "x", "default_message": "Authentication required."}]
            })))
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/session"))
            .and(h(SESSION_HEADER, "sess-1"))
            .respond_with(ResponseTemplate::new(200).set_body_json(
                serde_json::json!({"user": "VSPHERE.LOCAL\\Administrator", "created_time": "2026-01-01T00:00:00Z"}),
            ))
            .mount(&s)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/vcenter/vm"))
            .and(h(SESSION_HEADER, "sess-1"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!([
                {"vm": "vm-1", "name": "web", "power_state": "POWERED_ON", "cpu_count": 2, "memory_size_MiB": 4096},
                {"vm": "vm-2", "name": "db", "power_state": "POWERED_OFF"}
            ])))
            .mount(&s)
            .await;

        let v = Vsphere::new(reqwest::Client::new(), &s.uri());
        let session = v
            .login(Product::Vcenter, "administrator@vsphere.local", "pw")
            .await
            .unwrap();
        assert_eq!(session.id, "sess-1");
        assert_eq!(session.user, "VSPHERE.LOCAL\\Administrator");
        let vms = v.vms(&session).await.unwrap();
        assert_eq!(vms.len(), 2);
        assert_eq!(vms[0].memory_size_mib, Some(4096));

        let err = v
            .login(Product::Vcenter, "administrator@vsphere.local", "bad")
            .await
            .unwrap_err();
        assert!(
            matches!(err, Error::Unauthorized(ref m) if m == "Authentication required."),
            "{err:?}"
        );
    }
}
