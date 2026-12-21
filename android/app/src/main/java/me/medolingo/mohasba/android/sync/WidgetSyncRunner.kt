package me.medolingo.mohasba.android.sync

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.withLock
import me.medolingo.mohasba.android.bridge.PendingMutationQueue
import me.medolingo.mohasba.android.bridge.RuntimeMetaRepository
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.security.SecureTokenRepository
import me.medolingo.mohasba.android.widgets.WidgetRefreshCoordinator

enum class WidgetSyncOutcome {
    SUCCESS,
    NOT_MODIFIED,
    SKIPPED,
    TRANSIENT_ERROR,
    AUTH_REQUIRED,
    CLIENT_UPDATE_REQUIRED,
}

/**
 * Shared single-flight widget sync runner used by:
 * - `ForceWidgetSyncAction` (direct <= 5.5s user-triggered refresh inside `goAsync()`),
 * - `MohasbaFirebaseMessagingService` (silent FCM `sync` data wake), and
 * - `WidgetSyncWorker` (WorkManager periodic & tap-flush fallback).
 *
 * Always flushes pending widget taps BEFORE fetching `/api/widget/snapshot` so user
 * taps are never lost, while `WidgetStateResolver` preserves any remaining unsent taps.
 */
object WidgetSyncRunner {
    private const val MAX_DRAIN_ROUNDS = 5
    private const val MAX_BATCH_SIZE = 50

    private val runnerScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val inFlightLock = Any()

    @Volatile
    private var inFlightSync: Deferred<WidgetSyncOutcome>? = null
    private var pendingRerun: Boolean = false
    private var pendingForceBypassEtag: Boolean = false
    private var pendingAllowWhenWebViewActive: Boolean = false
    private var pendingUseTightTimeouts: Boolean = false

    /**
     * Launches or joins a single-flight sync coroutine on the app-scoped `SupervisorJob`.
     * If a concurrent trigger arrives mid-flight (e.g., an FCM invalidation or manual refresh),
     * records a trailing rerun with OR-merged strongest flags so fresh server state is never dropped.
     */
    fun launchSingleFlightSync(
        context: Context,
        forceBypassEtag: Boolean,
        allowWhenWebViewActive: Boolean,
        useTightTimeouts: Boolean,
    ): Deferred<WidgetSyncOutcome> {
        val appCtx = context.applicationContext
        synchronized(inFlightLock) {
            val existing = inFlightSync
            if (existing != null && existing.isActive) {
                pendingRerun = true
                pendingForceBypassEtag = pendingForceBypassEtag || forceBypassEtag
                pendingAllowWhenWebViewActive = pendingAllowWhenWebViewActive || allowWhenWebViewActive
                pendingUseTightTimeouts = pendingUseTightTimeouts || useTightTimeouts
                return existing
            }
            pendingRerun = false
            pendingForceBypassEtag = false
            pendingAllowWhenWebViewActive = false
            pendingUseTightTimeouts = false
            val created = runnerScope.async {
                var curForce = forceBypassEtag
                var curAllowWebView = allowWhenWebViewActive
                var curTight = useTightTimeouts
                var lastOutcome = WidgetSyncOutcome.SKIPPED
                try {
                    while (true) {
                        lastOutcome = runSyncInternal(
                            context = appCtx,
                            forceBypassEtag = curForce,
                            allowWhenWebViewActive = curAllowWebView,
                            useTightTimeouts = curTight,
                        )
                        val shouldLoop = synchronized(inFlightLock) {
                            if (pendingRerun) {
                                curForce = pendingForceBypassEtag
                                curAllowWebView = pendingAllowWhenWebViewActive
                                curTight = pendingUseTightTimeouts
                                pendingRerun = false
                                pendingForceBypassEtag = false
                                pendingAllowWhenWebViewActive = false
                                pendingUseTightTimeouts = false
                                true
                            } else {
                                if (inFlightSync === this@async) {
                                    inFlightSync = null
                                }
                                false
                            }
                        }
                        if (!shouldLoop) break
                    }
                    lastOutcome
                } finally {
                    synchronized(inFlightLock) {
                        if (inFlightSync === this@async) {
                            inFlightSync = null
                        }
                    }
                }
            }
            inFlightSync = created
            return created
        }
    }

