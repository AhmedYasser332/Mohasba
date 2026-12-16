pub mod ack_client;
pub mod audio;
pub mod engine;
pub mod presence;
pub mod types;

use crate::fs_atomic::{read_json_or_default, write_bytes_atomic, write_json_atomic};
use crate::prefs::{
    ensure_main_window, save_prefs_to_disk, AppDesktopState, DesktopAction, DesktopPrefs,
    NeutralTrayState, ALARM_POPUP_WINDOW_LABEL, MAIN_WINDOW_LABEL,
};
use crate::scheduler::audio::{
    resolve_sound_paths, validate_custom_sound_bytes, AudioPlayerHandle, MAX_CUSTOM_SOUND_BYTES,
};
use crate::scheduler::engine::{CandidateScope, DirtyFlags, SchedulerCore, SchedulerEffect};
use crate::scheduler::types::{
    ActiveAlarmView, FiredLedger, FollowUpEntry, PersistedSnapshotEnvelope, QuickAlarmEntry,
    SnoozeEntry, SyncSchedulerPayload,
};
use crate::tray::{
    queue_and_emit_desktop_action, refresh_neutral_tray_label_if_needed, refresh_tray_menu,
};
use crate::window_controls::open_for_deep_link;
use chrono::Utc;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc as std_mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tokio::sync::mpsc as tokio_mpsc;

const SNAPSHOT_FILE: &str = "scheduler-snapshot.json";
const FIRED_LEDGER_FILE: &str = "fired-ledger.json";
const SNOOZE_QUEUE_FILE: &str = "snooze-queue.json";
const FOLLOWUP_QUEUE_FILE: &str = "followup-queue.json";
const QUICK_ALARMS_FILE: &str = "quick-alarms.json";

const POPUP_WIDTH: f64 = 420.0;
const POPUP_HEIGHT: f64 = 340.0;

pub const EVENT_ALARM_STATE_CHANGED: &str = "mohasba://alarm-state-changed";
pub const EVENT_PRE_FIRE_REFRESH: &str = "mohasba://pre-fire-refresh";

pub fn ensure_alarm_popup_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != ALARM_POPUP_WINDOW_LABEL {
        return Err(format!(
            "Forbidden: command is restricted to window '{}', got '{}'",
            ALARM_POPUP_WINDOW_LABEL,
            window.label()
        ));
    }
    Ok(())
}

struct PersistPayload {
    snapshot: Option<PersistedSnapshotEnvelope>,
    ledger: Option<FiredLedger>,
    snoozes: Option<Vec<SnoozeEntry>>,
    followups: Option<Vec<FollowUpEntry>>,
    quick_alarms: Option<Vec<QuickAlarmEntry>>,
}

impl PersistPayload {
    fn is_empty(&self) -> bool {
        self.snapshot.is_none()
            && self.ledger.is_none()
            && self.snoozes.is_none()
            && self.followups.is_none()
            && self.quick_alarms.is_none()
    }
}

struct EffectBatch {
    prefs: DesktopPrefs,
    effects: Vec<SchedulerEffect>,
    active_view: Option<ActiveAlarmView>,
    enforce_visible_if_active: bool,
}

#[derive(Clone)]
pub struct SchedulerState {
    core: Arc<Mutex<SchedulerCore>>,
    audio: AudioPlayerHandle,
    persist_tx: std_mpsc::Sender<PersistPayload>,
    effect_tx: tokio_mpsc::UnboundedSender<EffectBatch>,
    app_data_dir: PathBuf,
}

impl SchedulerState {
    pub fn init(app: &AppHandle) -> Self {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("mohasba-desktop"));
        let _ = fs::create_dir_all(&app_data_dir);

        let resource_sounds_dir = resolve_sounds_resource_dir(app);

        let envelope: PersistedSnapshotEnvelope =
            read_json_or_default(&app_data_dir.join(SNAPSHOT_FILE));
        let fired_ledger: FiredLedger = read_json_or_default(&app_data_dir.join(FIRED_LEDGER_FILE));
        let snooze_queue: Vec<SnoozeEntry> =
            read_json_or_default(&app_data_dir.join(SNOOZE_QUEUE_FILE));
        let followup_queue: Vec<FollowUpEntry> =
            read_json_or_default(&app_data_dir.join(FOLLOWUP_QUEUE_FILE));
        let quick_alarms: Vec<QuickAlarmEntry> =
            read_json_or_default(&app_data_dir.join(QUICK_ALARMS_FILE));

