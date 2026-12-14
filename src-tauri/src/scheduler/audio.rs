use rodio::{Decoder, OutputStream, Sink, Source};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant};

pub const MAX_CUSTOM_SOUND_BYTES: usize = 5 * 1024 * 1024; // 5 MiB
pub const DEFAULT_FALLBACK_SOUND_ID: &str = "water_drop";

/// Static allowlist of Mohasba's 12 bundled CC0 non-musical natural `.wav` files.
/// Never accepts arbitrary path joins from IPC input.
pub fn bundled_sound_filename(sound_id: &str) -> Option<&'static str> {
    match sound_id {
        "water_drop" => Some("water_drop.wav"),
        "soft_drip" => Some("soft_drip.wav"),
        "stream_ripple" => Some("stream_ripple.wav"),
        "rain_drop" => Some("rain_drop.wav"),
        "steady_rain" => Some("steady_rain.wav"),
        "rain_on_leaves" => Some("rain_on_leaves.wav"),
        "wood_tap" => Some("wood_tap.wav"),
        "bamboo_clack" => Some("bamboo_clack.wav"),
        "pebble_click" => Some("pebble_click.wav"),
        "page_turn" => Some("page_turn.wav"),
        "soft_wind" => Some("soft_wind.wav"),
        "desert_breeze" => Some("desert_breeze.wav"),
        _ => None,
    }
}

/// Detects supported local audio formats strictly by magic bytes (WAV, OGG, MP3).
pub fn detect_audio_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Some("wav");
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"OggS" {
        return Some("ogg");
    }
    if bytes.len() >= 3 && &bytes[0..3] == b"ID3" {
        return Some("mp3");
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0 {
        return Some("mp3");
    }
    None
}

/// Validates a user-selected local audio file (`<= 5 MiB`, magic bytes, and real `rodio` decode).
pub fn validate_custom_sound_bytes(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.is_empty() {
        return Err("الملف الصوتي فارغ.".to_string());
    }
    if bytes.len() > MAX_CUSTOM_SOUND_BYTES {
        return Err("حجم الملف الصوتي يتجاوز الحد الأقصى المسموح (5 ميجابايت).".to_string());
    }
    let ext = detect_audio_extension(bytes)
        .ok_or_else(|| "صيغة الملف غير مدعومة — يُسمح فقط بملفات WAV أو OGG أو MP3.".to_string())?;

    Decoder::new(Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("تعذر قراءة الملف الصوتي (ملف تالف أو غير مدعوم): {e}"))?;

    Ok(ext)
}

#[derive(Debug, Clone)]
pub enum AudioCmd {
    PlayOnce {
        path: PathBuf,
        fallback_path: Option<PathBuf>,
        volume: f32,
        fade_in_sec: u8,
    },
    PlayLoop {
        path: PathBuf,
        fallback_path: Option<PathBuf>,
        volume: f32,
        fade_in_sec: u8,
        max_sec: u64,
    },
    Stop,
}

#[derive(Clone)]
pub struct AudioPlayerHandle {
    tx: Sender<AudioCmd>,
}

impl AudioPlayerHandle {
    pub fn spawn() -> Self {
        let (tx, rx) = mpsc::channel::<AudioCmd>();
        thread::Builder::new()
            .name("mohasba-audio".to_string())
            .spawn(move || audio_worker_loop(rx))
            .expect("failed spawning audio worker thread");
        Self { tx }
    }

    pub fn play_once(
        &self,
        path: PathBuf,
        fallback_path: Option<PathBuf>,
        volume_percent: u8,
        fade_in_sec: u8,
    ) {
        let vol = (volume_percent.clamp(10, 100) as f32) / 100.0;
        let _ = self.tx.send(AudioCmd::PlayOnce {
            path,
            fallback_path,
            volume: vol,
            fade_in_sec: fade_in_sec.min(30),
        });
    }

