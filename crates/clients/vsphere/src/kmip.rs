//! Standard key providers (KMIP servers) and trust between vCenter and them, plus restoring a
//! native key provider backup.
//!
//! - KMIP servers of a standard provider: `RegisterKmipServer` (adding the first server
//!   creates the provider), `UpdateKmipServer`, `RemoveKmipServer`; the provider itself:
//!   `UnregisterKmsCluster`.
//! - Status: `RetrieveKmipServersStatus_Task` with the provider as `ListKmipServers` gave it:
//!   each server's connection and both directions of trust, and the certificates.
//! - vCenter trusts the KMIP server: `RetrieveKmipServerCert` (what the server presents) and
//!   `UploadKmipServerCert`. Rassvet uploads the presented certificate only when its
//!   fingerprint is the one the user confirmed, or a certificate (a CA) the user gives.
//! - The KMIP server trusts vCenter: `RetrieveClientCert`, a self-signed certificate
//!   (`GenerateSelfSignedClientCert` then `UpdateSelfSignedClientCert`), a CSR
//!   (`GenerateClientCsr`, then `UpdateKmsSignedCsrClientCert` with the signed certificate) or
//!   a certificate and private key (`UploadClientCert`).
//! - Restore a native provider: REST `crypto-manager/kms/providers?action=import`, with
//!   `dry_run` to look inside the file first.

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

use crate::crypto::provider_id_ok;
use crate::error::{Error, Result};
use crate::soap::escape;
use crate::vim::bad;
use crate::xml::Element;
use crate::{Session, Vsphere};

/// A KMIP server of a standard key provider, as the user enters it.
#[derive(Debug, Clone, Deserialize)]
pub struct KmipServerInput {
    pub name: String,
    pub address: String,
    pub port: u16,
    #[serde(default)]
    pub proxy_address: Option<String>,
    #[serde(default)]
    pub proxy_port: Option<u16>,
    #[serde(default)]
    pub username: Option<String>,
    /// Only sent to vCenter, never answered or logged.
    #[serde(default)]
    pub password: Option<String>,
}

/// A certificate as vCenter describes it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CertInfo {
    pub subject: String,
    pub issuer: String,
    pub serial: String,
    pub not_before: String,
    pub not_after: String,
    pub fingerprint: String,
}

/// A KMIP server's state.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct KmipServerStatus {
    pub name: String,
    pub address: String,
    pub port: String,
    /// `green`, `yellow`, `red` or `gray`.
    pub status: String,
    pub connection: String,
    pub cert: Option<CertInfo>,
    /// vCenter trusts the server's certificate.
    pub vcenter_trusts_server: Option<bool>,
    /// The server trusts vCenter's client certificate.
    pub server_trusts_vcenter: Option<bool>,
}

/// A standard key provider's state.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct KmipStatus {
    pub provider: String,
    pub overall: String,
    pub client_cert: Option<CertInfo>,
    pub servers: Vec<KmipServerStatus>,
}

/// The certificate a KMIP server presents.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ServerCert {
    pub certificate: String,
    pub info: Option<CertInfo>,
    pub trusted: Option<bool>,
}

/// What a native provider backup holds (`dry_run`), or the provider it made.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportResult {
    pub provider: String,
    pub kind: String,
    pub export_time: String,
    pub tpm_required: Option<bool>,
}

/// Largest certificate or CSR Rassvet passes on.
const MAX_PEM: usize = 64 * 1024;
/// Largest native provider backup Rassvet restores (they are a few KB).
pub const MAX_IMPORT: usize = 1024 * 1024;

/// A KMIP server name: like a provider id.
pub fn server_name_ok(name: &str) -> bool {
    provider_id_ok(name)
}

/// A host name or IP address: letters, digits and `.-:` (IPv6), at most 253 characters.
pub fn address_ok(a: &str) -> bool {
    !a.is_empty()
        && a.len() <= 253
        && a.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
        && !a.starts_with(['-', '.'])
}

/// PEM text: `-----BEGIN ...` blocks of printable ASCII, at most `max` bytes.
pub fn pem_ok(p: &str, max: usize) -> bool {
    let t = p.trim();
    t.starts_with("-----BEGIN ")
        && t.contains("-----END ")
        && p.len() <= max
        && p.chars()
            .all(|c| c == '\n' || c == '\r' || (' '..='~').contains(&c))
}

