package me.medolingo.mohasba.android.bridge

import android.content.Context
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File

/**
 * Atomic file-backed persistence for `WidgetHorizonSnapshot`, `NativeSchedulerSnapshot`,
 * and scoped `SnapshotStoreMeta`. Never compares `serverRevision` numerically or cross-clock
 * `generatedAtMs`; guards background commits strictly by `sessionEpoch == startEpoch && !webViewActive`.
 */
object SnapshotStore {
    private const val META_FILE = "mohasba_widget_meta.json"
    private const val HORIZON_FILE = "mohasba_widget_horizon.json"
    private const val SCHEDULER_FILE = "mohasba_scheduler_snapshot.json"

    private val storeMutex = Mutex()

    private fun atomicWriteText(dir: File, name: String, content: String) {
        if (!dir.exists()) dir.mkdirs()
        val tmp = File(dir, "$name.tmp")
        val target = File(dir, name)
        tmp.writeText(content, Charsets.UTF_8)
        if (!tmp.renameTo(target)) {
            target.writeText(content, Charsets.UTF_8)
            tmp.delete()
        }
    }

    private fun readMetaUnlocked(context: Context): SnapshotStoreMeta {
        val file = File(context.applicationContext.filesDir, META_FILE)
        if (!file.exists()) return SnapshotStoreMeta()
        return runCatching {
            WidgetJson.codec.decodeFromString(SnapshotStoreMeta.serializer(), file.readText(Charsets.UTF_8))
        }.getOrDefault(SnapshotStoreMeta())
    }

    private fun writeMetaUnlocked(context: Context, meta: SnapshotStoreMeta) {
        atomicWriteText(
            context.applicationContext.filesDir,
            META_FILE,
            WidgetJson.codec.encodeToString(SnapshotStoreMeta.serializer(), meta),
        )
    }

    private fun readHorizonUnlocked(context: Context): WidgetHorizonSnapshotDto? {
        val file = File(context.applicationContext.filesDir, HORIZON_FILE)
        if (!file.exists()) return null
        return runCatching {
            WidgetJson.codec.decodeFromString(
                WidgetHorizonSnapshotDto.serializer(),
                file.readText(Charsets.UTF_8),
            )
        }.getOrNull()
    }

    private fun normalizeOrigin(raw: String): String = raw.trim().lowercase().trimEnd('/')

    suspend fun getMeta(context: Context): SnapshotStoreMeta = storeMutex.withLock {
        readMetaUnlocked(context)
    }

    suspend fun getHorizon(context: Context): WidgetHorizonSnapshotDto? = storeMutex.withLock {
        readHorizonUnlocked(context)
    }

    suspend fun getHorizonForScope(
        context: Context,
        serverOrigin: String,
        userId: String,
    ): WidgetHorizonSnapshotDto? = storeMutex.withLock {
        val meta = readMetaUnlocked(context)
        if (meta.serverOrigin != normalizeOrigin(serverOrigin) || meta.userId != userId.trim()) {
            return@withLock null
        }
        readHorizonUnlocked(context)
    }

    suspend fun getRawSchedulerSnapshotJson(context: Context): String? = storeMutex.withLock {
        val file = File(context.applicationContext.filesDir, SCHEDULER_FILE)
        if (!file.exists()) null else runCatching { file.readText(Charsets.UTF_8) }.getOrNull()
    }

    suspend fun commitFromWebView(
        context: Context,
        serverOrigin: String,
        userId: String,
        widgetHorizonJson: String,
        schedulerSnapshotJson: String?,
    ): SnapshotStoreMeta = storeMutex.withLock {
        val normOrigin = normalizeOrigin(serverOrigin)
        val cleanUser = userId.trim()
        val prev = readMetaUnlocked(context)
        // Validate JSON parses cleanly before persisting
        val parsed = WidgetJson.codec.decodeFromString(
            WidgetHorizonSnapshotDto.serializer(),
            widgetHorizonJson,
        )
        val scopeChanged = prev.serverOrigin != normOrigin || prev.userId != cleanUser
        val nextMeta = prev.copy(
            sessionEpoch = prev.sessionEpoch + 1L,
            serverOrigin = normOrigin,
            userId = cleanUser,
            lastEtag = if (scopeChanged) null else prev.lastEtag,
            authRequired = false,
            clientUpdateRequired = false,
            backgroundSyncedSinceLastWebViewOpen = if (scopeChanged) false else prev.backgroundSyncedSinceLastWebViewOpen,
        )
        val dir = context.applicationContext.filesDir
        atomicWriteText(
            dir,
            HORIZON_FILE,
            WidgetJson.codec.encodeToString(WidgetHorizonSnapshotDto.serializer(), parsed),
        )
        if (!schedulerSnapshotJson.isNullOrBlank()) {
            atomicWriteText(dir, SCHEDULER_FILE, schedulerSnapshotJson)
        }
        writeMetaUnlocked(context, nextMeta)
        RuntimeMetaRepository.setActiveScope(context, normOrigin, cleanUser)
        nextMeta
    }

