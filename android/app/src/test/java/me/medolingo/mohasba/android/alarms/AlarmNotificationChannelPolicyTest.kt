package me.medolingo.mohasba.android.alarms

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Zero-Music Religious Audio Constraint Guard (`design.md` §4.2):
 * Asserts that EVERY Android notification channel created by Mohasba has EITHER a `null`
 * sound URI OR strictly references one of the 12 bundled CC0 natural `.wav` files under
 * `res/raw/mohasba_sound_*` — NEVER the device's default melodic notification tone.
 */
class AlarmNotificationChannelPolicyTest {
    private val allowedUriRegex = Regex(
        "^android\\.resource://me\\.medolingo\\.mohasba\\.android/raw/mohasba_sound_[a-z_]+$",
    )

    @Test
    fun `every notification channel sound URI is strictly null or a bundled CC0 natural raw wav`() {
        val specs = AlarmNotificationHelper.describeAllChannelSpecs("me.medolingo.mohasba.android")
        assertTrue(specs.size >= 29) // 3 core silent + 13 gentle + 13 alarm fallback

        val coreSilent = specs.filter {
            it.channelId in setOf(
                AlarmNotificationHelper.GRACE_CHANNEL_ID,
                AlarmNotificationHelper.RINGING_CHANNEL_ID,
                AlarmNotificationHelper.MISSED_CHANNEL_ID,
            )
        }
        assertEquals(3, coreSilent.size)
        for (c in coreSilent) {
            assertNull("Core channel ${c.channelId} MUST have null sound", c.soundUriString)
        }

        for (spec in specs) {
            val uri = spec.soundUriString
            if (uri != null) {
                assertTrue(
                    "Channel ${spec.channelId} had non-compliant sound URI: $uri",
                    allowedUriRegex.matches(uri),
                )
            }
        }
    }

    @Test
    fun `formatAlarmAckKey scopes snoozed re-fires cleanly`() {
        assertEquals("period:fajr:2026-06-15", formatAlarmAckKey("period:fajr:2026-06-15", 0))
        assertEquals("period:fajr:2026-06-15|snooze:2", formatAlarmAckKey("period:fajr:2026-06-15", 2))
    }
}
