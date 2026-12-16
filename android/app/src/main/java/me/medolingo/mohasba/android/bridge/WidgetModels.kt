package me.medolingo.mohasba.android.bridge

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

object WidgetJson {
    val codec = Json {
        ignoreUnknownKeys = true
        explicitNulls = true
        encodeDefaults = true
    }
}

object WidgetActionFlag {
    const val COMPLETION_REQUIRED = 1
    const val BULK_MOSQUE = 2
    const val BULK_PERIOD = 4
}

@Serializable(with = ActionFlagTupleSerializer::class)
data class ActionFlagTuple(
    val actionIdx: Int,
    val flags: Int,
)

object ActionFlagTupleSerializer : KSerializer<ActionFlagTuple> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("ActionFlagTuple")

    override fun deserialize(decoder: Decoder): ActionFlagTuple {
        val arr = (decoder as JsonDecoder).decodeJsonElement().jsonArray
        return ActionFlagTuple(
            actionIdx = arr[0].jsonPrimitive.int,
            flags = arr[1].jsonPrimitive.int,
        )
    }

    override fun serialize(encoder: Encoder, value: ActionFlagTuple) {
        (encoder as JsonEncoder).encodeJsonElement(
            JsonArray(listOf(JsonPrimitive(value.actionIdx), JsonPrimitive(value.flags))),
        )
    }
}

@Serializable(with = DayRolloverTupleSerializer::class)
data class DayRolloverTuple(
    val islamicDate: String,
    val startInstantMs: Long,
)

object DayRolloverTupleSerializer : KSerializer<DayRolloverTuple> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("DayRolloverTuple")

    override fun deserialize(decoder: Decoder): DayRolloverTuple {
        val arr = (decoder as JsonDecoder).decodeJsonElement().jsonArray
        return DayRolloverTuple(
            islamicDate = arr[0].jsonPrimitive.content,
            startInstantMs = arr[1].jsonPrimitive.long,
        )
    }

    override fun serialize(encoder: Encoder, value: DayRolloverTuple) {
        (encoder as JsonEncoder).encodeJsonElement(
            JsonArray(listOf(JsonPrimitive(value.islamicDate), JsonPrimitive(value.startInstantMs))),
        )
    }
}

@Serializable
data class WidgetActionMetaDto(
    val actionId: String,
    val periodId: String,
    val title: String,
    val sortOrder: Int = 0,
    val isMosqueAction: Boolean = false,
    val supportsPercentage: Boolean = false,
    val activeTargetVersionId: String? = null,
    val targetLabel: String? = null,
)

@Serializable
data class WidgetCellLogDto(
    val status: String? = null,
    val availabilityOverride: String? = null,
    val percentValue: Int? = null,
    val rowVersion: Int? = null,
    val note: String? = null,
    val noteUpdatedAt: String? = null,
    val updatedAtMs: Long = 0L,
)

@Serializable
data class WidgetHorizonWindowDto(
    val periodId: String,
    val periodKey: String,
    val title: String,
    val sortOrder: Int = 0,
    val islamicDate: String,
    val hijriLabel: String? = null,
    val isWhiteDay: Boolean = false,
    val startInstantMs: Long,
    val endInstantMs: Long,
    val actions: List<ActionFlagTuple> = emptyList(),
)

@Serializable
data class WidgetHorizonSnapshotDto(
    val version: Int = 2,
    val generatedAtMs: Long = 0L,
    val horizonDays: Int = 14,
    val ianaTimezone: String = "Africa/Cairo",
    val workspaceEpoch: Int = 1,
    val excludePercentageFromBulkDone: Boolean = false,
    val excludeMultiBoundFromBulkDone: Boolean = false,
    val showHijriDate: Boolean = true,
    val appBadgeMode: String = "current_period",
    val openQadaaCount: Int = 0,
    val completedPeriodKeys: List<String> = emptyList(),
    val dayRollovers: List<DayRolloverTuple> = emptyList(),
    val actionsCatalog: List<WidgetActionMetaDto> = emptyList(),
    val windows: List<WidgetHorizonWindowDto> = emptyList(),
    val logsByCell: Map<String, WidgetCellLogDto> = emptyMap(),
)

/**
 * 1:1 SyncMutation contract + account/origin scoping metadata for offline widget taps.
 * `percentValue` is strictly null for canonical `DONE` per Postgres CHECK constraint in 0001_init.sql.
 */
@Serializable
data class PendingWidgetMutation(
    val mutationId: String,
    val deviceId: String,
    val parentMutationId: String? = null,
    val actionId: String,
    val logDate: String,
    val baseRowVersion: Int? = null,
    val availabilityOverride: String? = null,
    val status: String = "DONE",
    val percentValue: Int? = null,
    val qadaaResolvedAt: String? = null,
    val qadaaDismissedAt: String? = null,
    val clientTargetVersionId: String? = null,
    val note: String? = null,
    val noteUpdatedAt: String? = null,
    val clientUpdatedAt: String,
    val serverOrigin: String,
    val userId: String,
    val workspaceEpoch: Int,
    val attentionNeeded: Boolean = false,
    val updatedAtMs: Long = 0L,
)

@Serializable
data class SnapshotStoreMeta(
    val sessionEpoch: Long = 1L,
    val serverOrigin: String = "",
    val userId: String = "",
    val lastEtag: String? = null,
    val nextTransitionMs: Long = 0L,
    val authRequired: Boolean = false,
    val clientUpdateRequired: Boolean = false,
    val backgroundSyncedSinceLastWebViewOpen: Boolean = false,
    val widgetPrivacyDefault: Boolean = false,
    val compactWidgetPrivacyDefault: Boolean = true,
)

// Must match TS `makeCellKey()` in `src/domain/types.ts` 1:1 (`${actionId}::${logDate}`)
fun makeWidgetCellKey(actionId: String, logDate: String): String = "$actionId::$logDate"
