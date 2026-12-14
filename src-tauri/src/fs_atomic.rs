use serde::{de::DeserializeOwned, Serialize};
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;
use uuid::Uuid;

/// RAII cleanup guard ensuring orphaned `.tmp` files are always removed on write, sync, or
/// rename errors without leaking disk space.
struct TempFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn is_retryable_rename_err(err: &std::io::Error) -> bool {
    if err.kind() == ErrorKind::PermissionDenied {
        return true;
    }
    #[cfg(windows)]
    {
        // ERROR_SHARING_VIOLATION (32) | ERROR_LOCK_VIOLATION (33)
        matches!(err.raw_os_error(), Some(32 | 33))
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Atomically writes a JSON file using a unique temp file (`<name>.<pid>.<uuid>.tmp`),
/// `sync_all()`, and bounded Windows `PermissionDenied` rename retries (handles transient
/// Defender / Search Indexer locks cleanly without losing or corrupting state).
pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating parent directory {}: {e}", parent.display()))?;
    }

    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| format!("Failed serializing JSON for {}: {e}", path.display()))?;
    write_bytes_atomic(path, &bytes)
}

/// Atomically writes raw bytes using a unique temp file (`<name>.<pid>.<uuid>.tmp`),
/// `sync_all()`, and bounded Windows `PermissionDenied` / sharing-violation rename retries.
pub fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating parent directory {}: {e}", parent.display()))?;
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("state.bin");
    let tmp_name = format!("{file_name}.{}.{}.tmp", std::process::id(), Uuid::new_v4());
    let tmp_path = path.with_file_name(tmp_name);
    let mut tmp_guard = TempFileGuard::new(tmp_path.clone());

    {
        let mut file = File::create(&tmp_path)
            .map_err(|e| format!("Failed creating temp file {}: {e}", tmp_path.display()))?;
        file.write_all(bytes)
            .map_err(|e| format!("Failed writing temp file {}: {e}", tmp_path.display()))?;
        file.sync_all()
            .map_err(|e| format!("Failed syncing temp file {}: {e}", tmp_path.display()))?;
    }

    for attempt in 0..4 {
        match fs::rename(&tmp_path, path) {
            Ok(()) => {
                tmp_guard.disarm();
                return Ok(());
            }
            Err(err) if is_retryable_rename_err(&err) && attempt < 3 => {
                thread::sleep(Duration::from_millis(15));
            }
            Err(err) => {
                return Err(format!(
                    "Failed renaming {} -> {}: {err}",
                    tmp_path.display(),
                    path.display()
                ));
            }
        }
    }

    unreachable!("rename retry loop exits on attempt == 3")
}

pub fn read_json_or_default<T: DeserializeOwned + Default>(path: &Path) -> T {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => T::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
    struct SampleState {
        count: u32,
        label: String,
    }

    #[test]
    fn write_and_read_json_atomic_roundtrip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("nested").join("sample.json");
        let state = SampleState {
            count: 42,
            label: "الفجر".to_string(),
        };

        write_json_atomic(&path, &state).expect("atomic write succeeds");
        let loaded: SampleState = read_json_or_default(&path);
        assert_eq!(loaded, state);

        // Overwrite cleanly
        let updated = SampleState {
            count: 99,
            label: "العصر".to_string(),
        };
        write_json_atomic(&path, &updated).expect("atomic overwrite succeeds");
        let loaded2: SampleState = read_json_or_default(&path);
        assert_eq!(loaded2, updated);
    }

    #[test]
    fn read_missing_or_corrupt_json_returns_default() {
        let dir = tempfile::tempdir().expect("tempdir");
        let missing = dir.path().join("missing.json");
        let loaded: SampleState = read_json_or_default(&missing);
        assert_eq!(loaded, SampleState::default());

        let corrupt = dir.path().join("corrupt.json");
        fs::write(&corrupt, b"{not valid json").expect("write corrupt");
        let loaded2: SampleState = read_json_or_default(&corrupt);
        assert_eq!(loaded2, SampleState::default());
    }
}
