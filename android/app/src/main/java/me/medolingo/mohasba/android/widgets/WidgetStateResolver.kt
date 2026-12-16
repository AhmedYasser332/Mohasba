package me.medolingo.mohasba.android.widgets

import me.medolingo.mohasba.android.bridge.PendingWidgetMutation
import me.medolingo.mohasba.android.bridge.WidgetActionFlag
import me.medolingo.mohasba.android.bridge.WidgetActionMetaDto
import me.medolingo.mohasba.android.bridge.WidgetCellLogDto
import me.medolingo.mohasba.android.bridge.WidgetHorizonSnapshotDto
import me.medolingo.mohasba.android.bridge.WidgetHorizonWindowDto
import me.medolingo.mohasba.android.bridge.makeWidgetCellKey

data class ResolvedWidgetActionItem(
    val action: WidgetActionMetaDto,
    val flags: Int,
    val log: WidgetCellLogDto?,
    val isCompleted: Boolean,
)

data class ResolvedWidgetState(
    val activeWindow: WidgetHorizonWindowDto?,
    val nextWindow: WidgetHorizonWindowDto?,
    val items: List<ResolvedWidgetActionItem>,
    val remainingItems: List<ResolvedWidgetActionItem>,
    val remainingBulkMosqueActionIds: List<String>,
    val remainingBulkPeriodActionIds: List<String>,
    val isActivePeriodCompletedOffline: Boolean,
    val nextTransitionMs: Long,
)

/**
 * 100% pure Kotlin lookup mirror of `src/domain/scheduler/widget-horizon.ts`.
 * Performs ZERO prayer/calendar/lifecycle math — resolves active window, rollover wakeups,
 * remaining subsets, and offline period completion strictly from `WidgetHorizonSnapshotDto`
 * plus the scoped `PendingMutationQueue` overlay.
 */
object WidgetStateResolver {
    private const val MAX_TRANSITION_HORIZON_MS = 6L * 60L * 60_000L

    fun computeNextTransitionMs(
        horizon: WidgetHorizonSnapshotDto,
        nowMs: Long,
        minLeadMs: Long = 0L,
    ): Long {
        var earliest = nowMs + MAX_TRANSITION_HORIZON_MS
        for (rollover in horizon.dayRollovers) {
            if (rollover.startInstantMs > nowMs && rollover.startInstantMs < earliest) {
                earliest = rollover.startInstantMs
            }
        }
        for (win in horizon.windows) {
            if (win.startInstantMs > nowMs && win.startInstantMs < earliest) {
                earliest = win.startInstantMs
            }
            if (win.endInstantMs > nowMs && win.endInstantMs < earliest) {
                earliest = win.endInstantMs
            }
        }
        return if (minLeadMs > 0L) maxOf(nowMs + minLeadMs, earliest) else earliest
    }