    pub fn play_loop(
        &self,
        path: PathBuf,
        fallback_path: Option<PathBuf>,
        volume_percent: u8,
        fade_in_sec: u8,
        max_sec: u64,
    ) {
        let vol = (volume_percent.clamp(10, 100) as f32) / 100.0;
        let _ = self.tx.send(AudioCmd::PlayLoop {
            path,
            fallback_path,
            volume: vol,
            fade_in_sec: fade_in_sec.min(30),
            max_sec: max_sec.clamp(5, 180),
        });
    }

    pub fn stop(&self) {
        let _ = self.tx.send(AudioCmd::Stop);
    }
}

/// Resolves the playable audio file path.
/// Returns `None` strictly when `sound_id == "silent"` (strict audio no-op!).
pub fn resolve_sound_paths(
    sound_id: &str,
    resource_sounds_dir: &Path,
    app_data_dir: &Path,
    custom_sound_file: Option<&str>,
) -> Option<(PathBuf, Option<PathBuf>)> {
    if sound_id == "silent" {
        return None;
    }

    let fallback = resource_sounds_dir.join(
        bundled_sound_filename(DEFAULT_FALLBACK_SOUND_ID).unwrap_or("water_drop.wav"),
    );

    if sound_id == "custom_local" {
        if let Some(filename) = custom_sound_file {
            if !filename.contains('/') && !filename.contains('\\') && !filename.contains("..") {
                let candidate = app_data_dir.join(filename);
                if candidate.is_file() {
                    return Some((candidate, Some(fallback)));
                }
            }
        }
        return Some((fallback, None));
    }

    let bundled = bundled_sound_filename(sound_id)
        .map(|f| resource_sounds_dir.join(f))
        .unwrap_or_else(|| fallback.clone());
    Some((bundled, Some(fallback)))
}

fn load_and_decode_bytes(
    primary: &Path,
    fallback: Option<&Path>,
) -> Option<Decoder<Cursor<Vec<u8>>>> {
    if let Ok(bytes) = fs::read(primary) {
        if let Ok(dec) = Decoder::new(Cursor::new(bytes)) {
            return Some(dec);
        }
    }
    if let Some(fb) = fallback {
        if fb != primary {
            if let Ok(bytes) = fs::read(fb) {
                if let Ok(dec) = Decoder::new(Cursor::new(bytes)) {
                    return Some(dec);
                }
            }
        }
    }
    None
}

