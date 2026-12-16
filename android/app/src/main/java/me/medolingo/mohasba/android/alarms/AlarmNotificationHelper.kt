package me.medolingo.mohasba.android.alarms

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import me.medolingo.mohasba.android.MainActivity
import me.medolingo.mohasba.android.R
import me.medolingo.mohasba.android.bridge.DeepLinkSanitizer

data class ChannelSoundSpec(
    val channelId: String,
    val soundUriString: String?,
    val usage: Int?,
)

/**
 * Zero-Music Notification & Channel Builder (`design.md` §4.2):
 * - `GRACE_CHANNEL_ID`, `RINGING_CHANNEL_ID`, and `MISSED_CHANNEL_ID` ALWAYS call `setSound(null, null)`.
 * - `gentle` uses versioned `mohasba_gentle_<soundId>_v1` (USAGE_NOTIFICATION + raw CC0 `.wav` or null).
 * - FGS fallback uses dedicated `mohasba_alarm_<soundId>_v1` (USAGE_ALARM + raw CC0 `.wav` or null).
 * - STRICT BAN on `NotificationCompat.DEFAULT_SOUND` and `DEFAULT_ALL` across all API levels (24–36).
 * - All inline action buttons route through `PendingIntent.getBroadcast(..., FLAG_IMMUTABLE)` -> `AlarmActionReceiver`.
 */
object AlarmNotificationHelper {
    const val GRACE_NOTIF_ID = 41001
    const val RINGING_NOTIF_ID = 41002
    const val MISSED_NOTIF_BASE_ID = 42000
    const val GENTLE_NOTIF_BASE_ID = 43000

    const val GRACE_CHANNEL_ID = "mohasba_alarm_grace_silent_v1"
    const val RINGING_CHANNEL_ID = "mohasba_alarm_ringing_silent_v1"
    const val MISSED_CHANNEL_ID = "mohasba_alarm_missed_silent_v1"

    const val NEUTRAL_PUBLIC_TITLE = "تنبيه جدول المحاسبة"
    const val EXTRA_DISMISS_RINGING_ALARM_KEY = "extra_dismiss_ringing_alarm_key"

    fun gentleChannelId(soundId: String?): String =
        "mohasba_gentle_${NaturalSoundCatalog.sanitizeSoundId(soundId)}_v1"

    fun alarmFallbackChannelId(soundId: String?): String =
        "mohasba_alarm_${NaturalSoundCatalog.sanitizeSoundId(soundId)}_v1"

    fun buildRawSoundUriString(packageName: String, soundId: String?): String? {
        val rawName = NaturalSoundCatalog.rawResourceNameOrNull(soundId) ?: return null
        return "android.resource://$packageName/raw/$rawName"
    }

    /** Pure JVM-testable enumeration of every channel's sound spec for Zero-Music JUnit verification. */
    fun describeAllChannelSpecs(packageName: String): List<ChannelSoundSpec> {
        val list = mutableListOf(
            ChannelSoundSpec(GRACE_CHANNEL_ID, null, null),
            ChannelSoundSpec(RINGING_CHANNEL_ID, null, null),
            ChannelSoundSpec(MISSED_CHANNEL_ID, null, null),
        )
        val allSoundIds = listOf("silent") + NaturalSoundCatalog.ALLOWED_SOUND_IDS.sorted()
        for (id in allSoundIds) {
            val uri = buildRawSoundUriString(packageName, id)
            list.add(
                ChannelSoundSpec(
                    channelId = gentleChannelId(id),
                    soundUriString = uri,
                    usage = if (uri != null) AudioAttributes.USAGE_NOTIFICATION else null,
                ),
            )
            list.add(
                ChannelSoundSpec(
                    channelId = alarmFallbackChannelId(id),
                    soundUriString = uri,
                    usage = if (uri != null) AudioAttributes.USAGE_ALARM else null,
                ),
            )
        }
        return list
    }

    fun ensureSilentCoreChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

        val grace = NotificationChannel(
            GRACE_CHANNEL_ID,
            "فحص تنبيهات الأجهزة الأخرى",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            setSound(null, null)
            enableVibration(false)
            setShowBadge(false)
            lockscreenVisibility = Notification.VISIBILITY_SECRET
        }

