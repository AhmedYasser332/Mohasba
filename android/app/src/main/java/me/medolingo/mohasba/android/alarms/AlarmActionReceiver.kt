package me.medolingo.mohasba.android.alarms

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import me.medolingo.mohasba.android.bridge.PendingMutationQueue
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.bridge.WidgetActionFlag
import me.medolingo.mohasba.android.bridge.makeWidgetCellKey
import me.medolingo.mohasba.android.sync.WidgetSyncWorker
import me.medolingo.mohasba.android.widgets.WidgetRefreshCoordinator

/**
 * Internal (`exported="false"`, `directBootAware="true"`) BroadcastReceiver handling
 * inline notification actions safely without ever calling `startForegroundService()` on stopped services.
 */
class AlarmActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action !in setOf(ACTION_DISMISS, ACTION_SNOOZE, ACTION_GENTLE_COMPLETE)) return

        val alarmKey = intent.getStringExtra(EXTRA_ALARM_KEY)?.trim().orEmpty()
        val baseAlarmKey = intent.getStringExtra(EXTRA_BASE_ALARM_KEY)?.trim().orEmpty().ifEmpty { alarmKey }
        val snoozeIndex = intent.getIntExtra(EXTRA_SNOOZE_INDEX, 0)
        val snoozeMin = intent.getIntExtra(EXTRA_SNOOZE_MIN, 5).coerceIn(1, 60)
        val rawMaxSnoozes = intent.getIntExtra(EXTRA_MAX_SNOOZES, -1)
        val maxSnoozes: Int? = if (rawMaxSnoozes < 0) null else rawMaxSnoozes
        val soundId = NaturalSoundCatalog.sanitizeSoundId(intent.getStringExtra(EXTRA_SOUND_ID))
        val periodKey = intent.getStringExtra(EXTRA_PERIOD_KEY)?.trim()?.ifEmpty { null }
        val targetDevices = intent.getStringExtra(EXTRA_TARGET_DEVICES)?.trim().orEmpty().ifEmpty { "all" }
        val onlyIfUnlogged = intent.getBooleanExtra(EXTRA_ONLY_IF_UNLOGGED, periodKey != null)
        val titleAr = intent.getStringExtra(EXTRA_TITLE_AR)?.trim().orEmpty().ifEmpty { "غفوة منبه جدول المحاسبة" }
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, AlarmNotificationHelper.RINGING_NOTIF_ID)

        val appCtx = context.applicationContext
        val pendingResult = goAsync()

        CoroutineScope(Dispatchers.IO).launch {
            try {
                // Stop active ringing service cleanly and dismiss notification immediately
                AlarmRingingService.stopActiveRinging(appCtx)
                val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.cancel(notifId)
                nm?.cancel(AlarmNotificationHelper.RINGING_NOTIF_ID)
                nm?.cancel(AlarmNotificationHelper.GRACE_NOTIF_ID)

                val unlocked = AlarmPrefsRepository.isUserUnlocked(appCtx)
                if (unlocked) {
                    AlarmPrefsRepository.ensureDeReconciled(appCtx)
                }

                when (action) {
                    ACTION_DISMISS -> {
                        if (alarmKey.isNotEmpty()) {
                            if (unlocked) {
                                AlarmPrefsRepository.markFiredCe(appCtx, alarmKey)
                            } else {
                                AlarmPrefsRepository.markFiredDe(appCtx, alarmKey)
                            }
                        }
                        // Always persist & reschedule locally BEFORE bounded network ack inside 10s goAsync()
                        AlarmScheduleManager.rescheduleAll(appCtx)
                        if (unlocked && alarmKey.isNotEmpty()) {
                            withTimeoutOrNull(4_000L) {
                                AlarmAckClient.postAck(appCtx, alarmKey, "dismissed")
                            }
                        }
                    }

                    ACTION_SNOOZE -> {
                        val nextSnoozeIndex = snoozeIndex + 1
                        val canSnooze = maxSnoozes == null || snoozeIndex < maxSnoozes
                        if (alarmKey.isNotEmpty()) {
                            if (unlocked) {
                                AlarmPrefsRepository.markFiredCe(appCtx, alarmKey)
                            } else {
                                AlarmPrefsRepository.markFiredDe(appCtx, alarmKey)
                            }
                        }
                        if (canSnooze && baseAlarmKey.isNotEmpty()) {
                            val nextFireMs = System.currentTimeMillis() + snoozeMin * 60_000L
                            val nextKey = formatAlarmAckKey(baseAlarmKey, nextSnoozeIndex)
                            if (unlocked) {
                                AlarmPrefsRepository.updateCeState(appCtx) { st ->
                                    st.copy(
                                        pendingSnoozes = st.pendingSnoozes.filterNot {
                                            it.baseAlarmKey == baseAlarmKey && it.snoozeIndex == nextSnoozeIndex
                                        } + PendingSnoozeEntry(
                                            baseAlarmKey = baseAlarmKey,
                                            snoozeIndex = nextSnoozeIndex,
                                            fireAtMs = nextFireMs,
                                            maxSnoozes = maxSnoozes,
                                            snoozeMin = snoozeMin,
                                            alertStyle = "alarm",
                                            soundId = soundId,
                                            titleAr = titleAr,
                                            bodyAr = "تذكير بعد الغفوة",
                                            periodKey = periodKey,
                                            deepLinkUrl = "/?view=now",
                                            targetDevices = targetDevices,
                                            onlyIfUnlogged = onlyIfUnlogged,
                                            followUpCheckMin = null,
                                        ),
                                    )
                                }
                            } else {
                                AlarmPrefsRepository.updateDeMirror(appCtx) { m ->
                                    m.copy(
                                        dePendingSnoozes = m.dePendingSnoozes.filterNot { it.alarmKey == nextKey } +
                                            DirectBootAlarmEntry(
                                                alarmKey = nextKey,
                                                baseAlarmKey = baseAlarmKey,
                                                snoozeIndex = nextSnoozeIndex,
                                                fireAtMs = nextFireMs,
                                                alertStyle = "alarm",
                                                soundId = soundId,
                                                snoozeMin = snoozeMin,
                                                maxSnoozes = maxSnoozes,
                                            ),
                                    )
                                }
                            }
                        }
                        // Arm the persisted snooze in AlarmManager FIRST before bounded network ack!
                        AlarmScheduleManager.rescheduleAll(appCtx)
                        if (unlocked && alarmKey.isNotEmpty()) {
                            withTimeoutOrNull(4_000L) {
                                AlarmAckClient.postAck(appCtx, alarmKey, "snoozed")
                            }
                        }
                    }

                    ACTION_GENTLE_COMPLETE -> {
                        if (unlocked && !periodKey.isNullOrBlank()) {
                            enqueueRemainingBulkPeriod(appCtx, periodKey)
                            if (alarmKey.isNotEmpty()) {
                                AlarmPrefsRepository.markFiredCe(appCtx, alarmKey)
                                withTimeoutOrNull(4_000L) {
                                    AlarmAckClient.postAck(appCtx, alarmKey, "completed")
                                }
                            }
                        }
                    }
                }
            } finally {
                pendingResult.finish()
            }
        }
    }

    private suspend fun enqueueRemainingBulkPeriod(context: Context, periodKey: String) {
        val meta = SnapshotStore.getMeta(context)
        if (meta.serverOrigin.isEmpty() || meta.userId.isEmpty()) return
        val horizon = SnapshotStore.getHorizonForScope(context, meta.serverOrigin, meta.userId) ?: return
        val targetWindow = horizon.windows.firstOrNull { it.periodKey == periodKey } ?: return
        val pending = PendingMutationQueue.snapshotAllForScope(context, meta.serverOrigin, meta.userId)
        val pendingKeys = pending.filterNot { it.attentionNeeded }
            .map { makeWidgetCellKey(it.actionId, it.logDate) }
            .toSet()

        val nowMs = System.currentTimeMillis()
        var enqueuedAny = false
        for (tuple in targetWindow.actions) {
            if ((tuple.flags and WidgetActionFlag.BULK_PERIOD) == 0) continue
            val action = horizon.actionsCatalog.getOrNull(tuple.actionIdx) ?: continue
            val cellKey = makeWidgetCellKey(action.actionId, targetWindow.islamicDate)
            val baseLog = horizon.logsByCell[cellKey]
            if (baseLog?.status != null || cellKey in pendingKeys) continue
            PendingMutationQueue.enqueueDone(
                context = context,
                serverOrigin = meta.serverOrigin,
                userId = meta.userId,
                workspaceEpoch = horizon.workspaceEpoch,
                actionId = action.actionId,
                logDate = targetWindow.islamicDate,
                existingLog = baseLog,
                activeTargetVersionId = action.activeTargetVersionId,
                nowMs = nowMs,
            )
            enqueuedAny = true
        }
        if (enqueuedAny) {
            WidgetRefreshCoordinator.refreshAllWidgets(context)
            WidgetSyncWorker.enqueueTapFlush(context)
        }
    }

    companion object {
        const val ACTION_DISMISS = "me.medolingo.mohasba.android.action.ALARM_DISMISS"
        const val ACTION_SNOOZE = "me.medolingo.mohasba.android.action.ALARM_SNOOZE"
        const val ACTION_GENTLE_COMPLETE = "me.medolingo.mohasba.android.action.GENTLE_COMPLETE"

        const val EXTRA_ALARM_KEY = "extra_alarm_key"
        const val EXTRA_BASE_ALARM_KEY = "extra_base_alarm_key"
        const val EXTRA_SNOOZE_INDEX = "extra_snooze_index"
        const val EXTRA_SNOOZE_MIN = "extra_snooze_min"
        const val EXTRA_MAX_SNOOZES = "extra_max_snoozes"
        const val EXTRA_SOUND_ID = "extra_sound_id"
        const val EXTRA_PERIOD_KEY = "extra_period_key"
        const val EXTRA_TARGET_DEVICES = "extra_target_devices"
        const val EXTRA_ONLY_IF_UNLOGGED = "extra_only_if_unlogged"
        const val EXTRA_TITLE_AR = "extra_title_ar"
        const val EXTRA_NOTIF_ID = "extra_notif_id"
    }
}
