package me.medolingo.mohasba.android.alarms

import android.content.Context
import android.os.Build
import androidx.core.os.UserManagerCompat
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import me.medolingo.mohasba.android.bridge.WidgetJson
import java.io.File

/**
 * Manages Credential-Encrypted (CE) alarm preferences/runtime state AND the zero-PII
 * Device-Encrypted (DE) Direct Boot mirror (`createDeviceProtectedStorageContext()`).
 * Enforces strict `UserManagerCompat.isUserUnlocked()` boundaries and idempotent
 * mutex-guarded `ensureDeReconciled()` across all CE-path entry points.
 */
object AlarmPrefsRepository {
    private const val CE_PREFS_FILE = "mohasba_alarm_prefs.json"
    private const val CE_STATE_FILE = "mohasba_alarm_state.json"
    private const val DE_MIRROR_FILE = "mohasba_direct_boot_mirror.json"
    private const val FIRED_RETENTION_MS = 48L * 60L * 60_000L

    private val ceMutex = Mutex()
    private val deMutex = Mutex()

    private val VALID_AUTO_SILENCE = setOf(30, 60, 120, 180, 300)
    private val VALID_PRIORITY_DELAY = setOf(0, 10, 15, 30)

    private fun atomicWrite(file: File, content: String) {
        file.parentFile?.let { if (!it.exists()) it.mkdirs() }
        val tmp = File(file.parentFile, "${file.name}.tmp")
        tmp.writeText(content, Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            file.writeText(content, Charsets.UTF_8)
            tmp.delete()
        }
    }

