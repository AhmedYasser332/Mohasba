use crate::prefs::ensure_main_window;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::WebviewWindow;
use url::Url;

const KEYRING_SERVICE: &str = "me.medolingo.mohasba.desktop";
const PROBE_SENTINEL_ACCOUNT: &str = "probe_sentinel_v1";
const PROBE_SENTINEL_VALUE: &str = "mohasba_keyring_probe_ok";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyringProbeResult {
    pub available: bool,
    pub reason: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredTokenPayload {
    pub token: String,
    pub device_id: Option<String>,
}

impl std::fmt::Debug for StoredTokenPayload {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StoredTokenPayload")
            .field("token", &"[REDACTED]")
            .field("device_id", &self.device_id)
            .finish()
    }
}

fn is_loopback_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    lower == "localhost" || lower == "127.0.0.1" || lower == "[::1]" || lower == "::1"
}

/// Normalizes `server_origin` via `url::Url` down to canonical `scheme://host[:port]`
/// and hashes it via SHA-256 so each server (Staging vs Production vs self-hosted)
/// receives its own strictly isolated OS Keyring drawer (`bearer_v1:<sha256>`).
pub fn normalize_origin_account_key(server_origin: &str) -> Result<String, String> {
    let trimmed = server_origin.trim();
    if trimmed.is_empty() {
        return Err("server_origin is empty".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("Invalid server_origin URL: {e}"))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("server_origin must not contain embedded credentials".to_string());
    }
    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return Err("server_origin must use https or loopback http".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "server_origin missing host".to_string())?;
    if scheme == "http" && !is_loopback_host(host) {
        return Err("Non-loopback server_origin must use https".to_string());
    }

    let canonical_origin = match parsed.port() {
        Some(port) => format!("{scheme}://{}:{port}", host.to_ascii_lowercase()),
        None => format!("{scheme}://{}", host.to_ascii_lowercase()),
    };

    let mut hasher = Sha256::new();
    hasher.update(canonical_origin.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!("bearer_v1:{hex}"))
}

fn is_mock_keyring_backend() -> bool {
    let builder_dbg = format!("{:?}", keyring::default::default_credential_builder());
    builder_dbg.to_ascii_lowercase().contains("mock")
}

fn run_keyring_probe_sync() -> KeyringProbeResult {
    #[cfg(not(test))]
    if is_mock_keyring_backend() {
        return KeyringProbeResult {
            available: false,
            reason: Some("mock_backend_detected".to_string()),
        };
    }

    let entry = match keyring::Entry::new(KEYRING_SERVICE, PROBE_SENTINEL_ACCOUNT) {
        Ok(e) => e,
        Err(err) => {
            return KeyringProbeResult {
                available: false,
                reason: Some(format!("entry_init_failed: {err}")),
            };
        }
    };

    if let Err(err) = entry.set_password(PROBE_SENTINEL_VALUE) {
        return KeyringProbeResult {
            available: false,
            reason: Some(format!("write_failed: {err}")),
        };
    }

    let read_ok = match entry.get_password() {
        Ok(val) => val == PROBE_SENTINEL_VALUE,
        Err(err) => {
            let _ = entry.delete_credential();
            return KeyringProbeResult {
                available: false,
                reason: Some(format!("read_failed: {err}")),
            };
        }
    };

    let _ = entry.delete_credential();

    if !read_ok {
        return KeyringProbeResult {
            available: false,
            reason: Some("roundtrip_mismatch".to_string()),
        };
    }

    KeyringProbeResult {
        available: true,
        reason: None,
    }
}

trait SecretStore {
    fn get_raw(&self, account_key: &str) -> Result<Option<String>, String>;
    fn set_raw(&self, account_key: &str, value: &str) -> Result<(), String>;
    fn delete_raw(&self, account_key: &str) -> Result<(), String>;
}

struct OsKeyringStore;

impl SecretStore for OsKeyringStore {
    fn get_raw(&self, account_key: &str) -> Result<Option<String>, String> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account_key)
            .map_err(|e| format!("Keyring entry error: {e}"))?;
        match entry.get_password() {
            Ok(raw) => Ok(Some(raw)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(format!("Keyring read error: {err}")),
        }
    }

    fn set_raw(&self, account_key: &str, value: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account_key)
            .map_err(|e| format!("Keyring entry error: {e}"))?;
        entry
            .set_password(value)
            .map_err(|e| format!("Keyring write error: {e}"))
    }

    fn delete_raw(&self, account_key: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account_key)
            .map_err(|e| format!("Keyring entry error: {e}"))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(format!("Keyring delete error: {err}")),
        }
    }
}

