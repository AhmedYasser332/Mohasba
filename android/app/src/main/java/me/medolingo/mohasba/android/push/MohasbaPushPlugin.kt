package me.medolingo.mohasba.android.push

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import me.medolingo.mohasba.android.BuildConfig
import me.medolingo.mohasba.android.bridge.RuntimeMetaRepository
import org.json.JSONObject

/**
 * Capacitor plugin bridging:
 * 1. Optional FCM registration token + quiet announcement opt-in preference.
 * 2. Native mirrored `pendingLogout` flag (so background FCM & widgets respect offline logout).
 * 3. Activity-recreation-safe Google OAuth PKCE persistence + buffered callback URL handoff.
 */
@CapacitorPlugin(name = "MohasbaPush")
class MohasbaPushPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun getPushStatus(call: PluginCall) {
        scope.launch {
            try {
                val liveToken = if (BuildConfig.FCM_ENABLED) {
                    FcmBridge.fetchCurrentToken(context)
                } else {
                    null
                }
                if (!liveToken.isNullOrBlank()) {
                    RuntimeMetaRepository.setStoredFcmToken(context, liveToken)
                }
                val token = liveToken ?: RuntimeMetaRepository.getStoredFcmToken(context)
                val announcementsEnabled = RuntimeMetaRepository.getFcmAnnouncementsEnabled(context)
                call.resolve(
                    JSObject().apply {
                        put("fcmCompiled", BuildConfig.FCM_ENABLED)
                        put("fcmToken", token ?: JSONObject.NULL)
                        put("announcementsEnabled", announcementsEnabled)
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed reading push status", "PUSH_STATUS_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun setAnnouncementsEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled")
        if (enabled == null) {
            call.reject("Missing enabled boolean", "INVALID_ARGUMENT")
            return
        }
        scope.launch {
            try {
                RuntimeMetaRepository.setFcmAnnouncementsEnabled(context, enabled)
                call.resolve(
                    JSObject().apply {
                        put("ok", true)
                        put("announcementsEnabled", enabled)
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed updating announcement preference", "PUSH_PREF_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun setPendingLogout(call: PluginCall) {
        val pending = call.getBoolean("pending") ?: false
        scope.launch {
            try {
                RuntimeMetaRepository.setPendingLogout(context, pending)
                call.resolve(JSObject().apply { put("ok", true) })
            } catch (e: Exception) {
                call.reject("Failed updating pendingLogout mirror", "PENDING_LOGOUT_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun savePendingOAuthPkce(call: PluginCall) {
        val payloadJson = call.getString("payloadJson")?.trim().orEmpty()
        if (payloadJson.isEmpty()) {
            call.reject("Missing payloadJson", "INVALID_ARGUMENT")
            return
        }
        scope.launch {
            try {
                RuntimeMetaRepository.savePendingOAuthPkce(context, payloadJson)
                call.resolve(JSObject().apply { put("ok", true) })
            } catch (e: Exception) {
                call.reject("Failed saving OAuth PKCE state", "OAUTH_PKCE_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun getPendingOAuthPkce(call: PluginCall) {
        scope.launch {
            try {
                val payloadJson = RuntimeMetaRepository.getPendingOAuthPkce(context)
                call.resolve(
                    JSObject().apply {
                        put("payloadJson", payloadJson ?: JSONObject.NULL)
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed reading OAuth PKCE state", "OAUTH_PKCE_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun clearPendingOAuthPkce(call: PluginCall) {
        scope.launch {
            try {
                RuntimeMetaRepository.clearPendingOAuthPkce(context)
                call.resolve(JSObject().apply { put("ok", true) })
            } catch (e: Exception) {
                call.reject("Failed clearing OAuth PKCE state", "OAUTH_PKCE_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun consumePendingOAuthCallbackUrl(call: PluginCall) {
        val url = RuntimeMetaRepository.consumePendingOAuthCallbackUrl()
        call.resolve(
            JSObject().apply {
                put("url", url ?: JSONObject.NULL)
            },
        )
    }
}