    private fun deFilesDir(context: Context): File {
        val appCtx = context.applicationContext
        val deCtx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            appCtx.createDeviceProtectedStorageContext()
        } else {
            appCtx
        }
        return deCtx.filesDir
    }

    fun isUserUnlocked(context: Context): Boolean =
        UserManagerCompat.isUserUnlocked(context.applicationContext)

    fun normalizePrefs(input: AndroidAlarmPrefsDto): AndroidAlarmPrefsDto {
        return input.copy(
            autoSilenceSec = if (input.autoSilenceSec in VALID_AUTO_SILENCE) input.autoSilenceSec else 120,
            desktopPriorityDelaySec = if (input.desktopPriorityDelaySec in VALID_PRIORITY_DELAY) input.desktopPriorityDelaySec else 15,
            alarmVolume = input.alarmVolume.coerceIn(0.1f, 1.0f),
        )
    }

    // ── Credential-Encrypted (CE) Storage (strictly unlocked-only) ────────────────────

    private fun readCePrefsUnlocked(context: Context): AndroidAlarmPrefsDto {
        val file = File(context.applicationContext.filesDir, CE_PREFS_FILE)
        if (!file.exists()) return AndroidAlarmPrefsDto()
        return runCatching {
            normalizePrefs(
                WidgetJson.codec.decodeFromString(
                    AndroidAlarmPrefsDto.serializer(),
                    file.readText(Charsets.UTF_8),
                ),
            )
        }.getOrDefault(AndroidAlarmPrefsDto())
    }

    private fun readCeStateUnlocked(context: Context): CeAlarmRuntimeState {
        val file = File(context.applicationContext.filesDir, CE_STATE_FILE)
        if (!file.exists()) return CeAlarmRuntimeState()
        return runCatching {
            WidgetJson.codec.decodeFromString(
                CeAlarmRuntimeState.serializer(),
                file.readText(Charsets.UTF_8),
            )
        }.getOrDefault(CeAlarmRuntimeState())
    }

    private fun writeCeStateUnlocked(context: Context, state: CeAlarmRuntimeState) {
        val nowMs = System.currentTimeMillis()
        val prunedFired = state.firedLedger.filterValues { nowMs - it <= FIRED_RETENTION_MS }
        val clean = state.copy(firedLedger = prunedFired)
        atomicWrite(
            File(context.applicationContext.filesDir, CE_STATE_FILE),
            WidgetJson.codec.encodeToString(CeAlarmRuntimeState.serializer(), clean),
        )
    }

    suspend fun getCePrefs(context: Context): AndroidAlarmPrefsDto = ceMutex.withLock {
        readCePrefsUnlocked(context)
    }

    suspend fun updateCePrefs(
        context: Context,
        transform: (AndroidAlarmPrefsDto) -> AndroidAlarmPrefsDto,
    ): AndroidAlarmPrefsDto {
        val updated = ceMutex.withLock {
            val next = normalizePrefs(transform(readCePrefsUnlocked(context)))
            atomicWrite(
                File(context.applicationContext.filesDir, CE_PREFS_FILE),
                WidgetJson.codec.encodeToString(AndroidAlarmPrefsDto.serializer(), next),
            )
            next
        }
        // Mirror non-PII audio/mute prefs into DE storage immediately
        deMutex.withLock {
            val mirror = readDeMirrorUnlocked(context)
            writeDeMirrorUnlocked(
                context,
                mirror.copy(
                    mutedUntilMs = updated.mutedUntilMs,
                    autoSilenceSec = updated.autoSilenceSec,
                    gentleVolumeRampEnabled = updated.gentleVolumeRampEnabled,
                    alarmVolume = updated.alarmVolume,
                    alarmVibrate = updated.alarmVibrate,
                ),
            )
        }
        return updated
    }

    suspend fun getCeState(context: Context): CeAlarmRuntimeState = ceMutex.withLock {
        readCeStateUnlocked(context)
    }

    suspend fun updateCeState(
        context: Context,
        transform: (CeAlarmRuntimeState) -> CeAlarmRuntimeState,
    ): CeAlarmRuntimeState = ceMutex.withLock {
        val next = transform(readCeStateUnlocked(context))
        writeCeStateUnlocked(context, next)
        next
    }

    suspend fun markFiredCe(context: Context, alarmKey: String, nowMs: Long = System.currentTimeMillis()) {
        updateCeState(context) { st ->
            st.copy(
                firedLedger = st.firedLedger + (alarmKey to nowMs),
                pendingSnoozes = st.pendingSnoozes.filterNot {
                    formatAlarmAckKey(it.baseAlarmKey, it.snoozeIndex) == alarmKey
                },
                pendingFollowUps = st.pendingFollowUps.filterNot { it.followUpKey == alarmKey },
            )
        }
    }

    suspend fun clearAllCeRuntimeState(context: Context) {
        ceMutex.withLock {
            writeCeStateUnlocked(context, CeAlarmRuntimeState())
        }
        deMutex.withLock {
            writeDeMirrorUnlocked(context, DirectBootMirrorDto())
        }
    }

    // ── Device-Encrypted (DE) Direct Boot Mirror (safe pre-unlock & post-unlock) ─────

    private fun readDeMirrorUnlocked(context: Context): DirectBootMirrorDto {
        val file = File(deFilesDir(context), DE_MIRROR_FILE)
        if (!file.exists()) return DirectBootMirrorDto()
        return runCatching {
            WidgetJson.codec.decodeFromString(
                DirectBootMirrorDto.serializer(),
                file.readText(Charsets.UTF_8),
            )
        }.getOrDefault(DirectBootMirrorDto())
    }

    private fun writeDeMirrorUnlocked(context: Context, mirror: DirectBootMirrorDto) {
        atomicWrite(
            File(deFilesDir(context), DE_MIRROR_FILE),
            WidgetJson.codec.encodeToString(DirectBootMirrorDto.serializer(), mirror),
        )
    }

    suspend fun getDeMirror(context: Context): DirectBootMirrorDto = deMutex.withLock {
        readDeMirrorUnlocked(context)
    }

    suspend fun updateDeMirror(
        context: Context,
        transform: (DirectBootMirrorDto) -> DirectBootMirrorDto,
    ): DirectBootMirrorDto = deMutex.withLock {
        val next = transform(readDeMirrorUnlocked(context))
        writeDeMirrorUnlocked(context, next)
        next
    }

    suspend fun markFiredDe(context: Context, alarmKey: String, nowMs: Long = System.currentTimeMillis()) {
        updateDeMirror(context) { m ->
            m.copy(
                deFiredLedger = m.deFiredLedger + (alarmKey to nowMs),
                dePendingSnoozes = m.dePendingSnoozes.filterNot { it.alarmKey == alarmKey },
            )
        }
    }

    /**
     * Idempotent, mutex-guarded Direct Boot reconciliation called at the top of EVERY CE-path
     * entry point (eliminating reliance on non-deliverable manifest ACTION_USER_UNLOCKED).
     */
    suspend fun ensureDeReconciled(context: Context) {
        if (!isUserUnlocked(context)) return

        // Acquire ceMutex then deMutex (strict consistent lock order everywhere to prevent deadlocks)
        ceMutex.withLock {
            deMutex.withLock {
                val mirror = readDeMirrorUnlocked(context)
                if (mirror.deFiredLedger.isEmpty() && mirror.dePendingSnoozes.isEmpty()) {
                    return@withLock
                }
                val ceState = readCeStateUnlocked(context)
                val mergedFired = ceState.firedLedger + mirror.deFiredLedger
                val existingSnoozeKeys = ceState.pendingSnoozes
                    .map { formatAlarmAckKey(it.baseAlarmKey, it.snoozeIndex) }
                    .toSet()

                val promotedSnoozes = mirror.dePendingSnoozes
                    .filter { it.alarmKey !in existingSnoozeKeys && it.alarmKey !in mergedFired }
                    .map { deSnooze ->
                        PendingSnoozeEntry(
                            baseAlarmKey = deSnooze.baseAlarmKey,
                            snoozeIndex = deSnooze.snoozeIndex,
                            fireAtMs = deSnooze.fireAtMs,
                            maxSnoozes = deSnooze.maxSnoozes,
                            snoozeMin = deSnooze.snoozeMin,
                            alertStyle = deSnooze.alertStyle,
                            soundId = deSnooze.soundId,
                            titleAr = "تنبيه جدول المحاسبة",
                            bodyAr = "",
                            periodKey = null,
                            deepLinkUrl = "/?view=now",
                            targetDevices = "all",
                            onlyIfUnlogged = false,
                            followUpCheckMin = null,
                        )
                    }

                writeCeStateUnlocked(
                    context,
                    ceState.copy(
                        firedLedger = mergedFired,
                        pendingSnoozes = ceState.pendingSnoozes + promotedSnoozes,
                    ),
                )
                writeDeMirrorUnlocked(
                    context,
                    mirror.copy(
                        deFiredLedger = emptyMap(),
                        dePendingSnoozes = emptyList(),
                    ),
                )
            }
        }
    }
}
