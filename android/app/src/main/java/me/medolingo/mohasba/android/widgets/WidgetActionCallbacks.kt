package me.medolingo.mohasba.android.widgets

import android.content.Context
import android.content.Intent
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.updateAll
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import me.medolingo.mohasba.android.MainActivity
import me.medolingo.mohasba.android.bridge.DeepLinkSanitizer
import me.medolingo.mohasba.android.bridge.PendingMutationQueue
import me.medolingo.mohasba.android.bridge.RuntimeMetaRepository
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.bridge.makeWidgetCellKey
import me.medolingo.mohasba.android.sync.WidgetSyncOutcome
import me.medolingo.mohasba.android.sync.WidgetSyncRunner
import me.medolingo.mohasba.android.sync.WidgetSyncWorker

object WidgetActionParams {
    val ACTION_ID = ActionParameters.Key<String>("action_id")
    val LOG_DATE = ActionParameters.Key<String>("log_date")
    val VIEW = ActionParameters.Key<String>("view")
    val OPEN_PERCENT = ActionParameters.Key<Boolean>("open_percent")
}

object WidgetRefreshCoordinator {
    suspend fun refreshAllWidgets(context: Context) {
        val appCtx = context.applicationContext
        // Hydrate & emit to reactive StateFlow (acquires & releases refreshMutex inside Hub)
        runCatching { WidgetUiStateHub.hydrateFromDiskAndPublish(appCtx) }
        // Call updateAll() strictly OUTSIDE refreshMutex so provideGlance() cannot self-deadlock
        runCatching { QuickLogGlanceWidget().updateAll(appCtx) }
        runCatching { CompactStatusGlanceWidget().updateAll(appCtx) }
    }
}

class LogSingleDoneAction : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters,
    ) {
        val actionId = parameters[WidgetActionParams.ACTION_ID] ?: return
        val logDate = parameters[WidgetActionParams.LOG_DATE] ?: return
        if (RuntimeMetaRepository.isPendingLogout(context)) return
        val meta = SnapshotStore.getMeta(context)
        if (meta.serverOrigin.isEmpty() || meta.userId.isEmpty()) return
        val horizon = SnapshotStore.getHorizonForScope(context, meta.serverOrigin, meta.userId) ?: return
        val actionMeta = horizon.actionsCatalog.firstOrNull { it.actionId == actionId }
        val existingLog = horizon.logsByCell[makeWidgetCellKey(actionId, logDate)]

        PendingMutationQueue.enqueueDone(
            context = context,
            serverOrigin = meta.serverOrigin,
            userId = meta.userId,
            workspaceEpoch = horizon.workspaceEpoch,
            actionId = actionId,
            logDate = logDate,
            existingLog = existingLog,
            activeTargetVersionId = actionMeta?.activeTargetVersionId,
        )
        WidgetRefreshCoordinator.refreshAllWidgets(context)
        WidgetSyncWorker.enqueueTapFlush(context)
    }
}

class BulkMosqueDoneAction : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters,
    ) {
        enqueueActiveBulkSubset(context, mosqueOnly = true)
    }
}

class BulkPeriodDoneAction : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters,
    ) {
        enqueueActiveBulkSubset(context, mosqueOnly = false)
    }
}

private suspend fun enqueueActiveBulkSubset(context: Context, mosqueOnly: Boolean) {
    if (RuntimeMetaRepository.isPendingLogout(context)) return
    val meta = SnapshotStore.getMeta(context)
    if (meta.serverOrigin.isEmpty() || meta.userId.isEmpty()) return
    val horizon = SnapshotStore.getHorizonForScope(context, meta.serverOrigin, meta.userId) ?: return
    val pending = PendingMutationQueue.snapshotAllForScope(context, meta.serverOrigin, meta.userId)
    val state = WidgetStateResolver.resolve(horizon, System.currentTimeMillis(), pending)
    val active = state.activeWindow ?: return
    val targetIds = if (mosqueOnly) {
        state.remainingBulkMosqueActionIds
    } else {
        state.remainingBulkPeriodActionIds
    }
    if (targetIds.isEmpty()) return

    val metaById = horizon.actionsCatalog.associateBy { it.actionId }
    val nowMs = System.currentTimeMillis()
    for (actionId in targetIds) {
        val existingLog = horizon.logsByCell[makeWidgetCellKey(actionId, active.islamicDate)]
        PendingMutationQueue.enqueueDone(
            context = context,
            serverOrigin = meta.serverOrigin,
            userId = meta.userId,
            workspaceEpoch = horizon.workspaceEpoch,
            actionId = actionId,
            logDate = active.islamicDate,
            existingLog = existingLog,
            activeTargetVersionId = metaById[actionId]?.activeTargetVersionId,
            nowMs = nowMs,
        )
    }
    WidgetRefreshCoordinator.refreshAllWidgets(context)
    WidgetSyncWorker.enqueueTapFlush(context)
}

class ForceWidgetSyncAction : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters,
    ) {
        val appCtx = context.applicationContext
        if (RuntimeMetaRepository.isPendingLogout(appCtx)) return
        // Atomic monotonic CAS claim: prevents concurrent stomping & recovers automatically after 15s
        val claimToken = WidgetUiStateHub.tryStartRefresh()
        if (claimToken == 0L) {
            return
        }
        RuntimeMetaRepository.markWidgetRefreshing()
        WidgetRefreshCoordinator.refreshAllWidgets(appCtx)

        var errorNotice: String? = null
        try {
            val deferred = WidgetSyncRunner.launchSingleFlightSync(
                context = appCtx,
                forceBypassEtag = true,
                allowWhenWebViewActive = true,
                useTightTimeouts = true,
            )
            val outcome = withTimeoutOrNull(9_000L) { deferred.await() }
            if (outcome == null || outcome == WidgetSyncOutcome.TRANSIENT_ERROR) {
                errorNotice = "تعذر التحديث الآن — اضغط ↻ للمحاولة"
                WidgetSyncWorker.enqueueExpeditedSyncReplace(appCtx)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            errorNotice = "تعذر التحديث الآن — اضغط ↻ للمحاولة"
            WidgetSyncWorker.enqueueExpeditedSyncReplace(appCtx)
        } finally {
            withContext(NonCancellable) {
                val cleared = WidgetUiStateHub.clearRefreshing(claimToken, errorNotice)
                if (cleared) {
                    RuntimeMetaRepository.clearWidgetRefreshing()
                }
                WidgetRefreshCoordinator.refreshAllWidgets(appCtx)
            }
        }
    }
}

object WidgetDeepLinkIntents {
    fun buildOpenAppIntent(
        context: Context,
        view: String = "now",
        actionId: String? = null,
        openPercent: Boolean = false,
    ): Intent {
        return Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(DeepLinkSanitizer.EXTRA_DEEP_LINK_VIEW, view)
            if (!actionId.isNullOrBlank()) {
                putExtra(DeepLinkSanitizer.EXTRA_DEEP_LINK_ACTION_ID, actionId)
            }
            if (openPercent && !actionId.isNullOrBlank()) {
                putExtra(DeepLinkSanitizer.EXTRA_DEEP_LINK_OPEN_PERCENT, true)
            }
        }
    }
}
