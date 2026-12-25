package me.medolingo.mohasba.android

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.getcapacitor.BridgeActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import me.medolingo.mohasba.android.alarms.AlarmAckClient
import me.medolingo.mohasba.android.alarms.AlarmNotificationHelper
import me.medolingo.mohasba.android.alarms.AlarmRingingService
import me.medolingo.mohasba.android.alarms.MohasbaAlarmSchedulerPlugin
import me.medolingo.mohasba.android.bridge.DeepLinkSanitizer
import me.medolingo.mohasba.android.bridge.MohasbaPrintPlugin
import me.medolingo.mohasba.android.bridge.MohasbaWidgetBridgePlugin
import me.medolingo.mohasba.android.bridge.RuntimeMetaRepository
import me.medolingo.mohasba.android.push.MohasbaPushPlugin
import me.medolingo.mohasba.android.security.MohasbaSecureStoragePlugin
import me.medolingo.mohasba.android.updater.MohasbaAppUpdaterPlugin

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(R.style.AppTheme_NoActionBar)
        registerPlugin(MohasbaSecureStoragePlugin::class.java)
        registerPlugin(MohasbaWidgetBridgePlugin::class.java)
        registerPlugin(MohasbaPrintPlugin::class.java)
        registerPlugin(MohasbaAlarmSchedulerPlugin::class.java)
        registerPlugin(MohasbaAppUpdaterPlugin::class.java)
        registerPlugin(MohasbaPushPlugin::class.java)
        super.onCreate(savedInstanceState)
        val appCtx = applicationContext
        CoroutineScope(Dispatchers.IO).launch {
            MohasbaPrintPlugin.purgeStaleExportDirs(appCtx)
        }
        handleWidgetDeepLinkIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        // Call super FIRST so @capacitor/app receives appUrlOpen for Google OAuth PKCE callbacks!
        super.onNewIntent(intent)
        setIntent(intent)
        handleWidgetDeepLinkIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        RuntimeMetaRepository.onMainActivityStarted()
    }

    override fun onStop() {
        RuntimeMetaRepository.onMainActivityStopped(this)
        super.onStop()
    }

    private fun handleWidgetDeepLinkIntent(incoming: Intent?) {
        // Ignore replayed launch intents when returning to app from Android Recents history
        if (incoming == null || (incoming.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
            return
        }
        val dismissAlarmKey = runCatching {
            incoming.getStringExtra(AlarmNotificationHelper.EXTRA_DISMISS_RINGING_ALARM_KEY)?.trim()
        }.getOrNull()
        if (!dismissAlarmKey.isNullOrEmpty()) {
            runCatching { incoming.removeExtra(AlarmNotificationHelper.EXTRA_DISMISS_RINGING_ALARM_KEY) }
            AlarmRingingService.stopActiveRinging(this)
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(AlarmNotificationHelper.RINGING_NOTIF_ID)
            nm?.cancel(AlarmNotificationHelper.GRACE_NOTIF_ID)
            val appCtx = applicationContext
            CoroutineScope(Dispatchers.IO).launch {
                withTimeoutOrNull(4_000L) {
                    AlarmAckClient.postAck(appCtx, dismissAlarmKey, "dismissed")
                }
            }
        }
        val incomingUri = incoming.data
        if (
            incomingUri != null &&
            incomingUri.scheme.equals("mohasba", ignoreCase = true) &&
            incomingUri.host.equals("oauth", ignoreCase = true) &&
            incomingUri.path == "/callback"
        ) {
            RuntimeMetaRepository.bufferPendingOAuthCallbackUrl(incomingUri.toString())
            incoming.data = null
            return
        }
        val sanitized = DeepLinkSanitizer.extractAndClearFromIntent(incoming) ?: return
        RuntimeMetaRepository.bufferPendingDeepLink(sanitized)
    }
}
