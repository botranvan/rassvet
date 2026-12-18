use std::{net::SocketAddr, path::Path};

use anyhow::{Context, bail};
use rassvet_os_client::Interface;
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    #[serde(default)]
    pub server: ServerConfig,
    /// Optional shared session store. Without it (or while it's unreachable) sessions live in memory.
    #[serde(default)]
    pub memcached: Option<MemcachedConfig>,
    /// Log level, format, file and rotation.
    #[serde(default)]
    pub log: crate::logging::LogConfig,
    #[serde(rename = "cloud")]
    pub clouds: Vec<CloudConfig>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct ServerConfig {
    pub listen: SocketAddr,
    /// Idle timeout of a browser session, in minutes: deleted (memory and memcached) after
    /// this long without a request.
    pub session_idle_minutes: i64,
    /// Absolute lifetime of a session in minutes, however active it is; 0 = only the idle
    /// timeout and the Keystone token's expiry apply.
    pub session_max_minutes: i64,
    /// How often expired sessions are swept from memory, in seconds (memcached expires its
    /// copies by itself through their TTL).
    pub session_cleanup_seconds: u64,
    /// Set the `Secure` flag on the session cookie (enable behind HTTPS).
    pub secure_cookies: bool,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            listen: "0.0.0.0:8080".parse().unwrap(),
            session_idle_minutes: 60,
            session_max_minutes: 720,
            session_cleanup_seconds: 60,
            secure_cookies: false,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MemcachedConfig {
    /// `host:port` of each memcached server; sessions are spread over them by key.
    pub servers: Vec<String>,
    /// Prefix of every key, so several dashboards can share one memcached.
    #[serde(default = "default_prefix")]
    pub key_prefix: String,
    /// Per-request timeout; a slower or dead server is skipped for 15 s.
    #[serde(default = "default_mc_timeout")]
    pub timeout_ms: u64,
    /// Encrypts sessions (ChaCha20-Poly1305) so Keystone tokens aren't readable in memcached.
    /// All Rassvet instances sharing the memcached need the same value.
    #[serde(default)]
    pub secret_key: Option<String>,
    /// Read `secret_key` from a file instead (first line).
    #[serde(default)]
    pub secret_key_file: Option<String>,
    /// Allow storing sessions (with their Keystone tokens) unencrypted when no secret key
    /// is set. Off by default: anyone who can read memcached could reuse the tokens.
    #[serde(default)]
    pub allow_unencrypted: bool,
}

fn default_prefix() -> String {
    "rassvet".into()
}

fn default_mc_timeout() -> u64 {
    500
}

impl MemcachedConfig {
    pub fn secret(&self) -> anyhow::Result<Option<String>> {
        if let Some(p) = &self.secret_key_file {
            let raw = std::fs::read_to_string(p)
                .with_context(|| format!("reading memcached secret_key_file {p}"))?;
            let key = raw.lines().next().unwrap_or("").trim().to_owned();
            if key.len() < 16 {
                bail!("memcached secret_key_file {p} must hold at least 16 characters");
            }
            return Ok(Some(key));
        }
        match &self.secret_key {
            Some(k) if k.len() < 16 => {
                bail!("[memcached] secret_key must be at least 16 characters")
            }
            Some(k) => Ok(Some(k.clone())),
            None => Ok(None),
        }
    }
}

/// The kind of cloud a `[[cloud]]` block is: each one is reached with its own client
/// (`crates/clients/<platform>`) and has its own sign-in form in the UI.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    /// OpenStack: Keystone at `auth_url`.
    #[default]
    Openstack,
    /// VMware vCenter Server: the vSphere Automation REST API at `auth_url`.
    Vcenter,
    /// A standalone VMware ESXi host: the vim25 SOAP API at `auth_url`.
    Esxi,
    /// VMware Cloud Foundation: the SDDC Manager API at `auth_url`.
    Vcf,
}

