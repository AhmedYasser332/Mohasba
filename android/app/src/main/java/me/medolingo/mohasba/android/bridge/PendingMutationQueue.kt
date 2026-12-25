package me.medolingo.mohasba.android.bridge

import android.content.Context
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.builtins.ListSerializer
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

data class SyncOutcomeResult(
    val mutationId: String,
    val outcome: String,
    val resolvedCellKey: String? = null,
    val resolvedRow: WidgetCellLogDto? = null,
)

data class OutcomeApplySummary(
    val progressedCount: Int,
    val conflictCount: Int,
    val rejectedCount: Int,
    val resolvedCells: Map<String, WidgetCellLogDto>,
)

data class HandoffSnapshot(
    val mutations: List<PendingWidgetMutation>,
    val backgroundSyncedSinceLastWebViewOpen: Boolean,
)

/**
 * Two-Lock Non-Blocking Pending Mutation Queue (`design.md` §3.2):
 * - `queueMutex` is held STRICTLY for microsecond local disk reads/writes (NEVER across OkHttp I/O)
 *   so widget taps inside Glance's ~10s `goAsync()` budget always persist in <50ms.
 * - `syncInFlightMutex` serializes background HTTP flushes & foreground WebView handoff cleanly.
 */
object PendingMutationQueue {
    private const val QUEUE_FILE = "mohasba_widget_queue.json"
    private val listSerializer = ListSerializer(PendingWidgetMutation.serializer())

    val queueMutex = Mutex()
    val syncInFlightMutex = Mutex()

    private fun normalizeOrigin(raw: String): String = raw.trim().lowercase().trimEnd('/')

