package me.medolingo.mohasba.android.alarms

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import me.medolingo.mohasba.android.BuildConfig
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.security.SecureTokenRepository
import me.medolingo.mohasba.android.sync.MohasbaApiClient
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class AlarmAckCheckResult(
    val ackedByOtherDevice: Boolean = false,
    val periodCompleted: Boolean = false,
    val rateLimited429: Boolean = false,
)

/**
 * Ringing-window cross-device `Synced Dismiss` HTTP client (`/api/alarms/ack`).
 * Uses cancellable OkHttp `enqueue` (`suspendCancellableCoroutine` + `call.cancel()`)
 * so `withTimeoutOrNull()` and coroutine cancellation abort blocked sockets immediately.
 * Strictly skipped when locked in Direct Boot (`!isUserUnlocked`) or offline.
 */
object AlarmAckClient {
    private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

    fun isNetworkConnected(context: Context): Boolean {
        val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val net = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(net) ?: return false
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        } else {
            @Suppress("DEPRECATION")
            cm.activeNetworkInfo?.isConnected == true
        }
    }

    private suspend fun Call.awaitResponse(): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { runCatching { cancel() } }
        enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (cont.isActive) cont.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) {
                    if (cont.isActive) {
                        cont.resume(response)
                    } else {
                        runCatching { response.close() }
                    }
                }
            },
        )
    }

    suspend fun checkAckStatus(
        context: Context,
        canonicalAlarmKey: String,
        periodKey: String?,
    ): AlarmAckCheckResult {
        if (!AlarmPrefsRepository.isUserUnlocked(context)) return AlarmAckCheckResult()
        if (!isNetworkConnected(context)) return AlarmAckCheckResult()

        val meta = SnapshotStore.getMeta(context)
        if (meta.serverOrigin.isEmpty() || meta.authRequired) return AlarmAckCheckResult()
        if (!MohasbaApiClient.isOriginAllowed(meta.serverOrigin)) return AlarmAckCheckResult()

        val token = runCatching {
            SecureTokenRepository.getTokenEntry(context, meta.serverOrigin).entry?.token
        }.getOrNull() ?: return AlarmAckCheckResult()

        val encodedKey = URLEncoder.encode(canonicalAlarmKey, "UTF-8")
        val url = buildString {
            append(meta.serverOrigin.trimEnd('/'))
            append("/api/alarms/ack?alarmKey=")
            append(encodedKey)
            if (!periodKey.isNullOrBlank()) {
                append("&periodKey=")
                append(URLEncoder.encode(periodKey, "UTF-8"))
            }
        }

        val req = Request.Builder()
            .url(url)
            .get()
            .header("Authorization", "Bearer $token")
            .header("X-Mohasba-Client-Version", BuildConfig.VERSION_NAME)
            .header("X-Mohasba-Platform", "android")
            .build()

        return try {
            MohasbaApiClient.httpClient.newCall(req).awaitResponse().use { res ->
                when (res.code) {
                    429 -> AlarmAckCheckResult(rateLimited429 = true)
                    200 -> {
                        val json = JSONObject(res.body?.string().orEmpty())
                        AlarmAckCheckResult(
                            ackedByOtherDevice = json.optBoolean("ackedByOtherDevice", false),
                            periodCompleted = json.optBoolean("periodCompleted", false),
                        )
                    }
                    else -> AlarmAckCheckResult()
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            AlarmAckCheckResult()
        }
    }

    suspend fun postAck(
        context: Context,
        canonicalAlarmKey: String,
        action: String,
    ): Boolean {
        if (!AlarmPrefsRepository.isUserUnlocked(context)) return false
        if (!isNetworkConnected(context)) return false

        val meta = SnapshotStore.getMeta(context)
        if (meta.serverOrigin.isEmpty() || meta.authRequired) return false
        if (!MohasbaApiClient.isOriginAllowed(meta.serverOrigin)) return false

        val token = runCatching {
            SecureTokenRepository.getTokenEntry(context, meta.serverOrigin).entry?.token
        }.getOrNull() ?: return false

        val body = JSONObject().apply {
            put("alarm_key", canonicalAlarmKey)
            put("action", action)
        }.toString()

        val url = "${meta.serverOrigin.trimEnd('/')}/api/alarms/ack"
        val req = Request.Builder()
            .url(url)
            .post(body.toRequestBody(JSON_MEDIA_TYPE))
            .header("Authorization", "Bearer $token")
            .header("Content-Type", "application/json")
            .header("X-Mohasba-Client-Version", BuildConfig.VERSION_NAME)
            .header("X-Mohasba-Platform", "android")
            .build()

        return try {
            MohasbaApiClient.httpClient.newCall(req).awaitResponse().use { res ->
                res.isSuccessful
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
    }
}
