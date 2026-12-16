package me.medolingo.mohasba.android.alarms

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import me.medolingo.mohasba.android.MainActivity
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.bridge.WidgetJson

/**
 * Chained 16-event Doze-resistant Android AlarmManager scheduler (`design.md` §4.1):
 * - Uses `setAlarmClock()` strictly for `alertStyle == "alarm"` and `setExactAndAllowWhileIdle()` for `"gentle"`.
 * - Guards BOTH behind `SDK_INT < 31 || canScheduleExactAlarms()` + `try/catch (SecurityException)`
 *   falling back cleanly to `setAndAllowWhileIdle()`.
 * - Supports pre-unlock Direct Boot via zero-PII DE mirror and runs `ensureDeReconciled()` on every CE reschedule.
 */
object AlarmScheduleManager {
    private const val MAX_CHAINED_ALARMS = 16
    private const val LATE_WINDOW_MS = 120_000L

    private val scheduleMutex = Mutex()

    private data class ArmableAlarm(
        val alarmKey: String,
        val baseAlarmKey: String,
        val snoozeIndex: Int,
        val fireAtMs: Long,
        val alertStyle: String,
        val soundId: String,
        val snoozeMin: Int,
        val maxSnoozes: Int?,
        val titleAr: String,
        val bodyAr: String,
        val periodKey: String?,
        val targetDevices: String,
        val onlyIfUnlogged: Boolean,
        val followUpCheckMin: Int?,
        val isFollowUp: Boolean = false,
    )

    fun canScheduleExactAlarmsCompat(context: Context): Boolean {
        val am = context.applicationContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            ?: return false
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
    }