        let core = SchedulerCore::from_persisted(
            envelope,
            fired_ledger,
            snooze_queue,
            followup_queue,
            quick_alarms,
        );

        // Single-threaded FIFO persistence worker: enqueued strictly INSIDE `core.lock()` so
        // concurrent ticks and IPC commands can never overwrite disk state out of order.
        let (persist_tx, persist_rx) = std_mpsc::channel::<PersistPayload>();
        let persist_dir = app_data_dir.clone();
        thread::Builder::new()
            .name("mohasba-scheduler-persist".to_string())
            .spawn(move || {
                while let Ok(payload) = persist_rx.recv() {
                    if let Some(ref snap) = payload.snapshot {
                        let _ = write_json_atomic(&persist_dir.join(SNAPSHOT_FILE), snap);
                    }
                    if let Some(ref ledger) = payload.ledger {
                        let _ = write_json_atomic(&persist_dir.join(FIRED_LEDGER_FILE), ledger);
                    }
                    if let Some(ref snoozes) = payload.snoozes {
                        let _ = write_json_atomic(&persist_dir.join(SNOOZE_QUEUE_FILE), snoozes);
                    }
                    if let Some(ref followups) = payload.followups {
                        let _ = write_json_atomic(&persist_dir.join(FOLLOWUP_QUEUE_FILE), followups);
                    }
                    if let Some(ref quick) = payload.quick_alarms {
                        let _ = write_json_atomic(&persist_dir.join(QUICK_ALARMS_FILE), quick);
                    }
                }
            })
            .expect("failed spawning scheduler persistence thread");

        let audio = AudioPlayerHandle::spawn();
        let (effect_tx, mut effect_rx) = tokio_mpsc::unbounded_channel::<EffectBatch>();
        let effect_app = app.clone();
        let effect_audio = audio.clone();
        let effect_res_dir = resource_sounds_dir.clone();
        let effect_data_dir = app_data_dir.clone();

        // Single serialized effect dispatcher: batches are enqueued strictly INSIDE `core.lock()`
        // so StopAudio/HideAlarmPopup from clear_scheduler_state or snooze can never be
        // overwritten by a preempted tick's older PlayAudioLoop/ShowAlarmPopup batch.
        tauri::async_runtime::spawn(async move {
            while let Some(batch) = effect_rx.recv().await {
                let showed_popup = batch
                    .effects
                    .iter()
                    .any(|e| matches!(e, SchedulerEffect::ShowAlarmPopup));
                execute_effects_serialized(
                    &effect_app,
                    &effect_audio,
                    &effect_res_dir,
                    &effect_data_dir,
                    &batch.prefs,
                    batch.effects,
                    batch.active_view.as_ref(),
                );
                if batch.enforce_visible_if_active
                    && batch.active_view.is_some()
                    && !showed_popup
                {
                    ensure_popup_visible_on_main_thread(&effect_app, batch.active_view);
                }
            }
        });

