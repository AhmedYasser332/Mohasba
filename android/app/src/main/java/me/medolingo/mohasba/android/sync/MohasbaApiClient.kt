package me.medolingo.mohasba.android.sync

import me.medolingo.mohasba.android.BuildConfig
import me.medolingo.mohasba.android.bridge.PendingWidgetMutation
import me.medolingo.mohasba.android.bridge.RuntimeMetaRepository
import me.medolingo.mohasba.android.bridge.SyncOutcomeResult
import me.medolingo.mohasba.android.bridge.WidgetCellLogDto
import me.medolingo.mohasba.android.bridge.makeWidgetCellKey
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

sealed class SyncBatchApiResult {
    data class Ok(val outcomes: List<SyncOutcomeResult>) : SyncBatchApiResult()
    data object EpochMismatch : SyncBatchApiResult()
    data object UserMismatch : SyncBatchApiResult()
    data object ClientUpdateRequired : SyncBatchApiResult()
    data object Unauthorized : SyncBatchApiResult()
    data class PermanentClientError(val statusCode: Int, val message: String) : SyncBatchApiResult()
    data class TransientError(val statusCode: Int, val message: String) : SyncBatchApiResult()
}

sealed class WidgetSnapshotApiResult {
    data object NotModified : WidgetSnapshotApiResult()
    data class Ok(
        val widgetHorizonJson: String,
        val schedulerSnapshotJson: String?,
        val etag: String?,
        val nextTransitionMs: Long,
    ) : WidgetSnapshotApiResult()
    data object ClientUpdateRequired : WidgetSnapshotApiResult()
    data object Unauthorized : WidgetSnapshotApiResult()
    data class TransientError(val statusCode: Int, val message: String) : WidgetSnapshotApiResult()
}

/**
 * Shared OkHttp client for Android background workers (`WidgetSyncWorker`).
 * Strictly disables HTTP disk caching (`.cache(null)`), sends `If-None-Match` verbatim
 * (never wrapping weak ETags in extra quotes), and exposes `cancelActiveCall()` for
 * instant foreground WebView handoff on `MainActivity.onStart()`.
 */
object MohasbaApiClient {
    private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    private val activeCall = AtomicReference<Call?>(null)

    val httpClient: OkHttpClient = OkHttpClient.Builder()
        .cache(null)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()

    /** Direct-refresh timeouts for user-triggered `ForceWidgetSyncAction` inside `goAsync()`. */
    val directHttpClient: OkHttpClient = OkHttpClient.Builder()
        .cache(null)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .writeTimeout(5, TimeUnit.SECONDS)
        .callTimeout(10, TimeUnit.SECONDS)
        .build()

    fun cancelActiveCall() {
        activeCall.getAndSet(null)?.cancel()
    }

    fun isOriginAllowed(origin: String): Boolean {
        val trimmed = origin.trim().lowercase()
        if (trimmed.startsWith("https://")) return true
        return BuildConfig.DEBUG &&
            (trimmed.startsWith("http://localhost") ||
                trimmed.startsWith("http://127.0.0.1") ||
                trimmed.startsWith("http://10.0.2.2"))
    }

    private fun executeCancellable(
        request: Request,
        allowWhenWebViewActive: Boolean = false,
        useTightTimeouts: Boolean = false,
    ): okhttp3.Response {
        val client = if (useTightTimeouts) directHttpClient else httpClient
        val call = client.newCall(request)
        if (!allowWhenWebViewActive) {
            activeCall.set(call)
            // Re-check AFTER registering activeCall so MainActivity.onStart() cannot slip through the window
            if (RuntimeMetaRepository.isWebViewActive()) {
                activeCall.compareAndSet(call, null)
                call.cancel()
                throw IOException("Aborted background HTTP call because WebView became active")
            }
        }
        return try {
            call.execute()
        } finally {
            if (!allowWhenWebViewActive) {
                activeCall.compareAndSet(call, null)
            }
        }
    }