    private fun buildTriggerPendingIntent(context: Context, item: ArmableAlarm): Pair<Int, PendingIntent> {
        val reqCode = stablePositiveInt31("mohasba_alarm:${item.alarmKey}")
        val intent = Intent(context.applicationContext, AlarmTriggerReceiver::class.java).apply {
            putExtra(AlarmTriggerReceiver.EXTRA_ALARM_KEY, item.alarmKey)
            putExtra(AlarmTriggerReceiver.EXTRA_BASE_ALARM_KEY, item.baseAlarmKey)
            putExtra(AlarmTriggerReceiver.EXTRA_SNOOZE_INDEX, item.snoozeIndex)
            putExtra(AlarmTriggerReceiver.EXTRA_ALERT_STYLE, item.alertStyle)
            putExtra(AlarmTriggerReceiver.EXTRA_SOUND_ID, item.soundId)
            putExtra(AlarmTriggerReceiver.EXTRA_SNOOZE_MIN, item.snoozeMin)
            putExtra(AlarmTriggerReceiver.EXTRA_MAX_SNOOZES, item.maxSnoozes ?: -1)
            putExtra(AlarmTriggerReceiver.EXTRA_TITLE_AR, item.titleAr)
            putExtra(AlarmTriggerReceiver.EXTRA_BODY_AR, item.bodyAr)
            if (item.periodKey != null) putExtra(AlarmTriggerReceiver.EXTRA_PERIOD_KEY, item.periodKey)
            putExtra(AlarmTriggerReceiver.EXTRA_TARGET_DEVICES, item.targetDevices)
            putExtra(AlarmTriggerReceiver.EXTRA_ONLY_IF_UNLOGGED, item.onlyIfUnlogged)
            putExtra(AlarmTriggerReceiver.EXTRA_FOLLOW_UP_MIN, item.followUpCheckMin ?: -1)
            putExtra(AlarmTriggerReceiver.EXTRA_IS_FOLLOW_UP, item.isFollowUp)
        }
        val pi = PendingIntent.getBroadcast(
            context.applicationContext,
            reqCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return reqCode to pi
    }

    private fun cancelRequestCode(context: Context, reqCode: Int) {
        val am = context.applicationContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val intent = Intent(context.applicationContext, AlarmTriggerReceiver::class.java)
        val pi = PendingIntent.getBroadcast(
            context.applicationContext,
            reqCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_NO_CREATE,
        )
        if (pi != null) {
            runCatching { am.cancel(pi) }
            runCatching { pi.cancel() }
        }
    }

    private fun armSingleAlarm(context: Context, am: AlarmManager, item: ArmableAlarm): Int {
        val (reqCode, triggerPi) = buildTriggerPendingIntent(context, item)
        val triggerAt = maxOf(System.currentTimeMillis() + 500L, item.fireAtMs)
        val exactAllowed = canScheduleExactAlarmsCompat(context)

        if (exactAllowed) {
            try {
                if (item.alertStyle == "alarm") {
                    val showIntent = Intent(context.applicationContext, MainActivity::class.java)
                    val showPi = PendingIntent.getActivity(
                        context.applicationContext,
                        reqCode,
                        showIntent,
                        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                    )
                    am.setAlarmClock(AlarmManager.AlarmClockInfo(triggerAt, showPi), triggerPi)
                } else {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, triggerPi)
                }
                return reqCode
            } catch (_: SecurityException) {
                // Fall through cleanly to setAndAllowWhileIdle
            }
        }
        runCatching {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, triggerPi)
        }
        return reqCode
    }

    suspend fun rescheduleAll(context: Context): Int = scheduleMutex.withLock {
        val appCtx = context.applicationContext
        val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return@withLock 0
        val nowMs = System.currentTimeMillis()

        if (!AlarmPrefsRepository.isUserUnlocked(appCtx)) {
            return@withLock rescheduleFromDirectBootMirror(appCtx, am, nowMs)
        }

        // Always reconcile any pre-unlock DE markers into CE first
        AlarmPrefsRepository.ensureDeReconciled(appCtx)

        val rawSchedulerJson = SnapshotStore.getRawSchedulerSnapshotJson(appCtx)
        val snapshot = rawSchedulerJson?.let {
            runCatching {
                WidgetJson.codec.decodeFromString(NativeSchedulerSnapshotDto.serializer(), it)
            }.getOrNull()
        }
        val prefs = AlarmPrefsRepository.getCePrefs(appCtx)
        val ceState = AlarmPrefsRepository.getCeState(appCtx)
        val candidates = mutableListOf<ArmableAlarm>()

        if (snapshot != null) {
            for (ev in snapshot.alarms) {
                if (ev.targetDevices == "desktop_only") continue
                if (ev.alarmKey in ceState.firedLedger) continue
                if (ev.triggerInstantMs < nowMs - LATE_WINDOW_MS) continue
                candidates.add(
                    ArmableAlarm(
                        alarmKey = ev.alarmKey,
                        baseAlarmKey = ev.alarmKey,
                        snoozeIndex = 0,
                        fireAtMs = ev.triggerInstantMs,
                        alertStyle = ev.alertStyle,
                        soundId = NaturalSoundCatalog.sanitizeSoundId(ev.soundId),
                        snoozeMin = ev.snoozeMin,
                        maxSnoozes = ev.maxSnoozes,
                        titleAr = ev.titleAr,
                        bodyAr = ev.bodyAr,
                        periodKey = ev.periodKey,
                        targetDevices = ev.targetDevices,
                        onlyIfUnlogged = ev.onlyIfUnlogged,
                        followUpCheckMin = ev.followUpCheckMin,
                    ),
                )
            }
        }

        for (sn in ceState.pendingSnoozes) {
            val key = formatAlarmAckKey(sn.baseAlarmKey, sn.snoozeIndex)
            if (key in ceState.firedLedger || sn.fireAtMs < nowMs - LATE_WINDOW_MS) continue
            candidates.add(
                ArmableAlarm(
                    alarmKey = key,
                    baseAlarmKey = sn.baseAlarmKey,
                    snoozeIndex = sn.snoozeIndex,
                    fireAtMs = sn.fireAtMs,
                    alertStyle = sn.alertStyle,
                    soundId = NaturalSoundCatalog.sanitizeSoundId(sn.soundId),
                    snoozeMin = sn.snoozeMin,
                    maxSnoozes = sn.maxSnoozes,
                    titleAr = sn.titleAr,
                    bodyAr = sn.bodyAr,
                    periodKey = sn.periodKey,
                    targetDevices = sn.targetDevices,
                    onlyIfUnlogged = sn.onlyIfUnlogged,
                    followUpCheckMin = sn.followUpCheckMin,
                ),
            )
        }

        for (fu in ceState.pendingFollowUps) {
            if (fu.followUpKey in ceState.firedLedger || fu.fireAtMs < nowMs - LATE_WINDOW_MS) continue
            candidates.add(
                ArmableAlarm(
                    alarmKey = fu.followUpKey,
                    baseAlarmKey = fu.baseAlarmKey,
                    snoozeIndex = 0,
                    fireAtMs = fu.fireAtMs,
                    alertStyle = "alarm",
                    soundId = NaturalSoundCatalog.sanitizeSoundId(fu.soundId),
                    snoozeMin = 0,
                    maxSnoozes = 0,
                    titleAr = fu.titleAr,
                    bodyAr = fu.bodyAr,
                    periodKey = fu.periodKey,
                    targetDevices = fu.targetDevices,
                    onlyIfUnlogged = true,
                    followUpCheckMin = null,
                    isFollowUp = true,
                ),
            )
        }

        val toArm = candidates.sortedBy { it.fireAtMs }.take(MAX_CHAINED_ALARMS)
        val newCodes = mutableListOf<Int>()
        for (item in toArm) {
            newCodes.add(armSingleAlarm(appCtx, am, item))
        }

        // Cancel any previously armed alarms (CE + pre-unlock DE Direct Boot) no longer in the active window
        val newCodeSet = newCodes.toSet()
        val prevDeCodes = runCatching { AlarmPrefsRepository.getDeMirror(appCtx).deArmedRequestCodes }
            .getOrDefault(emptyList())
        val allPreviousCodes = (ceState.armedRequestCodes + prevDeCodes).toSet()
        for (oldCode in allPreviousCodes) {
            if (oldCode !in newCodeSet) {
                cancelRequestCode(appCtx, oldCode)
            }
        }

        AlarmPrefsRepository.updateCeState(appCtx) { st ->
            st.copy(
                armedRequestCodes = newCodes,
                pendingSnoozes = st.pendingSnoozes.filter { it.fireAtMs >= nowMs - LATE_WINDOW_MS },
                pendingFollowUps = st.pendingFollowUps.filter { it.fireAtMs >= nowMs - LATE_WINDOW_MS },
            )
        }

        // Refresh zero-PII DE Direct Boot mirror for overnight OTA reboots
        val deEntries = toArm.map {
            DirectBootAlarmEntry(
                alarmKey = it.alarmKey,
                baseAlarmKey = it.baseAlarmKey,
                snoozeIndex = it.snoozeIndex,
                fireAtMs = it.fireAtMs,
                alertStyle = it.alertStyle,
                soundId = it.soundId,
                snoozeMin = it.snoozeMin,
                maxSnoozes = it.maxSnoozes,
            )
        }
        AlarmPrefsRepository.updateDeMirror(appCtx) { mirror ->
            mirror.copy(
                mutedUntilMs = prefs.mutedUntilMs,
                autoSilenceSec = prefs.autoSilenceSec,
                gentleVolumeRampEnabled = prefs.gentleVolumeRampEnabled,
                alarmVolume = prefs.alarmVolume,
                alarmVibrate = prefs.alarmVibrate,
                events = deEntries,
                deArmedRequestCodes = newCodes,
            )
        }

        toArm.size
    }

    private suspend fun rescheduleFromDirectBootMirror(
        appCtx: Context,
        am: AlarmManager,
        nowMs: Long,
    ): Int {
        val mirror = AlarmPrefsRepository.getDeMirror(appCtx)
        val combined = (mirror.events + mirror.dePendingSnoozes)
            .filter { it.alarmKey !in mirror.deFiredLedger && it.fireAtMs >= nowMs - LATE_WINDOW_MS }
            .distinctBy { it.alarmKey }
            .sortedBy { it.fireAtMs }
            .take(MAX_CHAINED_ALARMS)

        val newCodes = mutableListOf<Int>()
        for (ev in combined) {
            newCodes.add(
                armSingleAlarm(
                    appCtx,
                    am,
                    ArmableAlarm(
                        alarmKey = ev.alarmKey,
                        baseAlarmKey = ev.baseAlarmKey,
                        snoozeIndex = ev.snoozeIndex,
                        fireAtMs = ev.fireAtMs,
                        alertStyle = ev.alertStyle,
                        soundId = NaturalSoundCatalog.sanitizeSoundId(ev.soundId),
                        snoozeMin = ev.snoozeMin,
                        maxSnoozes = ev.maxSnoozes,
                        titleAr = AlarmNotificationHelper.NEUTRAL_PUBLIC_TITLE,
                        bodyAr = "",
                        periodKey = null,
                        targetDevices = "all",
                        onlyIfUnlogged = false,
                        followUpCheckMin = null,
                    ),
                ),
            )
        }
        val newCodeSet = newCodes.toSet()
        for (oldCode in mirror.deArmedRequestCodes) {
            if (oldCode !in newCodeSet) {
                cancelRequestCode(appCtx, oldCode)
            }
        }
        AlarmPrefsRepository.updateDeMirror(appCtx) { it.copy(deArmedRequestCodes = newCodes) }
        return combined.size
    }

    suspend fun cancelAllAlarms(context: Context) = scheduleMutex.withLock {
        val appCtx = context.applicationContext
        if (AlarmPrefsRepository.isUserUnlocked(appCtx)) {
            val ceState = AlarmPrefsRepository.getCeState(appCtx)
            for (code in ceState.armedRequestCodes) {
                cancelRequestCode(appCtx, code)
            }
            val deMirror = AlarmPrefsRepository.getDeMirror(appCtx)
            for (code in deMirror.deArmedRequestCodes) {
                cancelRequestCode(appCtx, code)
            }
            AlarmPrefsRepository.clearAllCeRuntimeState(appCtx)
        }
    }
}