impl Platform {
    pub fn label(self) -> &'static str {
        match self {
            Platform::Openstack => "OpenStack",
            Platform::Vcenter => "VMware vCenter",
            Platform::Esxi => "VMware ESXi",
            Platform::Vcf => "VMware Cloud Foundation",
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloudConfig {
    pub id: String,
    pub name: String,
    /// openstack (default) | vcenter | esxi | vcf.
    #[serde(default)]
    pub platform: Platform,
    /// Where users sign in: Keystone (OpenStack), the vCenter / ESXi host, or the SDDC
    /// Manager (VCF). `url` is accepted as well.
    #[serde(alias = "url")]
    pub auth_url: String,
    /// Keystone URL written into downloaded `openrc` / `clouds.yaml` files. Defaults to the
    /// public identity endpoint from the catalog, then to `auth_url`.
    #[serde(default)]
    pub public_auth_url: Option<String>,
    #[serde(default = "default_domain")]
    pub default_domain: String,
    #[serde(default)]
    pub interface: Interface,
    /// Region to select after login; defaults to the first region in the catalog.
    #[serde(default)]
    pub default_region: Option<String>,
    #[serde(default)]
    pub insecure_tls: bool,
    #[serde(default)]
    pub ca_file: Option<String>,
    /// VCF: how Rassvet reaches the vCenter Servers of the workload domains, by the FQDN the
    /// SDDC Manager knows them by (default `https://<fqdn>`), e.g. when Rassvet goes through a
    /// proxy or NAT: `vcenter_urls = { "vc01.example.com" = "https://10.0.0.5" }`.
    #[serde(default)]
    pub vcenter_urls: std::collections::BTreeMap<String, String>,
    /// VCF: the DNS domains whose vCenter Servers Rassvet signs in to with the user's
    /// password (an FQDN the SDDC Manager lists outside them, and not in `vcenter_urls`, is
    /// not signed in to). Default: the SDDC Manager's own domain (`sddc.example.com` →
    /// `example.com`).
    #[serde(default)]
    pub vcenter_domains: Option<Vec<String>>,
    /// Settings of compiled-in extensions for this cloud: `[cloud.extensions.<id>]` tables,
    /// read by each extension (e.g. `[cloud.extensions.monitors]` for its Prometheus).
    #[serde(default)]
    pub extensions: std::collections::BTreeMap<String, toml::Value>,
    /// VCF: how Rassvet signs in to the NSX Managers of the workload domains: `user` (default:
    /// the user's own account, like the vCenter Servers) or `service` (`nsx_user` and the
    /// password in `nsx_password_file`, read at each sign-in and kept on the server).
    #[serde(default)]
    pub nsx_auth: AccountMode,
    #[serde(default)]
    pub nsx_user: Option<String>,
    #[serde(default)]
    pub nsx_password_file: Option<String>,
    /// VCF: how Rassvet reaches the NSX Managers, by the VIP FQDN the SDDC Manager knows (default
    /// `https://<fqdn>`), as `vcenter_urls`.
    #[serde(default)]
    pub nsx_urls: std::collections::BTreeMap<String, String>,
    /// vCenter / VCF: roles inside Rassvet (`[cloud.access]`), see `platform::roles`.
    /// Without it every signed-in user has the admin role.
    #[serde(default)]
    pub access: crate::platform::roles::Access,
    /// OpenStack: which Keystone token admin pages use. `auto` (default): when the user also
    /// holds the admin role on the system, Rassvet gets a system-scoped token at sign-in and
    /// admin calls fall back from one token to the other on 401 / 403 (Keystone first with
    /// the system token, the other services with the project token). `system`: the system
    /// token first everywhere. `project`: never ask for a system token.
    #[serde(default)]
    pub admin_scope: AdminScope,
}

fn default_domain() -> String {
    "Default".into()
}

/// A DNS name: labels of letters, digits and '-', at least one dot.
pub(crate) fn is_fqdn(s: &str) -> bool {
    s.len() <= 253
        && s.contains('.')
        && s.split('.').all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
/// Whose account Rassvet uses on a linked product (NSX, VCF Operations).
pub enum AccountMode {
    #[default]
    User,
    Service,
}

/// See [`CloudConfig::admin_scope`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AdminScope {
    #[default]
    Auto,
    Project,
    System,
}

impl CloudConfig {
    /// The domains of [`CloudConfig::vcenter_domains`], or the SDDC Manager's own domain.
    fn vcenter_domains(&self) -> Vec<String> {
        if let Some(d) = &self.vcenter_domains {
            return d
                .iter()
                .map(|x| x.trim_matches('.').to_ascii_lowercase())
                .collect();
        }
        let host = reqwest::Url::parse(&self.auth_url)
            .ok()
            .and_then(|u| match u.host() {
                Some(url::Host::Domain(d)) => Some(d.to_ascii_lowercase()),
                _ => None,
            });
        host.and_then(|h| h.split_once('.').map(|(_, d)| d.to_owned()))
            .filter(|d| d.contains('.'))
            .into_iter()
            .collect()
    }

    /// Whether Rassvet may sign in, with the user's password, to the vCenter the SDDC
    /// Manager lists as `fqdn`; `Err` says why not.
    pub fn may_sign_in_to(&self, fqdn: &str) -> Result<(), String> {
        if self.vcenter_urls.contains_key(fqdn) {
            return Ok(());
        }
        self.in_domains(fqdn)
    }

    /// The same rule for an NSX Manager: listed in `nsx_urls`, or in `vcenter_domains`.
    pub fn may_sign_in_to_nsx(&self, fqdn: &str) -> Result<(), String> {
        if self.nsx_urls.contains_key(fqdn) {
            return Ok(());
        }
        self.in_domains(fqdn)
    }

    fn in_domains(&self, fqdn: &str) -> Result<(), String> {
        let f = fqdn.to_ascii_lowercase();
        if !is_fqdn(&f) {
            return Err(format!("{fqdn:?} is not a host name"));
        }
        let domains = self.vcenter_domains();
        if domains.iter().any(|d| f.ends_with(&format!(".{d}"))) {
            Ok(())
        } else {
            Err(format!(
                "{fqdn} is outside the domains Rassvet signs in to ({}); add it to vcenter_urls or vcenter_domains in rassvet.toml",
                if domains.is_empty() {
                    "none".to_owned()
                } else {
                    domains.join(", ")
                }
            ))
        }
    }
}

impl Config {
    pub fn load(path: &Path) -> anyhow::Result<Self> {
        let raw = std::fs::read_to_string(path)
            .with_context(|| format!("reading config {}", path.display()))?;
        let cfg: Config =
            toml::from_str(&raw).with_context(|| format!("parsing config {}", path.display()))?;
        if cfg.clouds.is_empty() {
            bail!("config must define at least one [[cloud]]");
        }
        let mut ids: Vec<&str> = cfg.clouds.iter().map(|c| c.id.as_str()).collect();
        ids.sort();
        if ids.windows(2).any(|w| w[0] == w[1]) {
            bail!("duplicate [[cloud]] id");
        }
        // The UI names the cloud of each request in a header and in download links.
        if let Some(bad) = ids.iter().find(|id| {
            id.is_empty()
                || id.len() > 64
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        }) {
            bail!("[[cloud]] id {bad:?} must be 1-64 letters, digits, '-', '_' or '.'");
        }
        if let Some(m) = &cfg.memcached {
            if m.key_prefix.is_empty()
                || m.key_prefix.len() > 64
                || !m.key_prefix.bytes().all(|b| b.is_ascii_graphic())
            {
                bail!(
                    "[memcached] key_prefix must be 1-64 visible ASCII characters without spaces"
                );
            }
            if m.servers.iter().any(|s| {
                s.rsplit_once(':')
                    .is_none_or(|(_, port)| port.parse::<u16>().is_err())
            }) {
                bail!("[memcached] servers must be host:port, e.g. \"127.0.0.1:11211\"");
            }
            if m.secret()?.is_none() && !m.allow_unencrypted {
                bail!(
                    "[memcached] needs secret_key or secret_key_file (sessions hold Keystone tokens); \
                     set allow_unencrypted = true to store them in plain text anyway"
                );
            }
        }
        for c in &cfg.clouds {
            let a = &c.access;
            if c.platform == Platform::Openstack
                && (a.default_role != crate::platform::roles::Role::Admin
                    || !a.admins.is_empty()
                    || !a.operators.is_empty()
                    || !a.viewers.is_empty())
            {
                bail!(
                    "[[cloud]] {:?}: [cloud.access] is for vCenter and VCF clouds; OpenStack clouds use Keystone roles",
                    c.id
                );
            }
            if let Some(bad) = a.invalid_patterns().first() {
                bail!(
                    "[[cloud]] {:?}: [cloud.access] entry {bad:?} must be a user name, \"*@domain\" or \"*\"",
                    c.id
                );
            }
        }
        for c in cfg
            .clouds
            .iter()
            .filter(|c| c.platform != Platform::Openstack)
        {
            if !(c.auth_url.starts_with("https://") || c.auth_url.starts_with("http://")) {
                bail!("[[cloud]] {:?}: url must start with https://", c.id);
            }
            if let Some((k, _)) = c.vcenter_urls.iter().find(|(k, v)| {
                !is_fqdn(k) || !(v.starts_with("https://") || v.starts_with("http://"))
            }) {
                bail!(
                    "[[cloud]] {:?}: vcenter_urls {k:?} must map an FQDN to an https:// URL",
                    c.id
                );
            }
            if let Some((k, _)) = c.nsx_urls.iter().find(|(k, v)| {
                !is_fqdn(k) || !(v.starts_with("https://") || v.starts_with("http://"))
            }) {
                bail!(
                    "[[cloud]] {:?}: nsx_urls {k:?} must map an FQDN to an https:// URL",
                    c.id
                );
            }
            if c.platform != Platform::Vcf
                && (c.nsx_auth != AccountMode::User
                    || c.nsx_user.is_some()
                    || c.nsx_password_file.is_some()
                    || !c.nsx_urls.is_empty())
            {
                bail!("[[cloud]] {:?}: nsx_* settings are for VCF clouds", c.id);
            }
            // Allowed for labs and test doubles, but passwords then travel in clear text.
            for (k, u) in c.vcenter_urls.iter().chain(c.nsx_urls.iter()) {
                if u.starts_with("http://") {
                    tracing::warn!(
                        cloud = c.id,
                        host = k,
                        "{u} is plain http: passwords and sessions are sent unencrypted"
                    );
                }
            }
            if c.nsx_auth == AccountMode::Service {
                let (Some(u), Some(f)) = (&c.nsx_user, &c.nsx_password_file) else {
                    bail!(
                        "[[cloud]] {:?}: nsx_auth = \"service\" needs nsx_user and nsx_password_file",
                        c.id
                    );
                };
                if u.trim().is_empty() {
                    bail!("[[cloud]] {:?}: nsx_user is empty", c.id);
                }
                std::fs::metadata(f)
                    .with_context(|| format!("[[cloud]] {:?}: nsx_password_file {f}", c.id))?;
            }
            if let Some(bad) = c
                .vcenter_domains
                .iter()
                .flatten()
                .find(|d| !is_fqdn(d.trim_matches('.')))
            {
                bail!(
                    "[[cloud]] {:?}: vcenter_domains entry {bad:?} must be a DNS domain such as \"example.com\"",
                    c.id
                );
            }
        }
        cfg.log.validate()?;
        Ok(cfg)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_example() {
        let cfg: Config = toml::from_str(include_str!("../../../rassvet.example.toml")).unwrap();
        assert_eq!(cfg.clouds[0].id, "lab");
        assert_eq!(cfg.server.session_idle_minutes, 60);
        assert_eq!(cfg.server.session_max_minutes, 720);
        assert_eq!(cfg.server.session_cleanup_seconds, 60);
        assert!(cfg.memcached.is_none());
        assert_eq!(cfg.log.max_files, 14);
        assert!(cfg.log.file.is_none());
    }

    #[test]
    fn parses_extension_settings() {
        let cfg: Config = toml::from_str(
            r#"
[[cloud]]
id = "lab"
name = "Lab"
auth_url = "http://keystone/v3"

[cloud.extensions.monitors]
prometheus_url = "http://prom:9090"
"#,
        )
        .unwrap();
        let m = &cfg.clouds[0].extensions["monitors"];
        assert_eq!(m["prometheus_url"].as_str(), Some("http://prom:9090"));
    }

    #[test]
    fn parses_platforms() {
        let cfg: Config = toml::from_str(
            r#"
[[cloud]]
id = "os"
name = "OpenStack"
auth_url = "http://keystone/v3"

[[cloud]]
id = "vc"
name = "vCenter"
platform = "vcenter"
url = "https://vcenter.example.com"

[[cloud]]
id = "vcf"
name = "VCF"
platform = "vcf"
auth_url = "https://sddc-manager.example.com"
"#,
        )
        .unwrap();
        let kinds: Vec<Platform> = cfg.clouds.iter().map(|c| c.platform).collect();
        assert_eq!(
            kinds,
            [Platform::Openstack, Platform::Vcenter, Platform::Vcf]
        );
        assert_eq!(cfg.clouds[1].auth_url, "https://vcenter.example.com");
        assert!(
            toml::from_str::<Config>(
                "[[cloud]]\nid=\"x\"\nname=\"x\"\nplatform=\"hyperv\"\nurl=\"https://h\"\n"
            )
            .is_err()
        );
    }

    #[test]
    fn parses_memcached() {
        let cfg: Config = toml::from_str(
            r#"
            [memcached]
            servers = ["127.0.0.1:11211", "mc-2:11211"]
            secret_key = "0123456789abcdef-long-enough"
            [[cloud]]
            id = "a"
            name = "A"
            auth_url = "http://x/v3"
            "#,
        )
        .unwrap();
        let m = cfg.memcached.unwrap();
        assert_eq!(m.servers.len(), 2);
        assert_eq!(m.key_prefix, "rassvet");
        assert_eq!(m.timeout_ms, 500);
        assert!(m.secret().unwrap().is_some());
    }

    fn vmware(extra: &str) -> CloudConfig {
        let cfg: Config = toml::from_str(&format!(
            "[[cloud]]\nid = \"vcf\"\nname = \"VCF\"\nplatform = \"vcf\"\nurl = \"https://sddc.example.com\"\n{extra}"
        ))
        .unwrap();
        cfg.clouds.into_iter().next().unwrap()
    }

    #[test]
    fn parses_access() {
        use crate::platform::roles::Role;
        let c = vmware("[cloud.access]\ndefault_role = \"viewer\"\nadmins = [\"*@corp.test\"]");
        assert_eq!(c.access.role_for("a@corp.test"), Role::Admin);
        assert_eq!(c.access.role_for("a@other.test"), Role::Viewer);
        assert_eq!(vmware("").access.role_for("a@b"), Role::Admin);
        assert!(!vmware("").access.configured);
        // A [cloud.access] table without default_role: unlisted users are viewers.
        let c = vmware("[cloud.access]\nadmins = [\"root@corp.test\"]");
        assert!(c.access.configured);
        assert_eq!(c.access.role_for("a@corp.test"), Role::Viewer);
        assert!(
            toml::from_str::<Config>(
                "[[cloud]]\nid = \"v\"\nname = \"V\"\nplatform = \"vcf\"\nurl = \"https://s.test\"\n[cloud.access]\nadmin = [\"x\"]"
            )
            .is_err()
        );
    }

    #[test]
    fn linked_vcenter_sign_in_stays_in_known_domains() {
        let c = vmware("");
        assert!(c.may_sign_in_to("w01-vc01.example.com").is_ok());
        assert!(c.may_sign_in_to("W01-VC01.Example.com").is_ok());
        assert!(c.may_sign_in_to("vc.attacker.test").is_err());
        assert!(c.may_sign_in_to("example.com.attacker.test").is_err());
        assert!(c.may_sign_in_to("evil.test/x@w01.example.com").is_err());
        assert!(c.may_sign_in_to("10.0.0.5").is_err());
        let c = vmware(
            "vcenter_domains = [\"corp.test\"]\nvcenter_urls = { \"vc9.other.test\" = \"https://10.0.0.9\" }",
        );
        assert!(c.may_sign_in_to("vc1.corp.test").is_ok());
        // An NSX mapping doesn't open the vCenter rule, nor the other way round.
        let c = vmware(
            "vcenter_domains = [\"corp.test\"]\nnsx_urls = { \"nsx.other.test\" = \"https://10.0.0.6\" }\nvcenter_urls = { \"vc9.other.test\" = \"https://10.0.0.9\" }",
        );
        assert!(c.may_sign_in_to("nsx.other.test").is_err());
        assert!(c.may_sign_in_to_nsx("nsx.other.test").is_ok());
        assert!(c.may_sign_in_to_nsx("vc9.other.test").is_err());
        assert!(c.may_sign_in_to_nsx("nsx01.corp.test").is_ok());
        assert!(c.may_sign_in_to_nsx("nsx.attacker.test").is_err());
        assert!(c.may_sign_in_to_nsx("x@attacker.test").is_err());
        assert!(c.may_sign_in_to("vc1.example.com").is_err());
        assert!(c.may_sign_in_to("vc9.other.test").is_ok());
        // An SDDC Manager reached by IP address has no domain to default to.
        let mut c = vmware("");
        c.auth_url = "https://10.0.0.1".into();
        assert!(c.may_sign_in_to("vc1.example.com").is_err());
    }
}
