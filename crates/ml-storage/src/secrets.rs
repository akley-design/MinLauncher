//! Encrypted storage for account credentials.
//!
//! Access and refresh tokens must never reach the SQLite database: a stray
//! `minlaucher.db` copied around (for a bug report, a backup, a support
//! bundle) would leak them. They live here instead, in a document that is
//! encrypted with AES-256-GCM under a master key kept in the operating
//! system's credential vault (DPAPI-backed on Windows). The plaintext form
//! is only ever held in memory; what touches the disk is the envelope.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use serde::{Deserialize, Serialize};

use ml_core::{AccountSecrets, Error, Result};

const ENVELOPE_VERSION: u8 = 1;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const TAG_LEN: usize = 16;
const PBKDF2_ITERATIONS: u32 = 600_000;

/// Service name under which the master key is kept in the OS vault.
/// Same service as the OAuth session storage, so there is one vault entry
/// family per installation.
const MASTER_KEY_SERVICE: &str = "com.minlaucher.app";
/// Account name of the master key inside the OS vault.
const MASTER_KEY_ACCOUNT: &str = "secrets-master-key";
/// Environment override for the master key (64 hex chars), for headless
/// machines and tests where no credential vault exists.
const MASTER_KEY_ENV: &str = "MINLAUNCHER_SECRETS_KEY";

/// Encrypted envelope as written to `secrets.json`.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct EncryptedEnvelope {
    v: u8,
    nonce: String,
    data: String,
}

/// On-disk container for every account's secrets.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SecretsFile {
    /// Secrets, keyed by account id.
    #[serde(default)]
    pub accounts: HashMap<String, AccountSecrets>,
}

impl SecretsFile {
    /// Store the secrets of an account, replacing any previous ones.
    pub fn put(&mut self, secrets: AccountSecrets) {
        self.accounts.insert(secrets.account_id.clone(), secrets);
    }

    /// Read the secrets of an account.
    #[must_use]
    pub fn get(&self, account_id: &str) -> Option<&AccountSecrets> {
        self.accounts.get(account_id)
    }

    /// Remove the secrets of an account.
    pub fn remove(&mut self, account_id: &str) -> bool {
        self.accounts.remove(account_id).is_some()
    }

    /// Number of accounts with stored secrets.
    #[must_use]
    pub fn len(&self) -> usize {
        self.accounts.len()
    }

    /// Whether no secrets are stored.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.accounts.is_empty()
    }
}

/// A secrets store persisted as a single encrypted JSON document.
#[derive(Debug)]
pub struct SecretsStore {
    path: PathBuf,
    /// Held for the whole of a read-modify-write cycle.
    ///
    /// `put`, `remove`, and the legacy plaintext migration all write the
    /// document. Serializing the whole read-modify-write cycle prevents a
    /// token refresh next to an account deletion from losing either change
    /// or racing on the same temporary file.
    write_lock: parking_lot::Mutex<()>,
}

impl SecretsStore {
    /// Create a store backed by the given file.
    #[must_use]
    pub fn new(path: impl Into<std::path::PathBuf>) -> Self {
        Self {
            path: path.into(),
            write_lock: parking_lot::Mutex::new(()),
        }
    }

    /// The file this store is backed by.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Load every stored secret.
    ///
    /// Reads the encrypted envelope when the file holds one (decrypting
    /// with the vault master key), and migrates a recognized legacy
    /// plaintext document to the encrypted envelope before returning it.
    pub fn load(&self) -> Result<SecretsFile> {
        let _writer = self.write_lock.lock();
        self.load_unlocked()
    }

    /// Load while the caller already holds `write_lock`.
    fn load_unlocked(&self) -> Result<SecretsFile> {
        self.load_unlocked_with_key(master_key)
    }

