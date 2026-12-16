package me.medolingo.mohasba.android.security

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

@CapacitorPlugin(name = "MohasbaSecureStorage")
class MohasbaSecureStoragePlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun probe(call: PluginCall) {
        val origin = call.getString("serverOrigin") ?: ""
        scope.launch {
            val res = SecureTokenRepository.probe()
            val degraded = !res.available ||
                (origin.isNotBlank() && SecureTokenRepository.isDegradedForOrigin(origin))
            call.resolve(
                JSObject().apply {
                    put("available", res.available)
                    put("degradedToMemory", degraded)
                    if (res.reason != null) put("reason", res.reason)
                },
            )
        }
    }

    @PluginMethod
    fun getToken(call: PluginCall) {
        val origin = call.getString("serverOrigin")?.trim().orEmpty()
        if (origin.isEmpty()) {
            call.reject("Missing serverOrigin", "INVALID_ARGUMENT")
            return
        }
        scope.launch {
            try {
                val res = SecureTokenRepository.getTokenEntry(context, origin)
                call.resolve(
                    JSObject().apply {
                        put("token", res.entry?.token ?: JSONObjectNull)
                        put("deviceId", res.entry?.deviceId ?: JSONObjectNull)
                        put("degradedToMemory", res.degradedToMemory)
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed reading secure token", "SECURE_STORAGE_READ_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun setToken(call: PluginCall) {
        val origin = call.getString("serverOrigin")?.trim().orEmpty()
        val token = call.getString("token")?.trim().orEmpty()
        val deviceId = call.getString("deviceId")?.trim()?.ifEmpty { null }
        if (origin.isEmpty() || token.isEmpty()) {
            call.reject("Missing serverOrigin or token", "INVALID_ARGUMENT")
            return
        }
        scope.launch {
            try {
                val res = SecureTokenRepository.setTokenEntry(context, origin, token, deviceId)
                call.resolve(
                    JSObject().apply {
                        put("ok", res.ok)
                        put("degradedToMemory", res.degradedToMemory)
                    },
                )
            } catch (e: Exception) {
                call.reject("Failed storing secure token", "SECURE_STORAGE_WRITE_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun clearToken(call: PluginCall) {
        val origin = call.getString("serverOrigin")?.trim().orEmpty()
        if (origin.isEmpty()) {
            call.reject("Missing serverOrigin", "INVALID_ARGUMENT")
            return
        }
        scope.launch {
            try {
                SecureTokenRepository.clearTokenEntry(context, origin)
                call.resolve(JSObject().apply { put("ok", true) })
            } catch (e: Exception) {
                call.reject("Failed clearing secure token", "SECURE_STORAGE_CLEAR_ERROR", e)
            }
        }
    }

    companion object {
        private val JSONObjectNull: Any = org.json.JSONObject.NULL
    }
}
