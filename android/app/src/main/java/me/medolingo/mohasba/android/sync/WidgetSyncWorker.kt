package me.medolingo.mohasba.android.sync

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import me.medolingo.mohasba.android.R
import me.medolingo.mohasba.android.alarms.AlarmNotificationHelper
import me.medolingo.mohasba.android.bridge.PendingMutationQueue
import me.medolingo.mohasba.android.bridge.RuntimeMetaRepository
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.widgets.WidgetBoundaryReceiver
import me.medolingo.mohasba.android.widgets.WidgetStateResolver
import java.util.concurrent.TimeUnit

/**
 * Background widget sync + offline queue drain worker:
 * delegates core flush + snapshot fetch cleanly to `WidgetSyncRunner`.
 */
class WidgetSyncWorker(
    appContext: Context,
    workerParams: WorkerParameters,
) : CoroutineWorker(appContext, workerParams) {

    override suspend fun getForegroundInfo(): ForegroundInfo {
        AlarmNotificationHelper.ensureSilentCoreChannels(applicationContext)
        val notification = NotificationCompat.Builder(
            applicationContext,
            AlarmNotificationHelper.GRACE_CHANNEL_ID,
        )
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("مزامنة جدول المحاسبة")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setSilent(true)
            .setSound(null)
            .setDefaults(0)
            .setOngoing(true)
            .build()
        return ForegroundInfo(SYNC_FOREGROUND_NOTIF_ID, notification)
    }

    override suspend fun doWork(): Result {
        val forceBypass = inputData.getBoolean(KEY_FORCE_BYPASS_ETAG, false)
        val outcome = WidgetSyncRunner.launchSingleFlightSync(
            context = applicationContext,
            forceBypassEtag = forceBypass,
            allowWhenWebViewActive = forceBypass,
            useTightTimeouts = false,
        ).await()
        return when (outcome) {
            WidgetSyncOutcome.TRANSIENT_ERROR -> Result.retry()
            else -> Result.success()
        }
    }

    companion object {
        private const val PERIODIC_WORK_NAME = "mohasba_widget_periodic_sync"
        private const val TAP_FLUSH_WORK_NAME = "mohasba_widget_tap_flush"
        private const val TAP_FLUSH_FOLLOWUP_WORK_NAME = "mohasba_widget_tap_flush_followup"
        private const val FORCE_SYNC_WORK_NAME = "mohasba_widget_force_sync"
        private const val KEY_FORCE_BYPASS_ETAG = "force_bypass_etag"
        private const val BOUNDARY_ALARM_REQUEST_CODE = 44091
        private const val SYNC_FOREGROUND_NOTIF_ID = 44092

        /** Optional hook invoked by AlarmScheduleManager after background snapshot commits. */
        @Volatile
        var onSnapshotCommittedCallback: ((Context) -> Unit)? = null

        private val connectedConstraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        fun ensureLifecycleCallbacksRegistered() {
            RuntimeMetaRepository.registerWebViewLifecycleCallbacks(
                onStart = { MohasbaApiClient.cancelActiveCall() },
                onStop = { appCtx ->
                    CoroutineScope(Dispatchers.IO).launch {
                        val meta = SnapshotStore.getMeta(appCtx)
                        if (meta.serverOrigin.isNotEmpty() && meta.userId.isNotEmpty() && !meta.authRequired) {
                            val pending = PendingMutationQueue.snapshotSendableForScope(
                                appCtx,
                                meta.serverOrigin,
                                meta.userId,
                            )
                            if (pending.isNotEmpty()) {
                                enqueueTapFlush(appCtx)
                            }
                        }
                    }
                },
            )
        }

        fun ensurePeriodicSyncScheduled(context: Context) {
            val request = PeriodicWorkRequestBuilder<WidgetSyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(connectedConstraints)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
                PERIODIC_WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                request,
            )
        }

        fun cancelPeriodicSync(context: Context) {
            WorkManager.getInstance(context.applicationContext).cancelUniqueWork(PERIODIC_WORK_NAME)
        }

        fun enqueueTapFlush(context: Context) {
            val request = OneTimeWorkRequestBuilder<WidgetSyncWorker>()
                .setConstraints(connectedConstraints)
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                TAP_FLUSH_WORK_NAME,
                ExistingWorkPolicy.KEEP,
                request,
            )
        }

        fun enqueueExpeditedSyncReplace(context: Context) {
            val data = androidx.work.workDataOf(KEY_FORCE_BYPASS_ETAG to true)
            val request = OneTimeWorkRequestBuilder<WidgetSyncWorker>()
                .setConstraints(connectedConstraints)
                .setInputData(data)
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                FORCE_SYNC_WORK_NAME,
                ExistingWorkPolicy.REPLACE,
                request,
            )
        }

        internal fun enqueuePostDrainFollowUp(context: Context) {
            val request = OneTimeWorkRequestBuilder<WidgetSyncWorker>()
                .setConstraints(connectedConstraints)
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                TAP_FLUSH_FOLLOWUP_WORK_NAME,
                ExistingWorkPolicy.KEEP,
                request,
            )
        }

        /**
         * Schedules a single Doze-aware `setAndAllowWhileIdle()` boundary wakeup (no status-bar alarm icon)
         * so Glance widgets flip to the next prayer window / Islamic day rollover instead of ticking negative.
         */
        suspend fun scheduleNextBoundaryRedraw(context: Context) {
            val appCtx = context.applicationContext
            val horizon = SnapshotStore.getHorizon(appCtx) ?: return
            val nowMs = System.currentTimeMillis()
            val nextMs = WidgetStateResolver.computeNextTransitionMs(horizon, nowMs, minLeadMs = 1_000L)
            val alarmManager = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(appCtx, WidgetBoundaryReceiver::class.java)
            val pi = PendingIntent.getBroadcast(
                appCtx,
                BOUNDARY_ALARM_REQUEST_CODE,
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            runCatching {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, nextMs, pi)
            }
        }
    }
}