        Self {
            core: Arc::new(Mutex::new(core)),
            audio,
            persist_tx,
            effect_tx,
            app_data_dir,
        }
    }

    pub fn spawn_background_loop(&self, app: AppHandle) {
        let state = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(1));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            // Monotonic instants prevent backward NTP/system clock jumps from freezing tray/ack polling
            let mut last_tray_refresh: Option<Instant> = None;
            let mut last_ack_poll: Option<Instant> = None;
            let ack_poll_in_flight = Arc::new(AtomicBool::new(false));
            let rate_limited_instance: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

            loop {
                ticker.tick().await;
                if app
                    .state::<AppDesktopState>()
                    .is_quitting
                    .load(Ordering::SeqCst)
                {
                    state.audio.stop();
                    break;
                }

                let now_ms = Utc::now().timestamp_millis();
                let now_mono = Instant::now();
                if last_tray_refresh.is_none_or(|prev| now_mono.duration_since(prev) >= Duration::from_secs(60)) {
                    last_tray_refresh = Some(now_mono);
                    refresh_neutral_tray_label_if_needed(&app, now_ms);
                }

                let (prefs, mute_until_ms, mute_just_expired) =
                    read_desktop_prefs_and_reconcile_mute(&app, now_ms);

                // Sample OS presence OUTSIDE `core.lock()` only when `ActiveOnly` & a candidate is due
                let sampled_active = if prefs.presence_mode == crate::prefs::DesktopPresenceMode::ActiveOnly {
                    let needs_probe = state
                        .core
                        .lock()
                        .map(|c| {
                            c.has_due_presence_gated_candidate(
                                now_ms,
                                mute_until_ms,
                                CandidateScope::AllQueues,
                            )
                        })
                        .unwrap_or(false);
                    if needs_probe {
                        let threshold_sec = (prefs.idle_threshold_min.clamp(1, 60) as u64) * 60;
                        tokio::task::spawn_blocking(move || presence::is_user_active(threshold_sec))
                            .await
                            .unwrap_or(true)
                    } else {
                        true
                    }
                } else {
                    true
                };

                {
                    let Ok(mut core) = state.core.lock() else {
                        continue;
                    };
                    let mut effects =
                        core.tick(now_ms, &prefs, mute_until_ms, |_| sampled_active);
                    if mute_just_expired {
                        effects.push(SchedulerEffect::RefreshTrayMenu);
                    }
                    state.enqueue_locked(&mut core, &prefs, effects, true);
                }

                // Cross-device `Synced Dismiss` 3s poller: strictly active while a Desktop `target_devices == "all"`
                // scheduled alarm is actively ringing (0 background traffic otherwise).
                if last_ack_poll.is_none_or(|prev| now_mono.duration_since(prev) >= Duration::from_secs(3)) {
                    let sync_target = state
                        .core
                        .lock()
                        .ok()
                        .and_then(|c| c.active_sync_ack_target());
                    if let Some(target) = sync_target {
                        let is_rate_limited = rate_limited_instance
                            .lock()
                            .ok()
                            .and_then(|g| g.clone())
                            .is_some_and(|id| id == target.instance_id);
                        if !is_rate_limited
                            && ack_poll_in_flight
                                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                                .is_ok()
                        {
                            last_ack_poll = Some(now_mono);
                            let poll_state = state.clone();
                            let poll_app = app.clone();
                            let poll_in_flight = Arc::clone(&ack_poll_in_flight);
                            let poll_rate_limited = Arc::clone(&rate_limited_instance);
                            tauri::async_runtime::spawn(async move {
                                let outcome = ack_client::poll_alarm_ack(
                                    &target.server_origin,
                                    &target.canonical_alarm_key,
                                    target.period_key.as_deref(),
                                )
                                .await;
                                if outcome.rate_limited {
                                    if let Ok(mut guard) = poll_rate_limited.lock() {
                                        *guard = Some(target.instance_id.clone());
                                    }
                                } else if outcome.should_stop_ringing() {
                                    let dismiss_ms = Utc::now().timestamp_millis();
                                    let (dismiss_prefs, _) =
                                        read_desktop_prefs_and_mute_readonly(&poll_app, dismiss_ms);
                                    if let Ok(mut core) = poll_state.core.lock() {
                                        let effects = core.alarm_dismiss_from_remote(
                                            &target.instance_id,
                                            dismiss_ms,
                                            outcome.period_completed,
                                        );
                                        if !effects.is_empty() {
                                            poll_state.enqueue_locked(
                                                &mut core,
                                                &dismiss_prefs,
                                                effects,
                                                false,
                                            );
                                        }
                                    }
                                }
                                poll_in_flight.store(false, Ordering::SeqCst);
                            });
                        }
                    } else if let Ok(mut guard) = rate_limited_instance.lock() {
                        *guard = None;
                    }
                }
            }
        });
    }

    fn enqueue_locked(
        &self,
        core: &mut SchedulerCore,
        prefs: &DesktopPrefs,
        effects: Vec<SchedulerEffect>,
        enforce_visible_if_active: bool,
    ) {
        let dirty = core.dirty.take();
        let persist = extract_persist_payload(core, dirty);
        if !persist.is_empty() {
            let _ = self.persist_tx.send(persist);
        }
        let active_view = core.active_alarm_view(&prefs.theme);
        if !effects.is_empty() || (enforce_visible_if_active && active_view.is_some()) {
            let _ = self.effect_tx.send(EffectBatch {
                prefs: prefs.clone(),
                effects,
                active_view,
                enforce_visible_if_active,
            });
        }
    }

    pub fn stop_audio(&self) {
        self.audio.stop();
    }

    pub fn list_quick_alarms_snapshot(&self) -> Vec<QuickAlarmEntry> {
        self.core
            .lock()
            .map(|c| c.quick_alarms.clone())
            .unwrap_or_default()
    }

    pub fn add_quick_alarm_direct(
        &self,
        app: &AppHandle,
        minutes: u16,
        label: Option<String>,
    ) -> Result<QuickAlarmEntry, String> {
        let now_ms = Utc::now().timestamp_millis();
        let (prefs, _) = read_desktop_prefs_and_mute_readonly(app, now_ms);
        let entry = {
            let mut core = self
                .core
                .lock()
                .map_err(|_| "Scheduler mutex poisoned".to_string())?;
            let entry = core.add_quick_alarm(now_ms, minutes, label);
            self.enqueue_locked(
                &mut core,
                &prefs,
                vec![SchedulerEffect::RefreshTrayMenu],
                false,
            );
            entry
        };
        Ok(entry)
    }

    pub fn cancel_quick_alarm_direct(&self, app: &AppHandle, quick_id: &str) -> Result<bool, String> {
        let now_ms = Utc::now().timestamp_millis();
        let (prefs, _) = read_desktop_prefs_and_mute_readonly(app, now_ms);
        let removed = {
            let mut core = self
                .core
                .lock()
                .map_err(|_| "Scheduler mutex poisoned".to_string())?;
            let removed = core.cancel_quick_alarm(quick_id);
            if removed {
                self.enqueue_locked(
                    &mut core,
                    &prefs,
                    vec![SchedulerEffect::RefreshTrayMenu],
                    false,
                );
            }
            removed
        };
        Ok(removed)
    }

    pub fn dismiss_active_from_window(&self, app: &AppHandle) {
        let now_ms = Utc::now().timestamp_millis();
        let (prefs, _) = read_desktop_prefs_and_mute_readonly(app, now_ms);
        let Ok(mut core) = self.core.lock() else {
            return;
        };
        let effects = core.alarm_dismiss(None, now_ms);
        self.enqueue_locked(&mut core, &prefs, effects, false);
    }

    pub fn emit_active_alarm_theme_update(&self, app: &AppHandle, theme: &str) {
        let view = self
            .core
            .lock()
            .ok()
            .and_then(|c| c.active_alarm_view(theme));
        if view.is_some() {
            let _ = app.emit_to(ALARM_POPUP_WINDOW_LABEL, EVENT_ALARM_STATE_CHANGED, view);
        }
    }
}

