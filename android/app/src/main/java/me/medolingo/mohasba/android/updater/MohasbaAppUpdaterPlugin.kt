package me.medolingo.mohasba.android.updater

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
import org.json.JSONObject

@CapacitorPlugin(name = "MohasbaAppUpdater")
class MohasbaAppUpdaterPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun load() {
        super.load()
        scope.launch {
            runCatching { ApkSelfUpdaterImpl.cleanupStaleApks(context.applicationContext) }
        }
    }

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun getUpdateCapabilities(call: PluginCall) {
        try {
            val appCtx = context.applicationContext
            call.resolve(
                JSObject().apply {
                    put("enabled", ApkSelfUpdaterImpl.isEnabled())
                    put("flavor", BuildConfig.DISTRIBUTION_FLAVOR)
                    put("currentVersion", BuildConfig.VERSION_NAME)
                    put("currentVersionCode", BuildConfig.VERSION_CODE)
                    put("canRequestPackageInstalls", ApkSelfUpdaterImpl.canRequestPackageInstalls(appCtx))
                },
            )
        } catch (e: Exception) {
            call.reject("Failed reading updater capabilities", "UPDATER_CAPABILITIES_ERROR", e)
        }
    }

    @PluginMethod
    fun checkForUpdate(call: PluginCall) {
        scope.launch {
            try {
                val res = ApkSelfUpdaterImpl.checkForUpdate(context.applicationContext)
                call.resolve(
                    JSObject().apply {
                        put("enabled", res.enabled)
                        put("updateAvailable", res.updateAvailable)
                        put("currentVersion", res.currentVersion)
                        put("currentVersionCode", res.currentVersionCode)
                        put("latestVersion", res.latestVersion ?: JSONObject.NULL)
                        put("latestVersionCode", res.latestVersionCode ?: JSONObject.NULL)
                        put("apkUrl", res.apkUrl ?: JSONObject.NULL)
                        put("sha256", res.sha256 ?: JSONObject.NULL)
                        put("minAndroidSdk", res.minAndroidSdk ?: JSONObject.NULL)
                        put("publishedAt", res.publishedAt ?: JSONObject.NULL)
                        put("incompatibleSdk", res.incompatibleSdk)
                    },
                )
            } catch (e: Exception) {
                call.reject(e.message ?: "Failed checking for update", "UPDATER_CHECK_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun downloadAndVerifyUpdate(call: PluginCall) {
        val apkUrl = call.getString("apkUrl")?.trim().orEmpty()
        val sha256 = call.getString("sha256")?.trim().orEmpty()
        val versionCode = call.getInt("versionCode") ?: 0
        val minAndroidSdk = call.getInt("minAndroidSdk") ?: 24
        if (apkUrl.isEmpty() || sha256.isEmpty() || versionCode <= 0) {
            call.reject("Missing apkUrl, sha256, or versionCode", "INVALID_ARGUMENT")
            return
        }
        scope.launch {
            try {
                val res = ApkSelfUpdaterImpl.downloadAndVerify(
                    context = context.applicationContext,
                    apkUrl = apkUrl,
                    expectedSha256 = sha256,
                    versionCode = versionCode,
                    minAndroidSdk = minAndroidSdk,
                )
                call.resolve(
                    JSObject().apply {
                        put("ok", res.ok)
                        put("verifiedSha256", res.verifiedSha256 ?: JSONObject.NULL)
                        put("errorCode", res.errorCode ?: JSONObject.NULL)
                        put("errorMessage", res.errorMessage ?: JSONObject.NULL)
                    },
                )
            } catch (e: Exception) {
                call.reject(e.message ?: "Failed downloading update", "UPDATER_DOWNLOAD_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun installVerifiedUpdate(call: PluginCall) {
        try {
            val res = ApkSelfUpdaterImpl.launchVerifiedInstall(context.applicationContext)
            call.resolve(
                JSObject().apply {
                    put("ok", res.ok)
                    put("needsUnknownSourcesPermission", res.needsUnknownSourcesPermission)
                    put("errorCode", res.errorCode ?: JSONObject.NULL)
                    put("errorMessage", res.errorMessage ?: JSONObject.NULL)
                },
            )
        } catch (e: Exception) {
            call.reject(e.message ?: "Failed launching APK installer", "UPDATER_INSTALL_ERROR", e)
        }
    }

    @PluginMethod
    fun openUnknownSourcesSettings(call: PluginCall) {
        val opened = runCatching {
            ApkSelfUpdaterImpl.openUnknownSourcesSettings(context.applicationContext)
        }.getOrDefault(false)
        call.resolve(JSObject().apply { put("ok", opened) })
    }
}