    fn load_unlocked_with_key(
        &self,
        mut load_key: impl FnMut() -> Result<[u8; 32]>,
    ) -> Result<SecretsFile> {
        let raw = match std::fs::read_to_string(&self.path) {
            Ok(raw) if raw.trim().is_empty() => return Ok(SecretsFile::default()),
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(SecretsFile::default()),
            Err(e) => return Err(Error::io(&self.path, e)),
        };
        let document: serde_json::Value = serde_json::from_str(&raw).map_err(|e| Error::Json {
            source_name: self.path.display().to_string(),
            message: e.to_string(),
        })?;
        let fields = document
            .as_object()
            .ok_or_else(|| Error::Storage("the secrets file has an invalid format".into()))?;
        if ["v", "nonce", "data"]
            .iter()
            .any(|field| fields.contains_key(*field))
        {
            let envelope: EncryptedEnvelope = serde_json::from_value(document)
                .map_err(|_| Error::Storage("the secrets file is damaged".into()))?;
            if envelope.v != ENVELOPE_VERSION {
                return Err(Error::Storage(format!(
                    "unsupported secrets file version {}",
                    envelope.v
                )));
            }
            let key = load_key()?;
            let nonce = hex::decode(&envelope.nonce)
                .map_err(|_| Error::Storage("the secrets file is damaged".into()))?;
            let data = hex::decode(&envelope.data)
                .map_err(|_| Error::Storage("the secrets file is damaged".into()))?;
            let clear = decrypt_with_key(&data, &key, &nonce)?;
            return serde_json::from_slice(&clear).map_err(|e| Error::Json {
                source_name: self.path.display().to_string(),
                message: e.to_string(),
            });
        }
        // Legacy plaintext documents have one recognized shape. Reject an
        // unknown object rather than deserializing it as an empty account list.
        if !fields.contains_key("accounts") {
            return Err(Error::Storage(
                "the secrets file has an invalid format".into(),
            ));
        }
        let secrets: SecretsFile = serde_json::from_value(document).map_err(|e| Error::Json {
            source_name: self.path.display().to_string(),
            message: e.to_string(),
        })?;
        // Replace the plaintext only after a complete encrypted envelope has
        // been written. If the vault, encryption, or atomic write fails, the
        // legacy source remains available for recovery and is never copied to
        // the temporary file.
        self.save_with_key(&secrets, load_key())?;
        Ok(secrets)
    }

    /// Replace every stored secret.
    pub fn save(&self, secrets: &SecretsFile) -> Result<()> {
        self.save_with_key(secrets, master_key())
    }

    fn save_with_key(&self, secrets: &SecretsFile, key: Result<[u8; 32]>) -> Result<()> {
        let key = key?;
        let serialized = serde_json::to_vec(secrets).map_err(|e| Error::Json {
            source_name: self.path.display().to_string(),
            message: e.to_string(),
        })?;
        let (nonce, data) = encrypt_with_key(&serialized, &key)?;
        let envelope = EncryptedEnvelope {
            v: ENVELOPE_VERSION,
            nonce: hex::encode(nonce),
            data: hex::encode(data),
        };
        atomic_write_json(&self.path, &envelope)
    }

    /// Read the secrets of a single account.
    pub fn get(&self, account_id: &str) -> Result<Option<AccountSecrets>> {
        Ok(self.load()?.accounts.get(account_id).cloned())
    }

    /// Store the secrets of a single account.
    pub fn put(&self, secrets: AccountSecrets) -> Result<()> {
        let _writer = self.write_lock.lock();
        let mut file = self.load_unlocked()?;
        file.put(secrets);
        self.save(&file)
    }

    /// Remove the secrets of a single account.
    pub fn remove(&self, account_id: &str) -> Result<bool> {
        Ok(self.take(account_id)?.is_some())
    }

    /// Remove and return the secrets of a single account.
    ///
    /// The returned value lets callers restore the credentials if a later
    /// part of a coordinated account deletion fails.
    pub fn take(&self, account_id: &str) -> Result<Option<AccountSecrets>> {
        let _writer = self.write_lock.lock();
        let mut file = self.load_unlocked()?;
        let removed = file.accounts.remove(account_id);
        if removed.is_some() {
            self.save(&file)?;
        }
        Ok(removed)
    }
}

/// Write a value as pretty JSON atomically (temp file + rename).
fn atomic_write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| Error::io(parent, e))?;
    }
    let serialized = serde_json::to_string_pretty(value).map_err(|e| Error::Json {
        source_name: path.display().to_string(),
        message: e.to_string(),
    })?;
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, serialized.as_bytes()).map_err(|e| Error::io(&temporary, e))?;
    std::fs::rename(&temporary, path).map_err(|e| {
        let _ = std::fs::remove_file(&temporary);
        Error::io(path, e)
    })?;
    Ok(())
}