fn execute_effects_serialized(
    app: &AppHandle,
    audio: &AudioPlayerHandle,
    resource_sounds_dir: &Path,
    app_data_dir: &Path,
    prefs: &DesktopPrefs,
    effects: Vec<SchedulerEffect>,
    active_view: Option<&ActiveAlarmView>,
) {
    for effect in effects {
        match effect {
            SchedulerEffect::PlayAudioOnce { sound_id } => {
                if let Some((primary, fallback)) = resolve_sound_paths(
                    &sound_id,
                    resource_sounds_dir,
                    app_data_dir,
                    prefs.custom_sound_file.as_deref(),
                ) {
                    // Gentle one-shot chimes use fade_in_sec = 0 so short natural sounds stay audible
                    audio.play_once(primary, fallback, prefs.volume_percent, 0);
                }
            }
            SchedulerEffect::PlayAudioLoop { sound_id, max_sec } => {
                if let Some((primary, fallback)) = resolve_sound_paths(
                    &sound_id,
                    resource_sounds_dir,
                    app_data_dir,
                    prefs.custom_sound_file.as_deref(),
                ) {
                    audio.play_loop(
                        primary,
                        fallback,
                        prefs.volume_percent,
                        prefs.fade_in_sec,
                        max_sec,
                    );
                }
            }
            SchedulerEffect::StopAudio => {
                audio.stop();
            }
            SchedulerEffect::ShowAlarmPopup => {
                show_alarm_popup_on_main_thread(app, active_view.cloned());
            }
            SchedulerEffect::HideAlarmPopup => {
                hide_alarm_popup_on_main_thread(app);
            }
            SchedulerEffect::SendOsToast { title, body } => {
                let _ = app.notification().builder().title(title).body(body).show();
            }
            SchedulerEffect::EmitPreFireRefresh => {
                let _ = app.emit_to(MAIN_WINDOW_LABEL, EVENT_PRE_FIRE_REFRESH, ());
            }
            SchedulerEffect::UpdateTrayLabel(label) => {
                let desktop_state = app.state::<AppDesktopState>();
                let has_neutral = desktop_state
                    .tray_neutral_state
                    .lock()
                    .map(|g| g.is_some())
                    .unwrap_or(false);
                if !has_neutral {
                    if let Ok(mut guard) = desktop_state.tray_status_label.lock() {
                        *guard = label;
                    }
                    refresh_tray_menu(app);
                }
            }
            SchedulerEffect::RefreshTrayMenu => {
                refresh_tray_menu(app);
            }
            SchedulerEffect::OpenMainDeepLink(url) => {
                open_for_deep_link(app, &url);
                queue_and_emit_desktop_action(
                    app,
                    DesktopAction {
                        kind: "open_deep_link".to_string(),
                        deep_link_url: Some(url),
                    },
                );
            }
            SchedulerEffect::PostAlarmAck {
                server_origin,
                alarm_key,
                action,
            } => {
                tauri::async_runtime::spawn(async move {
                    ack_client::post_alarm_ack(&server_origin, &alarm_key, &action).await;
                });
            }
        }
    }
}

