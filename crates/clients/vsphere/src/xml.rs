//! A small XML element tree for vim25 SOAP answers: enough to walk nested data (snapshot
//! trees, device lists) and to write an element back (a device sent to `ReconfigVM_Task`
//! as it was read, with one field changed). No DTDs, no CDATA sections, no processing of
//! namespaces beyond keeping prefixes as written.

use std::fmt::Write;

#[derive(Debug, Clone, PartialEq)]
pub struct Element {
    /// Name as written, prefix included (`soapenv:Body`, `name`).
    pub name: String,
    /// Attributes as written, values unescaped.
    pub attrs: Vec<(String, String)>,
    pub children: Vec<Node>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Element(Element),
    Text(String),
}

/// Most levels of nesting accepted (snapshot trees are deep, but not this deep).
const MAX_DEPTH: usize = 256;

impl Element {
    /// The name without its namespace prefix.
    pub fn local(&self) -> &str {
        self.name.rsplit(':').next().unwrap_or(&self.name)
    }

    /// The attribute `name`; failing that, one of that local name with a prefix
    /// (`type` finds `xsi:type` when there is no plain `type`, as on managed object
    /// references, which carry both).
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .or_else(|| {
                self.attrs
                    .iter()
                    .find(|(k, _)| k.rsplit(':').next() == Some(name))
            })
            .map(|(_, v)| v.as_str())
    }

    pub fn elements(&self) -> impl Iterator<Item = &Element> {
        self.children.iter().filter_map(|n| match n {
            Node::Element(e) => Some(e),
            Node::Text(_) => None,
        })
    }

    /// Direct children named `local`.
    pub fn all<'a>(&'a self, local: &'a str) -> impl Iterator<Item = &'a Element> + 'a {
        self.elements().filter(move |e| e.local() == local)
    }

    /// The first direct child named `local`.
    pub fn child(&self, local: &str) -> Option<&Element> {
        self.elements().find(|e| e.local() == local)
    }

    /// The first element named `local` anywhere below (depth first).
    pub fn find(&self, local: &str) -> Option<&Element> {
        for e in self.elements() {
            if e.local() == local {
                return Some(e);
            }
            if let Some(f) = e.find(local) {
                return Some(f);
            }
        }
        None
    }

    pub fn text(&self) -> String {
        let mut s = String::new();
        for n in &self.children {
            match n {
                Node::Text(t) => s.push_str(t),
                Node::Element(e) => s.push_str(&e.text()),
            }
        }
        s
    }

    /// Text of the direct child `local`.
    pub fn child_text(&self, local: &str) -> Option<String> {
        self.child(local).map(Element::text)
    }

    /// Sets the text of the direct child `local` (which must exist).
    pub fn set_child_text(&mut self, local: &str, value: &str) -> bool {
        for n in &mut self.children {
            if let Node::Element(e) = n
                && e.local() == local
            {
                e.children = vec![Node::Text(value.to_owned())];
                return true;
            }
        }
        false
    }

    /// The element written back as XML.
    pub fn write(&self, out: &mut String) {
        let _ = write!(out, "<{}", self.name);
        for (k, v) in &self.attrs {
            let _ = write!(out, " {k}=\"{}\"", crate::soap::escape(v));
        }
        if self.children.is_empty() {
            out.push_str("/>");
            return;
        }
        out.push('>');
        for n in &self.children {
            match n {
                Node::Text(t) => out.push_str(&crate::soap::escape(t)),
                Node::Element(e) => e.write(out),
            }
        }
        let _ = write!(out, "</{}>", self.name);
    }
}

/// Parses a document; the root element.
pub fn parse(xml: &str) -> Option<Element> {
    let mut p = Parser { s: xml, i: 0 };
    p.skip_prolog();
    let root = p.element(0)?;
    Some(root)
}

struct Parser<'a> {
    s: &'a str,
    i: usize,
}