/// Read the master key from the configured override or the OS credential vault.
///
/// Creates and persists a random key in the vault on first use. Fails closed
/// when neither source can provide a key; secrets are never written in plain text.
fn master_key() -> Result<[u8; 32]> {
    if let Ok(from_env) = std::env::var(MASTER_KEY_ENV) {
        let trimmed = from_env.trim();
        if !trimmed.is_empty() {
            let raw = hex::decode(trimmed)
                .map_err(|_| Error::InvalidInput("the secrets master key is not hex".into()))?;
            if raw.len() != 32 {
                return Err(Error::InvalidInput(
                    "the secrets master key must be 32 bytes".into(),
                ));
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&raw);
            return Ok(key);
        }
    }
    let entry = keyring::Entry::new(MASTER_KEY_SERVICE, MASTER_KEY_ACCOUNT)
        .map_err(|_| Error::Storage("the system credential vault is unavailable".into()))?;
    match entry.get_password() {
        Ok(stored) => {
            let raw = hex::decode(stored.trim()).map_err(|_| {
                Error::Storage("the secrets key in the system vault is damaged".into())
            })?;
            if raw.len() != 32 {
                return Err(Error::Storage(
                    "the secrets key in the system vault has an invalid length".into(),
                ));
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&raw);
            Ok(key)
        }
        Err(keyring::Error::NoEntry) => {
            let mut key = [0u8; 32];
            getrandom::fill(&mut key).map_err(|error| {
                Error::Storage(format!("could not generate secrets key: {error}"))
            })?;
            if entry.set_password(&hex::encode(key)).is_err() {
                key.fill(0);
                return Err(Error::Storage(
                    "could not save the secrets key in the system credential vault".into(),
                ));
            }
            Ok(key)
        }
        Err(_) => Err(Error::Storage(
            "the system credential vault is unavailable".into(),
        )),
    }
}

/// Encrypt with a raw 32-byte key (the vault master key, no PBKDF2: the key
/// itself is already random).
fn encrypt_with_key(plaintext: &[u8], key: &[u8; 32]) -> Result<([u8; NONCE_LEN], Vec<u8>)> {
    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::fill(&mut nonce_bytes)
        .map_err(|error| Error::Storage(format!("could not generate encryption nonce: {error}")))?;
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| Error::Storage("could not initialize encryption".into()))?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext)
        .map_err(|_| Error::Storage("could not encrypt payload".into()))?;
    Ok((nonce_bytes, ciphertext))
}

/// Decrypt with a raw 32-byte key.
fn decrypt_with_key(ciphertext: &[u8], key: &[u8; 32], nonce: &[u8]) -> Result<Vec<u8>> {
    if nonce.len() != NONCE_LEN || ciphertext.len() < TAG_LEN {
        return Err(Error::Storage("the secrets file is damaged".into()));
    }
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| Error::Storage("could not initialize decryption".into()))?;
    cipher
        .decrypt(Nonce::from_slice(nonce), ciphertext)
        .map_err(|_| Error::Storage("wrong key or damaged secrets file".into()))
}

/// Encrypt a plaintext payload with a key.
///
/// Encrypt a payload using a passphrase-derived AES-256-GCM key.
///
/// The returned envelope is versioned and contains a random salt and nonce.
/// PBKDF2-HMAC-SHA256 is used to derive the key so the passphrase never needs
/// to leave this process.
///
/// # Errors
/// Fails if the key is empty or the payload cannot be encrypted.
pub fn encrypt(plaintext: &[u8], key: &[u8]) -> Result<Vec<u8>> {
    if key.is_empty() {
        return Err(Error::InvalidInput(
            "encryption key must not be empty".into(),
        ));
    }
    let mut salt = [0u8; SALT_LEN];
    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::fill(&mut salt)
        .map_err(|error| Error::Storage(format!("could not generate encryption salt: {error}")))?;
    getrandom::fill(&mut nonce_bytes)
        .map_err(|error| Error::Storage(format!("could not generate encryption nonce: {error}")))?;
    let mut derived = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<sha2::Sha256>(key, &salt, PBKDF2_ITERATIONS, &mut derived);
    let cipher = Aes256Gcm::new_from_slice(&derived)
        .map_err(|_| Error::Storage("could not initialize encryption".into()))?;
    derived.fill(0);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext)
        .map_err(|_| Error::Storage("could not encrypt payload".into()))?;
    let mut envelope = Vec::with_capacity(1 + SALT_LEN + NONCE_LEN + ciphertext.len());
    envelope.push(ENVELOPE_VERSION);
    envelope.extend_from_slice(&salt);
    envelope.extend_from_slice(&nonce_bytes);
    envelope.extend_from_slice(&ciphertext);
    Ok(envelope)
}