    fun resolve(
        horizon: WidgetHorizonSnapshotDto,
        nowMs: Long,
        pendingQueue: List<PendingWidgetMutation> = emptyList(),
    ): ResolvedWidgetState {
        val pendingByCell = HashMap<String, PendingWidgetMutation>()
        for (mut in pendingQueue) {
            if (mut.attentionNeeded) continue
            val key = makeWidgetCellKey(mut.actionId, mut.logDate)
            val prev = pendingByCell[key]
            if (prev == null || mut.updatedAtMs >= prev.updatedAtMs) {
                pendingByCell[key] = mut
            }
        }

        val openWindows = mutableListOf<WidgetHorizonWindowDto>()
        var nextWindow: WidgetHorizonWindowDto? = null

        for (win in horizon.windows) {
            if (win.endInstantMs <= nowMs) continue
            if (win.startInstantMs <= nowMs && nowMs < win.endInstantMs) {
                openWindows.add(win)
            } else if (win.startInstantMs > nowMs && nextWindow == null) {
                nextWindow = win
            }
        }

        // Exact 1:1 parity with TS `resolveActiveWindow()` & `resolveWidgetStateAtInstant()`:
        // 1) resolve `currentIslamicDate` from precomputed `dayRollovers` (latest <= nowMs),
        // 2) prefer open windows matching `currentIslamicDate` (fallback to all open windows),
        // 3) pick earliest `endInstantMs`, tie-break by `sortOrder` then `periodId`.
        val activeWindow: WidgetHorizonWindowDto? = if (openWindows.isEmpty()) {
            null
        } else {
            var currentIslamicDate: String? = null
            for (rollover in horizon.dayRollovers) {
                if (rollover.startInstantMs <= nowMs) {
                    currentIslamicDate = rollover.islamicDate
                } else {
                    break
                }
            }
            val matchingCurrentDay = if (currentIslamicDate != null) {
                openWindows.filter { it.islamicDate == currentIslamicDate }
            } else {
                emptyList()
            }
            val pool = if (matchingCurrentDay.isNotEmpty()) matchingCurrentDay else openWindows
            pool.minWithOrNull(
                compareBy<WidgetHorizonWindowDto>(
                    { it.endInstantMs },
                    { it.sortOrder },
                    { it.periodId },
                ),
            )
        }

        val items = mutableListOf<ResolvedWidgetActionItem>()
        val remainingItems = mutableListOf<ResolvedWidgetActionItem>()
        val remainingBulkMosque = mutableListOf<String>()
        val remainingBulkPeriod = mutableListOf<String>()
        var allRequiredCompleted = activeWindow != null

        if (activeWindow != null) {
            for (tuple in activeWindow.actions) {
                val action = horizon.actionsCatalog.getOrNull(tuple.actionIdx) ?: continue
                val cellKey = makeWidgetCellKey(action.actionId, activeWindow.islamicDate)
                val baseLog = horizon.logsByCell[cellKey]
                val pending = pendingByCell[cellKey]

                val effectiveLog: WidgetCellLogDto? = if (pending != null) {
                    WidgetCellLogDto(
                        status = pending.status,
                        availabilityOverride = baseLog?.availabilityOverride,
                        percentValue = pending.percentValue,
                        rowVersion = baseLog?.rowVersion,
                        note = baseLog?.note,
                        noteUpdatedAt = baseLog?.noteUpdatedAt,
                        updatedAtMs = pending.updatedAtMs,
                    )
                } else {
                    baseLog
                }

                val isCompleted = effectiveLog?.status != null
                val item = ResolvedWidgetActionItem(
                    action = action,
                    flags = tuple.flags,
                    log = effectiveLog,
                    isCompleted = isCompleted,
                )
                items.add(item)

                if (!isCompleted) {
                    remainingItems.add(item)
                    if ((tuple.flags and WidgetActionFlag.COMPLETION_REQUIRED) != 0) {
                        allRequiredCompleted = false
                    }
                    if ((tuple.flags and WidgetActionFlag.BULK_MOSQUE) != 0) {
                        remainingBulkMosque.add(action.actionId)
                    }
                    if ((tuple.flags and WidgetActionFlag.BULK_PERIOD) != 0) {
                        remainingBulkPeriod.add(action.actionId)
                    }
                }
            }
        }

        return ResolvedWidgetState(
            activeWindow = activeWindow,
            nextWindow = nextWindow,
            items = items,
            remainingItems = remainingItems,
            remainingBulkMosqueActionIds = remainingBulkMosque,
            remainingBulkPeriodActionIds = remainingBulkPeriod,
            isActivePeriodCompletedOffline = activeWindow != null && allRequiredCompleted,
            nextTransitionMs = computeNextTransitionMs(horizon, nowMs),
        )
    }

    /**
     * Offline period completion lookup matching TS `isPeriodCompletedOfflineInHorizon()` 1:1.
     * Used by `AlarmTriggerReceiver` & follow-ups to suppress alarms for already-completed periods.
     */
    fun isPeriodCompletedOffline(
        horizon: WidgetHorizonSnapshotDto,
        periodKey: String,
        pendingQueue: List<PendingWidgetMutation> = emptyList(),
    ): Boolean {
        if (periodKey in horizon.completedPeriodKeys) return true
        val targetWindow = horizon.windows.firstOrNull { it.periodKey == periodKey } ?: return false

        val pendingByCell = HashMap<String, PendingWidgetMutation>()
        for (mut in pendingQueue) {
            if (mut.attentionNeeded) continue
            val key = makeWidgetCellKey(mut.actionId, mut.logDate)
            val prev = pendingByCell[key]
            if (prev == null || mut.updatedAtMs >= prev.updatedAtMs) {
                pendingByCell[key] = mut
            }
        }

        for (tuple in targetWindow.actions) {
            if ((tuple.flags and WidgetActionFlag.COMPLETION_REQUIRED) == 0) continue
            val action = horizon.actionsCatalog.getOrNull(tuple.actionIdx) ?: continue
            val cellKey = makeWidgetCellKey(action.actionId, targetWindow.islamicDate)
            val effectiveStatus = pendingByCell[cellKey]?.status ?: horizon.logsByCell[cellKey]?.status
            if (effectiveStatus == null) {
                return false
            }
        }
        return true
    }
}