fn keyring_get_with_store(
    store: &dyn SecretStore,
    account_key: &str,
) -> Result<Option<StoredTokenPayload>, String> {
    match store.get_raw(account_key)? {
        Some(raw) => {
            let payload: StoredTokenPayload = serde_json::from_str(&raw)
                .map_err(|e| format!("Corrupt keyring payload: {e}"))?;
            Ok(Some(payload))
        }
        None => Ok(None),
    }
}

fn keyring_set_with_store(
    store: &dyn SecretStore,
    account_key: &str,
    payload: &StoredTokenPayload,
) -> Result<(), String> {
    let serialized =
        serde_json::to_string(payload).map_err(|e| format!("Serialize error: {e}"))?;
    store.set_raw(account_key, &serialized)
}

fn keyring_clear_with_store(store: &dyn SecretStore, account_key: &str) -> Result<(), String> {
    store.delete_raw(account_key)
}

fn keyring_get_sync(account_key: &str) -> Result<Option<StoredTokenPayload>, String> {
    keyring_get_with_store(&OsKeyringStore, account_key)
}

fn keyring_set_sync(account_key: &str, payload: &StoredTokenPayload) -> Result<(), String> {
    keyring_set_with_store(&OsKeyringStore, account_key, payload)
}

fn keyring_clear_sync(account_key: &str) -> Result<(), String> {
    keyring_clear_with_store(&OsKeyringStore, account_key)
}

/// Internal helper strictly for the unthrottled Rust alarm daemon (`scheduler/ack_client.rs`).
/// Never exposed as an IPC command to `alarm-popup` (preserving `invariants.md` §1.7).
pub(crate) fn read_token_for_origin_sync(server_origin: &str) -> Option<String> {
    let account_key = normalize_origin_account_key(server_origin).ok()?;
    keyring_get_sync(&account_key)
        .ok()
        .flatten()
        .map(|payload| payload.token)
        .filter(|tok| !tok.trim().is_empty())
}

#[tauri::command]
pub async fn keyring_probe(window: WebviewWindow) -> Result<KeyringProbeResult, String> {
    ensure_main_window(&window)?;
    let handle = tokio::task::spawn_blocking(run_keyring_probe_sync);
    // Allow up to 10s so interactive macOS Keychain / Linux unlock dialogs can be approved
    match tokio::time::timeout(Duration::from_secs(10), handle).await {
        Ok(Ok(res)) => Ok(res),
        Ok(Err(join_err)) => Ok(KeyringProbeResult {
            available: false,
            reason: Some(format!("probe_task_failed: {join_err}")),
        }),
        Err(_) => Ok(KeyringProbeResult {
            available: false,
            reason: Some("probe_timeout".to_string()),
        }),
    }
}

#[tauri::command]
pub async fn keyring_get(
    window: WebviewWindow,
    server_origin: String,
) -> Result<Option<StoredTokenPayload>, String> {
    ensure_main_window(&window)?;
    let account_key = normalize_origin_account_key(&server_origin)?;
    let handle = tokio::task::spawn_blocking(move || keyring_get_sync(&account_key));
    match tokio::time::timeout(Duration::from_secs(3), handle).await {
        Ok(Ok(res)) => res,
        Ok(Err(join_err)) => Err(format!("keyring_get task failed: {join_err}")),
        Err(_) => Err("keyring_get_timeout".to_string()),
    }
}

#[tauri::command]
pub async fn keyring_set(
    window: WebviewWindow,
    server_origin: String,
    token: String,
    device_id: Option<String>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let clean_token = token.trim().to_string();
    if clean_token.is_empty() {
        return Err("Token must not be empty".to_string());
    }
    let account_key = normalize_origin_account_key(&server_origin)?;
    let payload = StoredTokenPayload {
        token: clean_token,
        device_id: device_id.and_then(|d| {
            let t = d.trim().to_string();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        }),
    };
    let handle = tokio::task::spawn_blocking(move || keyring_set_sync(&account_key, &payload));
    match tokio::time::timeout(Duration::from_secs(3), handle).await {
        Ok(Ok(res)) => res,
        Ok(Err(join_err)) => Err(format!("keyring_set task failed: {join_err}")),
        Err(_) => Err("keyring_set_timeout".to_string()),
    }
}

