package me.medolingo.mohasba.android.sync

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import me.medolingo.mohasba.android.bridge.PendingMutationQueue
import me.medolingo.mohasba.android.bridge.RuntimeMetaRepository
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.security.SecureTokenRepository
import me.medolingo.mohasba.android.widgets.WidgetBoundaryReceiver
import me.medolingo.mohasba.android.widgets.WidgetRefreshCoordinator
import me.medolingo.mohasba.android.widgets.WidgetStateResolver
import java.util.concurrent.TimeUnit

/**
 * Background widget sync + offline queue drain worker (`design.md` §3.2):
 * - Uses `ExistingWorkPolicy.KEEP` + post-drain queue re-check (never `APPEND_OR_REPLACE` retry chains).
 * - Step A: bounded 5-round drain with zero-progress break on `race_conflict`.
 * - Step B: unified single-ETag `GET /api/widget/snapshot` guarded strictly by
 *   `sessionEpoch == startEpoch && !webViewActive`.
 */
class WidgetSyncWorker(
    appContext: Context,
    workerParams: WorkerParameters,
) : CoroutineWorker(appContext, workerParams) {

    override suspend fun doWork(): Result {
        val ctx = applicationContext
        if (RuntimeMetaRepository.isWebViewActive()) {
            return Result.success()
        }

        val initialMeta = SnapshotStore.getMeta(ctx)
        if (initialMeta.authRequired || initialMeta.serverOrigin.isEmpty() || initialMeta.userId.isEmpty()) {
            return Result.success()
        }

        val tokenResult = try {
            SecureTokenRepository.getTokenEntry(ctx, initialMeta.serverOrigin)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Transient Keymaster ProviderException: retry with WorkManager backoff instead of failing permanently
            return Result.retry()
        }
        val bearerToken = tokenResult.entry?.token ?: return Result.success()

        return PendingMutationQueue.syncInFlightMutex.withLock {
            if (RuntimeMetaRepository.isWebViewActive()) {
                return@withLock Result.success()
            }

            var currentMeta = SnapshotStore.getMeta(ctx)
            val origin = currentMeta.serverOrigin
            val userId = currentMeta.userId
            if (origin.isEmpty() || userId.isEmpty() || currentMeta.authRequired) {
                return@withLock Result.success()
            }

            // Step A: Bounded 5-round drain loop with zero-progress break
            var forceFreshSnapshot = false
            var shouldRetryLater = false

            for (round in 1..MAX_DRAIN_ROUNDS) {
                if (RuntimeMetaRepository.isWebViewActive()) {
                    return@withLock Result.success()
                }
                val batch = PendingMutationQueue.snapshotSendableForScope(ctx, origin, userId)
                if (batch.isEmpty()) break

                val roundStartEpoch = SnapshotStore.getMeta(ctx).sessionEpoch
                val expectedEpoch = batch.first().workspaceEpoch
                val sendSlice = batch.take(MAX_BATCH_SIZE)
                val envelopeDeviceId = sendSlice.first().deviceId

                when (
                    val res = MohasbaApiClient.postSyncBatch(
                        serverOrigin = origin,
                        bearerToken = bearerToken,
                        deviceId = envelopeDeviceId,
                        expectedUserId = userId,
                        expectedWorkspaceEpoch = expectedEpoch,
                        mutations = sendSlice,
                    )
                ) {
                    is SyncBatchApiResult.Ok -> {
                        val summary = PendingMutationQueue.applySyncOutcomes(ctx, origin, userId, res.outcomes)
                        if (summary.progressedCount > 0 || summary.resolvedCells.isNotEmpty()) {
                            SnapshotStore.applyConfirmedServerRows(
                                context = ctx,
                                startEpoch = roundStartEpoch,
                                serverOrigin = origin,
                                userId = userId,
                                updatedCells = summary.resolvedCells,
                            )
                        }
                        if (summary.progressedCount == 0) {
                            // Zero-progress break (e.g. only race_conflict items remain)
                            if (summary.conflictCount > 0) {
                                shouldRetryLater = true
                            }
                            break
                        }
                    }
                    SyncBatchApiResult.EpochMismatch -> {
                        PendingMutationQueue.clearScope(ctx, origin, userId)
                        SnapshotStore.clearEtagForEpochRefresh(ctx)
                        forceFreshSnapshot = true
                        break
                    }
                    SyncBatchApiResult.UserMismatch -> {
                        SnapshotStore.setAuthRequired(ctx, true)
                        cancelPeriodicSync(ctx)
                        WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                        return@withLock Result.success()
                    }
                    SyncBatchApiResult.ClientUpdateRequired -> {
                        SnapshotStore.setClientUpdateRequired(ctx, true)
                        WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                        return@withLock Result.success()
                    }
                    SyncBatchApiResult.Unauthorized -> {
                        SnapshotStore.setAuthRequired(ctx, true)
                        cancelPeriodicSync(ctx)
                        WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                        return@withLock Result.success()
                    }
                    is SyncBatchApiResult.PermanentClientError -> {
                        // Do not infinite-retry non-transient 4xx payload rejections; hand off cleanly on WebView open
                        break
                    }
                    is SyncBatchApiResult.TransientError -> {
                        return@withLock Result.retry()
                    }
                }
            }

            // Step B: Unified single-ETag snapshot refresh (widgetHorizon + schedulerSnapshot)
            if (RuntimeMetaRepository.isWebViewActive()) {
                return@withLock Result.success()
            }
            currentMeta = SnapshotStore.getMeta(ctx)
            val startEpoch = currentMeta.sessionEpoch
            val etagToSend = if (forceFreshSnapshot) null else currentMeta.lastEtag

            when (val snapRes = MohasbaApiClient.getWidgetSnapshot(origin, bearerToken, etagToSend)) {
                WidgetSnapshotApiResult.NotModified -> {
                    scheduleNextBoundaryRedraw(ctx)
                }
                is WidgetSnapshotApiResult.Ok -> {
                    val committed = SnapshotStore.commitFromBackgroundWorker(
                        context = ctx,
                        startEpoch = startEpoch,
                        serverOrigin = origin,
                        userId = userId,
                        widgetHorizonJson = snapRes.widgetHorizonJson,
                        schedulerSnapshotJson = snapRes.schedulerSnapshotJson,
                        etag = snapRes.etag,
                        nextTransitionMs = snapRes.nextTransitionMs,
                    )
                    if (committed) {
                        onSnapshotCommittedCallback?.invoke(ctx)
                        scheduleNextBoundaryRedraw(ctx)
                        WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                    }
                }
                WidgetSnapshotApiResult.ClientUpdateRequired -> {
                    SnapshotStore.setClientUpdateRequired(ctx, true)
                    WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                    return@withLock Result.success()
                }
                WidgetSnapshotApiResult.Unauthorized -> {
                    SnapshotStore.setAuthRequired(ctx, true)
                    cancelPeriodicSync(ctx)
                    WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                    return@withLock Result.success()
                }
                is WidgetSnapshotApiResult.TransientError -> {
                    shouldRetryLater = true
                }
            }

            // Post-drain queue re-check: enqueue under distinct follow-up name so WorkManager
            // does NOT silently drop KEEP while TAP_FLUSH_WORK_NAME is still RUNNING!
            val remainingAfterDrain = PendingMutationQueue.snapshotSendableForScope(ctx, origin, userId)
            if (remainingAfterDrain.isNotEmpty() && !shouldRetryLater && !RuntimeMetaRepository.isWebViewActive()) {
                enqueuePostDrainFollowUp(ctx)
            }

            if (shouldRetryLater) Result.retry() else Result.success()
        }
    }

    companion object {
        private const val PERIODIC_WORK_NAME = "mohasba_widget_periodic_sync"
        private const val TAP_FLUSH_WORK_NAME = "mohasba_widget_tap_flush"
        private const val TAP_FLUSH_FOLLOWUP_WORK_NAME = "mohasba_widget_tap_flush_followup"
        private const val MAX_DRAIN_ROUNDS = 5
        private const val MAX_BATCH_SIZE = 50
        private const val BOUNDARY_ALARM_REQUEST_CODE = 44091

        /** Optional hook invoked by Phase 4 AlarmScheduleManager after background snapshot commits. */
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
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
                TAP_FLUSH_WORK_NAME,
                ExistingWorkPolicy.KEEP,
                request,
            )
        }

        private fun enqueuePostDrainFollowUp(context: Context) {
            val request = OneTimeWorkRequestBuilder<WidgetSyncWorker>()
                .setConstraints(connectedConstraints)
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