    private fun formatIsoUtc(nowMs: Long): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        fmt.timeZone = TimeZone.getTimeZone("UTC")
        return fmt.format(Date(nowMs))
    }

    internal fun readQueueFromFile(file: File): MutableList<PendingWidgetMutation> {
        if (!file.exists()) return mutableListOf()
        return runCatching {
            WidgetJson.codec.decodeFromString(listSerializer, file.readText(Charsets.UTF_8)).toMutableList()
        }.getOrDefault(mutableListOf())
    }

    internal fun writeQueueToFile(file: File, items: List<PendingWidgetMutation>) {
        file.parentFile?.let { if (!it.exists()) it.mkdirs() }
        val tmp = File(file.parentFile, "${file.name}.tmp")
        val encoded = WidgetJson.codec.encodeToString(listSerializer, items)
        tmp.writeText(encoded, Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            file.writeText(encoded, Charsets.UTF_8)
            tmp.delete()
        }
    }

    private fun queueFile(context: Context): File =
        File(context.applicationContext.filesDir, QUEUE_FILE)

    /**
     * Pure JVM-testable helper to enqueue/coalesce a canonical `DONE` tap preserving existing
     * cell metadata (`rowVersion`, `availabilityOverride`, `note`, `noteUpdatedAt`, `activeTargetVersionId`)
     * with `percentValue = null` (Postgres CHECK constraint invariant).
     */
    internal fun enqueueDoneIntoList(
        items: MutableList<PendingWidgetMutation>,
        deviceId: String,
        serverOrigin: String,
        userId: String,
        workspaceEpoch: Int,
        actionId: String,
        logDate: String,
        existingLog: WidgetCellLogDto?,
        activeTargetVersionId: String?,
        nowMs: Long,
    ): PendingWidgetMutation {
        val normOrigin = normalizeOrigin(serverOrigin)
        val cleanUser = userId.trim()
        val nowIso = formatIsoUtc(nowMs)

        // Idempotent coalesce on rapid double-taps for the same cell (non-attention entries only)
        val existingIdx = items.indexOfLast {
            it.serverOrigin == normOrigin &&
                it.userId == cleanUser &&
                it.actionId == actionId &&
                it.logDate == logDate &&
                !it.attentionNeeded
        }
        if (existingIdx >= 0) {
            val prev = items[existingIdx]
            val updated = prev.copy(
                clientUpdatedAt = nowIso,
                updatedAtMs = nowMs,
            )
            items[existingIdx] = updated
            return updated
        }

        val priorForCell = items.lastOrNull {
            it.serverOrigin == normOrigin &&
                it.userId == cleanUser &&
                it.actionId == actionId &&
                it.logDate == logDate
        }

        val entry = PendingWidgetMutation(
            mutationId = UUID.randomUUID().toString(),
            deviceId = deviceId,
            parentMutationId = priorForCell?.mutationId,
            actionId = actionId,
            logDate = logDate,
            baseRowVersion = existingLog?.rowVersion,
            availabilityOverride = existingLog?.availabilityOverride,
            status = "DONE",
            percentValue = null,
            qadaaResolvedAt = null,
            qadaaDismissedAt = null,
            clientTargetVersionId = activeTargetVersionId,
            note = existingLog?.note,
            noteUpdatedAt = existingLog?.noteUpdatedAt,
            clientUpdatedAt = nowIso,
            serverOrigin = normOrigin,
            userId = cleanUser,
            workspaceEpoch = workspaceEpoch,
            attentionNeeded = false,
            updatedAtMs = nowMs,
        )
        items.add(entry)
        return entry
    }

    /**
     * Pure JVM-testable helper applying per-item `/api/sync` outcomes 1:1 with `OutboxEngine`:
     * - `applied` / `already_applied` -> remove entry & collect resolved row
     * - `race_conflict` -> keep COMPLETELY UNCHANGED (preserving original `baseRowVersion`)
     * - `rejected` -> flag `attentionNeeded = true` (never silently delete)
     */
    internal fun applyOutcomesToList(
        items: MutableList<PendingWidgetMutation>,
        serverOrigin: String,
        userId: String,
        results: List<SyncOutcomeResult>,
    ): OutcomeApplySummary {
        val normOrigin = normalizeOrigin(serverOrigin)
        val cleanUser = userId.trim()
        val byId = results.associateBy { it.mutationId }

        var progressed = 0
        var conflicts = 0
        var rejected = 0
        val resolvedCells = mutableMapOf<String, WidgetCellLogDto>()

        val iterator = items.listIterator()
        while (iterator.hasNext()) {
            val item = iterator.next()
            if (item.serverOrigin != normOrigin || item.userId != cleanUser) continue
            val outcome = byId[item.mutationId] ?: continue

            when (outcome.outcome) {
                "applied", "already_applied" -> {
                    iterator.remove()
                    progressed += 1
                    if (outcome.resolvedCellKey != null && outcome.resolvedRow != null) {
                        resolvedCells[outcome.resolvedCellKey] = outcome.resolvedRow
                    }
                }
                "race_conflict" -> {
                    // Keep entry & baseRowVersion untouched for safe retry/reconciliation
                    conflicts += 1
                }
                "rejected" -> {
                    if (!item.attentionNeeded) {
                        iterator.set(item.copy(attentionNeeded = true))
                    }
                    rejected += 1
                }
            }
        }
        return OutcomeApplySummary(
            progressedCount = progressed,
            conflictCount = conflicts,
            rejectedCount = rejected,
            resolvedCells = resolvedCells,
        )
    }

    suspend fun enqueueDone(
        context: Context,
        serverOrigin: String,
        userId: String,
        workspaceEpoch: Int,
        actionId: String,
        logDate: String,
        existingLog: WidgetCellLogDto?,
        activeTargetVersionId: String?,
        nowMs: Long = System.currentTimeMillis(),
    ): PendingWidgetMutation {
        val deviceId = RuntimeMetaRepository.getOrCreateInstallationDeviceId(context)
        return queueMutex.withLock {
            val file = queueFile(context)
            val items = readQueueFromFile(file)
            val entry = enqueueDoneIntoList(
                items = items,
                deviceId = deviceId,
                serverOrigin = serverOrigin,
                userId = userId,
                workspaceEpoch = workspaceEpoch,
                actionId = actionId,
                logDate = logDate,
                existingLog = existingLog,
                activeTargetVersionId = activeTargetVersionId,
                nowMs = nowMs,
            )
            writeQueueToFile(file, items)
            entry
        }
    }

    suspend fun snapshotAllForScope(
        context: Context,
        serverOrigin: String,
        userId: String,
    ): List<PendingWidgetMutation> = queueMutex.withLock {
        val normOrigin = normalizeOrigin(serverOrigin)
        val cleanUser = userId.trim()
        readQueueFromFile(queueFile(context)).filter {
            it.serverOrigin == normOrigin && it.userId == cleanUser
        }
    }

    suspend fun snapshotSendableForScope(
        context: Context,
        serverOrigin: String,
        userId: String,
    ): List<PendingWidgetMutation> = queueMutex.withLock {
        val normOrigin = normalizeOrigin(serverOrigin)
        val cleanUser = userId.trim()
        readQueueFromFile(queueFile(context)).filter {
            it.serverOrigin == normOrigin && it.userId == cleanUser && !it.attentionNeeded
        }
    }

    suspend fun applySyncOutcomes(
        context: Context,
        serverOrigin: String,
        userId: String,
        results: List<SyncOutcomeResult>,
    ): OutcomeApplySummary = queueMutex.withLock {
        val file = queueFile(context)
        val items = readQueueFromFile(file)
        val summary = applyOutcomesToList(items, serverOrigin, userId, results)
        writeQueueToFile(file, items)
        summary
    }

    suspend fun markAttentionNeeded(
        context: Context,
        serverOrigin: String,
        userId: String,
        mutationIds: Set<String>,
    ) = queueMutex.withLock {
        if (mutationIds.isEmpty()) return@withLock
        val normOrigin = normalizeOrigin(serverOrigin)
        val cleanUser = userId.trim()
        val file = queueFile(context)
        val items = readQueueFromFile(file)
        var changed = false
        val iterator = items.listIterator()
        while (iterator.hasNext()) {
            val item = iterator.next()
            if (item.serverOrigin == normOrigin && item.userId == cleanUser && item.mutationId in mutationIds && !item.attentionNeeded) {
                iterator.set(item.copy(attentionNeeded = true))
                changed = true
            }
        }
        if (changed) {
            writeQueueToFile(file, items)
        }
    }

    suspend fun clearScope(
        context: Context,
        serverOrigin: String,
        userId: String,
    ) = queueMutex.withLock {
        val normOrigin = normalizeOrigin(serverOrigin)
        val cleanUser = userId.trim()
        val file = queueFile(context)
        val remaining = readQueueFromFile(file).filterNot {
            it.serverOrigin == normOrigin && it.userId == cleanUser
        }
        writeQueueToFile(file, remaining)
    }

    suspend fun acquireForHandoff(
        context: Context,
        serverOrigin: String,
        userId: String,
    ): HandoffSnapshot = syncInFlightMutex.withLock {
        val scoped = snapshotAllForScope(context, serverOrigin, userId)
        val meta = SnapshotStore.getMeta(context)
        val normOrigin = normalizeOrigin(serverOrigin)
        val cleanUser = userId.trim()
        val bgSynced =
            meta.serverOrigin == normOrigin &&
                meta.userId == cleanUser &&
                meta.backgroundSyncedSinceLastWebViewOpen
        HandoffSnapshot(
            mutations = scoped,
            backgroundSyncedSinceLastWebViewOpen = bgSynced,
        )
    }

    suspend fun confirmHandoff(
        context: Context,
        serverOrigin: String,
        userId: String,
        confirmedMutationIds: Set<String>,
    ) = syncInFlightMutex.withLock {
        if (confirmedMutationIds.isNotEmpty()) {
            queueMutex.withLock {
                val normOrigin = normalizeOrigin(serverOrigin)
                val cleanUser = userId.trim()
                val file = queueFile(context)
                val remaining = readQueueFromFile(file).filterNot {
                    it.serverOrigin == normOrigin &&
                        it.userId == cleanUser &&
                        it.mutationId in confirmedMutationIds
                }
                writeQueueToFile(file, remaining)
            }
        }
        // Reset background-synced flag strictly inside confirm so crash windows never lose delta refresh
        SnapshotStore.setBackgroundSyncedFlag(context, false)
    }
}