#[tauri::command]
pub async fn keyring_clear(
    window: WebviewWindow,
    server_origin: String,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let account_key = normalize_origin_account_key(&server_origin)?;
    let handle = tokio::task::spawn_blocking(move || keyring_clear_sync(&account_key));
    match tokio::time::timeout(Duration::from_secs(3), handle).await {
        Ok(Ok(res)) => res,
        Ok(Err(join_err)) => Err(format!("keyring_clear task failed: {join_err}")),
        Err(_) => Err("keyring_clear_timeout".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_isolates_server_origins() {
        let prod = normalize_origin_account_key("https://mohasba.medolingo.me/").unwrap();
        let prod_upper = normalize_origin_account_key("https://MOHASBA.MEDOLINGO.ME").unwrap();
        let staging = normalize_origin_account_key("https://test.medolingo.me").unwrap();
        let local = normalize_origin_account_key("http://127.0.0.1:3000").unwrap();

        assert_eq!(prod, prod_upper);
        assert_ne!(prod, staging);
        assert_ne!(prod, local);
        assert!(prod.starts_with("bearer_v1:"));

        // Reject insecure remote HTTP and embedded credentials
        assert!(normalize_origin_account_key("http://mohasba.medolingo.me").is_err());
        assert!(normalize_origin_account_key("https://user:pass@mohasba.medolingo.me").is_err());
        assert!(normalize_origin_account_key("").is_err());
    }

    #[test]
    fn release_keyring_backend_is_not_mock_store() {
        // Confirms Cargo target-cfg features resolved a real OS backend on this platform
        assert!(
            !is_mock_keyring_backend(),
            "OS keyring resolved to keyring::mock! Check Cargo.toml platform features."
        );
    }

    #[test]
    fn mock_store_scopes_tokens_per_origin_cleanly() {
        use std::collections::HashMap;
        use std::sync::Mutex;

        #[derive(Default)]
        struct MemorySecretStore {
            map: Mutex<HashMap<String, String>>,
        }

        impl SecretStore for MemorySecretStore {
            fn get_raw(&self, account_key: &str) -> Result<Option<String>, String> {
                Ok(self.map.lock().unwrap().get(account_key).cloned())
            }
            fn set_raw(&self, account_key: &str, value: &str) -> Result<(), String> {
                self.map
                    .lock()
                    .unwrap()
                    .insert(account_key.to_string(), value.to_string());
                Ok(())
            }
            fn delete_raw(&self, account_key: &str) -> Result<(), String> {
                self.map.lock().unwrap().remove(account_key);
                Ok(())
            }
        }

        let store = MemorySecretStore::default();
        let prod_key = normalize_origin_account_key("https://mohasba.medolingo.me").unwrap();
        let staging_key = normalize_origin_account_key("https://test.medolingo.me").unwrap();

        let prod_payload = StoredTokenPayload {
            token: "mhb_dev.prod.secret".to_string(),
            device_id: Some("dev-prod".to_string()),
        };
        let staging_payload = StoredTokenPayload {
            token: "mhb_dev.staging.secret".to_string(),
            device_id: Some("dev-staging".to_string()),
        };

        keyring_set_with_store(&store, &prod_key, &prod_payload).unwrap();
        keyring_set_with_store(&store, &staging_key, &staging_payload).unwrap();

        assert_eq!(
            keyring_get_with_store(&store, &prod_key).unwrap(),
            Some(prod_payload)
        );
        assert_eq!(
            keyring_get_with_store(&store, &staging_key).unwrap(),
            Some(staging_payload.clone())
        );

        // Clearing prod never wipes staging
        keyring_clear_with_store(&store, &prod_key).unwrap();
        assert_eq!(keyring_get_with_store(&store, &prod_key).unwrap(), None);
        assert_eq!(
            keyring_get_with_store(&store, &staging_key).unwrap(),
            Some(staging_payload)
        );
    }

    #[test]
    fn stored_token_payload_debug_redacts_secret_token() {
        let payload = StoredTokenPayload {
            token: "mhb_dev.ultra_secret_bearer_token".to_string(),
            device_id: Some("dev-123".to_string()),
        };
        let formatted = format!("{payload:?}");
        assert!(formatted.contains("[REDACTED]"));
        assert!(!formatted.contains("ultra_secret_bearer_token"));
    }
}
