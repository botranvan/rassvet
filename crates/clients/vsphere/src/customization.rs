//! Customization specs through vim25 `CustomizationSpecManager`: duplicate and rename stay
//! inside vCenter, so the specs' encrypted passwords never leave it (the REST API would
//! need the whole spec sent back, passwords included).

use crate::{Result, Session, Vsphere, soap::escape, vim::bad};

/// A spec name: 1–80 characters, letters, digits, spaces and `-_.()+,@`, not only
/// punctuation, no surrounding spaces (the names the REST gateway accepts in a path).
pub fn spec_name_ok(s: &str) -> bool {
    !s.is_empty()
        && s.chars().count() <= 80
        && s.chars().any(char::is_alphanumeric)
        && s.trim() == s
        && s.chars().all(|c| {
            c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '(' | ')' | '+' | ',' | '@')
        })
}

impl Vsphere {
    fn customization_spec_manager(&self, s: &Session) -> Result<String> {
        Ok(self
            .vim(s)?
            .customization_spec_manager
            .clone()
            .unwrap_or_else(|| "CustomizationSpecManager".into()))
    }

    /// `DuplicateCustomizationSpec` (`copy` = true) or `RenameCustomizationSpec`.
    pub async fn copy_or_rename_spec(
        &self,
        s: &Session,
        name: &str,
        new_name: &str,
        copy: bool,
    ) -> Result<()> {
        if !spec_name_ok(name) || !spec_name_ok(new_name) {
            return Err(bad(
                "a spec name is 1 to 80 letters, digits, spaces or -_.()+,@",
            ));
        }
        if name == new_name {
            return Err(bad("choose a different name"));
        }
        let method = if copy {
            "DuplicateCustomizationSpec"
        } else {
            "RenameCustomizationSpec"
        };
        let csm = self.customization_spec_manager(s)?;
        self.vim_call(
            s,
            &format!(
                r#"<urn:{method}><urn:_this type="CustomizationSpecManager">{}</urn:_this><urn:name>{}</urn:name><urn:newName>{}</urn:newName></urn:{method}>"#,
                escape(&csm),
                escape(name),
                escape(new_name)
            ),
        )
        .await
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::spec_name_ok;

    #[test]
    fn spec_names() {
        assert!(spec_name_ok("Linux web (DHCP)"));
        assert!(spec_name_ok("win-2022_std"));
        assert!(!spec_name_ok(""));
        assert!(!spec_name_ok(".."));
        assert!(!spec_name_ok(" x"));
        assert!(!spec_name_ok("a/b"));
        assert!(!spec_name_ok("a<b"));
        assert!(!spec_name_ok(&"a".repeat(81)));
    }
}
