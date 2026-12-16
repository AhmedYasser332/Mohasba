package me.medolingo.mohasba.android.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PendingMutationQueueTest {
    @Test
    fun `preserves cell metadata with null percentValue, keeps race_conflict unchanged, and flags rejected`() {
        val list = mutableListOf<PendingWidgetMutation>()
        val existingLog = WidgetCellLogDto(
            status = null,
            availabilityOverride = "ENABLED",
            percentValue = null,
            rowVersion = 4,
            note = "ملاحظة مهمة",
            noteUpdatedAt = "2026-06-15T10:00:00Z",
            updatedAtMs = 1000L,
        )

        val m1 = PendingMutationQueue.enqueueDoneIntoList(
            items = list,
            deviceId = "dev-1",
            serverOrigin = "https://mohasba.medolingo.me/",
            userId = "u1",
            workspaceEpoch = 3,
            actionId = "act-1",
            logDate = "2026-06-15",
            existingLog = existingLog,
            activeTargetVersionId = "tv-1",
            nowMs = 2000L,
        )
        assertEquals(1, list.size)
        assertEquals("DONE", m1.status)
        assertNull(m1.percentValue)
        assertEquals(4, m1.baseRowVersion)
        assertEquals("ملاحظة مهمة", m1.note)
        assertEquals("tv-1", m1.clientTargetVersionId)

        // Rapid double tap coalesces idempotently
        val m1Dup = PendingMutationQueue.enqueueDoneIntoList(
            items = list,
            deviceId = "dev-1",
            serverOrigin = "https://mohasba.medolingo.me",
            userId = "u1",
            workspaceEpoch = 3,
            actionId = "act-1",
            logDate = "2026-06-15",
            existingLog = existingLog,
            activeTargetVersionId = "tv-1",
            nowMs = 2500L,
        )
        assertEquals(1, list.size)
        assertEquals(m1.mutationId, m1Dup.mutationId)

        val m2 = PendingMutationQueue.enqueueDoneIntoList(
            items = list,
            deviceId = "dev-1",
            serverOrigin = "https://mohasba.medolingo.me",
            userId = "u1",
            workspaceEpoch = 3,
            actionId = "act-2",
            logDate = "2026-06-15",
            existingLog = null,
            activeTargetVersionId = null,
            nowMs = 3000L,
        )
        val m3 = PendingMutationQueue.enqueueDoneIntoList(
            items = list,
            deviceId = "dev-1",
            serverOrigin = "https://mohasba.medolingo.me",
            userId = "u1",
            workspaceEpoch = 3,
            actionId = "act-3",
            logDate = "2026-06-15",
            existingLog = null,
            activeTargetVersionId = null,
            nowMs = 3100L,
        )

        val summary = PendingMutationQueue.applyOutcomesToList(
            items = list,
            serverOrigin = "https://mohasba.medolingo.me",
            userId = "u1",
            results = listOf(
                SyncOutcomeResult(m1.mutationId, "race_conflict"),
                SyncOutcomeResult(m2.mutationId, "rejected"),
                SyncOutcomeResult(m3.mutationId, "applied"),
            ),
        )
        assertEquals(1, summary.progressedCount)
        assertEquals(1, summary.conflictCount)
        assertEquals(1, summary.rejectedCount)
        assertEquals(2, list.size)

        // race_conflict kept UNCHANGED including original baseRowVersion
        val conflictItem = list.first { it.mutationId == m1.mutationId }
        assertEquals(4, conflictItem.baseRowVersion)
        assertEquals(false, conflictItem.attentionNeeded)

        // rejected flagged attentionNeeded = true (never silently dropped)
        val rejectedItem = list.first { it.mutationId == m2.mutationId }
        assertTrue(rejectedItem.attentionNeeded)
    }
}