    /** Pure JVM-testable builder matching server `SyncEnvelopeSchema` 1:1. */
    internal fun buildSyncBatchBodyJson(
        deviceId: String,
        expectedUserId: String,
        expectedWorkspaceEpoch: Int,
        mutations: List<PendingWidgetMutation>,
    ): String {
        val mutationsArray = JSONArray()
        for (m in mutations) {
            mutationsArray.put(
                JSONObject().apply {
                    put("mutation_id", m.mutationId)
                    put("device_id", m.deviceId)
                    put("parent_mutation_id", m.parentMutationId ?: JSONObject.NULL)
                    put("action_id", m.actionId)
                    put("log_date", m.logDate)
                    put("base_row_version", m.baseRowVersion ?: JSONObject.NULL)
                    put("availability_override", m.availabilityOverride ?: JSONObject.NULL)
                    put("status", m.status)
                    // Strict Postgres CHECK invariant: percent_value MUST be null for DONE
                    put("percent_value", m.percentValue ?: JSONObject.NULL)
                    put("qadaa_resolved_at", m.qadaaResolvedAt ?: JSONObject.NULL)
                    put("qadaa_dismissed_at", m.qadaaDismissedAt ?: JSONObject.NULL)
                    put("client_target_version_id", m.clientTargetVersionId ?: JSONObject.NULL)
                    put("note", m.note ?: JSONObject.NULL)
                    put("note_updated_at", m.noteUpdatedAt ?: JSONObject.NULL)
                    put("client_updated_at", m.clientUpdatedAt)
                },
            )
        }
        return JSONObject().apply {
            put("device_id", deviceId)
            put("expected_user_id", expectedUserId)
            put("expected_workspace_epoch", expectedWorkspaceEpoch)
            put("mutations", mutationsArray)
        }.toString()
    }

    fun postSyncBatch(
        serverOrigin: String,
        bearerToken: String,
        deviceId: String,
        expectedUserId: String,
        expectedWorkspaceEpoch: Int,
        mutations: List<PendingWidgetMutation>,
        allowWhenWebViewActive: Boolean = false,
        useTightTimeouts: Boolean = false,
    ): SyncBatchApiResult {
        if (!isOriginAllowed(serverOrigin)) {
            return SyncBatchApiResult.PermanentClientError(0, "Insecure origin rejected")
        }
        val bodyJson = buildSyncBatchBodyJson(
            deviceId = deviceId,
            expectedUserId = expectedUserId,
            expectedWorkspaceEpoch = expectedWorkspaceEpoch,
            mutations = mutations,
        )

        val url = "${serverOrigin.trimEnd('/')}/api/sync"
        val request = Request.Builder()
            .url(url)
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .header("Authorization", "Bearer $bearerToken")
            .header("Content-Type", "application/json")
            .header("X-Mohasba-Client-Version", BuildConfig.VERSION_NAME)
            .header("X-Mohasba-Platform", "android")
            .build()

        return try {
            executeCancellable(
                request = request,
                allowWhenWebViewActive = allowWhenWebViewActive,
                useTightTimeouts = useTightTimeouts,
            ).use { response ->
                val code = response.code
                val rawBody = response.body?.string().orEmpty()
                when (code) {
                    200 -> parseSync200(rawBody)
                    401 -> SyncBatchApiResult.Unauthorized
                    426 -> SyncBatchApiResult.ClientUpdateRequired
                    409 -> {
                        val errCode = runCatching {
                            JSONObject(rawBody).optJSONObject("error")?.optString("code")
                        }.getOrNull()
                        when (errCode) {
                            "WORKSPACE_EPOCH_MISMATCH" -> SyncBatchApiResult.EpochMismatch
                            "USER_MISMATCH" -> SyncBatchApiResult.UserMismatch
                            else -> SyncBatchApiResult.TransientError(409, rawBody.take(200))
                        }
                    }
                    in 400..499 -> {
                        if (code == 408 || code == 429) {
                            SyncBatchApiResult.TransientError(code, rawBody.take(200))
                        } else {
                            SyncBatchApiResult.PermanentClientError(code, rawBody.take(200))
                        }
                    }
                    else -> SyncBatchApiResult.TransientError(code, rawBody.take(200))
                }
            }
        } catch (e: IOException) {
            SyncBatchApiResult.TransientError(0, e.message ?: "network_error")
        }
    }