    suspend fun commitFromBackgroundWorker(
        context: Context,
        startEpoch: Long,
        serverOrigin: String,
        userId: String,
        widgetHorizonJson: String,
        schedulerSnapshotJson: String?,
        etag: String?,
        nextTransitionMs: Long,
        allowWhenWebViewActive: Boolean = false,
    ): Boolean = storeMutex.withLock {
        if (!allowWhenWebViewActive && RuntimeMetaRepository.isWebViewActive()) return@withLock false
        val prev = readMetaUnlocked(context)
        val normOrigin = normalizeOrigin(serverOrigin)
        val cleanUser = userId.trim()
        if (prev.sessionEpoch != startEpoch) return@withLock false
        if (prev.serverOrigin != normOrigin || prev.userId != cleanUser) return@withLock false

        val parsed = runCatching {
            WidgetJson.codec.decodeFromString(
                WidgetHorizonSnapshotDto.serializer(),
                widgetHorizonJson,
            )
        }.getOrNull() ?: return@withLock false

        val dir = context.applicationContext.filesDir
        atomicWriteText(
            dir,
            HORIZON_FILE,
            WidgetJson.codec.encodeToString(WidgetHorizonSnapshotDto.serializer(), parsed),
        )
        if (!schedulerSnapshotJson.isNullOrBlank()) {
            atomicWriteText(dir, SCHEDULER_FILE, schedulerSnapshotJson)
        }
        writeMetaUnlocked(
            context,
            prev.copy(
                lastEtag = etag ?: prev.lastEtag,
                nextTransitionMs = nextTransitionMs,
                authRequired = false,
                clientUpdateRequired = false,
            ),
        )
        true
    }

    suspend fun applyConfirmedServerRows(
        context: Context,
        startEpoch: Long,
        serverOrigin: String,
        userId: String,
        updatedCells: Map<String, WidgetCellLogDto>,
    ) = storeMutex.withLock {
        val meta = readMetaUnlocked(context)
        if (meta.serverOrigin != normalizeOrigin(serverOrigin) || meta.userId != userId.trim()) {
            return@withLock
        }
        // Always mark backgroundSyncedSinceLastWebViewOpen so WebView runs delta refresh on next open
        val canMergeHorizon = meta.sessionEpoch == startEpoch && !RuntimeMetaRepository.isWebViewActive()
        if (canMergeHorizon && updatedCells.isNotEmpty()) {
            val horizon = readHorizonUnlocked(context)
            if (horizon != null) {
                val merged = horizon.logsByCell.toMutableMap()
                merged.putAll(updatedCells)
                val updated = horizon.copy(logsByCell = merged)
                atomicWriteText(
                    context.applicationContext.filesDir,
                    HORIZON_FILE,
                    WidgetJson.codec.encodeToString(WidgetHorizonSnapshotDto.serializer(), updated),
                )
            }
        }
        writeMetaUnlocked(
            context,
            meta.copy(backgroundSyncedSinceLastWebViewOpen = true),
        )
    }

    suspend fun setBackgroundSyncedFlag(context: Context, value: Boolean) = storeMutex.withLock {
        val meta = readMetaUnlocked(context)
        if (meta.backgroundSyncedSinceLastWebViewOpen != value) {
            writeMetaUnlocked(context, meta.copy(backgroundSyncedSinceLastWebViewOpen = value))
        }
    }

    suspend fun setAuthRequired(context: Context, value: Boolean) = storeMutex.withLock {
        val meta = readMetaUnlocked(context)
        if (meta.authRequired != value) {
            writeMetaUnlocked(context, meta.copy(authRequired = value))
        }
    }

    suspend fun setClientUpdateRequired(context: Context, value: Boolean) = storeMutex.withLock {
        val meta = readMetaUnlocked(context)
        if (meta.clientUpdateRequired != value) {
            writeMetaUnlocked(context, meta.copy(clientUpdateRequired = value))
        }
    }

    suspend fun clearEtagForEpochRefresh(context: Context) = storeMutex.withLock {
        val meta = readMetaUnlocked(context)
        writeMetaUnlocked(context, meta.copy(lastEtag = null, nextTransitionMs = 0L))
    }

    suspend fun setPrivacyDefaults(
        context: Context,
        widgetPrivacy: Boolean?,
        compactWidgetPrivacy: Boolean?,
    ): SnapshotStoreMeta = storeMutex.withLock {
        val prev = readMetaUnlocked(context)
        val next = prev.copy(
            widgetPrivacyDefault = widgetPrivacy ?: prev.widgetPrivacyDefault,
            compactWidgetPrivacyDefault = compactWidgetPrivacy ?: prev.compactWidgetPrivacyDefault,
        )
        writeMetaUnlocked(context, next)
        next
    }

    suspend fun clearForLogoutOrOriginSwitch(context: Context): SnapshotStoreMeta = storeMutex.withLock {
        val prev = readMetaUnlocked(context)
        val dir = context.applicationContext.filesDir
        runCatching { File(dir, HORIZON_FILE).delete() }
        runCatching { File(dir, SCHEDULER_FILE).delete() }
        val cleared = prev.copy(
            sessionEpoch = prev.sessionEpoch + 1L,
            serverOrigin = "",
            userId = "",
            lastEtag = null,
            nextTransitionMs = 0L,
            authRequired = false,
            clientUpdateRequired = false,
            backgroundSyncedSinceLastWebViewOpen = false,
        )
        writeMetaUnlocked(context, cleared)
        RuntimeMetaRepository.clearActiveScope(context)
        cleared
    }
}
