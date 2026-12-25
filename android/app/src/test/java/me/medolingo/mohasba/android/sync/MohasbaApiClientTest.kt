package me.medolingo.mohasba.android.sync

import me.medolingo.mohasba.android.bridge.PendingWidgetMutation
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MohasbaApiClientTest {
    @Test
    fun `buildSyncBatchBodyJson includes required device_id, expected_user_id, expected_workspace_epoch, and null percent_value for DONE`() {
        val deviceId = "11111111-2222-4333-8444-555555555555"
        val userId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
        val mut = PendingWidgetMutation(
            mutationId = "99999999-8888-4777-8666-555555555555",
            deviceId = deviceId,
            actionId = "22222222-3333-4444-8555-666666666666",
            logDate = "2026-06-15",
            status = "DONE",
            percentValue = null,
            clientUpdatedAt = "2026-06-15T07:00:00.000Z",
            serverOrigin = "https://mohasba.medolingo.me",
            userId = userId,
            workspaceEpoch = 7,
            updatedAtMs = 1000L,
        )

        val json = JSONObject(
            MohasbaApiClient.buildSyncBatchBodyJson(
                deviceId = deviceId,
                expectedUserId = userId,
                expectedWorkspaceEpoch = 7,
                mutations = listOf(mut),
            ),
        )
        assertEquals(deviceId, json.getString("device_id"))
        assertEquals(userId, json.getString("expected_user_id"))
        assertEquals(7, json.getInt("expected_workspace_epoch"))
        val mutations = json.getJSONArray("mutations")
        assertEquals(1, mutations.length())
        val first = mutations.getJSONObject(0)
        assertEquals("DONE", first.getString("status"))
        assertTrue(first.isNull("percent_value"))
    }

    @Test
    fun `parseSync200 preserves JSON null for status and availability_override instead of literal null string`() {
        val raw = """
            {
              "results": [
                {
                  "mutation_id": "m-1",
                  "outcome": "applied",
                  "resolved_row": {
                    "action_id": "a-1",
                    "log_date": "2026-06-15",
                    "status": null,
                    "availability_override": null,
                    "percent_value": null,
                    "row_version": 3,
                    "note": null,
                    "note_updated_at": null
                  }
                },
                {
                  "mutation_id": "m-2",
                  "outcome": "applied",
                  "resolved_row": {
                    "action_id": "a-2",
                    "log_date": "2026-06-15",
                    "status": "DONE",
                    "availability_override": "ENABLED",
                    "percent_value": null,
                    "row_version": 4,
                    "note": "Alhamdulillah",
                    "note_updated_at": "2026-06-15T07:05:00.000Z"
                  }
                }
              ]
            }
        """.trimIndent()

        val parsed = MohasbaApiClient.parseSync200(raw)
        assertTrue(parsed is SyncBatchApiResult.Ok)
        val outcomes = (parsed as SyncBatchApiResult.Ok).outcomes
        assertEquals(2, outcomes.size)

        val clearedRow = outcomes[0].resolvedRow!!
        assertNull(clearedRow.status)
        assertNull(clearedRow.availabilityOverride)
        assertNull(clearedRow.percentValue)
        assertNull(clearedRow.note)
        assertEquals(3, clearedRow.rowVersion)

        val doneRow = outcomes[1].resolvedRow!!
        assertEquals("DONE", doneRow.status)
        assertEquals("ENABLED", doneRow.availabilityOverride)
        assertEquals("Alhamdulillah", doneRow.note)
        assertEquals(4, doneRow.rowVersion)
    }
}
