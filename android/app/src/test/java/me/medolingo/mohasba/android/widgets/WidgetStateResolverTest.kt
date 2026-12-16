package me.medolingo.mohasba.android.widgets

import me.medolingo.mohasba.android.bridge.ActionFlagTuple
import me.medolingo.mohasba.android.bridge.DayRolloverTuple
import me.medolingo.mohasba.android.bridge.PendingWidgetMutation
import me.medolingo.mohasba.android.bridge.WidgetActionFlag
import me.medolingo.mohasba.android.bridge.WidgetActionMetaDto
import me.medolingo.mohasba.android.bridge.WidgetHorizonSnapshotDto
import me.medolingo.mohasba.android.bridge.WidgetHorizonWindowDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetStateResolverTest {
    @Test
    fun `matches resolveActiveWindow precedence on pre-Fajr overlap and overlays pending DONE taps`() {
        val rolloverD = 1_700_000_000_000L
        val rolloverD1 = rolloverD + 86_400_000L
        val preFajrNow = rolloverD1 - 15 * 60_000L

        val horizon = WidgetHorizonSnapshotDto(
            version = 2,
            generatedAtMs = rolloverD,
            workspaceEpoch = 5,
            dayRollovers = listOf(
                DayRolloverTuple("2026-06-15", rolloverD),
                DayRolloverTuple("2026-06-16", rolloverD1),
            ),
            actionsCatalog = listOf(
                WidgetActionMetaDto(actionId = "a1", periodId = "isha", title = "العشاء", sortOrder = 1, isMosqueAction = true),
                WidgetActionMetaDto(actionId = "a2", periodId = "isha", title = "الوتر", sortOrder = 2),
            ),
            windows = listOf(
                WidgetHorizonWindowDto(
                    periodId = "isha",
                    periodKey = "2026-06-15:isha",
                    title = "العشاء",
                    sortOrder = 1,
                    islamicDate = "2026-06-15",
                    startInstantMs = rolloverD + 50_000_000L,
                    endInstantMs = rolloverD1,
                    actions = listOf(
                        ActionFlagTuple(0, WidgetActionFlag.COMPLETION_REQUIRED or WidgetActionFlag.BULK_MOSQUE or WidgetActionFlag.BULK_PERIOD),
                        ActionFlagTuple(1, WidgetActionFlag.COMPLETION_REQUIRED or WidgetActionFlag.BULK_PERIOD),
                    ),
                ),
                WidgetHorizonWindowDto(
                    periodId = "pre_fajr",
                    periodKey = "2026-06-16:pre_fajr",
                    title = "قبل الفجر",
                    sortOrder = 2,
                    islamicDate = "2026-06-16",
                    startInstantMs = rolloverD1 - 30 * 60_000L,
                    endInstantMs = rolloverD1 + 3_600_000L,
                    actions = emptyList(),
                ),
            ),
        )

        val beforeTap = WidgetStateResolver.resolve(horizon, preFajrNow)
        // Must prefer Day D ("2026-06-15") isha over Day D+1 pre_fajr before rolloverD1
        assertEquals("isha", beforeTap.activeWindow?.periodId)
        assertEquals(2, beforeTap.remainingItems.size)
        assertEquals(listOf("a1"), beforeTap.remainingBulkMosqueActionIds)
        assertEquals(listOf("a1", "a2"), beforeTap.remainingBulkPeriodActionIds)
        assertFalse(beforeTap.isActivePeriodCompletedOffline)
        assertEquals(rolloverD1, beforeTap.nextTransitionMs)

        // Overlay pending DONE taps -> period completes offline
        val pending = listOf("a1", "a2").map { id ->
            PendingWidgetMutation(
                mutationId = "m-$id",
                deviceId = "dev-1",
                actionId = id,
                logDate = "2026-06-15",
                status = "DONE",
                percentValue = null,
                clientUpdatedAt = "2026-06-15T23:00:00Z",
                serverOrigin = "https://mohasba.medolingo.me",
                userId = "u1",
                workspaceEpoch = 5,
                updatedAtMs = preFajrNow + 1000L,
            )
        }
        val afterTap = WidgetStateResolver.resolve(horizon, preFajrNow, pending)
        assertTrue(afterTap.remainingItems.isEmpty())
        assertTrue(afterTap.isActivePeriodCompletedOffline)
        assertTrue(WidgetStateResolver.isPeriodCompletedOffline(horizon, "2026-06-15:isha", pending))
    }
}