    internal fun parseSync200(rawBody: String): SyncBatchApiResult {
        return try {
            val root = JSONObject(rawBody)
            val arr = root.optJSONArray("results") ?: JSONArray()
            val outcomes = mutableListOf<SyncOutcomeResult>()
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val mutId = obj.optString("mutation_id", "")
                val outcome = obj.optString("outcome", "")
                if (mutId.isEmpty() || outcome.isEmpty()) continue

                val rowObj = obj.optJSONObject("resolved_row")
                var cellKey: String? = null
                var cellLog: WidgetCellLogDto? = null
                if (rowObj != null) {
                    val actId = rowObj.optString("action_id", "")
                    val logDate = rowObj.optString("log_date", "")
                    if (actId.isNotEmpty() && logDate.isNotEmpty()) {
                        cellKey = makeWidgetCellKey(actId, logDate)
                        cellLog = WidgetCellLogDto(
                            status = if (rowObj.isNull("status")) null else rowObj.optString("status", "").ifEmpty { null },
                            availabilityOverride = if (rowObj.isNull("availability_override")) null else rowObj.optString("availability_override", "").ifEmpty { null },
                            percentValue = if (rowObj.isNull("percent_value")) null else rowObj.optInt("percent_value"),
                            rowVersion = if (rowObj.isNull("row_version")) null else rowObj.optInt("row_version"),
                            note = if (rowObj.isNull("note")) null else rowObj.optString("note"),
                            noteUpdatedAt = if (rowObj.isNull("note_updated_at")) null else rowObj.optString("note_updated_at"),
                            updatedAtMs = System.currentTimeMillis(),
                        )
                    }
                }
                outcomes.add(
                    SyncOutcomeResult(
                        mutationId = mutId,
                        outcome = outcome,
                        resolvedCellKey = cellKey,
                        resolvedRow = cellLog,
                    ),
                )
            }
            SyncBatchApiResult.Ok(outcomes)
        } catch (e: Exception) {
            SyncBatchApiResult.TransientError(200, "Malformed /api/sync response: ${e.message}")
        }
    }

    fun getWidgetSnapshot(
        serverOrigin: String,
        bearerToken: String,
        lastEtag: String?,
        allowWhenWebViewActive: Boolean = false,
        useTightTimeouts: Boolean = false,
    ): WidgetSnapshotApiResult {
        if (!isOriginAllowed(serverOrigin)) {
            return WidgetSnapshotApiResult.TransientError(0, "Insecure origin rejected")
        }
        val url = "${serverOrigin.trimEnd('/')}/api/widget/snapshot"
        val builder = Request.Builder()
            .url(url)
            .get()
            .header("Authorization", "Bearer $bearerToken")
            .header("X-Mohasba-Client-Version", BuildConfig.VERSION_NAME)
            .header("X-Mohasba-Platform", "android")

        // Send stored weak ETag header VERBATIM (never wrap W/"..." in extra quotes!)
        if (!lastEtag.isNullOrBlank()) {
            builder.header("If-None-Match", lastEtag.trim())
        }

        return try {
            executeCancellable(
                request = builder.build(),
                allowWhenWebViewActive = allowWhenWebViewActive,
                useTightTimeouts = useTightTimeouts,
            ).use { response ->
                val code = response.code
                when (code) {
                    304 -> WidgetSnapshotApiResult.NotModified
                    401 -> WidgetSnapshotApiResult.Unauthorized
                    426 -> WidgetSnapshotApiResult.ClientUpdateRequired
                    200 -> {
                        val rawBody = response.body?.string().orEmpty()
                        val root = JSONObject(rawBody)
                        val horizonObj = root.optJSONObject("widgetHorizon")
                            ?: return WidgetSnapshotApiResult.TransientError(200, "Missing widgetHorizon")
                        val schedulerObj = root.optJSONObject("schedulerSnapshot")
                        val etag = response.header("ETag")?.trim()?.ifEmpty { null }
                        val nextMs = response.header("X-Mohasba-Widget-Next-Transition-Ms")
                            ?.toLongOrNull() ?: 0L
                        WidgetSnapshotApiResult.Ok(
                            widgetHorizonJson = horizonObj.toString(),
                            schedulerSnapshotJson = schedulerObj?.toString(),
                            etag = etag,
                            nextTransitionMs = nextMs,
                        )
                    }
                    else -> WidgetSnapshotApiResult.TransientError(
                        code,
                        response.body?.string().orEmpty().take(200),
                    )
                }
            }
        } catch (e: IOException) {
            WidgetSnapshotApiResult.TransientError(0, e.message ?: "network_error")
        } catch (e: Exception) {
            WidgetSnapshotApiResult.TransientError(0, e.message ?: "parse_error")
        }
    }

    /**
     * Registers or refreshes the device's FCM push token natively on `onNewToken`
     * without overwriting `fcm_announcements_enabled` when `announcementsEnabled == null`.
     */
    fun postDevicePushToken(
        serverOrigin: String,
        bearerToken: String,
        fcmToken: String,
        announcementsEnabled: Boolean? = null,
    ): Boolean {
        if (!isOriginAllowed(serverOrigin) || fcmToken.isBlank()) return false
        val bodyJson = JSONObject().apply {
            put("fcm_token", fcmToken.trim())
            if (announcementsEnabled != null) {
                put("announcements_enabled", announcementsEnabled)
            }
        }.toString()
        val url = "${serverOrigin.trimEnd('/')}/api/auth/native/devices/push-token"
        val request = Request.Builder()
            .url(url)
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .header("Authorization", "Bearer $bearerToken")
            .header("Content-Type", "application/json")
            .header("X-Mohasba-Client-Version", BuildConfig.VERSION_NAME)
            .header("X-Mohasba-Platform", "android")
            .build()
        return try {
            httpClient.newCall(request).execute().use { it.isSuccessful }
        } catch (_: Exception) {
            false
        }
    }
}