    suspend fun runSyncInternal(
        context: Context,
        forceBypassEtag: Boolean,
        allowWhenWebViewActive: Boolean,
        useTightTimeouts: Boolean,
    ): WidgetSyncOutcome {
        val ctx = context.applicationContext
        if (RuntimeMetaRepository.isPendingLogout(ctx)) {
            return WidgetSyncOutcome.SKIPPED
        }
        if (!allowWhenWebViewActive && RuntimeMetaRepository.isWebViewActive()) {
            return WidgetSyncOutcome.SKIPPED
        }

        val initialMeta = SnapshotStore.getMeta(ctx)
        if (initialMeta.authRequired || initialMeta.serverOrigin.isEmpty() || initialMeta.userId.isEmpty()) {
            return WidgetSyncOutcome.SKIPPED
        }

        val tokenResult = try {
            SecureTokenRepository.getTokenEntry(ctx, initialMeta.serverOrigin)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return WidgetSyncOutcome.TRANSIENT_ERROR
        }
        val bearerToken = tokenResult.entry?.token ?: return WidgetSyncOutcome.SKIPPED

        return PendingMutationQueue.syncInFlightMutex.withLock {
            if (RuntimeMetaRepository.isPendingLogout(ctx)) {
                return@withLock WidgetSyncOutcome.SKIPPED
            }
            if (!allowWhenWebViewActive && RuntimeMetaRepository.isWebViewActive()) {
                return@withLock WidgetSyncOutcome.SKIPPED
            }

            var currentMeta = SnapshotStore.getMeta(ctx)
            val origin = currentMeta.serverOrigin
            val userId = currentMeta.userId
            if (origin.isEmpty() || userId.isEmpty() || currentMeta.authRequired) {
                return@withLock WidgetSyncOutcome.SKIPPED
            }

            // Step A: Flush pending widget taps BEFORE fetching snapshot
            var forceFreshSnapshot = forceBypassEtag
            var shouldRetryLater = false

            for (round in 1..MAX_DRAIN_ROUNDS) {
                if (!allowWhenWebViewActive && RuntimeMetaRepository.isWebViewActive()) {
                    return@withLock WidgetSyncOutcome.SKIPPED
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
                        allowWhenWebViewActive = allowWhenWebViewActive,
                        useTightTimeouts = useTightTimeouts,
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
                        WidgetSyncWorker.cancelPeriodicSync(ctx)
                        WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                        return@withLock WidgetSyncOutcome.AUTH_REQUIRED
                    }
                    SyncBatchApiResult.ClientUpdateRequired -> {
                        SnapshotStore.setClientUpdateRequired(ctx, true)
                        WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                        return@withLock WidgetSyncOutcome.CLIENT_UPDATE_REQUIRED
                    }
                    SyncBatchApiResult.Unauthorized -> {
                        SnapshotStore.setAuthRequired(ctx, true)
                        WidgetSyncWorker.cancelPeriodicSync(ctx)
                        WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                        return@withLock WidgetSyncOutcome.AUTH_REQUIRED
                    }
                    is SyncBatchApiResult.PermanentClientError -> {
                        break
                    }
                    is SyncBatchApiResult.TransientError -> {
                        return@withLock WidgetSyncOutcome.TRANSIENT_ERROR
                    }
                }
            }

            // Step B: Unified snapshot refresh (bypassing ETag when requested)
            if (!allowWhenWebViewActive && RuntimeMetaRepository.isWebViewActive()) {
                return@withLock WidgetSyncOutcome.SKIPPED
            }
            currentMeta = SnapshotStore.getMeta(ctx)
            val startEpoch = currentMeta.sessionEpoch
            val etagToSend = if (forceFreshSnapshot) null else currentMeta.lastEtag

            val finalOutcome = when (
                val snapRes = MohasbaApiClient.getWidgetSnapshot(
                    serverOrigin = origin,
                    bearerToken = bearerToken,
                    lastEtag = etagToSend,
                    allowWhenWebViewActive = allowWhenWebViewActive,
                    useTightTimeouts = useTightTimeouts,
                )
            ) {
                WidgetSnapshotApiResult.NotModified -> {
                    WidgetSyncWorker.scheduleNextBoundaryRedraw(ctx)
                    if (forceBypassEtag || allowWhenWebViewActive) {
                        WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                    }
                    WidgetSyncOutcome.NOT_MODIFIED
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
                        allowWhenWebViewActive = allowWhenWebViewActive,
                    )
                    if (committed) {
                        WidgetSyncWorker.onSnapshotCommittedCallback?.invoke(ctx)
                        WidgetSyncWorker.scheduleNextBoundaryRedraw(ctx)
                        WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                    }
                    WidgetSyncOutcome.SUCCESS
                }
                WidgetSnapshotApiResult.ClientUpdateRequired -> {
                    SnapshotStore.setClientUpdateRequired(ctx, true)
                    WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                    return@withLock WidgetSyncOutcome.CLIENT_UPDATE_REQUIRED
                }
                WidgetSnapshotApiResult.Unauthorized -> {
                    SnapshotStore.setAuthRequired(ctx, true)
                    WidgetSyncWorker.cancelPeriodicSync(ctx)
                    WidgetRefreshCoordinator.refreshAllWidgets(ctx)
                    return@withLock WidgetSyncOutcome.AUTH_REQUIRED
                }
                is WidgetSnapshotApiResult.TransientError -> {
                    shouldRetryLater = true
                    WidgetSyncOutcome.TRANSIENT_ERROR
                }
            }

            val remainingAfterDrain = PendingMutationQueue.snapshotSendableForScope(ctx, origin, userId)
            if (remainingAfterDrain.isNotEmpty() && !shouldRetryLater && !RuntimeMetaRepository.isWebViewActive()) {
                WidgetSyncWorker.enqueuePostDrainFollowUp(ctx)
            }

            if (shouldRetryLater) WidgetSyncOutcome.TRANSIENT_ERROR else finalOutcome
        }
    }
}