/// Fingerprints compared without case, colons or spaces.
fn same_fingerprint(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        s.chars()
            .filter(char::is_ascii_hexdigit)
            .map(|c| c.to_ascii_lowercase())
            .collect::<String>()
    };
    let (a, b) = (norm(a), norm(b));
    !a.is_empty() && a == b
}

fn provider_xml(tag: &str, provider: &str) -> String {
    format!(
        "<urn:{tag}><urn:id>{}</urn:id></urn:{tag}>",
        escape(provider)
    )
}

fn opt(tag: &str, v: Option<&str>) -> String {
    v.filter(|v| !v.is_empty())
        .map(|v| format!("<urn:{tag}>{}</urn:{tag}>", escape(v)))
        .unwrap_or_default()
}

/// The `KmipServerSpec` for `provider` (fields in schema order).
fn server_spec(provider: &str, s: &KmipServerInput) -> Result<String> {
    if !provider_id_ok(provider) {
        return Err(bad("invalid key provider"));
    }
    if !server_name_ok(&s.name) {
        return Err(bad(
            "the server name must have 1 to 80 letters, digits, spaces or -_.",
        ));
    }
    if !address_ok(&s.address) {
        return Err(bad("invalid server address"));
    }
    if s.port == 0 {
        return Err(bad("invalid port"));
    }
    let proxy = s
        .proxy_address
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty());
    if let Some(p) = proxy {
        if !address_ok(p) {
            return Err(bad("invalid proxy address"));
        }
        if s.proxy_port.unwrap_or(0) == 0 {
            return Err(bad("a proxy needs a port"));
        }
    }
    let user = s
        .username
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty());
    if user.is_some_and(|u| u.len() > 256 || u.chars().any(char::is_control)) {
        return Err(bad("invalid user name"));
    }
    let pass = s.password.as_deref().filter(|p| !p.is_empty());
    if pass.is_some_and(|p| p.len() > 256 || p.chars().any(char::is_control)) {
        return Err(bad("invalid password"));
    }
    Ok(format!(
        "<urn:server>{}<urn:info><urn:name>{}</urn:name><urn:address>{}</urn:address><urn:port>{}</urn:port>{}{}{}</urn:info>{}</urn:server>",
        provider_xml("clusterId", provider),
        escape(&s.name),
        escape(&s.address),
        s.port,
        opt("proxyAddress", proxy),
        proxy
            .map(|_| format!(
                "<urn:proxyPort>{}</urn:proxyPort>",
                s.proxy_port.unwrap_or(0)
            ))
            .unwrap_or_default(),
        opt("userName", user),
        opt("password", pass),
    ))
}

fn cert_of(e: &Element) -> CertInfo {
    let t = |n: &str| e.child_text(n).unwrap_or_default();
    CertInfo {
        subject: t("subject"),
        issuer: t("issuer"),
        serial: t("serialNumber"),
        not_before: t("notBefore"),
        not_after: t("notAfter"),
        fingerprint: t("fingerprint"),
    }
}

fn flag(e: &Element, n: &str) -> Option<bool> {
    e.child_text(n).map(|v| v.trim() == "true")
}

/// The provider `id` in a `ListKmipServers` answer.
fn listed<'a>(root: &'a Element, id: &str) -> Option<&'a Element> {
    root.find("ListKmipServersResponse")?
        .all("returnval")
        .find(|c| {
            c.child("clusterId")
                .and_then(|k| k.child_text("id"))
                .as_deref()
                == Some(id)
        })
}

