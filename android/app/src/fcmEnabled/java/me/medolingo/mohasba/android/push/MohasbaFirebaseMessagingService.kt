package me.medolingo.mohasba.android.push

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import me.medolingo.mohasba.android.MainActivity
import me.medolingo.mohasba.android.R
import me.medolingo.mohasba.android.alarms.AlarmNotificationHelper
import me.medolingo.mohasba.android.alarms.AlarmPrefsRepository
import me.medolingo.mohasba.android.alarms.AlarmRingingService
import me.medolingo.mohasba.android.bridge.RuntimeMetaRepository
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.security.SecureTokenRepository
import me.medolingo.mohasba.android.sync.MohasbaApiClient
import me.medolingo.mohasba.android.sync.WidgetSyncOutcome
import me.medolingo.mohasba.android.sync.WidgetSyncRunner
import me.medolingo.mohasba.android.sync.WidgetSyncWorker

/**
 * Optional Firebase Cloud Messaging data-only handler (compiled ONLY when `google-services.json` exists).
 * Strictly enforces:
 * - Direct-Boot `UserManager.isUserUnlocked` guard before accessing CE storage/Keystore.
 * - Zero-Music quiet notification channel (`IMPORTANCE_LOW`, `setSound(null, null)`, `enableVibration(false)`).
 * - Mirrors `pendingLogout` & `fcmAnnouncementsEnabled` guards so signed-out or opted-out users stay silent.
 */
class MohasbaFirebaseMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        val clean = token.trim()
        if (clean.isEmpty()) return
        val appCtx = applicationContext
        if (!AlarmPrefsRepository.isUserUnlocked(appCtx)) return

        // Hold FirebaseMessagingService WakeLock synchronously (bounded) until token persists & syncs
        runBlocking {
            withTimeoutOrNull(8_000L) {
                withContext(Dispatchers.IO) {
                    runCatching {
                        RuntimeMetaRepository.setStoredFcmToken(appCtx, clean)
                        if (RuntimeMetaRepository.isPendingLogout(appCtx)) return@runCatching
                        val meta = SnapshotStore.getMeta(appCtx)
                        if (meta.authRequired || meta.serverOrigin.isEmpty() || meta.userId.isEmpty()) {
                            return@runCatching
                        }
                        val bearer = SecureTokenRepository.getTokenEntry(appCtx, meta.serverOrigin)
                            .entry?.token ?: return@runCatching
                        // Omit announcementsEnabled (null) so server preserves user's explicit toggle choice
                        MohasbaApiClient.postDevicePushToken(
                            serverOrigin = meta.serverOrigin,
                            bearerToken = bearer,
                            fcmToken = clean,
                            announcementsEnabled = null,
                        )
                    }
                }
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val appCtx = applicationContext
        if (!AlarmPrefsRepository.isUserUnlocked(appCtx)) return

        val data = message.data
        val kind = (data["kind"] ?: data["type"])?.trim().orEmpty()
        if (kind.isEmpty()) return

        runBlocking {
            val pendingLogout = runCatching { RuntimeMetaRepository.isPendingLogout(appCtx) }
                .getOrDefault(false)
            if (pendingLogout) return@runBlocking

            when (kind) {
                "sync" -> handleSilentSyncWake(appCtx)
                "alarm_ack" -> handleAlarmAckWake(appCtx, data)
                "announcement" -> handleQuietAnnouncement(appCtx, data)
            }
        }
    }

    private suspend fun handleSilentSyncWake(appCtx: Context) {
        val deferred = WidgetSyncRunner.launchSingleFlightSync(
            context = appCtx,
            forceBypassEtag = true,
            allowWhenWebViewActive = true,
            useTightTimeouts = true,
        )
        val outcome = withTimeoutOrNull(8_000L) {
            runCatching { deferred.await() }.getOrNull()
        }
        if (outcome == null || outcome == WidgetSyncOutcome.TRANSIENT_ERROR) {
            WidgetSyncWorker.enqueueExpeditedSyncReplace(appCtx)
        }
    }

    private suspend fun handleAlarmAckWake(appCtx: Context, data: Map<String, String>) {
        val alarmKey = (data["alarmKey"] ?: data["alarm_key"])?.trim()?.ifEmpty { null }
        val action = data["action"]?.trim()?.lowercase().orEmpty()
        if (alarmKey != null && action != "snoozed") {
            // Persist fired state even if ack arrived slightly before Android's local alarm fired
            runCatching { AlarmPrefsRepository.markFiredCe(appCtx, alarmKey) }
        }
        val stopped = AlarmRingingService.stopIfMatchingAlarmKey(appCtx, alarmKey)
        if (stopped) {
            val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(AlarmNotificationHelper.RINGING_NOTIF_ID)
            nm?.cancel(AlarmNotificationHelper.GRACE_NOTIF_ID)
        }
    }

    private suspend fun handleQuietAnnouncement(appCtx: Context, data: Map<String, String>) {
        val enabled = runCatching { RuntimeMetaRepository.getFcmAnnouncementsEnabled(appCtx) }
            .getOrDefault(true)
        if (!enabled) return

        val meta = runCatching { SnapshotStore.getMeta(appCtx) }.getOrNull() ?: return
        if (meta.authRequired || meta.serverOrigin.isEmpty() || meta.userId.isEmpty()) return
        val bearer = runCatching {
            SecureTokenRepository.getTokenEntry(appCtx, meta.serverOrigin).entry?.token
        }.getOrNull()
        if (bearer.isNullOrBlank()) return

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                appCtx,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }
        if (!NotificationManagerCompat.from(appCtx).areNotificationsEnabled()) return

        ensureQuietAnnouncementsChannel(appCtx)

        val title = data["title"]?.trim().orEmpty().ifEmpty { "إشعار من جدول المحاسبة" }.take(120)
        val body = data["body"]?.trim().orEmpty().take(240)
        val announcementId = (data["announcementId"] ?: data["announcement_id"])?.trim().orEmpty()
        val notifId = ANNOUNCEMENT_NOTIF_BASE_ID + ((announcementId.hashCode() and 0x7FFF_FFFF) % 900)

        val launchIntent = Intent(appCtx, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pi = PendingIntent.getActivity(
            appCtx,
            notifId,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notif = NotificationCompat.Builder(appCtx, ANNOUNCEMENTS_CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .apply {
                if (body.isNotEmpty()) {
                    setContentText(body)
                    setStyle(NotificationCompat.BigTextStyle().bigText(body))
                }
            }
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setSilent(true)
            .setSound(null)
            .setDefaults(0)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()

        try {
            NotificationManagerCompat.from(appCtx).notify(notifId, notif)
        } catch (_: SecurityException) {
            // Permission revoked concurrently on Android 13+
        }
    }

    private fun ensureQuietAnnouncementsChannel(appCtx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channel = NotificationChannel(
            ANNOUNCEMENTS_CHANNEL_ID,
            "إعلانات وتحديثات جدول المحاسبة",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            setSound(null, null)
            enableVibration(false)
            setShowBadge(true)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        nm.createNotificationChannel(channel)
    }

    companion object {
        const val ANNOUNCEMENTS_CHANNEL_ID = "mohasba_announcements_quiet_v1"
        private const val ANNOUNCEMENT_NOTIF_BASE_ID = 45000
    }
}