/// Decrypt a payload produced by [`encrypt`].
///
/// # Errors
/// Fails if the key is empty or the payload cannot be decrypted.
pub fn decrypt(ciphertext: &[u8], key: &[u8]) -> Result<Vec<u8>> {
    if key.is_empty() {
        return Err(Error::InvalidInput(
            "encryption key must not be empty".into(),
        ));
    }
    let header_len = 1 + SALT_LEN + NONCE_LEN;
    if ciphertext.len() < header_len + TAG_LEN || ciphertext[0] != ENVELOPE_VERSION {
        return Err(Error::Storage(
            "encrypted payload is invalid or unsupported".into(),
        ));
    }
    let salt = &ciphertext[1..=SALT_LEN];
    let nonce_bytes = &ciphertext[1 + SALT_LEN..header_len];
    let mut derived = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<sha2::Sha256>(key, salt, PBKDF2_ITERATIONS, &mut derived);
    let cipher = Aes256Gcm::new_from_slice(&derived)
        .map_err(|_| Error::Storage("could not initialize decryption".into()))?;
    derived.fill(0);
    let plaintext = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), &ciphertext[header_len..])
        .map_err(|_| Error::Storage("wrong password or damaged encrypted payload".into()))?;
    Ok(plaintext)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secrets(account_id: &str) -> AccountSecrets {
        AccountSecrets {
            account_id: account_id.to_string(),
            access_token: Some("access".into()),
            refresh_token: Some("refresh".into()),
            client_token: None,
            session_server: None,
            xuid: None,
            client_id: None,
            expires_at: None,
        }
    }

    #[test]
    fn secrets_round_trip_through_the_store() {
        test_master_key();
        let dir = tempfile::tempdir().unwrap();
        let store = SecretsStore::new(dir.path().join("secrets.json"));

        store.put(secrets("a")).unwrap();
        let read = store.get("a").unwrap().unwrap();
        assert_eq!(read.access_token.as_deref(), Some("access"));
        assert_eq!(read.refresh_token.as_deref(), Some("refresh"));
    }

    #[test]
    fn removing_secrets_is_reported() {
        test_master_key();
        let dir = tempfile::tempdir().unwrap();
        let store = SecretsStore::new(dir.path().join("secrets.json"));
        store.put(secrets("a")).unwrap();
        assert!(store.remove("a").unwrap());
        assert!(!store.remove("a").unwrap());
        assert!(store.get("a").unwrap().is_none());
    }

    #[test]
    fn removing_missing_secrets_does_not_create_a_file_or_require_a_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        let store = SecretsStore::new(&path);

        assert!(!store.remove("missing").unwrap());
        assert!(!path.exists());
    }

    #[test]
    fn tokens_never_reach_the_plaintext_account_list() {
        test_master_key();
        let dir = tempfile::tempdir().unwrap();
        let store = SecretsStore::new(dir.path().join("secrets.json"));
        store.put(secrets("a")).unwrap();

        let raw = std::fs::read_to_string(dir.path().join("secrets.json")).unwrap();
        // The account table itself is a different store; make sure the
        // launcher never mistakes the secrets document for it.
        assert!(!raw.contains("\"username\""));
    }

    /// Fixed 32-byte master key for the encryption tests (64 hex chars).
    /// Set once per process and never removed: parallel tests share it.
    fn test_master_key() {
        static SET: std::sync::OnceLock<()> = std::sync::OnceLock::new();
        SET.get_or_init(|| {
            // `set_var` is the only way to force encryption on machines
            // without a credential vault (CI); it is unsafe in edition 2024.
            #[allow(unsafe_code)]
            unsafe {
                std::env::set_var(MASTER_KEY_ENV, "0".repeat(64));
            };
        });
    }

    #[test]
    fn secrets_are_encrypted_at_rest() {
        // A4: simulated disk theft — the token must not be readable off disk.
        test_master_key();
        let dir = tempfile::tempdir().unwrap();
        let store = SecretsStore::new(dir.path().join("secrets.json"));
        store.put(secrets("a")).unwrap();

        let raw = std::fs::read_to_string(dir.path().join("secrets.json")).unwrap();
        assert!(!raw.contains("access"), "the token leaked to disk: {raw}");
        assert!(!raw.contains("refresh"), "the token leaked to disk");

        // And the encrypted file still round-trips.
        let read = SecretsStore::new(dir.path().join("secrets.json"))
            .get("a")
            .unwrap()
            .unwrap();
        assert_eq!(read.access_token.as_deref(), Some("access"));
    }

    #[test]
    fn legacy_plaintext_files_are_encrypted_when_first_loaded() {
        // The old document remains readable, but never stays plaintext after
        // a successful read/migration.
        test_master_key();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        std::fs::write(
            &path,
            r#"{"accounts":{"a":{"account_id":"a","access_token":"access","refresh_token":"refresh"}}}"#,
        )
        .unwrap();

        let store = SecretsStore::new(&path);
        let read = store.get("a").unwrap().unwrap();
        assert_eq!(read.access_token.as_deref(), Some("access"));
        assert_eq!(read.refresh_token.as_deref(), Some("refresh"));
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(
            !raw.contains("access"),
            "the migrated file is still plaintext"
        );
        assert!(
            !path.with_extension("json.tmp").exists(),
            "migration left a temporary file behind"
        );
        let reloaded = store.get("a").unwrap().unwrap();
        assert_eq!(reloaded, read);
    }

    #[test]
    fn legacy_plaintext_is_preserved_when_encryption_key_is_unavailable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        let original = r#"{"accounts":{"a":{"account_id":"a","access_token":"access","refresh_token":"refresh"}}}"#;
        std::fs::write(&path, original).unwrap();

        let store = SecretsStore::new(&path);
        assert!(
            store
                .load_unlocked_with_key(|| Err(Error::Storage(
                    "credential vault unavailable".into(),
                )))
                .is_err()
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        assert!(!path.with_extension("json.tmp").exists());
    }

    #[test]
    fn concurrent_reads_migrate_legacy_secrets_without_losing_data() {
        test_master_key();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        std::fs::write(
            &path,
            r#"{"accounts":{"a":{"account_id":"a","access_token":"access","refresh_token":"refresh"}}}"#,
        )
        .unwrap();
        let store = std::sync::Arc::new(SecretsStore::new(&path));

        let reads: Vec<_> = (0..8)
            .map(|_| {
                let store = std::sync::Arc::clone(&store);
                std::thread::spawn(move || store.get("a").unwrap().unwrap())
            })
            .collect();
        for read in reads {
            let secrets = read.join().unwrap();
            assert_eq!(secrets.access_token.as_deref(), Some("access"));
            assert_eq!(secrets.refresh_token.as_deref(), Some("refresh"));
        }

        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("access"));
        assert!(!path.with_extension("json.tmp").exists());
    }

    #[test]
    fn unsupported_envelope_version_is_rejected_without_overwriting_file() {
        test_master_key();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        let original = r#"{"v":2,"nonce":"00","data":"aa"}"#;
        std::fs::write(&path, original).unwrap();

        let store = SecretsStore::new(&path);
        assert!(store.load().is_err());
        assert!(store.put(secrets("a")).is_err());
        assert!(store.remove("a").is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), original);
    }

    #[test]
    fn malformed_or_unrecognized_documents_are_rejected() {
        test_master_key();
        let dir = tempfile::tempdir().unwrap();
        for (index, contents) in [
            r#"{"v":1,"nonce":"00"}"#,
            r#"{"other":"value"}"#,
            r#"{"accounts":{},"other":"value"}"#,
        ]
        .iter()
        .enumerate()
        {
            let path = dir.path().join(format!("secrets-{index}.json"));
            std::fs::write(&path, contents).unwrap();
            assert!(
                SecretsStore::new(path).load().is_err(),
                "accepted {contents}"
            );
        }
    }

    #[test]
    fn save_does_not_write_when_the_credential_vault_fails() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        let store = SecretsStore::new(&path);

        assert!(
            store
                .save_with_key(
                    &SecretsFile::default(),
                    Err(Error::Storage("credential vault unavailable".into())),
                )
                .is_err()
        );
        assert!(!path.exists());
        assert!(!path.with_extension("json.tmp").exists());
    }

    #[test]
    fn empty_key_is_rejected() {
        assert!(matches!(encrypt(b"data", b""), Err(Error::InvalidInput(_))));
        assert!(matches!(decrypt(b"data", b""), Err(Error::InvalidInput(_))));
    }

    #[test]
    fn encrypted_payload_round_trips_and_is_authenticated() {
        let encrypted = encrypt(b"private account data", b"a sync password").unwrap();
        let second = encrypt(b"private account data", b"a sync password").unwrap();
        assert_ne!(encrypted, b"private account data");
        assert_ne!(encrypted, second);
        assert_eq!(
            decrypt(&encrypted, b"a sync password").unwrap(),
            b"private account data"
        );
        assert!(decrypt(&encrypted, b"wrong password").is_err());
        let mut damaged = encrypted;
        *damaged.last_mut().unwrap() ^= 1;
        assert!(decrypt(&damaged, b"a sync password").is_err());
    }
}