/// A listed element written back under `name` (`clusters`, `server`), its fields unchanged.
fn echo(e: &Element, name: &str) -> String {
    let mut c = e.clone();
    c.name = name.into();
    c.attrs.clear();
    let mut out = String::new();
    c.write(&mut out);
    format!(r#"<{name} xmlns="urn:vim25"{}"#, &out[1 + name.len()..])
}

fn status_of(result: &Element, provider: &str, listed: &Element) -> Option<KmipStatus> {
    let c = result.elements().find(|c| {
        c.child("clusterId")
            .and_then(|k| k.child_text("id"))
            .as_deref()
            == Some(provider)
    })?;
    let info_of = |name: &str| {
        listed
            .all("servers")
            .filter_map(|s| s.child("info"))
            .find(|i| i.child_text("name").as_deref() == Some(name))
            .map(|i| {
                (
                    i.child_text("address").unwrap_or_default(),
                    i.child_text("port").unwrap_or_default(),
                )
            })
            .unwrap_or_default()
    };
    Some(KmipStatus {
        provider: provider.into(),
        overall: c
            .child_text("overallStatus")
            .unwrap_or_else(|| "gray".into()),
        client_cert: c.child("clientCertInfo").map(cert_of),
        servers: c
            .all("servers")
            .map(|s| {
                let name = s.child_text("name").unwrap_or_default();
                let (address, port) = info_of(&name);
                KmipServerStatus {
                    status: s.child_text("status").unwrap_or_else(|| "gray".into()),
                    connection: s.child_text("connectionStatus").unwrap_or_default(),
                    cert: s.child("certInfo").map(cert_of),
                    vcenter_trusts_server: flag(s, "clientTrustServer"),
                    server_trusts_vcenter: flag(s, "serverTrustClient"),
                    name,
                    address,
                    port,
                }
            })
            .collect(),
    })
}

/// How the KMIP server comes to trust vCenter.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "method", rename_all = "snake_case")]
pub enum ClientTrust {
    /// vCenter's current client certificate, to give to the KMIP server.
    Current,
    /// A new self-signed client certificate, made active.
    SelfSigned,
    /// A CSR for the KMIP server (or its CA) to sign.
    Csr,
    /// The certificate signed from the CSR.
    SignedCsr { certificate: String },
    /// A certificate and private key from the KMIP server's vendor.
    Upload {
        certificate: String,
        private_key: String,
    },
}

impl Vsphere {
    fn kmip_call(&self, s: &Session, method: &str, args: &str) -> Result<String> {
        let cm = self.crypto_manager(s)?;
        Ok(format!(
            r#"<urn:{method}><urn:_this type="CryptoManagerKmip">{}</urn:_this>{args}</urn:{method}>"#,
            escape(&cm)
        ))
    }

    async fn list_raw(&self, s: &Session) -> Result<Element> {
        let body = self.kmip_call(s, "ListKmipServers", "")?;
        self.vim_call(s, &body).await
    }

    /// Adds a KMIP server to `provider` (a new standard provider if it has none yet).
    pub async fn add_kmip_server(
        &self,
        s: &Session,
        provider: &str,
        server: &KmipServerInput,
    ) -> Result<()> {
        let spec = server_spec(provider, server)?;
        let body = self.kmip_call(s, "RegisterKmipServer", &spec)?;
        self.vim_call(s, &body).await.map(|_| ())
    }

    /// Changes a KMIP server's address, port, proxy or credentials.
    pub async fn update_kmip_server(
        &self,
        s: &Session,
        provider: &str,
        server: &KmipServerInput,
    ) -> Result<()> {
        let spec = server_spec(provider, server)?;
        let body = self.kmip_call(s, "UpdateKmipServer", &spec)?;
        self.vim_call(s, &body).await.map(|_| ())
    }

    /// Removes a KMIP server from `provider`.
    pub async fn remove_kmip_server(&self, s: &Session, provider: &str, name: &str) -> Result<()> {
        if !provider_id_ok(provider) || !server_name_ok(name) {
            return Err(bad("invalid key provider or server"));
        }
        let args = format!(
            "{}<urn:serverName>{}</urn:serverName>",
            provider_xml("clusterId", provider),
            escape(name)
        );
        let body = self.kmip_call(s, "RemoveKmipServer", &args)?;
        self.vim_call(s, &body).await.map(|_| ())
    }

    /// Removes a standard key provider and its servers.
    pub async fn remove_standard_provider(&self, s: &Session, provider: &str) -> Result<()> {
        if !provider_id_ok(provider) {
            return Err(bad("invalid key provider"));
        }
        let root = self.list_raw(s).await?;
        let c = listed(&root, provider).ok_or_else(|| not_found("no such key provider"))?;
        if c.child_text("managementType")
            .is_some_and(|t| t != "vCenter")
        {
            return Err(bad("only standard key providers are removed this way"));
        }
        let body = self.kmip_call(
            s,
            "UnregisterKmsCluster",
            &provider_xml("clusterId", provider),
        )?;
        self.vim_call(s, &body).await.map(|_| ())
    }

    /// The servers of a standard provider: connection, trust and certificates.
    pub async fn kmip_status(&self, s: &Session, provider: &str) -> Result<KmipStatus> {
        if !provider_id_ok(provider) {
            return Err(bad("invalid key provider"));
        }
        let root = self.list_raw(s).await?;
        let c = listed(&root, provider).ok_or_else(|| not_found("no such key provider"))?;
        let body = self.kmip_call(s, "RetrieveKmipServersStatus_Task", &echo(c, "clusters"))?;
        let r = self.vim_call(s, &body).await?;
        let task = r
            .find("returnval")
            .map(Element::text)
            .filter(|t| crate::vim::moref_ok(t))
            .ok_or_else(|| Error::InvalidResponse("the status check answered no task".into()))?;
        let result = self
            .task_result(s, &task)
            .await?
            .ok_or_else(|| Error::InvalidResponse("the status check answered nothing".into()))?;
        status_of(&result, provider, c)
            .ok_or_else(|| Error::InvalidResponse("the status check left the provider out".into()))
    }

    /// The certificate the KMIP server `name` presents.
    pub async fn kmip_server_cert(
        &self,
        s: &Session,
        provider: &str,
        name: &str,
    ) -> Result<ServerCert> {
        if !provider_id_ok(provider) || !server_name_ok(name) {
            return Err(bad("invalid key provider or server"));
        }
        let root = self.list_raw(s).await?;
        let c = listed(&root, provider).ok_or_else(|| not_found("no such key provider"))?;
        let info = c
            .all("servers")
            .filter_map(|sv| sv.child("info"))
            .find(|i| i.child_text("name").as_deref() == Some(name))
            .ok_or_else(|| not_found("no such KMIP server"))?;
        let args = format!(
            "{}{}",
            provider_xml("keyProvider", provider),
            echo(info, "server")
        );
        let body = self.kmip_call(s, "RetrieveKmipServerCert", &args)?;
        let r = self.vim_call(s, &body).await?;
        let v = r
            .find("returnval")
            .ok_or_else(|| Error::InvalidResponse("the server presented no certificate".into()))?;
        let certificate = v.child_text("certificate").unwrap_or_default();
        if certificate.is_empty() {
            return Err(Error::InvalidResponse(
                "the server presented no certificate".into(),
            ));
        }
        Ok(ServerCert {
            certificate,
            info: v.child("certInfo").map(cert_of),
            trusted: flag(v, "clientTrustServer"),
        })
    }

    async fn upload_server_cert(&self, s: &Session, provider: &str, pem: &str) -> Result<()> {
        let args = format!(
            "{}<urn:certificate>{}</urn:certificate>",
            provider_xml("cluster", provider),
            escape(pem)
        );
        let body = self.kmip_call(s, "UploadKmipServerCert", &args)?;
        self.vim_call(s, &body).await.map(|_| ())
    }

    /// Makes vCenter trust the certificate the server `name` presents, if its fingerprint is
    /// `fingerprint` (the one the user saw and confirmed).
    pub async fn trust_kmip_server(
        &self,
        s: &Session,
        provider: &str,
        name: &str,
        fingerprint: &str,
    ) -> Result<()> {
        let cert = self.kmip_server_cert(s, provider, name).await?;
        let seen = cert
            .info
            .as_ref()
            .map(|i| i.fingerprint.as_str())
            .unwrap_or_default();
        if !same_fingerprint(seen, fingerprint) {
            return Err(Error::Api {
                status: StatusCode::CONFLICT,
                message: "the server now presents a different certificate: check it again".into(),
            });
        }
        self.upload_server_cert(s, provider, &cert.certificate)
            .await
    }

    /// Makes vCenter trust a certificate the user gives (the KMIP server's CA, say).
    pub async fn trust_kmip_certificate(
        &self,
        s: &Session,
        provider: &str,
        pem: &str,
    ) -> Result<()> {
        if !provider_id_ok(provider) {
            return Err(bad("invalid key provider"));
        }
        if !pem_ok(pem, MAX_PEM) {
            return Err(bad("the certificate must be PEM text"));
        }
        self.upload_server_cert(s, provider, pem.trim()).await
    }

    /// The KMIP server trusting vCenter: answers the certificate or CSR (PEM) to give to the
    /// KMIP server, or nothing when there is nothing to hand over.
    pub async fn kmip_client_trust(
        &self,
        s: &Session,
        provider: &str,
        how: &ClientTrust,
    ) -> Result<Option<String>> {
        if !provider_id_ok(provider) {
            return Err(bad("invalid key provider"));
        }
        let cluster = provider_xml("cluster", provider);
        let call = |method: &str, args: String| self.kmip_call(s, method, &args);
        let text = |r: Element| r.find("returnval").map(Element::text).unwrap_or_default();
        match how {
            ClientTrust::Current => {
                let r = self
                    .vim_call(s, &call("RetrieveClientCert", cluster)?)
                    .await?;
                Ok(Some(text(r)).filter(|t| !t.is_empty()))
            }
            ClientTrust::SelfSigned => {
                let r = self
                    .vim_call(s, &call("GenerateSelfSignedClientCert", cluster.clone())?)
                    .await?;
                let pem = text(r);
                if pem.is_empty() {
                    return Err(Error::InvalidResponse("vCenter made no certificate".into()));
                }
                let args = format!(
                    "{cluster}<urn:certificate>{}</urn:certificate>",
                    escape(&pem)
                );
                self.vim_call(s, &call("UpdateSelfSignedClientCert", args)?)
                    .await?;
                Ok(Some(pem))
            }
            ClientTrust::Csr => {
                let r = self
                    .vim_call(s, &call("GenerateClientCsr", cluster)?)
                    .await?;
                let pem = text(r);
                if pem.is_empty() {
                    return Err(Error::InvalidResponse("vCenter made no CSR".into()));
                }
                Ok(Some(pem))
            }
            ClientTrust::SignedCsr { certificate } => {
                if !pem_ok(certificate, MAX_PEM) {
                    return Err(bad("the certificate must be PEM text"));
                }
                let args = format!(
                    "{cluster}<urn:certificate>{}</urn:certificate>",
                    escape(certificate.trim())
                );
                self.vim_call(s, &call("UpdateKmsSignedCsrClientCert", args)?)
                    .await?;
                Ok(None)
            }
            ClientTrust::Upload {
                certificate,
                private_key,
            } => {
                if !pem_ok(certificate, MAX_PEM) || !pem_ok(private_key, MAX_PEM) {
                    return Err(bad("the certificate and the private key must be PEM text"));
                }
                let args = format!(
                    "{cluster}<urn:certificate>{}</urn:certificate><urn:privateKey>{}</urn:privateKey>",
                    escape(certificate.trim()),
                    escape(private_key.trim())
                );
                self.vim_call(s, &call("UploadClientCert", args)?).await?;
                Ok(None)
            }
        }
    }

    /// Restores a native key provider from its backup (`dry_run`: only reads the file).
    pub async fn import_key_provider(
        &self,
        s: &Session,
        file: &[u8],
        password: &str,
        dry_run: bool,
    ) -> Result<ImportResult> {
        if file.is_empty() || file.len() > MAX_IMPORT {
            return Err(bad("the backup file must be 1 byte to 1 MiB"));
        }
        if password.len() > 256 || password.chars().any(char::is_control) {
            return Err(bad("invalid password"));
        }
        use base64::Engine as _;
        let mut spec = serde_json::json!({
            "config": base64::engine::general_purpose::STANDARD.encode(file),
            "dry_run": dry_run,
        });
        if !password.is_empty() {
            spec["password"] = password.into();
        }
        let (_, v) = self
            .send(
                s,
                reqwest::Method::POST,
                "/api/vcenter/crypto-manager/kms/providers?action=import",
                Some(spec),
            )
            .await?;
        let t = |k: &str| {
            v.get(k)
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_owned()
        };
        let provider = t("provider");
        if provider.is_empty() {
            return Err(Error::InvalidResponse(
                "the restore answered no provider".into(),
            ));
        }
        Ok(ImportResult {
            provider,
            kind: t("type"),
            export_time: t("export_time"),
            tpm_required: v
                .get("constraints")
                .and_then(|c| c.get("tpm_required"))
                .and_then(serde_json::Value::as_bool),
        })
    }
}

fn not_found(m: &str) -> Error {
    Error::Api {
        status: StatusCode::NOT_FOUND,
        message: m.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> KmipServerInput {
        KmipServerInput {
            name: "kms-a".into(),
            address: "kms.example.com".into(),
            port: 5696,
            proxy_address: None,
            proxy_port: None,
            username: Some("svc".into()),
            password: Some("p<w>".into()),
        }
    }

    #[test]
    fn server_specs() {
        let x = server_spec("std", &input()).unwrap();
        assert!(x.starts_with("<urn:server><urn:clusterId><urn:id>std</urn:id></urn:clusterId><urn:info><urn:name>kms-a</urn:name>"));
        assert!(x.contains("<urn:port>5696</urn:port><urn:userName>svc</urn:userName></urn:info><urn:password>p&lt;w&gt;</urn:password>"));
        let mut i = input();
        i.address = "kms;rm".into();
        assert!(server_spec("std", &i).is_err());
        let mut i = input();
        i.proxy_address = Some("proxy".into());
        assert!(server_spec("std", &i).is_err());
        i.proxy_port = Some(3128);
        assert!(server_spec("std", &i).unwrap().contains(
            "<urn:proxyAddress>proxy</urn:proxyAddress><urn:proxyPort>3128</urn:proxyPort>"
        ));
        let mut i = input();
        i.port = 0;
        assert!(server_spec("std", &i).is_err());
        assert!(server_spec("bad/id", &input()).is_err());
        assert!(
            address_ok("fd00::1") && address_ok("10.0.0.5") && !address_ok("-x") && !address_ok("")
        );
    }

    #[test]
    fn pem_and_fingerprints() {
        assert!(pem_ok(
            "-----BEGIN CERTIFICATE-----\nAAA=\n-----END CERTIFICATE-----\n",
            MAX_PEM
        ));
        assert!(!pem_ok("hello", MAX_PEM));
        assert!(!pem_ok(
            "-----BEGIN X-----\n\u{7}\n-----END X-----",
            MAX_PEM
        ));
        assert!(same_fingerprint("AB:CD:01", "abcd01"));
        assert!(!same_fingerprint("", ""));
        assert!(!same_fingerprint("AB:CD", "AB:CE"));
    }

    #[test]
    fn echoes_and_reads_status() {
        let list = crate::xml::parse(r#"<Body><ListKmipServersResponse><returnval><clusterId><id>std</id></clusterId><servers><info><name>kms-a</name><address>10.0.0.5</address><port>5696</port></info></servers><useAsDefault>false</useAsDefault></returnval></ListKmipServersResponse></Body>"#).unwrap();
        let c = listed(&list, "std").unwrap();
        assert!(listed(&list, "other").is_none());
        let e = echo(c, "clusters");
        assert!(e.starts_with(r#"<clusters xmlns="urn:vim25"><clusterId><id>std</id>"#));
        assert!(e.ends_with("</clusters>"));
        let res = crate::xml::parse(r#"<result><CryptoManagerKmipClusterStatus><clusterId><id>std</id></clusterId><overallStatus>yellow</overallStatus><servers><name>kms-a</name><status>yellow</status><connectionStatus>connected</connectionStatus><certInfo><subject>CN=kms</subject><issuer>CN=ca</issuer><serialNumber>1</serialNumber><notBefore>a</notBefore><notAfter>b</notAfter><fingerprint>AA:BB</fingerprint><checkTime>c</checkTime></certInfo><clientTrustServer>false</clientTrustServer><serverTrustClient>true</serverTrustClient></servers></CryptoManagerKmipClusterStatus></result>"#).unwrap();
        let st = status_of(&res, "std", c).unwrap();
        assert_eq!(st.overall, "yellow");
        let s0 = &st.servers[0];
        assert_eq!(
            (s0.address.as_str(), s0.port.as_str()),
            ("10.0.0.5", "5696")
        );
        assert_eq!(s0.vcenter_trusts_server, Some(false));
        assert_eq!(s0.server_trusts_vcenter, Some(true));
        assert_eq!(s0.cert.as_ref().unwrap().fingerprint, "AA:BB");
    }

    #[test]
    fn client_trust_methods() {
        let t: ClientTrust = serde_json::from_str(r#"{"method":"self_signed"}"#).unwrap();
        assert!(matches!(t, ClientTrust::SelfSigned));
        let t: ClientTrust =
            serde_json::from_str(r#"{"method":"upload","certificate":"c","private_key":"k"}"#)
                .unwrap();
        assert!(matches!(t, ClientTrust::Upload { .. }));
        assert!(serde_json::from_str::<ClientTrust>(r#"{"method":"other"}"#).is_err());
    }
}
