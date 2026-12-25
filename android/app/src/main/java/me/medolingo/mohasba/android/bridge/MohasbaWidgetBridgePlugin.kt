package me.medolingo.mohasba.android.bridge

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import me.medolingo.mohasba.android.alarms.AlarmRingingService
import me.medolingo.mohasba.android.alarms.AlarmScheduleManager
import me.medolingo.mohasba.android.sync.WidgetSyncOutcome
import me.medolingo.mohasba.android.sync.WidgetSyncRunner
import me.medolingo.mohasba.android.sync.WidgetSyncWorker
import me.medolingo.mohasba.android.widgets.WidgetRefreshCoordinator
import me.medolingo.mohasba.android.widgets.WidgetUiStateHub
import org.json.JSONObject

@CapacitorPlugin(name = "MohasbaWidgetBridge")
class MohasbaWidgetBridgePlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val deepLinkListener: (SanitizedDeepLink) -> Unit = { link ->
        val payload = JSObject().apply {
            put("view", link.view)
            put("actionId", link.actionId ?: JSONObject.NULL)
            put("openPercent", link.openPercent)
            put("appUrl", link.toAppUrl())
        }
        notifyListeners("deepLinkReceived", payload, false)
    }

    override fun load() {
        super.load()
        RuntimeMetaRepository.addDeepLinkListener(deepLinkListener)
        WidgetSyncWorker.ensureLifecycleCallbacksRegistered()
    }

    override fun handleOnDestroy() {
        RuntimeMetaRepository.removeDeepLinkListener(deepLinkListener)
        scope.cancel()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun syncWidgetHorizon(call: PluginCall) {
        val origin = call.getString("serverOrigin")?.trim().orEmpty()
        val userId = call.getString("userId")?.trim().orEmpty()
        val horizonJson = call.getString("widgetHorizonJson")?.trim().orEmpty()
        val schedulerJson = call.getString("schedulerSnapshotJson")?.trim()?.ifEmpty { null }
        if (origin.isEmpty() || userId.isEmpty() || horizonJson.isEmpty()) {
            call.reject("Missing serverOrigin, userId, or widgetHorizonJson", "INVALID_ARGUMENT")
            return
        }
        scope.launch {
            try {
                val meta = SnapshotStore.commitFromWebView(
                    context = context,
                    serverOrigin = origin,
                    userId = userId,
                    widgetHorizonJson = horizonJson,
                    schedulerSnapshotJson = schedulerJson,
                )
                WidgetSyncWorker.ensurePeriodicSyncScheduled(context)
                WidgetSyncWorker.scheduleNextBoundaryRedraw(context)
                WidgetSyncWorker.onSnapshotCommittedCallback?.invoke(context)
                WidgetRefreshCoordinator.refreshAllWidgets(context)
                call.resolve(
                    JSObject().apply {
                        put("ok", true)
                        put("sessionEpoch", meta.sessionEpoch)
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed syncing widget horizon", "WIDGET_SYNC_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun clearWidgetState(call: PluginCall) {
        scope.launch {
            try {
                runCatching { AlarmRingingService.stopActiveRinging(context) }
                runCatching { AlarmScheduleManager.cancelAllAlarms(context) }
                runCatching { MohasbaPrintPlugin.purgeStaleExportDirs(context, maxAgeMs = 0L) }
                val meta = SnapshotStore.clearForLogoutOrOriginSwitch(context)
                WidgetSyncWorker.cancelPeriodicSync(context)
                WidgetRefreshCoordinator.refreshAllWidgets(context)
                call.resolve(
                    JSObject().apply {
                        put("ok", true)
                        put("sessionEpoch", meta.sessionEpoch)
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed clearing widget state", "WIDGET_CLEAR_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun acquirePendingQueueForHandoff(call: PluginCall) {
        val origin = call.getString("serverOrigin")?.trim().orEmpty()
        val userId = call.getString("userId")?.trim().orEmpty()
        if (origin.isEmpty() || userId.isEmpty()) {
            call.reject("Missing serverOrigin or userId", "INVALID_ARGUMENT")
            return
        }
        scope.launch {
            try {
                val handoff = PendingMutationQueue.acquireForHandoff(context, origin, userId)
                val arr = JSArray()
                for (m in handoff.mutations) {
                    arr.put(
                        JSObject().apply {
                            put("mutation_id", m.mutationId)
                            put("device_id", m.deviceId)
                            put("parent_mutation_id", m.parentMutationId ?: JSONObject.NULL)
                            put("action_id", m.actionId)
                            put("log_date", m.logDate)
                            put("base_row_version", m.baseRowVersion ?: JSONObject.NULL)
                            put("availability_override", m.availabilityOverride ?: JSONObject.NULL)
                            put("status", m.status)
                            put("percent_value", m.percentValue ?: JSONObject.NULL)
                            put("qadaa_resolved_at", m.qadaaResolvedAt ?: JSONObject.NULL)
                            put("qadaa_dismissed_at", m.qadaaDismissedAt ?: JSONObject.NULL)
                            put("client_target_version_id", m.clientTargetVersionId ?: JSONObject.NULL)
                            put("note", m.note ?: JSONObject.NULL)
                            put("note_updated_at", m.noteUpdatedAt ?: JSONObject.NULL)
                            put("client_updated_at", m.clientUpdatedAt)
                            put("attention_needed", m.attentionNeeded)
                            put("updated_at_ms", m.updatedAtMs)
                        },
                    )
                }
                call.resolve(
                    JSObject().apply {
                        put("unsentMutations", arr)
                        put(
                            "backgroundSyncedSinceLastWebViewOpen",
                            handoff.backgroundSyncedSinceLastWebViewOpen,
                        )
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed acquiring pending queue", "WIDGET_HANDOFF_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun confirmPendingQueueHandoff(call: PluginCall) {
        val origin = call.getString("serverOrigin")?.trim().orEmpty()
        val userId = call.getString("userId")?.trim().orEmpty()
        if (origin.isEmpty() || userId.isEmpty()) {
            call.reject("Missing serverOrigin or userId", "INVALID_ARGUMENT")
            return
        }
        val idsArray = call.getArray("mutationIds")
        val ids = mutableSetOf<String>()
        if (idsArray != null) {
            for (i in 0 until idsArray.length()) {
                val id = idsArray.optString(i, "").trim()
                if (id.isNotEmpty()) ids.add(id)
            }
        }
        scope.launch {
            try {
                PendingMutationQueue.confirmHandoff(context, origin, userId, ids)
                WidgetRefreshCoordinator.refreshAllWidgets(context)
                call.resolve(JSObject().apply { put("ok", true) })
            } catch (e: Exception) {
                call.reject("Failed confirming queue handoff", "WIDGET_HANDOFF_CONFIRM_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun consumePendingDeepLink(call: PluginCall) {
        val link = RuntimeMetaRepository.consumePendingDeepLink()
        if (link == null) {
            call.resolve(JSObject().apply { put("deepLink", JSONObject.NULL) })
            return
        }
        call.resolve(
            JSObject().apply {
                put(
                    "deepLink",
                    JSObject().apply {
                        put("view", link.view)
                        put("actionId", link.actionId ?: JSONObject.NULL)
                        put("openPercent", link.openPercent)
                        put("appUrl", link.toAppUrl())
                    },
                )
            },
        )
    }

    @PluginMethod
    fun forceRefreshWidgets(call: PluginCall) {
        scope.launch {
            var errorNotice: String? = null
            val claimToken = WidgetUiStateHub.forceStartRefresh()
            try {
                RuntimeMetaRepository.markWidgetRefreshing()
                WidgetRefreshCoordinator.refreshAllWidgets(context)
                val deferred = WidgetSyncRunner.launchSingleFlightSync(
                    context = context,
                    forceBypassEtag = true,
                    allowWhenWebViewActive = true,
                    useTightTimeouts = true,
                )
                val outcome = withTimeoutOrNull(9_500L) { deferred.await() }
                val succeeded = outcome != null &&
                    outcome != WidgetSyncOutcome.TRANSIENT_ERROR &&
                    outcome != WidgetSyncOutcome.AUTH_REQUIRED &&
                    outcome != WidgetSyncOutcome.CLIENT_UPDATE_REQUIRED
                if (outcome == null || outcome == WidgetSyncOutcome.TRANSIENT_ERROR) {
                    errorNotice = "تعذر التحديث الآن — اضغط ↻ للمحاولة"
                }
                call.resolve(
                    JSObject().apply {
                        put("ok", succeeded)
                        put("outcome", outcome?.name ?: "TIMEOUT")
                    },
                )
            } catch (e: Exception) {
                errorNotice = "تعذر التحديث الآن — اضغط ↻ للمحاولة"
                call.reject("Failed refreshing widgets", "WIDGET_REFRESH_ERROR", e)
            } finally {
                withContext(NonCancellable) {
                    val cleared = WidgetUiStateHub.clearRefreshing(claimToken, errorNotice)
                    if (cleared) {
                        RuntimeMetaRepository.clearWidgetRefreshing()
                    }
                    runCatching { WidgetRefreshCoordinator.refreshAllWidgets(context) }
                }
            }
        }
    }

    @PluginMethod
    fun getWidgetStatus(call: PluginCall) {
        scope.launch {
            try {
                val meta = SnapshotStore.getMeta(context)
                val scopedQueue = if (meta.serverOrigin.isNotEmpty() && meta.userId.isNotEmpty()) {
                    PendingMutationQueue.snapshotAllForScope(context, meta.serverOrigin, meta.userId)
                } else {
                    emptyList()
                }
                val attentionCount = scopedQueue.count { it.attentionNeeded }
                val pendingCount = scopedQueue.count { !it.attentionNeeded }
                call.resolve(
                    JSObject().apply {
                        put("sessionEpoch", meta.sessionEpoch)
                        put("authRequired", meta.authRequired)
                        put("clientUpdateRequired", meta.clientUpdateRequired)
                        put("pendingCount", pendingCount)
                        put("attentionCount", attentionCount)
                        put("widgetPrivacyDefault", meta.widgetPrivacyDefault)
                        put("compactWidgetPrivacyDefault", meta.compactWidgetPrivacyDefault)
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed reading widget status", "WIDGET_STATUS_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun setWidgetPrivacyDefault(call: PluginCall) {
        val widgetPrivacy = if (call.data.has("widgetPrivacyDefault")) {
            call.getBoolean("widgetPrivacyDefault")
        } else {
            null
        }
        val compactPrivacy = if (call.data.has("compactWidgetPrivacyDefault")) {
            call.getBoolean("compactWidgetPrivacyDefault")
        } else {
            null
        }
        scope.launch {
            try {
                val updated = SnapshotStore.setPrivacyDefaults(context, widgetPrivacy, compactPrivacy)
                WidgetRefreshCoordinator.refreshAllWidgets(context)
                call.resolve(
                    JSObject().apply {
                        put("ok", true)
                        put("widgetPrivacyDefault", updated.widgetPrivacyDefault)
                        put("compactWidgetPrivacyDefault", updated.compactWidgetPrivacyDefault)
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed updating widget privacy defaults", "WIDGET_PRIVACY_ERROR", e)
            }
        }
    }
}