/// Dedicated audio thread acquiring `OutputStream::try_default()` LAZILY on playback start
/// and dropping BOTH `Sink` and `OutputStream` immediately when playback finishes, stops,
/// or hits the 180s cap (prevents dead WASAPI/CoreAudio devices after sleep/wake or
/// headphone switches, and releases Linux audio devices when idle).
fn audio_worker_loop(rx: Receiver<AudioCmd>) {
    let mut pending_cmd: Option<AudioCmd> = None;

    loop {
        let cmd = match pending_cmd.take() {
            Some(c) => c,
            None => match rx.recv() {
                Ok(c) => c,
                Err(_) => break,
            },
        };

        let (path, fallback_path, target_volume, fade_in_sec, is_loop, max_dur) = match cmd {
            AudioCmd::Stop => continue,
            AudioCmd::PlayOnce {
                path,
                fallback_path,
                volume,
                fade_in_sec,
            } => (
                path,
                fallback_path,
                volume,
                fade_in_sec,
                false,
                Duration::from_secs(30),
            ),
            AudioCmd::PlayLoop {
                path,
                fallback_path,
                volume,
                fade_in_sec,
                max_sec,
            } => (
                path,
                fallback_path,
                volume,
                fade_in_sec,
                true,
                Duration::from_secs(max_sec),
            ),
        };

        let Some(decoder) = load_and_decode_bytes(&path, fallback_path.as_deref()) else {
            continue;
        };

        let Ok((_stream, stream_handle)) = OutputStream::try_default() else {
            continue;
        };
        let Ok(sink) = Sink::try_new(&stream_handle) else {
            continue;
        };

        let fade_dur = Duration::from_secs(fade_in_sec as u64);
        let initial_vol = if fade_in_sec > 0 {
            (target_volume * 0.05).max(0.01)
        } else {
            target_volume
        };
        sink.set_volume(initial_vol);

        if is_loop {
            sink.append(decoder.repeat_infinite());
        } else {
            sink.append(decoder);
        }

        let started = Instant::now();
        loop {
            if !is_loop && sink.empty() {
                break;
            }
            if started.elapsed() >= max_dur {
                sink.stop();
                break;
            }

            if fade_in_sec > 0 {
                let elapsed = started.elapsed();
                if elapsed >= fade_dur {
                    sink.set_volume(target_volume);
                } else {
                    let ratio = elapsed.as_secs_f32() / fade_dur.as_secs_f32();
                    let v = initial_vol + (target_volume - initial_vol) * ratio;
                    sink.set_volume(v.clamp(0.01, 1.0));
                }
            }

            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(AudioCmd::Stop) => {
                    sink.stop();
                    break;
                }
                Ok(next_cmd) => {
                    sink.stop();
                    pending_cmd = Some(next_cmd);
                    break;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    sink.stop();
                    return;
                }
            }
        }
        // `sink` and `_stream` drop immediately at loop iteration end!
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_minimal_valid_wav() -> Vec<u8> {
        // 16-bit mono PCM 8kHz, 160 samples (20ms silence)
        let num_samples: u32 = 160;
        let data_size = num_samples * 2;
        let file_size = 36 + data_size;
        let mut buf = Vec::with_capacity((44 + data_size) as usize);
        buf.extend_from_slice(b"RIFF");
        buf.extend_from_slice(&file_size.to_le_bytes());
        buf.extend_from_slice(b"WAVE");
        buf.extend_from_slice(b"fmt ");
        buf.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
        buf.extend_from_slice(&1u16.to_le_bytes()); // PCM format
        buf.extend_from_slice(&1u16.to_le_bytes()); // mono
        buf.extend_from_slice(&8000u32.to_le_bytes()); // sample rate
        buf.extend_from_slice(&16000u32.to_le_bytes()); // byte rate
        buf.extend_from_slice(&2u16.to_le_bytes()); // block align
        buf.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
        buf.extend_from_slice(b"data");
        buf.extend_from_slice(&data_size.to_le_bytes());
        buf.resize(buf.len() + data_size as usize, 0);
        buf
    }

    #[test]
    fn silent_sound_id_returns_none_never_water_drop() {
        let res = resolve_sound_paths(
            "silent",
            Path::new("sounds/natural"),
            Path::new("app_data"),
            None,
        );
        assert!(res.is_none());
    }

    #[test]
    fn bundled_allowlist_maps_all_12_sounds_and_rejects_traversal() {
        for id in [
            "water_drop",
            "soft_drip",
            "stream_ripple",
            "rain_drop",
            "steady_rain",
            "rain_on_leaves",
            "wood_tap",
            "bamboo_clack",
            "pebble_click",
            "page_turn",
            "soft_wind",
            "desert_breeze",
        ] {
            assert!(bundled_sound_filename(id).is_some(), "missing sound {id}");
        }
        assert!(bundled_sound_filename("../etc/passwd").is_none());
    }

    #[test]
    fn validates_custom_wav_bytes_and_rejects_oversized_or_corrupt_files() {
        let wav = make_minimal_valid_wav();
        assert_eq!(validate_custom_sound_bytes(&wav).unwrap(), "wav");

        // Reject invalid magic bytes
        assert!(validate_custom_sound_bytes(b"NOT_AN_AUDIO_FILE").is_err());

        // Reject > 5 MiB
        let oversized = vec![0u8; MAX_CUSTOM_SOUND_BYTES + 1];
        assert!(validate_custom_sound_bytes(&oversized).is_err());

        // Reject RIFF header with corrupt body that fails rodio::Decoder
        assert!(validate_custom_sound_bytes(b"RIFF\x00\x00\x00\x00WAVEbad").is_err());
    }
}