fn resolve_sounds_resource_dir(app: &AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("sounds").join("natural");
        if bundled.is_dir() {
            return bundled;
        }
    }
    let dev_candidates = [
        PathBuf::from("public/sounds/natural"),
        PathBuf::from("../public/sounds/natural"),
    ];
    for candidate in dev_candidates {
        if candidate.is_dir() {
            return candidate;
        }
    }
    PathBuf::from("sounds/natural")
}

fn read_desktop_prefs_and_mute_readonly(
    app: &AppHandle,
    now_ms: i64,
) -> (DesktopPrefs, Option<i64>) {
    let state = app.state::<AppDesktopState>();
    let prefs = state.prefs.lock().map(|g| g.clone()).unwrap_or_default();
    let mute = state
        .mute_until_ms
        .lock()
        .ok()
        .and_then(|g| (*g).filter(|until| *until > now_ms));
    (prefs, mute)
}

fn read_desktop_prefs_and_reconcile_mute(
    app: &AppHandle,
    now_ms: i64,
) -> (DesktopPrefs, Option<i64>, bool) {
    let state = app.state::<AppDesktopState>();
    let prefs = state.prefs.lock().map(|g| g.clone()).unwrap_or_default();
    let mut mute_just_expired = false;
    let mute = match state.mute_until_ms.lock() {
        Ok(mut guard) => match *guard {
            Some(until) if until <= now_ms => {
                *guard = None;
                mute_just_expired = true;
                None
            }
            other => other,
        },
        Err(_) => None,
    };
    (prefs, mute, mute_just_expired)
}

fn extract_persist_payload(core: &SchedulerCore, dirty: DirtyFlags) -> PersistPayload {
    PersistPayload {
        snapshot: dirty.snapshot.then(|| core.envelope.clone()),
        ledger: dirty.ledger.then(|| core.fired_ledger.clone()),
        snoozes: dirty.snoozes.then(|| core.snooze_queue.clone()),
        followups: dirty.followups.then(|| core.followup_queue.clone()),
        quick_alarms: dirty.quick_alarms.then(|| core.quick_alarms.clone()),
    }
}

fn ensure_or_create_alarm_popup_inner(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(win) = app.get_webview_window(ALARM_POPUP_WINDOW_LABEL) {
        return Some(win);
    }
    WebviewWindowBuilder::new(
        app,
        ALARM_POPUP_WINDOW_LABEL,
        WebviewUrl::App("alarm-popup.html".into()),
    )
    .title("منبّه المحاسبة")
    .inner_size(POPUP_WIDTH, POPUP_HEIGHT)
    .resizable(false)
    .always_on_top(true)
    .decorations(false)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .build()
    .ok()
}

fn position_popup_bottom_right(app: &AppHandle, popup: &WebviewWindow) {
    let Ok(Some(monitor)) = app.primary_monitor() else {
        return;
    };
    let wa = monitor.work_area();
    let popup_size = popup
        .outer_size()
        .unwrap_or(tauri::PhysicalSize::new(POPUP_WIDTH as u32, POPUP_HEIGHT as u32));
    let margin = (18.0 * monitor.scale_factor()).round() as i32;
    let x = wa.position.x + (wa.size.width as i32) - (popup_size.width as i32) - margin;
    let y = wa.position.y + (wa.size.height as i32) - (popup_size.height as i32) - margin;
    let _ = popup.set_position(PhysicalPosition::new(x.max(wa.position.x), y.max(wa.position.y)));
}

