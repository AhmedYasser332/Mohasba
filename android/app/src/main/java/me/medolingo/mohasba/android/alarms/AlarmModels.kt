package me.medolingo.mohasba.android.alarms

import kotlinx.serialization.Serializable
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

object NaturalSoundCatalog {
    val ALLOWED_SOUND_IDS = setOf(
        "cave_drops",
        "desert_breeze",
        "gentle_breeze",
        "mountain_stream",
        "ocean_wave",
        "paper_rustle",
        "pebble_tap",
        "rain_leaves",
        "rain_pulse",
        "rain_window",
        "soft_wood",
        "water_drop",
    )

    fun sanitizeSoundId(raw: String?): String {
        val clean = raw?.trim()?.lowercase().orEmpty()
        if (clean == "silent") return "silent"
        return if (clean in ALLOWED_SOUND_IDS) clean else "water_drop"
    }

    /** Returns raw resource name `mohasba_sound_<id>` or null for `'silent'`. Never returns melodic defaults. */
    fun rawResourceNameOrNull(soundId: String?): String? {
        val clean = sanitizeSoundId(soundId)
        if (clean == "silent") return null
        return "mohasba_sound_$clean"
    }
}

fun formatAlarmAckKey(baseAlarmKey: String, snoozeIndex: Int = 0): String {
    val idx = maxOf(0, snoozeIndex)
    return if (idx > 0) "$baseAlarmKey|snooze:$idx" else baseAlarmKey
}

fun stablePositiveInt31(key: String): Int {
    val hash = MessageDigest.getInstance("SHA-256")
        .digest(key.toByteArray(StandardCharsets.UTF_8))
    val raw = ((hash[0].toInt() and 0x7F) shl 24) or
        ((hash[1].toInt() and 0xFF) shl 16) or
        ((hash[2].toInt() and 0xFF) shl 8) or
        (hash[3].toInt() and 0xFF)
    return if (raw == 0) 1 else raw
}

@Serializable
data class ScheduledAlarmEventDto(
    val alarmKey: String,
    val source: String = "custom_rule",
    val ruleId: String? = null,
    val periodId: String? = null,
    val periodKey: String? = null,
    val islamicDate: String = "",
    val triggerInstantMs: Long,
    val originalTriggerInstantMs: Long = 0L,
    val deferredByQuiet: Boolean = false,
    val deferredReason: String? = null,
    val windowEndInstantMs: Long? = null,
    val alertStyle: String = "alarm",
    val snoozeMin: Int = 5,
    val soundId: String = "water_drop",
    val titleAr: String = "تنبيه جدول المحاسبة",
    val bodyAr: String = "",
    val deepLinkUrl: String = "/?view=now",
    val onlyIfUnlogged: Boolean = false,
    val targetDevices: String = "all",
    val maxSnoozes: Int? = 3,
    val followUpCheckMin: Int? = null,
)

@Serializable
data class NativeSchedulerSnapshotDto(
    val version: Int = 1,
    val generatedAtMs: Long = 0L,
    val horizonDays: Int = 14,
    val ianaTimezone: String = "Africa/Cairo",
    val rolloverMode: String = "FAJR",
    val workspaceEpoch: Int = 1,
    val alarms: List<ScheduledAlarmEventDto> = emptyList(),
)

@Serializable
data class AndroidAlarmPrefsDto(
    val autoSilenceSec: Int = 120,
    val gentleVolumeRampEnabled: Boolean = true,
    val desktopPriorityDelaySec: Int = 15,
    val alarmVolume: Float = 0.85f,
    val alarmVibrate: Boolean = true,
    val hapticsEnabled: Boolean = true,
    val mutedUntilMs: Long? = null,
    val alarmPrivacyMode: Boolean = false,
)

@Serializable
data class PendingSnoozeEntry(
    val baseAlarmKey: String,
    val snoozeIndex: Int,
    val fireAtMs: Long,
    val maxSnoozes: Int?,
    val snoozeMin: Int,
    val alertStyle: String,
    val soundId: String,
    val titleAr: String,
    val bodyAr: String,
    val periodKey: String?,
    val deepLinkUrl: String,
    val targetDevices: String,
    val onlyIfUnlogged: Boolean,
    val followUpCheckMin: Int?,
)

@Serializable
data class PendingFollowUpEntry(
    val followUpKey: String,
    val baseAlarmKey: String,
    val fireAtMs: Long,
    val periodKey: String?,
    val soundId: String,
    val titleAr: String,
    val bodyAr: String,
    val deepLinkUrl: String,
    val targetDevices: String,
)

@Serializable
data class CeAlarmRuntimeState(
    val firedLedger: Map<String, Long> = emptyMap(),
    val pendingSnoozes: List<PendingSnoozeEntry> = emptyList(),
    val pendingFollowUps: List<PendingFollowUpEntry> = emptyList(),
    val armedRequestCodes: List<Int> = emptyList(),
)

/**
 * Zero-PII Device-Encrypted Direct Boot Mirror (AOSP DeskClock pattern).
 * Contains NO deed/period titles, NO user IDs, NO Bearer tokens — strictly neutral Arabic labels.
 */
@Serializable
data class DirectBootAlarmEntry(
    val alarmKey: String,
    val baseAlarmKey: String,
    val snoozeIndex: Int = 0,
    val fireAtMs: Long,
    val alertStyle: String = "alarm",
    val soundId: String = "water_drop",
    val snoozeMin: Int = 5,
    val maxSnoozes: Int? = 3,
)

@Serializable
data class DirectBootMirrorDto(
    val mutedUntilMs: Long? = null,
    val autoSilenceSec: Int = 120,
    val gentleVolumeRampEnabled: Boolean = true,
    val alarmVolume: Float = 0.85f,
    val alarmVibrate: Boolean = true,
    val events: List<DirectBootAlarmEntry> = emptyList(),
    val deFiredLedger: Map<String, Long> = emptyMap(),
    val dePendingSnoozes: List<DirectBootAlarmEntry> = emptyList(),
    val deArmedRequestCodes: List<Int> = emptyList(),
)
