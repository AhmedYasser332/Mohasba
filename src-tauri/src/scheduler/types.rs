use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledAlarmEvent {
    pub alarm_key: String,
    pub source: String,
    pub rule_id: Option<String>,
    pub period_id: Option<String>,
    #[serde(default)]
    pub period_key: Option<String>,
    pub islamic_date: String,
    pub trigger_instant_ms: i64,
    pub original_trigger_instant_ms: i64,
    pub deferred_by_quiet: bool,
    pub deferred_reason: Option<String>,
    pub window_end_instant_ms: Option<i64>,
    pub alert_style: String,
    pub snooze_min: u16,
    pub sound_id: String,
    pub title_ar: String,
    pub body_ar: String,
    pub deep_link_url: String,
    pub only_if_unlogged: bool,
    #[serde(default = "default_target_devices")]
    pub target_devices: String,
    #[serde(default = "default_max_snoozes")]
    pub max_snoozes: Option<u8>,
    #[serde(default)]
    pub follow_up_check_min: Option<u16>,
}

fn default_target_devices() -> String {
    "all".to_string()
}

fn default_max_snoozes() -> Option<u8> {
    Some(3)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayPeriodWindowSummary {
    pub period_id: String,
    pub title: String,
    pub islamic_date: String,
    pub start_instant_ms: i64,
    pub end_instant_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct NativeSchedulerSnapshot {
    pub version: u32,
    pub generated_at_ms: i64,
    pub horizon_days: u32,
    pub iana_timezone: String,
    pub rollover_mode: String,
    pub workspace_epoch: u64,
    pub alarms: Vec<ScheduledAlarmEvent>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSchedulerPayload {
    pub session_epoch: u64,
    pub server_origin: String,
    pub user_id: String,
    #[serde(default)]
    pub completed_period_keys: Vec<String>,
    #[serde(default)]
    pub tray_windows: Vec<TrayPeriodWindowSummary>,
    pub snapshot: NativeSchedulerSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PersistedSnapshotEnvelope {
    pub server_origin: String,
    pub user_id: String,
    pub completed_period_keys: Vec<String>,
    pub tray_windows: Vec<TrayPeriodWindowSummary>,
    pub snapshot: NativeSchedulerSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FiredLedger {
    pub entries: HashMap<String, i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnoozeEntry {
    pub snooze_id: String,
    pub due_ms: i64,
    pub snooze_count: u8,
    #[serde(default = "default_active_alarm_kind")]
    pub kind: ActiveAlarmKind,
    pub event: ScheduledAlarmEvent,
}

fn default_active_alarm_kind() -> ActiveAlarmKind {
    ActiveAlarmKind::Scheduled
}

fn default_origin_source() -> String {
    "custom_rule".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpEntry {
    pub followup_id: String,
    pub origin_alarm_key: String,
    #[serde(default = "default_origin_source")]
    pub origin_source: String,
    pub period_id: Option<String>,
    pub islamic_date: String,
    pub due_ms: i64,
    pub title_ar: String,
    pub body_ar: String,
    pub deep_link_url: String,
    pub sound_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAlarmEntry {
    pub quick_id: String,
    pub label: String,
    pub due_ms: i64,
    pub sound_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActiveAlarmKind {
    Scheduled,
    FollowUp,
    QuickAlarm,
    Test,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActiveAlarmPhase {
    Ringing {
        started_at_ms: i64,
        audio_stopped_at_cap: bool,
    },
    FollowUpConfirming {
        confirming_until_ms: i64,
    },
    FollowUpRinging {
        started_at_ms: i64,
        audio_stopped_at_cap: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveAlarmItem {
    pub instance_id: String,
    pub kind: ActiveAlarmKind,
    pub alarm_key: String,
    pub source: String,
    pub period_id: Option<String>,
    pub period_key: Option<String>,
    pub islamic_date: String,
    pub target_devices: String,
    pub title_ar: String,
    pub body_ar: String,
    pub deep_link_url: String,
    pub sound_id: String,
    pub snooze_min: u16,
    pub snooze_count: u8,
    pub max_snoozes: Option<u8>,
    pub follow_up_check_min: Option<u16>,
    pub only_if_unlogged: bool,
    pub window_end_instant_ms: Option<i64>,
    pub phase: ActiveAlarmPhase,
}

impl ActiveAlarmItem {
    pub fn can_snooze(&self) -> bool {
        if self.kind == ActiveAlarmKind::FollowUp {
            return false;
        }
        match self.max_snoozes {
            None => true,
            Some(max) => self.snooze_count < max,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveAlarmView {
    pub instance_id: String,
    pub kind: ActiveAlarmKind,
    pub title_ar: String,
    pub body_ar: String,
    pub snooze_min: u16,
    pub snooze_count: u8,
    pub max_snoozes: Option<u8>,
    pub can_snooze: bool,
    pub is_follow_up: bool,
    pub follow_up_confirming_until_ms: Option<i64>,
    pub audio_stopped_at_cap: bool,
    pub queued_count: usize,
    pub theme: String,
}

/// Formats canonical snooze-scoped `alarm_key` matching TS & Kotlin `formatAlarmAckKey()`.
pub fn format_alarm_ack_key(base_key: &str, snooze_count: u8) -> String {
    let trimmed = base_key.trim();
    if snooze_count == 0 {
        trimmed.to_string()
    } else {
        format!("{trimmed}:s{snooze_count}")
    }
}

/// Resolves canonical `period_key` (`"{islamicDate}:{periodId}"` or `"{islamicDate}:__nightly_digest__"`).
pub fn resolve_period_key(
    source: &str,
    period_id: Option<&str>,
    islamic_date: &str,
    explicit: Option<&str>,
) -> Option<String> {
    if let Some(pk) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(pk.to_string());
    }
    let date = islamic_date.trim();
    if date.is_empty() {
        return None;
    }
    if source == "nightly_digest" {
        return Some(format!("{date}:__nightly_digest__"));
    }
    period_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|pid| format!("{date}:{pid}"))
}