/// Creates `alarm-popup` on the Tokio worker thread if missing (NEVER inside `run_on_main_thread`,
/// which deadlocks Windows WebView2), then positions & reveals it non-activating on the main thread.
fn show_alarm_popup_on_main_thread(app: &AppHandle, active_view: Option<ActiveAlarmView>) {
    if app.get_webview_window(ALARM_POPUP_WINDOW_LABEL).is_none() {
        let _ = ensure_or_create_alarm_popup_inner(app);
    }
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(popup) = app_handle.get_webview_window(ALARM_POPUP_WINDOW_LABEL) {
            show_existing_alarm_popup_inner(&app_handle, &popup, active_view);
        }
    });
}

fn ensure_popup_visible_on_main_thread(app: &AppHandle, active_view: Option<ActiveAlarmView>) {
    if app.get_webview_window(ALARM_POPUP_WINDOW_LABEL).is_none() {
        let _ = ensure_or_create_alarm_popup_inner(app);
    }
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(popup) = app_handle.get_webview_window(ALARM_POPUP_WINDOW_LABEL) {
            if !popup.is_visible().unwrap_or(false) {
                show_existing_alarm_popup_inner(&app_handle, &popup, active_view);
            }
        }
    });
}

fn show_existing_alarm_popup_inner(
    app: &AppHandle,
    popup: &WebviewWindow,
    active_view: Option<ActiveAlarmView>,
) {
    position_popup_bottom_right(app, popup);

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            SWP_SHOWWINDOW, SW_SHOWNOACTIVATE,
        };
        if let Ok(hwnd) = popup.hwnd() {
            // SAFETY: `hwnd.0` is a live top-level Win32 `HWND` owned by `popup` on the main UI
            // thread, and `ShowWindow`/`SetWindowPos` are invoked strictly with no-activate flags.
            unsafe {
                ShowWindow(hwnd.0 as _, SW_SHOWNOACTIVATE);
                SetWindowPos(
                    hwnd.0 as _,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                );
            }
        } else {
            let _ = popup.show();
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = popup.set_always_on_top(true);
        let _ = popup.show();
    }

    let _ = app.emit_to(ALARM_POPUP_WINDOW_LABEL, EVENT_ALARM_STATE_CHANGED, active_view);
}

fn hide_alarm_popup_on_main_thread(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(popup) = app_handle.get_webview_window(ALARM_POPUP_WINDOW_LABEL) {
            let _ = popup.hide();
        }
        let _ = app_handle.emit_to(
            ALARM_POPUP_WINDOW_LABEL,
            EVENT_ALARM_STATE_CHANGED,
            Option::<ActiveAlarmView>::None,
        );
    });
}

// ---------------------------------------------------------------------------
// Main-Window-Only Tauri Commands (`ensure_main_window`)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn scheduler_set_server_origin(
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
    server_origin: Option<String>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let mut core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    core.set_server_origin(server_origin);
    Ok(())
}

#[tauri::command]
pub fn get_scheduler_session_epoch(
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
) -> Result<u64, String> {
    ensure_main_window(&window)?;
    let core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    Ok(core.session_epoch)
}

#[tauri::command]
pub async fn sync_scheduler_snapshot(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
    payload: SyncSchedulerPayload,
) -> Result<u64, String> {
    ensure_main_window(&window)?;
    let now_ms = Utc::now().timestamp_millis();
    let (prefs, mute_until_ms) = read_desktop_prefs_and_mute_readonly(&app, now_ms);

    let sampled_active = if prefs.presence_mode == crate::prefs::DesktopPresenceMode::ActiveOnly {
        let needs_probe = scheduler
            .core
            .lock()
            .map(|c| {
                c.has_due_presence_gated_candidate(
                    now_ms,
                    mute_until_ms,
                    CandidateScope::SnapshotOnly,
                )
            })
            .unwrap_or(false);
        if needs_probe {
            let threshold_sec = (prefs.idle_threshold_min.clamp(1, 60) as u64) * 60;
            tokio::task::spawn_blocking(move || presence::is_user_active(threshold_sec))
                .await
                .unwrap_or(true)
        } else {
            true
        }
    } else {
        true
    };

    let mut core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    let effects = core.sync_snapshot(payload, now_ms, &prefs, mute_until_ms, |_| sampled_active)?;
    let epoch = core.session_epoch;
    scheduler.enqueue_locked(&mut core, &prefs, effects, false);
    Ok(epoch)
}

