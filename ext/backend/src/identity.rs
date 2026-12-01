use anyhow::{Result, ensure};
use russh::keys::{PrivateKey, decode_secret_key};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::Path,
};

#[derive(Serialize, Deserialize)]
struct StoredKey {
    private: String,
    public: String,
}

pub fn load(path: &Path) -> Result<Option<PrivateKey>> {
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let mut bytes = Vec::new();
    file.take((1 << 20) + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= 1 << 20, "本机密钥文件超过大小限制");
    let stored: StoredKey = serde_json::from_slice(&bytes)?;
    let key = parse(&stored.private)?;
    let public = russh::keys::PublicKey::from_openssh(&stored.public)?;
    ensure!(
        key.public_key().key_data() == public.key_data(),
        "本机密钥文件损坏"
    );
    Ok(Some(key))
}

pub fn parse(private: &str) -> Result<PrivateKey> {
    ensure!(private.len() <= 1 << 20, "私钥内容超过大小限制");
    let key = decode_secret_key(private, None)?;
    ensure!(!key.is_encrypted(), "不支持带口令的私钥");
    Ok(key)
}

pub fn save(path: &Path, private: &str) -> Result<PrivateKey> {
    let key = parse(private)?;
    load(path)?;
    let directory = path
        .parent()
        .ok_or_else(|| anyhow::anyhow!("密钥目录无效"))?;
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(directory)?;
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    let stored = StoredKey {
        private: private.into(),
        public: key.public_key().to_openssh()?,
    };
    file.write_all(&serde_json::to_vec(&stored)?)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::keys::{Algorithm, HashAlg, ssh_key::LineEnding};

    #[test]
    fn invalid_import_keeps_the_saved_identity() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("identity.json");
        assert!(load(&path).unwrap().is_none());
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        save(&path, &key.to_openssh(LineEnding::LF).unwrap()).unwrap();
        assert!(save(&path, "broken private key").is_err());
        assert_eq!(
            load(&path).unwrap().unwrap().fingerprint(HashAlg::Sha256),
            key.fingerprint(HashAlg::Sha256)
        );
        std::fs::write(&path, b"broken file").unwrap();
        assert!(load(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"broken file");
    }
}
