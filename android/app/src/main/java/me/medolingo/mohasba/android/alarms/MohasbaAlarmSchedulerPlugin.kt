package me.medolingo.mohasba.android.alarms

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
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
import me.medolingo.mohasba.android.sync.WidgetSyncWorker
import org.json.JSONObject

@CapacitorPlugin(name = "MohasbaAlarmScheduler")
class MohasbaAlarmSchedulerPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var previewPlayer: MediaPlayer? = null

    override fun load() {
        super.load()
        WidgetSyncWorker.onSnapshotCommittedCallback = { ctx ->
            scope.launch {
                runCatching { AlarmScheduleManager.rescheduleAll(ctx) }
            }
        }
    }

    override fun handleOnDestroy() {
        runCatching { previewPlayer?.release() }
        previewPlayer = null
        scope.cancel()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun getAlarmPrefs(call: PluginCall) {
        scope.launch {
            try {
                val prefs = AlarmPrefsRepository.getCePrefs(context)
                call.resolve(prefsToJs(prefs))
            } catch (e: Exception) {
                call.reject("Failed reading alarm prefs", "ALARM_PREFS_READ_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun updateAlarmPrefs(call: PluginCall) {
        scope.launch {
            try {
                val updated = AlarmPrefsRepository.updateCePrefs(context) { cur ->
                    cur.copy(
                        autoSilenceSec = if (call.data.has("autoSilenceSec")) {
                            call.getInt("autoSilenceSec", cur.autoSilenceSec) ?: cur.autoSilenceSec
                        } else {
                            cur.autoSilenceSec
                        },
                        gentleVolumeRampEnabled = if (call.data.has("gentleVolumeRampEnabled")) {
                            call.getBoolean("gentleVolumeRampEnabled", cur.gentleVolumeRampEnabled)
                                ?: cur.gentleVolumeRampEnabled
                        } else {
                            cur.gentleVolumeRampEnabled
                        },
                        desktopPriorityDelaySec = if (call.data.has("desktopPriorityDelaySec")) {
                            call.getInt("desktopPriorityDelaySec", cur.desktopPriorityDelaySec)
                                ?: cur.desktopPriorityDelaySec
                        } else {
                            cur.desktopPriorityDelaySec
                        },
                        alarmVolume = if (call.data.has("alarmVolume")) {
                            call.getFloat("alarmVolume", cur.alarmVolume) ?: cur.alarmVolume
                        } else {
                            cur.alarmVolume
                        },
                        alarmVibrate = if (call.data.has("alarmVibrate")) {
                            call.getBoolean("alarmVibrate", cur.alarmVibrate) ?: cur.alarmVibrate
                        } else {
                            cur.alarmVibrate
                        },
                        hapticsEnabled = if (call.data.has("hapticsEnabled")) {
                            call.getBoolean("hapticsEnabled", cur.hapticsEnabled) ?: cur.hapticsEnabled
                        } else {
                            cur.hapticsEnabled
                        },
                        mutedUntilMs = if (call.data.has("mutedUntilMs")) {
                            if (call.data.isNull("mutedUntilMs")) null else call.data.optLong("mutedUntilMs")
                        } else {
                            cur.mutedUntilMs
                        },
                        alarmPrivacyMode = if (call.data.has("alarmPrivacyMode")) {
                            call.getBoolean("alarmPrivacyMode", cur.alarmPrivacyMode) ?: cur.alarmPrivacyMode
                        } else {
                            cur.alarmPrivacyMode
                        },
                    )
                }
                call.resolve(prefsToJs(updated))
            } catch (e: Exception) {
                call.reject("Failed updating alarm prefs", "ALARM_PREFS_WRITE_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun rescheduleAlarms(call: PluginCall) {
        scope.launch {
            try {
                val count = AlarmScheduleManager.rescheduleAll(context)
                call.resolve(JSObject().apply { put("scheduledCount", count) })
            } catch (e: Exception) {
                call.reject("Failed rescheduling alarms", "ALARM_RESCHEDULE_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun cancelAllAlarms(call: PluginCall) {
        scope.launch {
            try {
                AlarmRingingService.stopActiveRinging(context)
                AlarmScheduleManager.cancelAllAlarms(context)
                call.resolve(JSObject().apply { put("ok", true) })
            } catch (e: Exception) {
                call.reject("Failed cancelling alarms", "ALARM_CANCEL_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun testNaturalSound(call: PluginCall) {
        val soundId = NaturalSoundCatalog.sanitizeSoundId(call.getString("soundId"))
        val volume = (call.getFloat("volume") ?: 0.85f).coerceIn(0.1f, 1.0f)
        val uriStr = AlarmNotificationHelper.buildRawSoundUriString(context.packageName, soundId)
        if (uriStr == null) {
            call.resolve(JSObject().apply { put("ok", true) })
            return
        }
        scope.launch {
            try {
                runCatching { previewPlayer?.release() }
                val mp = MediaPlayer().apply {
                    setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build(),
                    )
                    setDataSource(context.applicationContext, Uri.parse(uriStr))
                    setVolume(volume, volume)
                    setOnCompletionListener { player -> runCatching { player.release() } }
                    prepare()
                    start()
                }
                previewPlayer = mp
                call.resolve(JSObject().apply { put("ok", true) })
            } catch (e: Exception) {
                call.reject("Failed testing natural sound", "SOUND_PREVIEW_ERROR", e)
            }
        }
    }

    @PluginMethod
    fun getReliabilityStatus(call: PluginCall) {
        try {
            val appCtx = context.applicationContext
            val exactAlarmGranted = AlarmScheduleManager.canScheduleExactAlarmsCompat(appCtx)

            val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val batteryIgnored = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                pm?.isIgnoringBatteryOptimizations(appCtx.packageName) == true
            } else {
                true
            }

            val notifEnabled = NotificationManagerCompat.from(appCtx).areNotificationsEnabled()
            val postNotifPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ContextCompat.checkSelfPermission(
                    appCtx,
                    Manifest.permission.POST_NOTIFICATIONS,
                ) == PackageManager.PERMISSION_GRANTED
            } else {
                true
            }

            val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            val fullScreenGranted = Build.VERSION.SDK_INT < 34 || (nm?.canUseFullScreenIntent() == true)

            val oemVendor = detectOemVendorHint()
            call.resolve(
                JSObject().apply {
                    put("exactAlarmGranted", exactAlarmGranted)
                    put("batteryOptimizationIgnored", batteryIgnored)
                    put("notificationsGranted", notifEnabled && postNotifPerm)
                    put("fullScreenIntentGranted", fullScreenGranted)
                    put("oemVendorHint", oemVendor ?: JSONObject.NULL)
                    put("sdkInt", Build.VERSION.SDK_INT)
                    put("flavor", BuildConfig.DISTRIBUTION_FLAVOR)
                    put("enableSelfUpdater", BuildConfig.ENABLE_SELF_UPDATER)
                },
            )
        } catch (e: Exception) {
            call.reject("Failed reading reliability status", "RELIABILITY_STATUS_ERROR", e)
        }
    }

    @PluginMethod
    fun openReliabilitySetting(call: PluginCall) {
        val target = call.getString("target")?.trim().orEmpty()
        val pkgUri = Uri.parse("package:${context.packageName}")
        val intent: Intent = when (target) {
            "exact_alarm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pkgUri)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
            }
            "battery" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && BuildConfig.ENABLE_SELF_UPDATER) {
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, pkgUri)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
            }
            "notifications" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
            }
            "full_screen_intent" -> if (Build.VERSION.SDK_INT >= 34) {
                Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pkgUri)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
            }
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
        }.apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        try {
            context.startActivity(intent)
            call.resolve(JSObject().apply { put("ok", true) })
        } catch (_: Exception) {
            runCatching {
                context.startActivity(
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    },
                )
            }
            call.resolve(JSObject().apply { put("ok", true) })
        }
    }

    private fun detectOemVendorHint(): String? {
        val mfr = (Build.MANUFACTURER ?: "").lowercase()
        return when {
            mfr.contains("samsung") -> "samsung"
            mfr.contains("xiaomi") || mfr.contains("redmi") || mfr.contains("poco") -> "xiaomi"
            mfr.contains("huawei") || mfr.contains("honor") -> "huawei"
            mfr.contains("oppo") || mfr.contains("realme") -> "oppo"
            mfr.contains("vivo") -> "vivo"
            mfr.contains("oneplus") -> "oneplus"
            else -> null
        }
    }

    private fun prefsToJs(p: AndroidAlarmPrefsDto): JSObject = JSObject().apply {
        put("autoSilenceSec", p.autoSilenceSec)
        put("gentleVolumeRampEnabled", p.gentleVolumeRampEnabled)
        put("desktopPriorityDelaySec", p.desktopPriorityDelaySec)
        put("alarmVolume", p.alarmVolume.toDouble())
        put("alarmVibrate", p.alarmVibrate)
        put("hapticsEnabled", p.hapticsEnabled)
        put("mutedUntilMs", p.mutedUntilMs ?: JSONObject.NULL)
        put("alarmPrivacyMode", p.alarmPrivacyMode)
    }
}