#[tauri::command]
pub fn clear_scheduler_state(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
) -> Result<u64, String> {
    ensure_main_window(&window)?;
    let now_ms = Utc::now().timestamp_millis();
    let (prefs, _) = read_desktop_prefs_and_mute_readonly(&app, now_ms);

    let mut core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    let (new_epoch, mut effects) = core.clear_state();
    // Reset neutral tray state to Locked on logout / origin switch so no prior user status lingers.
    let desktop_state = app.state::<AppDesktopState>();
    if let Ok(mut neutral_guard) = desktop_state.tray_neutral_state.lock() {
        *neutral_guard = Some(NeutralTrayState::default());
    }
    if let Ok(mut label_guard) = desktop_state.tray_status_label.lock() {
        *label_guard = crate::tray::TRAY_TITLE_BASE.to_string();
    }
    effects.push(SchedulerEffect::RefreshTrayMenu);
    scheduler.enqueue_locked(&mut core, &prefs, effects, false);
    Ok(new_epoch)
}

#[tauri::command]
pub fn quick_alarm_add(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
    minutes: u16,
    label: Option<String>,
) -> Result<QuickAlarmEntry, String> {
    ensure_main_window(&window)?;
    scheduler.add_quick_alarm_direct(&app, minutes, label)
}

#[tauri::command]
pub fn quick_alarm_cancel(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
    quick_id: String,
) -> Result<bool, String> {
    ensure_main_window(&window)?;
    scheduler.cancel_quick_alarm_direct(&app, &quick_id)
}

#[tauri::command]
pub fn quick_alarm_list(
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
) -> Result<Vec<QuickAlarmEntry>, String> {
    ensure_main_window(&window)?;
    Ok(scheduler.list_quick_alarms_snapshot())
}

#[tauri::command]
pub fn test_alarm_trigger(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
    alert_style: String,
    sound_id: String,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let now_ms = Utc::now().timestamp_millis();
    let (prefs, _) = read_desktop_prefs_and_mute_readonly(&app, now_ms);

    let mut core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    let effects = core.trigger_test_alarm(now_ms, &alert_style, &sound_id);
    scheduler.enqueue_locked(&mut core, &prefs, effects, false);
    Ok(())
}

#[tauri::command]
pub async fn custom_sound_pick(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
) -> Result<Option<String>, String> {
    ensure_main_window(&window)?;
    let app_clone = app.clone();
    let app_data_dir = scheduler.app_data_dir.clone();

    let picked_filename = tokio::task::spawn_blocking(move || -> Result<Option<String>, String> {
        let selected = app_clone
            .dialog()
            .file()
            .set_title("اختر ملف صوت محلي للمنبه (WAV / OGG / MP3)")
            .add_filter("Audio Files", &["wav", "ogg", "mp3"])
            .blocking_pick_file();

        let Some(file_path) = selected else {
            return Ok(None);
        };
        let path = file_path
            .into_path()
            .map_err(|e| format!("تعذر قراءة مسار الملف المختار: {e}"))?;

        let meta = fs::metadata(&path).map_err(|e| format!("تعذر فحص حجم الملف الصوتي: {e}"))?;
        if meta.len() > MAX_CUSTOM_SOUND_BYTES as u64 {
            return Err("حجم الملف الصوتي يتجاوز الحد الأقصى المسموح (5 ميجابايت).".to_string());
        }

        let bytes = fs::read(&path).map_err(|e| format!("تعذر قراءة الملف الصوتي: {e}"))?;
        let ext = validate_custom_sound_bytes(&bytes)?;
        let filename = format!("custom-sound.{ext}");
        let target = app_data_dir.join(&filename);
        write_bytes_atomic(&target, &bytes)?;

        for other_ext in ["wav", "ogg", "mp3"] {
            if other_ext != ext {
                let _ = fs::remove_file(app_data_dir.join(format!("custom-sound.{other_ext}")));
            }
        }
        Ok(Some(filename))
    })
    .await
    .map_err(|e| format!("Custom sound task panicked: {e}"))??;

    if let Some(ref filename) = picked_filename {
        let app_for_save = app.clone();
        let filename_for_save = filename.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let desktop_state = app_for_save.state::<AppDesktopState>();
            let _disk_guard = desktop_state
                .prefs_disk_lock
                .lock()
                .map_err(|_| "prefs_disk_lock mutex poisoned".to_string())?;
            let mut updated = {
                let guard = desktop_state
                    .prefs
                    .lock()
                    .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?;
                guard.clone()
            };
            updated.custom_sound_file = Some(filename_for_save.clone());
            save_prefs_to_disk(&app_for_save, &updated)?;
            let mut guard = desktop_state
                .prefs
                .lock()
                .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?;
            guard.custom_sound_file = Some(filename_for_save);
            Ok(())
        })
        .await
        .map_err(|e| format!("Failed saving custom sound prefs: {e}"))??;
    }

    Ok(picked_filename)
}

