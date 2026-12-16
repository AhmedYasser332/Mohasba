package me.medolingo.mohasba.android.alarms

import android.app.ForegroundServiceStartNotAllowedException
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import me.medolingo.mohasba.android.bridge.PendingMutationQueue
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.widgets.WidgetStateResolver

/**
 * Direct-Boot-aware internal alarm fire receiver (`exported="false"`, `directBootAware="true"`).
 * - Uses `goAsync()` + short 10s handoff WakeLock (released in `finally`).
 * - Re-arms the 16-event chained window on every fire.
 * - Enforces offline bit-1 `COMPLETION_REQUIRED` suppression when unlocked.
 * - Catches API 31+ `ForegroundServiceStartNotAllowedException` via `minSdk 24`-safe
 *   `IllegalStateException` guard, falling back to dedicated `mohasba_alarm_<soundId>_v1` channel.
 */
class AlarmTriggerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val appCtx = context.applicationContext
        val alarmKey = intent.getStringExtra(EXTRA_ALARM_KEY)?.trim().orEmpty()
        if (alarmKey.isEmpty()) return

        val baseAlarmKey = intent.getStringExtra(EXTRA_BASE_ALARM_KEY)?.trim().orEmpty().ifEmpty { alarmKey }
        val snoozeIndex = intent.getIntExtra(EXTRA_SNOOZE_INDEX, 0)
        val alertStyle = intent.getStringExtra(EXTRA_ALERT_STYLE)?.trim().orEmpty().ifEmpty { "alarm" }
        val soundId = NaturalSoundCatalog.sanitizeSoundId(intent.getStringExtra(EXTRA_SOUND_ID))
        val snoozeMin = intent.getIntExtra(EXTRA_SNOOZE_MIN, 5).coerceIn(1, 60)
        val rawMaxSnoozes = intent.getIntExtra(EXTRA_MAX_SNOOZES, -1)
        val maxSnoozes: Int? = if (rawMaxSnoozes < 0) null else rawMaxSnoozes
        val titleAr = intent.getStringExtra(EXTRA_TITLE_AR)?.trim().orEmpty()
            .ifEmpty { AlarmNotificationHelper.NEUTRAL_PUBLIC_TITLE }
        val bodyAr = intent.getStringExtra(EXTRA_BODY_AR)?.trim().orEmpty()
        val periodKey = intent.getStringExtra(EXTRA_PERIOD_KEY)?.trim()?.ifEmpty { null }
        val targetDevices = intent.getStringExtra(EXTRA_TARGET_DEVICES)?.trim().orEmpty().ifEmpty { "all" }
        val onlyIfUnlogged = intent.getBooleanExtra(EXTRA_ONLY_IF_UNLOGGED, false)
        val followUpMin = intent.getIntExtra(EXTRA_FOLLOW_UP_MIN, -1).takeIf { it > 0 }

        val pendingResult = goAsync()
        val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val handoffLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mohasba:alarm_trigger_handoff")
            ?.apply {
                setReferenceCounted(false)
                runCatching { acquire(10_000L) }
            }

        CoroutineScope(Dispatchers.IO).launch {
            try {
                val nowMs = System.currentTimeMillis()
                val unlocked = AlarmPrefsRepository.isUserUnlocked(appCtx)

                if (unlocked) {
                    AlarmPrefsRepository.ensureDeReconciled(appCtx)
                }

                val mutedUntilMs: Long?
                val alreadyFired: Boolean
                val autoSilenceSec: Int
                val gentleRamp: Boolean
                val desktopDelaySec: Int
                val alarmVolume: Float
                val alarmVibrate: Boolean
                val privacyRedacted: Boolean

                if (unlocked) {
                    val prefs = AlarmPrefsRepository.getCePrefs(appCtx)
                    val state = AlarmPrefsRepository.getCeState(appCtx)
                    mutedUntilMs = prefs.mutedUntilMs
                    alreadyFired = alarmKey in state.firedLedger
                    autoSilenceSec = prefs.autoSilenceSec
                    gentleRamp = prefs.gentleVolumeRampEnabled
                    desktopDelaySec = prefs.desktopPriorityDelaySec
                    alarmVolume = prefs.alarmVolume
                    alarmVibrate = prefs.alarmVibrate
                    privacyRedacted = prefs.alarmPrivacyMode
                } else {
                    val mirror = AlarmPrefsRepository.getDeMirror(appCtx)
                    mutedUntilMs = mirror.mutedUntilMs
                    alreadyFired = alarmKey in mirror.deFiredLedger
                    autoSilenceSec = mirror.autoSilenceSec
                    gentleRamp = mirror.gentleVolumeRampEnabled
                    desktopDelaySec = 0 // Skip grace delay cleanly when locked in Direct Boot
                    alarmVolume = mirror.alarmVolume
                    alarmVibrate = mirror.alarmVibrate
                    privacyRedacted = true
                }

                if (alreadyFired) {
                    AlarmScheduleManager.rescheduleAll(appCtx)
                    return@launch
                }

                // Mark fired BEFORE rescheduling so LATE_WINDOW_MS never re-arms this alarm in a 500ms loop.
                // Snoozes use distinct `:sN` keys and follow-ups use `|followup`, so they remain unaffected.
                if (unlocked) {
                    AlarmPrefsRepository.markFiredCe(appCtx, alarmKey, nowMs)
                } else {
                    AlarmPrefsRepository.markFiredDe(appCtx, alarmKey, nowMs)
                }

                // Always top up the 16-event chained AlarmManager window AFTER marking this alarm fired
                AlarmScheduleManager.rescheduleAll(appCtx)

                if (mutedUntilMs != null && nowMs < mutedUntilMs) {
                    return@launch
                }

                // Offline bit-1 COMPLETION_REQUIRED check (only when unlocked)
                if (unlocked && onlyIfUnlogged && !periodKey.isNullOrBlank()) {
                    val meta = SnapshotStore.getMeta(appCtx)
                    if (meta.serverOrigin.isNotEmpty() && meta.userId.isNotEmpty()) {
                        val horizon = SnapshotStore.getHorizonForScope(appCtx, meta.serverOrigin, meta.userId)
                        if (horizon != null) {
                            val queue = PendingMutationQueue.snapshotAllForScope(appCtx, meta.serverOrigin, meta.userId)
                            if (WidgetStateResolver.isPeriodCompletedOffline(horizon, periodKey, queue)) {
                                return@launch
                            }
                        }
                    }
                }

                if (alertStyle == "gentle") {
                    AlarmNotificationHelper.postGentleNotification(
                        context = appCtx,
                        alarmKey = alarmKey,
                        baseAlarmKey = baseAlarmKey,
                        soundId = soundId,
                        periodKey = if (unlocked) periodKey else null,
                        titleAr = titleAr,
                        bodyAr = bodyAr,
                        privacyRedacted = privacyRedacted,
                    )
                    return@launch
                }

                // Full lock-screen alarm via AlarmRingingService with minSdk 24-safe API 31+ FGS fallback
                val serviceIntent = Intent(appCtx, AlarmRingingService::class.java).apply {
                    putExtra(AlarmRingingService.EXTRA_ALARM_KEY, alarmKey)
                    putExtra(AlarmRingingService.EXTRA_BASE_ALARM_KEY, baseAlarmKey)
                    putExtra(AlarmRingingService.EXTRA_SNOOZE_INDEX, snoozeIndex)
                    putExtra(AlarmRingingService.EXTRA_SNOOZE_MIN, snoozeMin)
                    putExtra(AlarmRingingService.EXTRA_MAX_SNOOZES, maxSnoozes ?: -1)
                    putExtra(AlarmRingingService.EXTRA_SOUND_ID, soundId)
                    putExtra(AlarmRingingService.EXTRA_TITLE_AR, titleAr)
                    putExtra(AlarmRingingService.EXTRA_BODY_AR, bodyAr)
                    if (periodKey != null) putExtra(AlarmRingingService.EXTRA_PERIOD_KEY, periodKey)
                    putExtra(AlarmRingingService.EXTRA_TARGET_DEVICES, targetDevices)
                    putExtra(AlarmRingingService.EXTRA_ONLY_IF_UNLOGGED, onlyIfUnlogged)
                    putExtra(AlarmRingingService.EXTRA_FOLLOW_UP_MIN, followUpMin ?: -1)
                    putExtra(AlarmRingingService.EXTRA_PRIVACY_REDACTED, privacyRedacted)
                    putExtra(AlarmRingingService.EXTRA_DESKTOP_DELAY_SEC, desktopDelaySec)
                    putExtra(AlarmRingingService.EXTRA_AUTO_SILENCE_SEC, autoSilenceSec)
                    putExtra(AlarmRingingService.EXTRA_GENTLE_RAMP, gentleRamp)
                    putExtra(AlarmRingingService.EXTRA_ALARM_VOLUME, alarmVolume)
                    putExtra(AlarmRingingService.EXTRA_ALARM_VIBRATE, alarmVibrate)
                }

                try {
                    ContextCompat.startForegroundService(appCtx, serviceIntent)
                } catch (e: IllegalStateException) {
                    val isFgsBlocked = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                        e is ForegroundServiceStartNotAllowedException
                    if (isFgsBlocked || Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        val fallbackNotif = AlarmNotificationHelper.buildRingingNotification(
                            context = appCtx,
                            alarmKey = alarmKey,
                            baseAlarmKey = baseAlarmKey,
                            snoozeIndex = snoozeIndex,
                            snoozeMin = snoozeMin,
                            maxSnoozes = maxSnoozes,
                            soundId = soundId,
                            periodKey = periodKey,
                            titleAr = titleAr,
                            bodyAr = bodyAr,
                            privacyRedacted = privacyRedacted,
                            useFallbackAudioChannel = true,
                            targetDevices = targetDevices,
                            onlyIfUnlogged = onlyIfUnlogged,
                        )
                        val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                        runCatching { nm?.notify(AlarmNotificationHelper.RINGING_NOTIF_ID, fallbackNotif) }
                    }
                }
            } finally {
                handoffLock?.let { wl -> runCatching { if (wl.isHeld) wl.release() } }
                pendingResult.finish()
            }
        }
    }

    companion object {
        const val EXTRA_ALARM_KEY = "extra_alarm_key"
        const val EXTRA_BASE_ALARM_KEY = "extra_base_alarm_key"
        const val EXTRA_SNOOZE_INDEX = "extra_snooze_index"
        const val EXTRA_ALERT_STYLE = "extra_alert_style"
        const val EXTRA_SOUND_ID = "extra_sound_id"
        const val EXTRA_SNOOZE_MIN = "extra_snooze_min"
        const val EXTRA_MAX_SNOOZES = "extra_max_snoozes"
        const val EXTRA_TITLE_AR = "extra_title_ar"
        const val EXTRA_BODY_AR = "extra_body_ar"
        const val EXTRA_PERIOD_KEY = "extra_period_key"
        const val EXTRA_TARGET_DEVICES = "extra_target_devices"
        const val EXTRA_ONLY_IF_UNLOGGED = "extra_only_if_unlogged"
        const val EXTRA_FOLLOW_UP_MIN = "extra_follow_up_min"
        const val EXTRA_IS_FOLLOW_UP = "extra_is_follow_up"
    }
}
