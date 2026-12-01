pub fn verify(expected: &str, offered: &str) -> bool {
    !expected.is_empty() && expected == offered
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_pinned_host_key_is_trusted() {
        assert!(!verify("", "SHA256:first"));
        assert!(!verify("SHA256:first", "SHA256:changed"));
        assert!(verify("SHA256:first", "SHA256:first"));
        assert!(!verify("", ""));
    }
}