#[tauri::command]
pub fn custom_sound_clear(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    for ext in ["wav", "ogg", "mp3"] {
        let _ = fs::remove_file(scheduler.app_data_dir.join(format!("custom-sound.{ext}")));
    }
    let desktop_state = app.state::<AppDesktopState>();
    let _disk_guard = desktop_state
        .prefs_disk_lock
        .lock()
        .map_err(|_| "prefs_disk_lock mutex poisoned".to_string())?;
    let mut prefs = desktop_state
        .prefs
        .lock()
        .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?;
    let mut updated = prefs.clone();
    updated.custom_sound_file = None;
    save_prefs_to_disk(&app, &updated)?;
    *prefs = updated;
    Ok(())
}

// ---------------------------------------------------------------------------
// Alarm-Popup-Window-Only Tauri Commands (`ensure_alarm_popup_window`)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_active_alarm(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
) -> Result<Option<ActiveAlarmView>, String> {
    ensure_alarm_popup_window(&window)?;
    let now_ms = Utc::now().timestamp_millis();
    let (prefs, _) = read_desktop_prefs_and_mute_readonly(&app, now_ms);
    let core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    Ok(core.active_alarm_view(&prefs.theme))
}

#[tauri::command]
pub fn alarm_snooze(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
    instance_id: Option<String>,
) -> Result<Option<ActiveAlarmView>, String> {
    ensure_alarm_popup_window(&window)?;
    let now_ms = Utc::now().timestamp_millis();
    let (prefs, _) = read_desktop_prefs_and_mute_readonly(&app, now_ms);

    let mut core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    let effects = core.alarm_snooze(instance_id.as_deref(), now_ms)?;
    let view = core.active_alarm_view(&prefs.theme);
    scheduler.enqueue_locked(&mut core, &prefs, effects, false);
    Ok(view)
}

#[tauri::command]
pub fn alarm_dismiss(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
    instance_id: Option<String>,
) -> Result<Option<ActiveAlarmView>, String> {
    ensure_alarm_popup_window(&window)?;
    let now_ms = Utc::now().timestamp_millis();
    let (prefs, _) = read_desktop_prefs_and_mute_readonly(&app, now_ms);

    let mut core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    let effects = core.alarm_dismiss(instance_id.as_deref(), now_ms);
    let view = core.active_alarm_view(&prefs.theme);
    scheduler.enqueue_locked(&mut core, &prefs, effects, false);
    Ok(view)
}

#[tauri::command]
pub fn alarm_open_main(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
    instance_id: Option<String>,
) -> Result<Option<ActiveAlarmView>, String> {
    ensure_alarm_popup_window(&window)?;
    let now_ms = Utc::now().timestamp_millis();
    let (prefs, _) = read_desktop_prefs_and_mute_readonly(&app, now_ms);

    let mut core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    let effects = core.alarm_open_main(instance_id.as_deref(), now_ms);
    let view = core.active_alarm_view(&prefs.theme);
    scheduler.enqueue_locked(&mut core, &prefs, effects, false);
    Ok(view)
}

#[tauri::command]
pub fn alarm_confirm_followup(
    app: AppHandle,
    window: WebviewWindow,
    scheduler: State<'_, SchedulerState>,
    instance_id: Option<String>,
) -> Result<Option<ActiveAlarmView>, String> {
    ensure_alarm_popup_window(&window)?;
    let now_ms = Utc::now().timestamp_millis();
    let (prefs, _) = read_desktop_prefs_and_mute_readonly(&app, now_ms);

    let mut core = scheduler
        .core
        .lock()
        .map_err(|_| "Scheduler mutex poisoned".to_string())?;
    let effects = core.alarm_confirm_followup(instance_id.as_deref(), now_ms);
    let view = core.active_alarm_view(&prefs.theme);
    scheduler.enqueue_locked(&mut core, &prefs, effects, false);
    Ok(view)
}
