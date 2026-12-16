use crate::prefs::{DesktopPrefs, DesktopPresenceMode};
use crate::scheduler::types::{
    format_alarm_ack_key, resolve_period_key, ActiveAlarmItem, ActiveAlarmKind, ActiveAlarmPhase,
    ActiveAlarmView, FiredLedger, FollowUpEntry, PersistedSnapshotEnvelope, QuickAlarmEntry,
    ScheduledAlarmEvent, SnoozeEntry, SyncSchedulerPayload,
};
use std::collections::{HashSet, VecDeque};
use uuid::Uuid;

pub const GRACE_WINDOW_MS: i64 = 15 * 60 * 1000; // 15 minutes
pub const AUDIO_LOOP_CAP_MS: i64 = 180 * 1000; // 3 minutes
pub const FOLLOWUP_CONFIRM_WINDOW_MS: i64 = 60 * 1000; // 60 seconds
pub const PRE_FIRE_LEAD_MS: i64 = 60 * 1000; // 60 seconds
pub const LEDGER_RETENTION_MS: i64 = 21 * 86_400 * 1000; // 21 days
pub const MISSED_SUMMARY_DEBOUNCE_MS: i64 = 3 * 1000;
pub const STALE_SNAPSHOT_THRESHOLD_MS: i64 = 24 * 3600 * 1000;
pub const STALE_WARN_COOLDOWN_MS: i64 = 12 * 3600 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CandidateScope {
    SnapshotOnly,
    AllQueues,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SchedulerEffect {
    PlayAudioOnce {
        sound_id: String,
    },
    PlayAudioLoop {
        sound_id: String,
        max_sec: u64,
    },
    StopAudio,
    ShowAlarmPopup,
    HideAlarmPopup,
    SendOsToast {
        title: String,
        body: String,
    },
    EmitPreFireRefresh,
    UpdateTrayLabel(String),
    RefreshTrayMenu,
    OpenMainDeepLink(String),
    PostAlarmAck {
        server_origin: String,
        alarm_key: String,
        action: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveSyncAckTarget {
    pub instance_id: String,
    pub server_origin: String,
    pub canonical_alarm_key: String,
    pub period_key: Option<String>,
}

#[derive(Debug, Default)]
pub struct DirtyFlags {
    pub snapshot: bool,
    pub ledger: bool,
    pub snoozes: bool,
    pub followups: bool,
    pub quick_alarms: bool,
}

impl DirtyFlags {
    pub fn mark_all(&mut self) {
        self.snapshot = true;
        self.ledger = true;
        self.snoozes = true;
        self.followups = true;
        self.quick_alarms = true;
    }

    pub fn take(&mut self) -> Self {
        std::mem::take(self)
    }
}

pub struct SchedulerCore {
    pub session_epoch: u64,
    pub active_server_origin: Option<String>,
    pub envelope: PersistedSnapshotEnvelope,
    pub fired_ledger: FiredLedger,
    pub snooze_queue: Vec<SnoozeEntry>,
    pub followup_queue: Vec<FollowUpEntry>,
    pub quick_alarms: Vec<QuickAlarmEntry>,
    pub active_queue: VecDeque<ActiveAlarmItem>,
    pub dirty: DirtyFlags,
    missed_during_sleep_count: u32,
    missed_first_recorded_ms: Option<i64>,
    pre_fire_notified: HashSet<String>,
    last_stale_warn_ms: Option<i64>,
    last_tray_window_key: Option<String>,
}

impl Default for SchedulerCore {
    fn default() -> Self {
        Self {
            session_epoch: 1,
            active_server_origin: None,
            envelope: PersistedSnapshotEnvelope::default(),
            fired_ledger: FiredLedger::default(),
            snooze_queue: Vec::new(),
            followup_queue: Vec::new(),
            quick_alarms: Vec::new(),
            active_queue: VecDeque::new(),
            dirty: DirtyFlags::default(),
            missed_during_sleep_count: 0,
            missed_first_recorded_ms: None,
            pre_fire_notified: HashSet::new(),
            last_stale_warn_ms: None,
            last_tray_window_key: None,
        }
    }
}

fn is_completed_in_set(
    source: &str,
    period_id: Option<&str>,
    islamic_date: &str,
    completed: &HashSet<&str>,
) -> bool {
    if source == "nightly_digest" {
        let key = format!("{islamic_date}:__nightly_digest__");
        return completed.contains(key.as_str());
    }
    if let Some(pid) = period_id {
        let key = format!("{islamic_date}:{pid}");
        return completed.contains(key.as_str());
    }
    false
}

impl SchedulerCore {
    pub fn from_persisted(
        envelope: PersistedSnapshotEnvelope,
        fired_ledger: FiredLedger,
        snooze_queue: Vec<SnoozeEntry>,
        followup_queue: Vec<FollowUpEntry>,
        quick_alarms: Vec<QuickAlarmEntry>,
    ) -> Self {
        let active_origin = if envelope.server_origin.trim().is_empty() {
            None
        } else {
            Some(envelope.server_origin.clone())
        };
        Self {
            session_epoch: 1,
            active_server_origin: active_origin,
            envelope,
            fired_ledger,
            snooze_queue,
            followup_queue,
            quick_alarms,
            ..Self::default()
        }
    }

    pub fn active_alarm_view(&self, theme: &str) -> Option<ActiveAlarmView> {
        let front = self.active_queue.front()?;
        let (is_follow_up, follow_up_confirming_until_ms, audio_stopped_at_cap) = match front.phase
        {
            ActiveAlarmPhase::Ringing {
                audio_stopped_at_cap,
                ..
            } => (false, None, audio_stopped_at_cap),
            ActiveAlarmPhase::FollowUpConfirming {
                confirming_until_ms,
            } => (true, Some(confirming_until_ms), false),
            ActiveAlarmPhase::FollowUpRinging {
                audio_stopped_at_cap,
                ..
            } => (true, None, audio_stopped_at_cap),
        };
        Some(ActiveAlarmView {
            instance_id: front.instance_id.clone(),
            kind: front.kind.clone(),
            title_ar: front.title_ar.clone(),
            body_ar: front.body_ar.clone(),
            snooze_min: front.snooze_min,
            snooze_count: front.snooze_count,
            max_snoozes: front.max_snoozes,
            can_snooze: front.can_snooze(),
            is_follow_up,
            follow_up_confirming_until_ms,
            audio_stopped_at_cap,
            queued_count: self.active_queue.len().saturating_sub(1),
            theme: theme.to_string(),
        })
    }

    pub fn has_active_alarm(&self) -> bool {
        !self.active_queue.is_empty()
    }

    pub fn set_server_origin(&mut self, server_origin: Option<String>) {
        let normalized = server_origin
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        match normalized {
            Some(origin) => {
                // Never mask a persisted envelope's origin mismatch — let `sync_snapshot` force a clean wipe.
                if self.envelope.server_origin.is_empty() || self.envelope.server_origin == origin {
                    self.active_server_origin = Some(origin);
                }
            }
            None => {
                self.active_server_origin = None;
            }
        }
    }

    /// Returns the active ringing alarm's cross-device `Synced Dismiss` polling target
    /// strictly when a `Scheduled` alarm with `target_devices == "all"` is actively ringing
    /// and a valid `active_server_origin` is configured.
    pub fn active_sync_ack_target(&self) -> Option<ActiveSyncAckTarget> {
        let front = self.active_queue.front()?;
        if front.kind != ActiveAlarmKind::Scheduled || front.target_devices != "all" {
            return None;
        }
        if !matches!(front.phase, ActiveAlarmPhase::Ringing { .. }) {
            return None;
        }
        let server_origin = self
            .active_server_origin
            .as_deref()
            .filter(|s| !s.trim().is_empty())?
            .to_string();
        let canonical_alarm_key = format_alarm_ack_key(&front.alarm_key, front.snooze_count);
        let period_key = resolve_period_key(
            &front.source,
            front.period_id.as_deref(),
            &front.islamic_date,
            front.period_key.as_deref(),
        );
        Some(ActiveSyncAckTarget {
            instance_id: front.instance_id.clone(),
            server_origin,
            canonical_alarm_key,
            period_key,
        })
    }

    /// Cheap lock-scoped pre-check so `mod.rs` only runs OS presence sampling (outside `core.lock()`)
    /// when `presence_mode == ActiveOnly`, unmuted, and at least one presence-gated alarm is actually due.
    pub fn has_due_presence_gated_candidate(
        &self,
        now_ms: i64,
        mute_until_ms: Option<i64>,
        scope: CandidateScope,
    ) -> bool {
        if mute_until_ms.is_some_and(|until| now_ms < until) {
            return false;
        }
        let has_due_snapshot = self.envelope.snapshot.alarms.iter().any(|ev| {
            ev.trigger_instant_ms <= now_ms
                && now_ms.saturating_sub(ev.trigger_instant_ms) <= GRACE_WINDOW_MS
                && ev.target_devices != "mobile"
                && !self.fired_ledger.entries.contains_key(&ev.alarm_key)
                && ev.window_end_instant_ms.is_none_or(|e| now_ms <= e)
        });
        if has_due_snapshot || scope == CandidateScope::SnapshotOnly {
            return has_due_snapshot;
        }
        let has_due_snooze = self.snooze_queue.iter().any(|sn| {
            sn.due_ms <= now_ms
                && now_ms.saturating_sub(sn.due_ms) <= GRACE_WINDOW_MS
                && !matches!(sn.kind, ActiveAlarmKind::QuickAlarm | ActiveAlarmKind::Test)
                && sn.event.target_devices != "mobile"
                && sn.event.window_end_instant_ms.is_none_or(|e| now_ms <= e)
        });
        let has_due_followup = self.followup_queue.iter().any(|fu| {
            fu.due_ms <= now_ms && now_ms.saturating_sub(fu.due_ms) <= GRACE_WINDOW_MS
        });
        has_due_snooze || has_due_followup
    }

    /// Bumps monotonic `session_epoch`, wipes all account-scoped scheduler state (including
    /// `fired-ledger.json` and active ringing popup), and returns `(new_epoch, effects)`.
    pub fn clear_state(&mut self) -> (u64, Vec<SchedulerEffect>) {
        self.session_epoch = self.session_epoch.saturating_add(1);
        self.active_server_origin = None;
        self.envelope = PersistedSnapshotEnvelope::default();
        self.fired_ledger = FiredLedger::default();
        self.snooze_queue.clear();
        self.followup_queue.clear();
        self.quick_alarms.clear();
        self.active_queue.clear();
        self.pre_fire_notified.clear();
        self.missed_during_sleep_count = 0;
        self.missed_first_recorded_ms = None;
        self.last_stale_warn_ms = None;
        self.last_tray_window_key = None;
        self.dirty.mark_all();

        (
            self.session_epoch,
            vec![
                SchedulerEffect::StopAudio,
                SchedulerEffect::HideAlarmPopup,
                SchedulerEffect::UpdateTrayLabel("جدول المحاسبة".to_string()),
            ],
        )
    }

    /// Validates `session_epoch` & `server_origin`, evaluates any due-and-unfired alarms in the
    /// PREVIOUS snapshot at `now_ms` BEFORE swapping (so 15-minute grace alarms never vanish),
    /// then swaps in the new snapshot and suppresses explicitly completed periods across queues.
    pub fn sync_snapshot<F>(
        &mut self,
        payload: SyncSchedulerPayload,
        now_ms: i64,
        prefs: &DesktopPrefs,
        mute_until_ms: Option<i64>,
        mut is_user_active: F,
    ) -> Result<Vec<SchedulerEffect>, String>
    where
        F: FnMut(u64) -> bool,
    {
        if payload.session_epoch != self.session_epoch {
            return Err(format!(
                "Stale scheduler session_epoch {} (expected {})",
                payload.session_epoch, self.session_epoch
            ));
        }
        let incoming_origin = payload.server_origin.trim().to_string();
        if incoming_origin.is_empty() {
            return Err("server_origin is required".to_string());
        }
        if let Some(ref current_origin) = self.active_server_origin {
            if current_origin != &incoming_origin {
                return Err("server_origin mismatch — call clear_scheduler_state first".to_string());
            }
        }
        if !self.envelope.user_id.trim().is_empty()
            && !payload.user_id.trim().is_empty()
            && self.envelope.user_id != payload.user_id
        {
            return Err("user_id mismatch — call clear_scheduler_state first".to_string());
        }

        let mut effects = Vec::new();

        // Pre-swap grace evaluation on OLD snapshot at `now_ms` (using incoming completedPeriodKeys
        // so already-completed periods don't falsely ring during the swap).
        if !self.envelope.snapshot.alarms.is_empty() {
            let incoming_completed: HashSet<&str> = payload
                .completed_period_keys
                .iter()
                .map(|s| s.as_str())
                .collect();
            let mut cached_active: Option<bool> = None;
            self.evaluate_snapshot_alarms_at(
                now_ms,
                prefs,
                mute_until_ms,
                &incoming_completed,
                &mut cached_active,
                &mut is_user_active,
                &mut effects,
            );
        }

        // Swap in new snapshot envelope
        self.active_server_origin = Some(incoming_origin.clone());
        self.envelope = PersistedSnapshotEnvelope {
            server_origin: incoming_origin,
            user_id: payload.user_id,
            completed_period_keys: payload.completed_period_keys,
            tray_windows: payload.tray_windows,
            snapshot: payload.snapshot,
        };
        self.dirty.snapshot = true;

        // Positive suppression strictly when period key is EXPLICITLY present in completedPeriodKeys
        let completed_owned: Vec<String> = self.envelope.completed_period_keys.clone();
        let completed_set: HashSet<&str> = completed_owned.iter().map(|s| s.as_str()).collect();

        let prev_fu_len = self.followup_queue.len();
        self.followup_queue.retain(|fu| {
            !is_completed_in_set(
                &fu.origin_source,
                fu.period_id.as_deref(),
                &fu.islamic_date,
                &completed_set,
            )
        });
        if self.followup_queue.len() != prev_fu_len {
            self.dirty.followups = true;
        }

        let prev_sn_len = self.snooze_queue.len();
        self.snooze_queue.retain(|sn| {
            !(sn.event.only_if_unlogged
                && is_completed_in_set(
                    &sn.event.source,
                    sn.event.period_id.as_deref(),
                    &sn.event.islamic_date,
                    &completed_set,
                ))
        });
        if self.snooze_queue.len() != prev_sn_len {
            self.dirty.snoozes = true;
        }

        // Also suppress any matching `only_if_unlogged` or `FollowUp` item currently in `active_queue`
        let was_front_removed = self.active_queue.front().is_some_and(|item| {
            (item.kind == ActiveAlarmKind::FollowUp || item.only_if_unlogged)
                && is_completed_in_set(
                    &item.source,
                    item.period_id.as_deref(),
                    &item.islamic_date,
                    &completed_set,
                )
        });
        self.active_queue.retain(|item| {
            !((item.kind == ActiveAlarmKind::FollowUp || item.only_if_unlogged)
                && is_completed_in_set(
                    &item.source,
                    item.period_id.as_deref(),
                    &item.islamic_date,
                    &completed_set,
                ))
        });
        if was_front_removed {
            effects.push(SchedulerEffect::StopAudio);
            self.start_front_or_hide(now_ms, &mut effects);
        }

        if let Some(label) = self.compute_tray_label_if_changed(now_ms) {
            effects.push(SchedulerEffect::UpdateTrayLabel(label));
        }

        Ok(effects)
    }

    pub fn add_quick_alarm(
        &mut self,
        now_ms: i64,
        minutes: u16,
        label: Option<String>,
    ) -> QuickAlarmEntry {
        let clamped_min = minutes.clamp(1, 240);
        let entry = QuickAlarmEntry {
            quick_id: Uuid::new_v4().to_string(),
            label: label
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("منبّه سريع ({clamped_min} د)")),
            due_ms: now_ms.saturating_add((clamped_min as i64).saturating_mul(60_000)),
            sound_id: "water_drop".to_string(),
        };
        self.quick_alarms.push(entry.clone());
        self.dirty.quick_alarms = true;
        entry
    }

    pub fn cancel_quick_alarm(&mut self, quick_id: &str) -> bool {
        let before = self.quick_alarms.len();
        self.quick_alarms.retain(|q| q.quick_id != quick_id);
        if self.quick_alarms.len() != before {
            self.dirty.quick_alarms = true;
            true
        } else {
            false
        }
    }

    pub fn trigger_test_alarm(
        &mut self,
        now_ms: i64,
        alert_style: &str,
        sound_id: &str,
    ) -> Vec<SchedulerEffect> {
        let mut effects = Vec::new();
        if alert_style == "gentle" {
            if !self.is_front_audio_actively_ringing() {
                effects.push(SchedulerEffect::PlayAudioOnce {
                    sound_id: sound_id.to_string(),
                });
            }
            effects.push(SchedulerEffect::SendOsToast {
                title: "تجربة التذكير الهادئ".to_string(),
                body: "هكذا سيظهر التذكير الهادئ على سطح المكتب دون مقاطعة عملك.".to_string(),
            });
            return effects;
        }

        let item = ActiveAlarmItem {
            instance_id: Uuid::new_v4().to_string(),
            kind: ActiveAlarmKind::Test,
            alarm_key: format!("test:{now_ms}"),
            source: "test".to_string(),
            period_id: None,
            period_key: None,
            islamic_date: String::new(),
            target_devices: "desktop".to_string(),
            title_ar: "تجربة المنبّه الكامل".to_string(),
            body_ar: "يمكنك اختبار الغفوة أو فتح التطبيق أو إيقاف المنبّه من هنا.".to_string(),
            deep_link_url: "/?view=now".to_string(),
            sound_id: sound_id.to_string(),
            snooze_min: 1,
            snooze_count: 0,
            max_snoozes: Some(2),
            follow_up_check_min: None,
            only_if_unlogged: false,
            window_end_instant_ms: None,
            phase: ActiveAlarmPhase::Ringing {
                started_at_ms: now_ms,
                audio_stopped_at_cap: false,
            },
        };
        self.enqueue_active_alarm(item, now_ms, &mut effects);
        effects
    }

    pub fn tick<F>(
        &mut self,
        now_ms: i64,
        prefs: &DesktopPrefs,
        mute_until_ms: Option<i64>,
        mut is_user_active: F,
    ) -> Vec<SchedulerEffect>
    where
        F: FnMut(u64) -> bool,
    {
        let mut effects = Vec::new();
        let mut cached_active: Option<bool> = None;

        // 1. Refresh Tray label across synced prayer/period boundaries
        if let Some(label) = self.compute_tray_label_if_changed(now_ms) {
            effects.push(SchedulerEffect::UpdateTrayLabel(label));
        }

        // 2. Stale snapshot warning (< 24h left on the snapshot horizon, at most once per 12h)
        if self.envelope.snapshot.generated_at_ms > 0 {
            let horizon_days = (self.envelope.snapshot.horizon_days.max(1)) as i64;
            let horizon_end_ms = self
                .envelope
                .snapshot
                .generated_at_ms
                .saturating_add(horizon_days.saturating_mul(86_400_000));
            if horizon_end_ms < now_ms.saturating_add(STALE_SNAPSHOT_THRESHOLD_MS)
                && self
                    .last_stale_warn_ms
                    .is_none_or(|prev| now_ms.saturating_sub(prev) >= STALE_WARN_COOLDOWN_MS)
            {
                self.last_stale_warn_ms = Some(now_ms);
                effects.push(SchedulerEffect::SendOsToast {
                    title: "جدول المنبهات بحاجة لتحديث".to_string(),
                    body: "افتح جدول المحاسبة لتجديد جدول المنبهات المحلية للأسبوعين القادمين."
                        .to_string(),
                });
            }
        }

        // 3. Emit `mohasba://pre-fire-refresh` once ~60s before upcoming `onlyIfUnlogged` / follow-up items
        self.check_pre_fire_refresh(now_ms, prefs, &mut effects);

        // 4. Advance active slot timers (60s follow-up confirmation & 180s audio loop safety cap)
        if let Some(front) = self.active_queue.front_mut() {
            match &mut front.phase {
                ActiveAlarmPhase::FollowUpConfirming {
                    confirming_until_ms,
                } => {
                    if now_ms >= *confirming_until_ms {
                        let sound = front.sound_id.clone();
                        front.phase = ActiveAlarmPhase::FollowUpRinging {
                            started_at_ms: now_ms,
                            audio_stopped_at_cap: false,
                        };
                        effects.push(SchedulerEffect::PlayAudioLoop {
                            sound_id: sound,
                            max_sec: (AUDIO_LOOP_CAP_MS / 1000) as u64,
                        });
                        effects.push(SchedulerEffect::ShowAlarmPopup);
                    }
                }
                ActiveAlarmPhase::Ringing {
                    started_at_ms,
                    audio_stopped_at_cap,
                }
                | ActiveAlarmPhase::FollowUpRinging {
                    started_at_ms,
                    audio_stopped_at_cap,
                } => {
                    if !*audio_stopped_at_cap
                        && now_ms.saturating_sub(*started_at_ms) >= AUDIO_LOOP_CAP_MS
                    {
                        *audio_stopped_at_cap = true;
                        effects.push(SchedulerEffect::StopAudio);
                        effects.push(SchedulerEffect::ShowAlarmPopup);
                    }
                }
            }
        }

        let is_muted = mute_until_ms.is_some_and(|until| now_ms < until);
        let completed_owned: Vec<String> = self.envelope.completed_period_keys.clone();
        let completed_set: HashSet<&str> = completed_owned.iter().map(|s| s.as_str()).collect();

        // 5a. Quick Alarms (atomically popped; obeys mute only)
        let mut remaining_quick = Vec::with_capacity(self.quick_alarms.len());
        let mut quick_changed = false;
        let quick_taken = std::mem::take(&mut self.quick_alarms);
        for q in quick_taken {
            if q.due_ms > now_ms {
                remaining_quick.push(q);
                continue;
            }
            self.dirty.quick_alarms = true;
            quick_changed = true;
            if now_ms.saturating_sub(q.due_ms) > GRACE_WINDOW_MS {
                self.record_missed(now_ms);
                continue;
            }
            if is_muted {
                continue;
            }
            let item = ActiveAlarmItem {
                instance_id: Uuid::new_v4().to_string(),
                kind: ActiveAlarmKind::QuickAlarm,
                alarm_key: format!("quick:{}", q.quick_id),
                source: "quick_alarm".to_string(),
                period_id: None,
                period_key: None,
                islamic_date: String::new(),
                target_devices: "desktop".to_string(),
                title_ar: q.label,
                body_ar: "حان وقت المنبّه السريع — راجع ما كنت تخطط لإنجازه.".to_string(),
                deep_link_url: "/?view=now".to_string(),
                sound_id: q.sound_id,
                snooze_min: 5,
                snooze_count: 0,
                max_snoozes: Some(2),
                follow_up_check_min: None,
                only_if_unlogged: false,
                window_end_instant_ms: None,
                phase: ActiveAlarmPhase::Ringing {
                    started_at_ms: now_ms,
                    audio_stopped_at_cap: false,
                },
            };
            self.enqueue_active_alarm(item, now_ms, &mut effects);
        }
        self.quick_alarms = remaining_quick;
        if quick_changed {
            effects.push(SchedulerEffect::RefreshTrayMenu);
        }

        // 5b. Snooze Queue (atomically popped — NEVER checked against fired_ledger!)
        let snoozes_taken = std::mem::take(&mut self.snooze_queue);
        let mut remaining_snoozes = Vec::with_capacity(snoozes_taken.len());
        for sn in snoozes_taken {
            if sn.due_ms > now_ms {
                remaining_snoozes.push(sn);
                continue;
            }
            self.dirty.snoozes = true;
            if sn.event.only_if_unlogged
                && is_completed_in_set(
                    &sn.event.source,
                    sn.event.period_id.as_deref(),
                    &sn.event.islamic_date,
                    &completed_set,
                )
            {
                continue;
            }
            if now_ms.saturating_sub(sn.due_ms) > GRACE_WINDOW_MS
                || sn.event.window_end_instant_ms.is_some_and(|e| now_ms > e)
            {
                self.record_missed(now_ms);
                continue;
            }
            let is_local_override = matches!(sn.kind, ActiveAlarmKind::QuickAlarm | ActiveAlarmKind::Test);
            if is_muted
                || (!is_local_override
                    && !self.passes_device_and_presence(
                        &sn.event.target_devices,
                        prefs,
                        &mut cached_active,
                        &mut is_user_active,
                    ))
            {
                continue;
            }
            if is_local_override {
                let item = ActiveAlarmItem {
                    instance_id: Uuid::new_v4().to_string(),
                    kind: sn.kind,
                    alarm_key: sn.event.alarm_key,
                    source: sn.event.source,
                    period_id: sn.event.period_id,
                    period_key: sn.event.period_key,
                    islamic_date: sn.event.islamic_date,
                    target_devices: sn.event.target_devices,
                    title_ar: sn.event.title_ar,
                    body_ar: sn.event.body_ar,
                    deep_link_url: sn.event.deep_link_url,
                    sound_id: sn.event.sound_id,
                    snooze_min: sn.event.snooze_min,
                    snooze_count: sn.snooze_count,
                    max_snoozes: sn.event.max_snoozes,
                    follow_up_check_min: None,
                    only_if_unlogged: false,
                    window_end_instant_ms: sn.event.window_end_instant_ms,
                    phase: ActiveAlarmPhase::Ringing {
                        started_at_ms: now_ms,
                        audio_stopped_at_cap: false,
                    },
                };
                self.enqueue_active_alarm(item, now_ms, &mut effects);
            } else {
                self.dispatch_scheduled_event(
                    &sn.event,
                    sn.snooze_count,
                    now_ms,
                    prefs,
                    &mut effects,
                );
            }
        }
        self.snooze_queue = remaining_snoozes;

        // 5c. Follow-Up Queue (atomically popped — opens in FollowUpConfirming with 60s silent grace!)
        let followups_taken = std::mem::take(&mut self.followup_queue);
        let mut remaining_followups = Vec::with_capacity(followups_taken.len());
        for fu in followups_taken {
            if fu.due_ms > now_ms {
                remaining_followups.push(fu);
                continue;
            }
            self.dirty.followups = true;
            if is_completed_in_set(
                &fu.origin_source,
                fu.period_id.as_deref(),
                &fu.islamic_date,
                &completed_set,
            ) {
                continue;
            }
            if now_ms.saturating_sub(fu.due_ms) > GRACE_WINDOW_MS {
                self.record_missed(now_ms);
                continue;
            }
            if is_muted
                || !self.passes_device_and_presence(
                    "desktop",
                    prefs,
                    &mut cached_active,
                    &mut is_user_active,
                )
            {
                continue;
            }
            let item = ActiveAlarmItem {
                instance_id: Uuid::new_v4().to_string(),
                kind: ActiveAlarmKind::FollowUp,
                alarm_key: fu.origin_alarm_key,
                source: fu.origin_source,
                period_id: fu.period_id,
                period_key: None,
                islamic_date: fu.islamic_date,
                target_devices: "desktop".to_string(),
                title_ar: format!("متابعة: {}", fu.title_ar),
                body_ar: "هل أتممت وسجّلت هذه الفترة؟".to_string(),
                deep_link_url: fu.deep_link_url,
                sound_id: fu.sound_id,
                snooze_min: 5,
                snooze_count: 0,
                max_snoozes: Some(0),
                follow_up_check_min: None,
                only_if_unlogged: true,
                window_end_instant_ms: None,
                phase: ActiveAlarmPhase::FollowUpConfirming {
                    confirming_until_ms: now_ms.saturating_add(FOLLOWUP_CONFIRM_WINDOW_MS),
                },
            };
            self.enqueue_active_alarm(item, now_ms, &mut effects);
        }
        self.followup_queue = remaining_followups;

        // 5d. Scheduled Snapshot Alarms (guarded by fired_ledger)
        self.evaluate_snapshot_alarms_at(
            now_ms,
            prefs,
            mute_until_ms,
            &completed_set,
            &mut cached_active,
            &mut is_user_active,
            &mut effects,
        );

        // 6. Flush debounced missed-during-sleep summary notification
        if self.missed_during_sleep_count > 0
            && self.missed_first_recorded_ms.is_some_and(|first| {
                now_ms.saturating_sub(first) >= MISSED_SUMMARY_DEBOUNCE_MS
            })
        {
            let count = self.missed_during_sleep_count;
            self.missed_during_sleep_count = 0;
            self.missed_first_recorded_ms = None;
            effects.push(SchedulerEffect::SendOsToast {
                title: "ملخص التذكيرات الفائتة".to_string(),
                body: format!("فاتتك {count} تذكيرات أثناء توقف الجهاز — افتح جدول المحاسبة للمراجعة."),
            });
        }

        // 7. Prune fired_ledger entries older than 21 days
        let cutoff = now_ms.saturating_sub(LEDGER_RETENTION_MS);
        let before_prune = self.fired_ledger.entries.len();
        self.fired_ledger.entries.retain(|_, ts| *ts >= cutoff);
        if self.fired_ledger.entries.len() != before_prune {
            self.dirty.ledger = true;
        }

        effects
    }

    pub fn alarm_snooze(
        &mut self,
        expected_instance_id: Option<&str>,
        now_ms: i64,
    ) -> Result<Vec<SchedulerEffect>, String> {
        let Some(front) = self.active_queue.front() else {
            return Err("No active alarm to snooze".to_string());
        };
        if let Some(expected) = expected_instance_id {
            if front.instance_id != expected {
                return Ok(Vec::new());
            }
        }
        if !front.can_snooze() {
            return Err("تم الوصول إلى الحد الأقصى للغفوة لهذا المنبّه.".to_string());
        }
        let Some(item) = self.active_queue.pop_front() else {
            return Err("No active alarm to snooze".to_string());
        };
        let snooze_ack_effect = self.build_post_ack_effect(&item, "snoozed");
        let next_due =
            now_ms.saturating_add((item.snooze_min.clamp(1, 30) as i64).saturating_mul(60_000));
        let snooze_entry = SnoozeEntry {
            snooze_id: Uuid::new_v4().to_string(),
            due_ms: next_due,
            snooze_count: item.snooze_count.saturating_add(1),
            kind: item.kind,
            event: ScheduledAlarmEvent {
                alarm_key: item.alarm_key,
                source: item.source,
                rule_id: None,
                period_id: item.period_id,
                period_key: item.period_key,
                islamic_date: item.islamic_date,
                trigger_instant_ms: next_due,
                original_trigger_instant_ms: next_due,
                deferred_by_quiet: false,
                deferred_reason: None,
                window_end_instant_ms: item.window_end_instant_ms,
                alert_style: "alarm".to_string(),
                snooze_min: item.snooze_min,
                sound_id: item.sound_id,
                title_ar: item.title_ar,
                body_ar: item.body_ar,
                deep_link_url: item.deep_link_url,
                only_if_unlogged: item.only_if_unlogged,
                target_devices: item.target_devices,
                max_snoozes: item.max_snoozes,
                follow_up_check_min: item.follow_up_check_min,
            },
        };
        self.snooze_queue.push(snooze_entry);
        self.dirty.snoozes = true;

        let mut effects = vec![SchedulerEffect::StopAudio];
        if let Some(ack) = snooze_ack_effect {
            effects.push(ack);
        }
        self.start_front_or_hide(now_ms, &mut effects);
        Ok(effects)
    }

    fn schedule_followup_if_configured(&mut self, item: ActiveAlarmItem, now_ms: i64) {
        if item.kind != ActiveAlarmKind::Scheduled {
            return;
        }
        let Some(fu_min) = item.follow_up_check_min else {
            return;
        };
        let clamped = fu_min.clamp(3, 30);
        let completed_set: HashSet<&str> = self
            .envelope
            .completed_period_keys
            .iter()
            .map(|s| s.as_str())
            .collect();
        let already_done = is_completed_in_set(
            &item.source,
            item.period_id.as_deref(),
            &item.islamic_date,
            &completed_set,
        );
        if !already_done {
            self.followup_queue.push(FollowUpEntry {
                followup_id: Uuid::new_v4().to_string(),
                origin_alarm_key: item.alarm_key,
                origin_source: item.source,
                period_id: item.period_id,
                islamic_date: item.islamic_date,
                due_ms: now_ms.saturating_add((clamped as i64).saturating_mul(60_000)),
                title_ar: item.title_ar,
                body_ar: item.body_ar,
                deep_link_url: item.deep_link_url,
                sound_id: item.sound_id,
            });
            self.dirty.followups = true;
        }
    }

    fn build_post_ack_effect(&self, item: &ActiveAlarmItem, action: &str) -> Option<SchedulerEffect> {
        if item.kind != ActiveAlarmKind::Scheduled || item.target_devices != "all" {
            return None;
        }
        let origin = self
            .active_server_origin
            .as_deref()
            .filter(|s| !s.trim().is_empty())?;
        Some(SchedulerEffect::PostAlarmAck {
            server_origin: origin.to_string(),
            alarm_key: format_alarm_ack_key(&item.alarm_key, item.snooze_count),
            action: action.to_string(),
        })
    }

    pub fn alarm_dismiss(
        &mut self,
        expected_instance_id: Option<&str>,
        now_ms: i64,
    ) -> Vec<SchedulerEffect> {
        self.dismiss_front_inner(expected_instance_id, now_ms, true, true)
    }

    /// Invoked strictly by the Rust daemon's `Synced Dismiss` poller when another device
    /// acknowledged this alarm or completed its period. Never re-posts an ack back to the server.
    pub fn alarm_dismiss_from_remote(
        &mut self,
        expected_instance_id: &str,
        now_ms: i64,
        period_completed: bool,
    ) -> Vec<SchedulerEffect> {
        self.dismiss_front_inner(Some(expected_instance_id), now_ms, false, !period_completed)
    }

    fn dismiss_front_inner(
        &mut self,
        expected_instance_id: Option<&str>,
        now_ms: i64,
        emit_ack: bool,
        allow_followup: bool,
    ) -> Vec<SchedulerEffect> {
        if let (Some(expected), Some(front)) = (expected_instance_id, self.active_queue.front()) {
            if front.instance_id != expected {
                return Vec::new();
            }
        }
        let Some(item) = self.active_queue.pop_front() else {
            return vec![SchedulerEffect::StopAudio, SchedulerEffect::HideAlarmPopup];
        };

        let ack_effect = if emit_ack {
            self.build_post_ack_effect(&item, "dismissed")
        } else {
            None
        };
        if allow_followup {
            self.schedule_followup_if_configured(item, now_ms);
        }

        let mut effects = vec![SchedulerEffect::StopAudio];
        if let Some(ack) = ack_effect {
            effects.push(ack);
        }
        self.start_front_or_hide(now_ms, &mut effects);
        effects
    }

    /// Reads `deep_link_url` strictly from Rust's active alarm state (never from popup JS).
    pub fn alarm_open_main(
        &mut self,
        expected_instance_id: Option<&str>,
        now_ms: i64,
    ) -> Vec<SchedulerEffect> {
        if let (Some(expected), Some(front)) = (expected_instance_id, self.active_queue.front()) {
            if front.instance_id != expected {
                return Vec::new();
            }
        }
        let Some(item) = self.active_queue.pop_front() else {
            return vec![
                SchedulerEffect::StopAudio,
                SchedulerEffect::HideAlarmPopup,
                SchedulerEffect::OpenMainDeepLink("/?view=now".to_string()),
            ];
        };
        let deep_link = if item.deep_link_url.starts_with('/') {
            item.deep_link_url.clone()
        } else {
            "/?view=now".to_string()
        };

        let ack_effect = self.build_post_ack_effect(&item, "dismissed");

        // Preserve accountability follow-up check on "Open & Log Now" too — if the user actually
        // logs the period, `completedPeriodKeys` auto-cancels this follow-up; if they get distracted,
        // it gently checks back after `follow_up_check_min`.
        self.schedule_followup_if_configured(item, now_ms);

        let mut effects = vec![
            SchedulerEffect::StopAudio,
            SchedulerEffect::OpenMainDeepLink(deep_link),
        ];
        if let Some(ack) = ack_effect {
            effects.push(ack);
        }
        self.start_front_or_hide(now_ms, &mut effects);
        effects
    }

    pub fn alarm_confirm_followup(
        &mut self,
        expected_instance_id: Option<&str>,
        now_ms: i64,
    ) -> Vec<SchedulerEffect> {
        let Some(front) = self.active_queue.front() else {
            return vec![SchedulerEffect::StopAudio, SchedulerEffect::HideAlarmPopup];
        };
        if front.kind != ActiveAlarmKind::FollowUp {
            return Vec::new();
        }
        if let Some(expected) = expected_instance_id {
            if front.instance_id != expected {
                return Vec::new();
            }
        }
        let _ = self.active_queue.pop_front();
        let mut effects = vec![SchedulerEffect::StopAudio];
        self.start_front_or_hide(now_ms, &mut effects);
        effects
    }

    fn is_front_audio_actively_ringing(&self) -> bool {
        matches!(
            self.active_queue.front().map(|i| &i.phase),
            Some(
                ActiveAlarmPhase::Ringing {
                    audio_stopped_at_cap: false,
                    ..
                } | ActiveAlarmPhase::FollowUpRinging {
                    audio_stopped_at_cap: false,
                    ..
                }
            )
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn evaluate_snapshot_alarms_at<F>(
        &mut self,
        now_ms: i64,
        prefs: &DesktopPrefs,
        mute_until_ms: Option<i64>,
        completed_set: &HashSet<&str>,
        cached_active: &mut Option<bool>,
        is_user_active: &mut F,
        effects: &mut Vec<SchedulerEffect>,
    ) where
        F: FnMut(u64) -> bool,
    {
        let is_muted = mute_until_ms.is_some_and(|until| now_ms < until);
        // Zero-allocation fast path on idle 1Hz ticks: collect indices of due unfired alarms first.
        let due_indices: Vec<usize> = self
            .envelope
            .snapshot
            .alarms
            .iter()
            .enumerate()
            .filter_map(|(idx, ev)| {
                if ev.trigger_instant_ms <= now_ms
                    && !self.fired_ledger.entries.contains_key(&ev.alarm_key)
                {
                    Some(idx)
                } else {
                    None
                }
            })
            .collect();
        if due_indices.is_empty() {
            return;
        }

        for idx in due_indices {
            let ev = self.envelope.snapshot.alarms[idx].clone();

            // Record in fired_ledger regardless of outcome so it never loops on 1s ticks
            self.fired_ledger.entries.insert(ev.alarm_key.clone(), now_ms);
            self.dirty.ledger = true;

            if ev.only_if_unlogged
                && is_completed_in_set(
                    &ev.source,
                    ev.period_id.as_deref(),
                    &ev.islamic_date,
                    completed_set,
                )
            {
                continue;
            }

            if now_ms.saturating_sub(ev.trigger_instant_ms) > GRACE_WINDOW_MS
                || ev.window_end_instant_ms.is_some_and(|e| now_ms > e)
            {
                self.record_missed(now_ms);
                continue;
            }

            if is_muted
                || !self.passes_device_and_presence(
                    &ev.target_devices,
                    prefs,
                    cached_active,
                    is_user_active,
                )
            {
                continue;
            }

            self.dispatch_scheduled_event(&ev, 0, now_ms, prefs, effects);
        }
    }

    fn passes_device_and_presence<F>(
        &self,
        target_devices: &str,
        prefs: &DesktopPrefs,
        cached_active: &mut Option<bool>,
        is_user_active: &mut F,
    ) -> bool
    where
        F: FnMut(u64) -> bool,
    {
        if target_devices == "mobile" {
            return false;
        }
        match prefs.presence_mode {
            DesktopPresenceMode::Off => false,
            DesktopPresenceMode::Always => true,
            DesktopPresenceMode::ActiveOnly => {
                let threshold_sec = (prefs.idle_threshold_min.clamp(1, 60) as u64) * 60;
                *cached_active.get_or_insert_with(|| is_user_active(threshold_sec))
            }
        }
    }

    fn dispatch_scheduled_event(
        &mut self,
        ev: &ScheduledAlarmEvent,
        snooze_count: u8,
        now_ms: i64,
        prefs: &DesktopPrefs,
        effects: &mut Vec<SchedulerEffect>,
    ) {
        let effective_style = if ev.alert_style == "alarm" && prefs.downgrade_alarm_to_gentle {
            "gentle"
        } else {
            ev.alert_style.as_str()
        };

        if effective_style == "alarm" {
            let item = ActiveAlarmItem {
                instance_id: Uuid::new_v4().to_string(),
                kind: ActiveAlarmKind::Scheduled,
                alarm_key: ev.alarm_key.clone(),
                source: ev.source.clone(),
                period_id: ev.period_id.clone(),
                period_key: resolve_period_key(
                    &ev.source,
                    ev.period_id.as_deref(),
                    &ev.islamic_date,
                    ev.period_key.as_deref(),
                ),
                islamic_date: ev.islamic_date.clone(),
                target_devices: ev.target_devices.clone(),
                title_ar: ev.title_ar.clone(),
                body_ar: ev.body_ar.clone(),
                deep_link_url: ev.deep_link_url.clone(),
                sound_id: ev.sound_id.clone(),
                snooze_min: ev.snooze_min,
                snooze_count,
                max_snoozes: ev.max_snoozes,
                follow_up_check_min: ev.follow_up_check_min,
                only_if_unlogged: ev.only_if_unlogged,
                window_end_instant_ms: ev.window_end_instant_ms,
                phase: ActiveAlarmPhase::Ringing {
                    started_at_ms: now_ms,
                    audio_stopped_at_cap: false,
                },
            };
            self.enqueue_active_alarm(item, now_ms, effects);
        } else {
            // Never let a short gentle chime preempt an actively ringing full alarm loop
            if !self.is_front_audio_actively_ringing() {
                effects.push(SchedulerEffect::PlayAudioOnce {
                    sound_id: ev.sound_id.clone(),
                });
            }
            effects.push(SchedulerEffect::SendOsToast {
                title: ev.title_ar.clone(),
                body: ev.body_ar.clone(),
            });
        }
    }

    fn enqueue_active_alarm(
        &mut self,
        item: ActiveAlarmItem,
        now_ms: i64,
        effects: &mut Vec<SchedulerEffect>,
    ) {
        let was_empty = self.active_queue.is_empty();
        self.active_queue.push_back(item);
        if was_empty {
            self.start_front_or_hide(now_ms, effects);
        } else {
            // Update popup to reflect incremented `+N` queued count badge
            effects.push(SchedulerEffect::ShowAlarmPopup);
        }
    }

    fn start_front_or_hide(&mut self, now_ms: i64, effects: &mut Vec<SchedulerEffect>) {
        let Some(front) = self.active_queue.front_mut() else {
            effects.push(SchedulerEffect::HideAlarmPopup);
            return;
        };

        match &mut front.phase {
            ActiveAlarmPhase::Ringing {
                started_at_ms,
                audio_stopped_at_cap,
            } => {
                *started_at_ms = now_ms;
                *audio_stopped_at_cap = false;
                effects.push(SchedulerEffect::PlayAudioLoop {
                    sound_id: front.sound_id.clone(),
                    max_sec: (AUDIO_LOOP_CAP_MS / 1000) as u64,
                });
                effects.push(SchedulerEffect::ShowAlarmPopup);
            }
            ActiveAlarmPhase::FollowUpConfirming {
                confirming_until_ms,
            } => {
                *confirming_until_ms = now_ms.saturating_add(FOLLOWUP_CONFIRM_WINDOW_MS);
                effects.push(SchedulerEffect::ShowAlarmPopup);
            }
            ActiveAlarmPhase::FollowUpRinging {
                started_at_ms,
                audio_stopped_at_cap,
            } => {
                *started_at_ms = now_ms;
                *audio_stopped_at_cap = false;
                effects.push(SchedulerEffect::PlayAudioLoop {
                    sound_id: front.sound_id.clone(),
                    max_sec: (AUDIO_LOOP_CAP_MS / 1000) as u64,
                });
                effects.push(SchedulerEffect::ShowAlarmPopup);
            }
        }
    }

    fn record_missed(&mut self, now_ms: i64) {
        self.missed_during_sleep_count = self.missed_during_sleep_count.saturating_add(1);
        if self.missed_first_recorded_ms.is_none() {
            self.missed_first_recorded_ms = Some(now_ms);
        }
    }

    fn check_pre_fire_refresh(
        &mut self,
        now_ms: i64,
        prefs: &DesktopPrefs,
        effects: &mut Vec<SchedulerEffect>,
    ) {
        // Prune stale pre_fire_notified keys only when non-empty (zero allocations in idle 1s ticks)
        if !self.pre_fire_notified.is_empty() {
            let mut live_keys: HashSet<String> = HashSet::new();
            for ev in &self.envelope.snapshot.alarms {
                if ev.trigger_instant_ms > now_ms {
                    live_keys.insert(ev.alarm_key.clone());
                }
            }
            for fu in &self.followup_queue {
                if fu.due_ms > now_ms {
                    live_keys.insert(format!("fu:{}", fu.followup_id));
                }
            }
            for sn in &self.snooze_queue {
                if sn.due_ms > now_ms {
                    live_keys.insert(format!("sn:{}", sn.snooze_id));
                }
            }
            self.pre_fire_notified.retain(|k| live_keys.contains(k));
        }

        if prefs.presence_mode == DesktopPresenceMode::Off {
            return;
        }

        let mut should_emit = false;
        let window_end = now_ms.saturating_add(PRE_FIRE_LEAD_MS);

        for ev in &self.envelope.snapshot.alarms {
            if !ev.only_if_unlogged || ev.target_devices == "mobile" {
                continue;
            }
            if ev.trigger_instant_ms > now_ms
                && ev.trigger_instant_ms <= window_end
                && !self.fired_ledger.entries.contains_key(&ev.alarm_key)
                && self.pre_fire_notified.insert(ev.alarm_key.clone())
            {
                should_emit = true;
            }
        }

        for fu in &self.followup_queue {
            let key = format!("fu:{}", fu.followup_id);
            if fu.due_ms > now_ms && fu.due_ms <= window_end && self.pre_fire_notified.insert(key) {
                should_emit = true;
            }
        }

        for sn in &self.snooze_queue {
            if !sn.event.only_if_unlogged || sn.event.target_devices == "mobile" {
                continue;
            }
            let key = format!("sn:{}", sn.snooze_id);
            if sn.due_ms > now_ms && sn.due_ms <= window_end && self.pre_fire_notified.insert(key) {
                should_emit = true;
            }
        }

        if should_emit {
            effects.push(SchedulerEffect::EmitPreFireRefresh);
        }
    }

    fn compute_tray_label_if_changed(&mut self, now_ms: i64) -> Option<String> {
        if self.envelope.tray_windows.is_empty() {
            return None;
        }
        let has_active_or_next = self
            .envelope
            .tray_windows
            .iter()
            .any(|w| w.end_instant_ms > now_ms);
        // Strictly neutral fallback (zero period or deed titles — anti-riyaa invariant).
        let (key, label) = if has_active_or_next {
            ("ready".to_string(), "جدول المحاسبة — جاهز".to_string())
        } else {
            ("idle".to_string(), "جدول المحاسبة".to_string())
        };
        if self.last_tray_window_key.as_deref() == Some(&key) {
            return None;
        }
        self.last_tray_window_key = Some(key);
        Some(label)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scheduler::types::NativeSchedulerSnapshot;

    fn sample_event(alarm_key: &str, trigger_ms: i64) -> ScheduledAlarmEvent {
        ScheduledAlarmEvent {
            alarm_key: alarm_key.to_string(),
            source: "custom_rule".to_string(),
            rule_id: Some("r1".to_string()),
            period_id: Some("p-fajr".to_string()),
            period_key: Some("2026-12-13:p-fajr".to_string()),
            islamic_date: "2026-12-13".to_string(),
            trigger_instant_ms: trigger_ms,
            original_trigger_instant_ms: trigger_ms,
            deferred_by_quiet: false,
            deferred_reason: None,
            window_end_instant_ms: None,
            alert_style: "alarm".to_string(),
            snooze_min: 5,
            sound_id: "water_drop".to_string(),
            title_ar: "منبّه الفجر".to_string(),
            body_ar: "فترة الفجر".to_string(),
            deep_link_url: "/?view=now&date=2026-12-13&period=p-fajr".to_string(),
            only_if_unlogged: true,
            target_devices: "all".to_string(),
            max_snoozes: Some(1),
            follow_up_check_min: Some(10),
        }
    }

    fn make_sync(
        epoch: u64,
        origin: &str,
        alarms: Vec<ScheduledAlarmEvent>,
        completed: Vec<&str>,
    ) -> SyncSchedulerPayload {
        SyncSchedulerPayload {
            session_epoch: epoch,
            server_origin: origin.to_string(),
            user_id: "u1".to_string(),
            completed_period_keys: completed.into_iter().map(String::from).collect(),
            tray_windows: vec![],
            snapshot: NativeSchedulerSnapshot {
                version: 1,
                generated_at_ms: 1_000_000,
                horizon_days: 14,
                iana_timezone: "Africa/Cairo".to_string(),
                rollover_mode: "FAJR".to_string(),
                workspace_epoch: 1,
                alarms,
            },
        }
    }

    #[test]
    fn clear_state_bumps_session_epoch_and_rejects_stale_or_mismatched_origin_sync() {
        let mut core = SchedulerCore::default();
        let prefs = DesktopPrefs::default();

        let (new_epoch, effects) = core.clear_state();
        assert_eq!(new_epoch, 2);
        assert!(effects.contains(&SchedulerEffect::StopAudio));
        assert!(effects.contains(&SchedulerEffect::HideAlarmPopup));

        // Stale epoch 1 must be rejected!
        let stale = make_sync(1, "https://mohasba.medolingo.me", vec![], vec![]);
        assert!(core.sync_snapshot(stale, 10_000, &prefs, None, |_| true).is_err());

        // Matching epoch 2 succeeds
        let ok = make_sync(2, "https://mohasba.medolingo.me", vec![], vec![]);
        assert!(core.sync_snapshot(ok, 10_000, &prefs, None, |_| true).is_ok());

        // Mismatched origin without clear_state is rejected
        let wrong_origin = make_sync(2, "https://test.medolingo.me", vec![], vec![]);
        assert!(core
            .sync_snapshot(wrong_origin, 10_000, &prefs, None, |_| true)
            .is_err());
    }

    #[test]
    fn pre_swap_grace_evaluation_preserves_due_alarm_dropped_by_newer_snapshot() {
        let mut core = SchedulerCore::default();
        let prefs = DesktopPrefs::default();
        let t_alarm = 1_000_000;
        let t_wake = t_alarm + 4 * 60_000; // 4 minutes late (< 15m grace)

        core.sync_snapshot(
            make_sync(1, "https://mohasba.medolingo.me", vec![sample_event("k1", t_alarm)], vec![]),
            t_alarm - 60_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();

        // Fresh snapshot generated at t_wake omits t_alarm (past event) -> pre-swap eval MUST fire k1!
        let effects = core
            .sync_snapshot(
                make_sync(1, "https://mohasba.medolingo.me", vec![], vec![]),
                t_wake,
                &prefs,
                None,
                |_| true,
            )
            .unwrap();

        assert!(effects.contains(&SchedulerEffect::ShowAlarmPopup));
        assert!(core.has_active_alarm());
    }

    #[test]
    fn sleep_wake_over_15m_consolidates_into_single_silent_missed_toast() {
        let mut core = SchedulerCore::default();
        let prefs = DesktopPrefs::default();
        let t0 = 1_000_000;
        core.sync_snapshot(
            make_sync(
                1,
                "https://mohasba.medolingo.me",
                vec![sample_event("m1", t0), sample_event("m2", t0 + 1000)],
                vec![],
            ),
            t0 - 10_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();

        let t_late = t0 + GRACE_WINDOW_MS + 60_000;
        let eff1 = core.tick(t_late, &prefs, None, |_| true);
        assert!(!eff1.contains(&SchedulerEffect::ShowAlarmPopup));
        assert!(!core.has_active_alarm());

        // After 3s debounce, emits single consolidated silent toast
        let eff2 = core.tick(t_late + MISSED_SUMMARY_DEBOUNCE_MS, &prefs, None, |_| true);
        assert!(eff2.iter().any(|e| matches!(
            e,
            SchedulerEffect::SendOsToast { body, .. } if body.contains("فاتتك 2 تذكيرات")
        )));
    }

    #[test]
    fn enforces_max_snoozes_authoritatively_in_rust() {
        let mut core = SchedulerCore::default();
        let prefs = DesktopPrefs::default();
        let t0 = 1_000_000;
        core.sync_snapshot(
            make_sync(1, "https://mohasba.medolingo.me", vec![sample_event("s1", t0)], vec![]),
            t0 - 10_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();

        core.tick(t0, &prefs, None, |_| true);
        assert!(core.has_active_alarm());

        // First snooze (max_snoozes = 1) succeeds
        let id1 = core.active_alarm_view("light").unwrap().instance_id;
        // Stale instance_id must be a safe no-op
        assert!(core.alarm_snooze(Some("wrong-id"), t0 + 500).unwrap().is_empty());
        assert!(core.has_active_alarm());

        let eff = core.alarm_snooze(Some(&id1), t0 + 1_000).unwrap();
        assert!(eff.contains(&SchedulerEffect::StopAudio));
        assert!(eff.contains(&SchedulerEffect::HideAlarmPopup));

        // Snooze fires 5 minutes later (NOT blocked by fired_ledger!)
        let t_snooze = t0 + 1_000 + 5 * 60_000;
        let eff2 = core.tick(t_snooze, &prefs, None, |_| true);
        assert!(eff2.contains(&SchedulerEffect::ShowAlarmPopup));

        // Second snooze MUST be rejected by Rust
        let id2 = core.active_alarm_view("light").unwrap().instance_id;
        assert!(core.alarm_snooze(Some(&id2), t_snooze + 500).is_err());
    }

    #[test]
    fn follow_up_lifecycle_rings_after_60s_and_cancels_live_when_period_completed() {
        let mut core = SchedulerCore::default();
        let prefs = DesktopPrefs::default();
        let t0 = 1_000_000;
        core.sync_snapshot(
            make_sync(1, "https://mohasba.medolingo.me", vec![sample_event("f1", t0)], vec![]),
            t0 - 10_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();

        core.tick(t0, &prefs, None, |_| true);
        // Dismiss schedules 10-minute follow-up
        let id1 = core.active_alarm_view("light").unwrap().instance_id;
        core.alarm_dismiss(Some(&id1), t0 + 2_000);
        assert_eq!(core.followup_queue.len(), 1);

        // 60s before follow-up due -> emits pre-fire-refresh
        let fu_due = t0 + 2_000 + 10 * 60_000;
        let pre = core.tick(fu_due - 30_000, &prefs, None, |_| true);
        assert!(pre.contains(&SchedulerEffect::EmitPreFireRefresh));

        // At follow-up due -> opens in FollowUpConfirming (NO audio yet!)
        let fu_eff = core.tick(fu_due, &prefs, None, |_| true);
        assert!(fu_eff.contains(&SchedulerEffect::ShowAlarmPopup));
        assert!(!fu_eff.iter().any(|e| matches!(e, SchedulerEffect::PlayAudioLoop { .. })));

        // 60s later without confirmation -> Rust starts audio once!
        let ring_eff = core.tick(fu_due + FOLLOWUP_CONFIRM_WINDOW_MS, &prefs, None, |_| true);
        assert!(ring_eff
            .iter()
            .any(|e| matches!(e, SchedulerEffect::PlayAudioLoop { .. })));

        // Sync arrives marking period completed -> MUST stop audio & hide active popup immediately!
        let cancel_eff = core
            .sync_snapshot(
                make_sync(
                    1,
                    "https://mohasba.medolingo.me",
                    vec![],
                    vec!["2026-12-13:p-fajr"],
                ),
                fu_due + FOLLOWUP_CONFIRM_WINDOW_MS + 1_000,
                &prefs,
                None,
                |_| true,
            )
            .unwrap();
        assert!(cancel_eff.contains(&SchedulerEffect::StopAudio));
        assert!(cancel_eff.contains(&SchedulerEffect::HideAlarmPopup));
        assert!(!core.has_active_alarm());
    }

    #[test]
    fn presence_target_devices_and_downgrade_filter_cleanly() {
        let mut core = SchedulerCore::default();
        let mut prefs = DesktopPrefs::default();
        let t0 = 1_000_000;

        // 1. Mobile-only rule never fires on Desktop
        let mut mobile_ev = sample_event("mob1", t0);
        mobile_ev.target_devices = "mobile".to_string();
        core.sync_snapshot(
            make_sync(1, "https://mohasba.medolingo.me", vec![mobile_ev], vec![]),
            t0 - 5_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();
        let eff = core.tick(t0, &prefs, None, |_| true);
        assert!(eff.is_empty());

        // 2. ActiveOnly suppresses when user is idle/locked
        core.sync_snapshot(
            make_sync(1, "https://mohasba.medolingo.me", vec![sample_event("idle1", t0 + 1000)], vec![]),
            t0,
            &prefs,
            None,
            |_| false,
        )
        .unwrap();
        let eff2 = core.tick(t0 + 1000, &prefs, None, |_| false);
        assert!(eff2.is_empty());

        // 3. downgrade_alarm_to_gentle turns alarm into PlayAudioOnce + OS Toast (no popup)
        prefs.downgrade_alarm_to_gentle = true;
        core.sync_snapshot(
            make_sync(1, "https://mohasba.medolingo.me", vec![sample_event("down1", t0 + 2000)], vec![]),
            t0 + 1000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();
        let eff3 = core.tick(t0 + 2000, &prefs, None, |_| true);
        assert!(eff3.iter().any(|e| matches!(e, SchedulerEffect::PlayAudioOnce { .. })));
        assert!(eff3.iter().any(|e| matches!(e, SchedulerEffect::SendOsToast { .. })));
        assert!(!eff3.contains(&SchedulerEffect::ShowAlarmPopup));
    }

    #[test]
    fn audio_180s_cap_stops_audio_while_keeping_popup_visible_with_queued_badge() {
        let mut core = SchedulerCore::default();
        let prefs = DesktopPrefs::default();
        let t0 = 1_000_000;
        core.sync_snapshot(
            make_sync(
                1,
                "https://mohasba.medolingo.me",
                vec![sample_event("q1", t0), sample_event("q2", t0 + 1000)],
                vec![],
            ),
            t0 - 10_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();

        core.tick(t0, &prefs, None, |_| true);
        core.tick(t0 + 1000, &prefs, None, |_| true);

        let cap_eff = core.tick(t0 + AUDIO_LOOP_CAP_MS, &prefs, None, |_| true);
        assert!(cap_eff.contains(&SchedulerEffect::StopAudio));
        assert!(cap_eff.contains(&SchedulerEffect::ShowAlarmPopup));
        let view = core.active_alarm_view("dark").unwrap();
        assert!(view.audio_stopped_at_cap);
        assert_eq!(view.queued_count, 1);
        assert_eq!(view.theme, "dark");
    }

    #[test]
    fn rejects_user_id_mismatch_and_prevents_gentle_from_preempting_ringing_alarm() {
        let mut core = SchedulerCore::default();
        let prefs = DesktopPrefs::default();
        let t0 = 1_000_000;

        let mut gentle = sample_event("g1", t0 + 1_000);
        gentle.alert_style = "gentle".to_string();

        core.sync_snapshot(
            make_sync(1, "https://mohasba.medolingo.me", vec![sample_event("a1", t0), gentle], vec![]),
            t0 - 10_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();

        // Different user_id on same origin MUST be rejected until clear_state() runs
        let mut other_user_sync = make_sync(1, "https://mohasba.medolingo.me", vec![], vec![]);
        other_user_sync.user_id = "user-2".to_string();
        assert!(core
            .sync_snapshot(other_user_sync, t0 - 5_000, &prefs, None, |_| true)
            .is_err());

        // Alarm a1 rings via PlayAudioLoop
        let eff1 = core.tick(t0, &prefs, None, |_| true);
        assert!(eff1.iter().any(|e| matches!(e, SchedulerEffect::PlayAudioLoop { .. })));

        // Gentle reminder 1s later sends OS Toast but MUST NOT emit PlayAudioOnce to kill a1's loop
        let eff2 = core.tick(t0 + 1_000, &prefs, None, |_| true);
        assert!(eff2.iter().any(|e| matches!(e, SchedulerEffect::SendOsToast { .. })));
        assert!(!eff2.iter().any(|e| matches!(e, SchedulerEffect::PlayAudioOnce { .. })));
    }

    #[test]
    fn nightly_digest_followup_cancels_on_completion_and_quick_snooze_bypasses_presence() {
        let mut core = SchedulerCore::default();
        let mut prefs = DesktopPrefs::default();
        let t0 = 1_000_000;

        let mut digest_ev = sample_event("nd1", t0);
        digest_ev.source = "nightly_digest".to_string();
        digest_ev.period_id = None;
        digest_ev.follow_up_check_min = Some(5);

        core.sync_snapshot(
            make_sync(1, "https://mohasba.medolingo.me", vec![digest_ev], vec![]),
            t0 - 10_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();
        core.tick(t0, &prefs, None, |_| true);
        let id = core.active_alarm_view("light").unwrap().instance_id;
        core.alarm_dismiss(Some(&id), t0 + 1_000);
        assert_eq!(core.followup_queue.len(), 1);
        assert_eq!(core.followup_queue[0].origin_source, "nightly_digest");

        // Completing nightly digest cancels the queued follow-up
        core.sync_snapshot(
            make_sync(
                1,
                "https://mohasba.medolingo.me",
                vec![],
                vec!["2026-12-13:__nightly_digest__"],
            ),
            t0 + 2_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();
        assert!(core.followup_queue.is_empty());

        // Quick alarm snooze still fires even if presenceMode == Off and downgrade == true
        prefs.presence_mode = DesktopPresenceMode::Off;
        prefs.downgrade_alarm_to_gentle = true;
        core.add_quick_alarm(t0, 1, Some("مراجعة سريعة".to_string()));
        let qa_eff = core.tick(t0 + 60_000, &prefs, None, |_| false);
        assert!(qa_eff.contains(&SchedulerEffect::ShowAlarmPopup));
        let qa_id = core.active_alarm_view("light").unwrap().instance_id;
        core.alarm_snooze(Some(&qa_id), t0 + 61_000).unwrap();

        let qa_snooze_eff = core.tick(t0 + 61_000 + 5 * 60_000, &prefs, None, |_| false);
        assert!(qa_snooze_eff.contains(&SchedulerEffect::ShowAlarmPopup));
        assert_eq!(
            core.active_alarm_view("light").unwrap().kind,
            ActiveAlarmKind::QuickAlarm
        );
    }

    #[test]
    fn synced_dismiss_emits_snooze_scoped_acks_and_remote_dismiss_never_echoes() {
        let mut core = SchedulerCore::default();
        let prefs = DesktopPrefs::default();
        let t0 = 2_000_000;
        let ev = sample_event("rule:r1:2026-12-13", t0);

        core.sync_snapshot(
            make_sync(1, "https://mohasba.medolingo.me", vec![ev], vec![]),
            t0 - 5_000,
            &prefs,
            None,
            |_| true,
        )
        .unwrap();
        core.tick(t0, &prefs, None, |_| true);

        let target = core.active_sync_ack_target().unwrap();
        assert_eq!(target.canonical_alarm_key, "rule:r1:2026-12-13");
        assert_eq!(target.period_key.as_deref(), Some("2026-12-13:p-fajr"));

        // Local snooze emits snoozed ack with base key (snooze_count == 0)
        let sn_eff = core.alarm_snooze(Some(&target.instance_id), t0 + 1_000).unwrap();
        assert!(sn_eff.contains(&SchedulerEffect::PostAlarmAck {
            server_origin: "https://mohasba.medolingo.me".to_string(),
            alarm_key: "rule:r1:2026-12-13".to_string(),
            action: "snoozed".to_string(),
        }));

        // When snooze rings, active_sync_ack_target uses `:s1`
        let t_snooze = t0 + 1_000 + 5 * 60_000;
        core.tick(t_snooze, &prefs, None, |_| true);
        let target_s1 = core.active_sync_ack_target().unwrap();
        assert_eq!(target_s1.canonical_alarm_key, "rule:r1:2026-12-13:s1");

        // Remote dismiss stops audio & hides popup WITHOUT posting an echo ack, and skips followup on period_completed
        let rem_eff = core.alarm_dismiss_from_remote(&target_s1.instance_id, t_snooze + 500, true);
        assert!(rem_eff.contains(&SchedulerEffect::StopAudio));
        assert!(rem_eff.contains(&SchedulerEffect::HideAlarmPopup));
        assert!(!rem_eff
            .iter()
            .any(|e| matches!(e, SchedulerEffect::PostAlarmAck { .. })));
        assert!(core.followup_queue.is_empty());
    }
}