        val ringing = NotificationChannel(
            RINGING_CHANNEL_ID,
            "منبه جدول المحاسبة",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            // Audio & vibration handled exclusively by AlarmRingingService MediaPlayer (zero melodic leak!)
            setSound(null, null)
            enableVibration(false)
            setBypassDnd(true)
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        }

        val missed = NotificationChannel(
            MISSED_CHANNEL_ID,
            "تنبيهات فائتة",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        }

        nm.createNotificationChannel(grace)
        nm.createNotificationChannel(ringing)
        nm.createNotificationChannel(missed)
    }

    fun ensureGentleChannel(context: Context, soundId: String?): String {
        val clean = NaturalSoundCatalog.sanitizeSoundId(soundId)
        val channelId = gentleChannelId(clean)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return channelId
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return channelId
        if (nm.getNotificationChannel(channelId) != null) return channelId

        val uriStr = buildRawSoundUriString(context.packageName, clean)
        val channel = NotificationChannel(
            channelId,
            "تذكير لطيف ($clean)",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            if (uriStr != null) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                setSound(Uri.parse(uriStr), attrs)
            } else {
                setSound(null, null)
            }
            enableVibration(true)
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        }
        nm.createNotificationChannel(channel)
        return channelId
    }

    fun ensureAlarmFallbackChannel(context: Context, soundId: String?): String {
        val clean = NaturalSoundCatalog.sanitizeSoundId(soundId)
        val channelId = alarmFallbackChannelId(clean)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return channelId
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return channelId
        if (nm.getNotificationChannel(channelId) != null) return channelId

        val uriStr = buildRawSoundUriString(context.packageName, clean)
        val channel = NotificationChannel(
            channelId,
            "منبه احتياطي ($clean)",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            if (uriStr != null) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                setSound(Uri.parse(uriStr), attrs)
            } else {
                setSound(null, null)
            }
            enableVibration(true)
            setBypassDnd(true)
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        }
        nm.createNotificationChannel(channel)
        return channelId
    }

    private fun buildPublicNeutralNotification(context: Context, channelId: String): Notification {
        return NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_stat_mohasba)
            .setContentTitle(NEUTRAL_PUBLIC_TITLE)
            .setContentText("افتح التطبيق للمتابعة")
            .setSound(null)
            .setDefaults(0)
            .build()
    }

    private fun buildOpenNowPendingIntent(
        context: Context,
        requestCode: Int,
        dismissAlarmKey: String? = null,
    ): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(DeepLinkSanitizer.EXTRA_DEEP_LINK_VIEW, "now")
            if (!dismissAlarmKey.isNullOrBlank()) {
                putExtra(EXTRA_DISMISS_RINGING_ALARM_KEY, dismissAlarmKey)
            }
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    fun buildActionBroadcastPendingIntent(
        context: Context,
        action: String,
        alarmKey: String,
        baseAlarmKey: String,
        snoozeIndex: Int,
        snoozeMin: Int,
        maxSnoozes: Int?,
        soundId: String,
        periodKey: String?,
        notificationId: Int,
        targetDevices: String = "all",
        onlyIfUnlogged: Boolean = periodKey != null,
        titleAr: String = "",
    ): PendingIntent {
        val intent = Intent(context, AlarmActionReceiver::class.java).apply {
            this.action = action
            putExtra(AlarmActionReceiver.EXTRA_ALARM_KEY, alarmKey)
            putExtra(AlarmActionReceiver.EXTRA_BASE_ALARM_KEY, baseAlarmKey)
            putExtra(AlarmActionReceiver.EXTRA_SNOOZE_INDEX, snoozeIndex)
            putExtra(AlarmActionReceiver.EXTRA_SNOOZE_MIN, snoozeMin)
            putExtra(AlarmActionReceiver.EXTRA_MAX_SNOOZES, maxSnoozes ?: -1)
            putExtra(AlarmActionReceiver.EXTRA_SOUND_ID, soundId)
            if (periodKey != null) putExtra(AlarmActionReceiver.EXTRA_PERIOD_KEY, periodKey)
            putExtra(AlarmActionReceiver.EXTRA_TARGET_DEVICES, targetDevices)
            putExtra(AlarmActionReceiver.EXTRA_ONLY_IF_UNLOGGED, onlyIfUnlogged)
            if (titleAr.isNotBlank()) putExtra(AlarmActionReceiver.EXTRA_TITLE_AR, titleAr)
            putExtra(AlarmActionReceiver.EXTRA_NOTIF_ID, notificationId)
        }
        val reqCode = stablePositiveInt31("$action:$alarmKey:$notificationId")
        return PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    fun buildGraceNotification(context: Context): Notification {
        ensureSilentCoreChannels(context)
        return NotificationCompat.Builder(context, GRACE_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mohasba)
            .setContentTitle(NEUTRAL_PUBLIC_TITLE)
            .setContentText("جارٍ التحقق من حالة المنبه...")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setSilent(true)
            .setSound(null)
            .setDefaults(0)
            .setOngoing(true)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .build()
    }

    fun buildRingingNotification(
        context: Context,
        alarmKey: String,
        baseAlarmKey: String,
        snoozeIndex: Int,
        snoozeMin: Int,
        maxSnoozes: Int?,
        soundId: String,
        periodKey: String?,
        titleAr: String,
        bodyAr: String,
        privacyRedacted: Boolean,
        useFallbackAudioChannel: Boolean = false,
        targetDevices: String = "all",
        onlyIfUnlogged: Boolean = periodKey != null,
    ): Notification {
        ensureSilentCoreChannels(context)
        val channelId = if (useFallbackAudioChannel) {
            ensureAlarmFallbackChannel(context, soundId)
        } else {
            RINGING_CHANNEL_ID
        }

        val displayTitle = if (privacyRedacted) NEUTRAL_PUBLIC_TITLE else titleAr.ifBlank { NEUTRAL_PUBLIC_TITLE }
        val displayBody = if (privacyRedacted) "حان وقت التذكير" else bodyAr.ifBlank { "اضغط لفتح فترة الآن" }

        val dismissPi = buildActionBroadcastPendingIntent(
            context, AlarmActionReceiver.ACTION_DISMISS,
            alarmKey, baseAlarmKey, snoozeIndex, snoozeMin, maxSnoozes, soundId, periodKey, RINGING_NOTIF_ID,
            targetDevices = targetDevices, onlyIfUnlogged = onlyIfUnlogged, titleAr = titleAr,
        )
        val openPi = buildOpenNowPendingIntent(
            context,
            stablePositiveInt31("open:$alarmKey"),
            dismissAlarmKey = alarmKey.ifBlank { null },
        )

        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_stat_mohasba)
            .setContentTitle(displayTitle)
            .setContentText(displayBody)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(buildPublicNeutralNotification(context, channelId))
            .setOngoing(!useFallbackAudioChannel)
            .setAutoCancel(useFallbackAudioChannel)
            .setDefaults(0)
            .setContentIntent(openPi)
            .addAction(0, "إيقاف", dismissPi)

        // API 24-25 audio binding without ever using DEFAULT_SOUND / DEFAULT_ALL
        if (useFallbackAudioChannel) {
            val uriStr = buildRawSoundUriString(context.packageName, soundId)
            builder.setSound(uriStr?.let { Uri.parse(it) })
        } else {
            builder.setSound(null)
        }

        val canSnooze = maxSnoozes == null || snoozeIndex < maxSnoozes
        if (canSnooze && snoozeMin > 0) {
            val snoozePi = buildActionBroadcastPendingIntent(
                context, AlarmActionReceiver.ACTION_SNOOZE,
                alarmKey, baseAlarmKey, snoozeIndex, snoozeMin, maxSnoozes, soundId, periodKey, RINGING_NOTIF_ID,
                targetDevices = targetDevices, onlyIfUnlogged = onlyIfUnlogged, titleAr = titleAr,
            )
            builder.addAction(0, "غفوة ($snoozeMin د)", snoozePi)
        }
        builder.addAction(0, "فتح الآن", openPi)

        // Guarded fullScreenIntent for lock-screen display
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        val fsiAllowed = Build.VERSION.SDK_INT < 34 || (nm?.canUseFullScreenIntent() == true)
        if (fsiAllowed) {
            val fsiIntent = Intent(context, AlarmRingingActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION
                putExtra(AlarmRingingService.EXTRA_ALARM_KEY, alarmKey)
                putExtra(AlarmRingingService.EXTRA_BASE_ALARM_KEY, baseAlarmKey)
                putExtra(AlarmRingingService.EXTRA_SNOOZE_INDEX, snoozeIndex)
                putExtra(AlarmRingingService.EXTRA_SNOOZE_MIN, snoozeMin)
                putExtra(AlarmRingingService.EXTRA_MAX_SNOOZES, maxSnoozes ?: -1)
                putExtra(AlarmRingingService.EXTRA_SOUND_ID, soundId)
                putExtra(AlarmRingingService.EXTRA_TITLE_AR, displayTitle)
                putExtra(AlarmRingingService.EXTRA_BODY_AR, displayBody)
                if (periodKey != null) putExtra(AlarmRingingService.EXTRA_PERIOD_KEY, periodKey)
                putExtra(AlarmRingingService.EXTRA_TARGET_DEVICES, targetDevices)
                putExtra(AlarmRingingService.EXTRA_ONLY_IF_UNLOGGED, onlyIfUnlogged)
                putExtra(AlarmRingingService.EXTRA_PRIVACY_REDACTED, privacyRedacted)
            }
            val fsiPi = PendingIntent.getActivity(
                context,
                stablePositiveInt31("fsi:$alarmKey"),
                fsiIntent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            builder.setFullScreenIntent(fsiPi, true)
        }

        return builder.build()
    }

    fun postGentleNotification(
        context: Context,
        alarmKey: String,
        baseAlarmKey: String,
        soundId: String,
        periodKey: String?,
        titleAr: String,
        bodyAr: String,
        privacyRedacted: Boolean,
    ) {
        val channelId = ensureGentleChannel(context, soundId)
        val notifId = GENTLE_NOTIF_BASE_ID + (stablePositiveInt31(alarmKey) % 1000)
        val displayTitle = if (privacyRedacted) NEUTRAL_PUBLIC_TITLE else titleAr.ifBlank { NEUTRAL_PUBLIC_TITLE }
        val displayBody = if (privacyRedacted) "لديك تذكير حالي" else bodyAr.ifBlank { "افتح جدول المحاسبة" }

        val openPi = buildOpenNowPendingIntent(context, stablePositiveInt31("gentle-open:$alarmKey"))
        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_stat_mohasba)
            .setContentTitle(displayTitle)
            .setContentText(displayBody)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(buildPublicNeutralNotification(context, channelId))
            .setAutoCancel(true)
            .setDefaults(0)
            .setContentIntent(openPi)

        // API 24-25 explicit natural sound only (zero DEFAULT_SOUND/DEFAULT_ALL)
        val uriStr = buildRawSoundUriString(context.packageName, soundId)
        builder.setSound(uriStr?.let { Uri.parse(it) })

        if (!periodKey.isNullOrBlank()) {
            val completePi = buildActionBroadcastPendingIntent(
                context,
                AlarmActionReceiver.ACTION_GENTLE_COMPLETE,
                alarmKey,
                baseAlarmKey,
                0,
                0,
                null,
                soundId,
                periodKey,
                notifId,
            )
            builder.addAction(0, "تم", completePi)
        }
        builder.addAction(0, "افتح الفترة", openPi)

        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        runCatching { nm.notify(notifId, builder.build()) }
    }

    fun postMissedAlarmNotification(
        context: Context,
        alarmKey: String,
        titleAr: String,
        privacyRedacted: Boolean,
    ) {
        ensureSilentCoreChannels(context)
        val notifId = MISSED_NOTIF_BASE_ID + (stablePositiveInt31(alarmKey) % 1000)
        val displayTitle = if (privacyRedacted) NEUTRAL_PUBLIC_TITLE else "فاتك تنبيه: $titleAr"
        val openPi = buildOpenNowPendingIntent(context, stablePositiveInt31("missed-open:$alarmKey"))
        val notif = NotificationCompat.Builder(context, MISSED_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mohasba)
            .setContentTitle(displayTitle)
            .setContentText("اضغط لفتح فترة الآن وتسجيل أعمالك")
            .setAutoCancel(true)
            .setSound(null)
            .setDefaults(0)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(buildPublicNeutralNotification(context, MISSED_CHANNEL_ID))
            .setContentIntent(openPi)
            .build()
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        runCatching { nm.notify(notifId, notif) }
    }
}