impl Parser<'_> {
    fn rest(&self) -> &str {
        &self.s[self.i..]
    }

    fn skip_ws(&mut self) {
        let t = self.rest().trim_start();
        self.i = self.s.len() - t.len();
    }

    fn skip_prolog(&mut self) {
        loop {
            self.skip_ws();
            if self.rest().starts_with("<?") {
                match self.rest().find("?>") {
                    Some(e) => self.i += e + 2,
                    None => return,
                }
            } else if self.rest().starts_with("<!--") {
                match self.rest().find("-->") {
                    Some(e) => self.i += e + 3,
                    None => return,
                }
            } else {
                return;
            }
        }
    }

    fn name(&mut self) -> Option<String> {
        let r = self.rest();
        let end = r
            .find(|c: char| c.is_whitespace() || c == '>' || c == '/' || c == '=')
            .unwrap_or(r.len());
        if end == 0 {
            return None;
        }
        // Element and attribute names are written back as they are (`write`): only XML
        // name characters may be in them.
        let ok = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | ':');
        if !r[..end].chars().all(ok)
            || r[..end].starts_with(|c: char| c.is_ascii_digit() || c == '-' || c == '.')
        {
            return None;
        }
        let n = r[..end].to_owned();
        self.i += end;
        Some(n)
    }

    fn element(&mut self, depth: usize) -> Option<Element> {
        if depth > MAX_DEPTH || !self.rest().starts_with('<') {
            return None;
        }
        self.i += 1;
        let name = self.name()?;
        let mut attrs = Vec::new();
        loop {
            self.skip_ws();
            let r = self.rest();
            if let Some(after) = r.strip_prefix("/>") {
                self.i = self.s.len() - after.len();
                return Some(Element {
                    name,
                    attrs,
                    children: vec![],
                });
            }
            if r.starts_with('>') {
                self.i += 1;
                break;
            }
            let k = self.name()?;
            self.skip_ws();
            if !self.rest().starts_with('=') {
                return None;
            }
            self.i += 1;
            self.skip_ws();
            let q = self.rest().chars().next()?;
            if q != '"' && q != '\'' {
                return None;
            }
            self.i += 1;
            let end = self.rest().find(q)?;
            attrs.push((k, unescape(&self.rest()[..end])));
            self.i += end + 1;
        }
        let mut children = Vec::new();
        loop {
            let r = self.rest();
            if r.is_empty() {
                return None;
            }
            if let Some(after) = r.strip_prefix("</") {
                let end = after.find('>')?;
                if after[..end].trim() != name {
                    return None;
                }
                self.i += 2 + end + 1;
                return Some(Element {
                    name,
                    attrs,
                    children,
                });
            }
            if r.starts_with("<!--") {
                let end = r.find("-->")?;
                self.i += end + 3;
                continue;
            }
            if r.starts_with('<') {
                children.push(Node::Element(self.element(depth + 1)?));
                continue;
            }
            let end = r.find('<').unwrap_or(r.len());
            let text = unescape(&r[..end]);
            if !text.trim().is_empty() {
                children.push(Node::Text(text));
            }
            self.i += end;
        }
    }
}

fn unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_owned();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';') else {
            out.push_str(rest);
            return out;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "lt" => Some('<'),
            "gt" => Some('>'),
            "amp" => Some('&'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => ent
                .strip_prefix("#x")
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| ent.strip_prefix('#').and_then(|d| d.parse().ok()))
                .and_then(char::from_u32),
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_odd_names() {
        assert!(parse(r#"<a"b>x</a"b>"#).is_none());
        assert!(parse(r#"<a x&y="1">x</a>"#).is_none());
        assert!(parse(r#"<ns:a-b_c.d>x</ns:a-b_c.d>"#).is_some());
    }

    #[test]
    fn parses_and_writes_back() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body>
<r xmlns="urn:vim25"><val xsi:type="ArrayOfVirtualDevice"><VirtualDevice xsi:type="VirtualDisk"><key>2000</key>
<deviceInfo><label>Hard disk 1</label><summary>a &amp; b</summary></deviceInfo><capacityInKB>1024</capacityInKB><x/></VirtualDevice></val></r>
</soapenv:Body></soapenv:Envelope>"#;
        let root = parse(xml).unwrap();
        assert_eq!(root.local(), "Envelope");
        let d = root.find("VirtualDevice").unwrap();
        assert_eq!(d.attr("type"), Some("VirtualDisk"));
        assert_eq!(d.child_text("key").as_deref(), Some("2000"));
        assert_eq!(
            d.find("summary").map(Element::text).as_deref(),
            Some("a & b")
        );
        let mut d = d.clone();
        assert!(d.set_child_text("capacityInKB", "2048"));
        d.name = "device".into();
        let mut out = String::new();
        d.write(&mut out);
        assert_eq!(
            out,
            r#"<device xsi:type="VirtualDisk"><key>2000</key><deviceInfo><label>Hard disk 1</label><summary>a &amp; b</summary></deviceInfo><capacityInKB>2048</capacityInKB><x/></device>"#
        );
        assert!(parse("<a><b></a>").is_none());
        assert!(parse(&"<a>".repeat(300)).is_none());
        assert_eq!(unescape("&#65;&#x42;&bogus;"), "AB&bogus;");
    }

    #[test]
    fn plain_attribute_first() {
        let e = parse(r#"<ManagedObjectReference xsi:type="ManagedObjectReference" type="VirtualMachine">vm-1</ManagedObjectReference>"#).unwrap();
        assert_eq!(e.attr("type"), Some("VirtualMachine"));
        let d = parse(r#"<d xsi:type="VirtualDisk"/>"#).unwrap();
        assert_eq!(d.attr("type"), Some("VirtualDisk"));
    }
}
