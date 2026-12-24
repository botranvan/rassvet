//! Web console of a VM: `VirtualMachine.AcquireTicket("webmks")`, a one-time ticket for a
//! WebSocket on the VM's ESXi host that speaks RFB (VNC).

use crate::{
    Error, Result, Session, Vsphere,
    vim::{bad, check},
    xml::Element,
};

/// Where a VM's console is. Holds a secret (`ticket`): keep it on the server.
#[derive(Clone, PartialEq)]
pub struct ConsoleTicket {
    /// The ESXi host as vCenter names it (an IPv6 address without brackets).
    pub host: String,
    pub port: u16,
    pub ticket: String,
    /// Thumbprints of the host's TLS certificate, as vCenter knows them: SHA-256 when it says,
    /// else SHA-1.
    pub thumbprints: Vec<Vec<u8>>,
}

impl ConsoleTicket {
    /// `host:port`, an IPv6 host in brackets.
    pub fn authority(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

// Written by hand so a debug print never shows the ticket.
impl std::fmt::Debug for ConsoleTicket {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConsoleTicket")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("ticket", &"(hidden)")
            .finish_non_exhaustive()
    }
}

/// `AA:BB:…` as bytes (20 for SHA-1, 32 for SHA-256).
fn thumbprint(s: &str) -> Option<Vec<u8>> {
    let hex: String = s.trim().chars().filter(|c| *c != ':').collect();
    if !matches!(hex.len(), 40 | 64) || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
        .collect()
}

fn ticket_ok(t: &str) -> bool {
    (1..=512).contains(&t.len())
        && t.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// A `VirtualMachineTicket`.
fn parse(v: &Element) -> Result<ConsoleTicket> {
    let field = |n: &str| v.child_text(n).filter(|t| !t.trim().is_empty());
    let mut ticket = field("ticket").unwrap_or_default();
    let mut host = field("host").unwrap_or_default();
    let mut port = field("port").and_then(|p| p.parse().ok()).unwrap_or(443);
    // Newer versions also answer the whole address, `wss://host:port/ticket/…`.
    if let Some(u) = field("url").and_then(|u| url::Url::parse(&u).ok())
        && u.scheme() == "wss"
        && let Some(h) = u.host_str()
        && let Some(t) = u.path().strip_prefix("/ticket/")
    {
        host = h.to_owned();
        port = u.port().unwrap_or(443);
        ticket = t.to_owned();
    }
    let host = host.trim_matches(['[', ']']).to_owned();
    let host_ok = !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'));
    if !host_ok || !ticket_ok(&ticket) {
        return Err(Error::InvalidResponse(
            "AcquireTicket answered no usable console address".into(),
        ));
    }
    let mut thumbprints: Vec<Vec<u8>> = v
        .elements()
        .filter(|e| e.name == "certThumbprintList")
        .filter_map(|e| e.child_text("thumbprint"))
        .chain(field("sslThumbprint"))
        .filter_map(|t| thumbprint(&t))
        .collect();
    if thumbprints.iter().any(|t| t.len() == 32) {
        thumbprints.retain(|t| t.len() == 32);
    }
    Ok(ConsoleTicket {
        host,
        port,
        ticket,
        thumbprints,
    })
}

impl Vsphere {
    /// A one-time ticket for the VM's web console (the VM must be powered on; needs the
    /// `VirtualMachine.Interact.ConsoleInteract` privilege).
    pub async fn console_ticket(&self, s: &Session, vm: &str) -> Result<ConsoleTicket> {
        check("VM", vm)?;
        let root = self
            .vim_call(
                s,
                &format!(
                    r#"<urn:AcquireTicket><urn:_this type="VirtualMachine">{vm}</urn:_this><urn:ticketType>webmks</urn:ticketType></urn:AcquireTicket>"#
                ),
            )
            .await?;
        parse(
            root.find("returnval")
                .ok_or_else(|| bad("vCenter answered no console ticket"))?,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(inner: &str) -> Result<ConsoleTicket> {
        parse(&crate::xml::parse(&format!("<returnval>{inner}</returnval>")).unwrap())
    }

    #[test]
    fn reads_tickets() {
        let sha1 = ["AB"; 20].join(":");
        let sha256 = ["cd"; 32].join(":");
        let t = read(&format!("<ticket>52aa</ticket><cfgFile>/x.vmx</cfgFile><host>esx1.lab</host><port>443</port><sslThumbprint>{sha1}</sslThumbprint>")).unwrap();
        assert_eq!(
            (t.authority().as_str(), t.ticket.as_str()),
            ("esx1.lab:443", "52aa")
        );
        assert_eq!(t.thumbprints, vec![vec![0xab; 20]]);
        assert!(!format!("{t:?}").contains("52aa"));
        // The address wins, and a SHA-256 thumbprint replaces the SHA-1 one.
        let t = read(&format!("<ticket>a</ticket><host></host><sslThumbprint>{sha1}</sslThumbprint><url>wss://[fd00::5]:8443/ticket/beef</url><certThumbprintList><thumbprint>{sha256}</thumbprint><hashAlgorithm>sha256</hashAlgorithm></certThumbprintList>")).unwrap();
        assert_eq!(
            (t.authority().as_str(), t.ticket.as_str()),
            ("[fd00::5]:8443", "beef")
        );
        assert_eq!(t.thumbprints, vec![vec![0xcd; 32]]);
    }

    #[test]
    fn refuses_unusable_tickets() {
        assert!(read("<ticket>52aa</ticket>").is_err());
        assert!(read("<ticket>a/../b</ticket><host>esx1</host>").is_err());
        assert!(read("<ticket>a</ticket><host>esx1/x</host>").is_err());
        assert!(thumbprint("AB:CD").is_none());
    }
}
