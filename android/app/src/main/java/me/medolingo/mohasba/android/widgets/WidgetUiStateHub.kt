package me.medolingo.mohasba.android.widgets

import android.content.Context
import android.os.SystemClock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import me.medolingo.mohasba.android.bridge.PendingMutationQueue
import me.medolingo.mohasba.android.bridge.PendingWidgetMutation
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.bridge.SnapshotStoreMeta
import me.medolingo.mohasba.android.bridge.WidgetHorizonSnapshotDto
import java.util.concurrent.atomic.AtomicLong

/**
 * Immutable reactive snapshot emitted to active Jetpack Glance `AppWidgetSession` compositions.
 * Uses monotonic [renderGen] and [isRefreshing] computed against `SystemClock.elapsedRealtime()`
 * so NTP/wall-clock backward jumps can never brick the manual refresh button.
 */
data class WidgetRenderSnapshot(
    val renderGen: Long,
    val evaluatedAtMs: Long,
    val meta: SnapshotStoreMeta,
    val horizon: WidgetHorizonSnapshotDto?,
    val pending: List<PendingWidgetMutation>,
    val resolved: ResolvedWidgetState?,
    val attentionCount: Int,
    val isRefreshing: Boolean,
    val lastError: String?,
)

/**
 * Reactive in-process state hub for Glance 1.1.1 widgets.
 *
 * CRITICAL CONCURRENCY INVARIANT:
 * - `refreshMutex` serializes ONLY disk hydration + `StateFlow` emission inside
 *   [hydrateFromDiskAndPublish] and is ALWAYS released BEFORE `GlanceAppWidget.updateAll()`.
 * - Watchdog uses monotonic `SystemClock.elapsedRealtime()` + atomic CAS [tryStartRefresh]
 *   returning a unique claim token so concurrent taps never double-run or stomp each other's `finally`.
 */
object WidgetUiStateHub {
    const val REFRESHING_WATCHDOG_MS: Long = 15_000L

    private val refreshMutex = Mutex()
    private val renderGenCounter = AtomicLong(0L)
    private val refreshingStartedElapsedMs = AtomicLong(0L)
    private val lastSuccessfulCommitElapsedMs = AtomicLong(0L)
    private val mutableState = MutableStateFlow<WidgetRenderSnapshot?>(null)

    val stateFlow: StateFlow<WidgetRenderSnapshot?> = mutableState.asStateFlow()

    @Volatile
    var lastError: String? = null
        private set

    fun isRefreshing(nowElapsedMs: Long = SystemClock.elapsedRealtime()): Boolean {
        val started = refreshingStartedElapsedMs.get()
        if (started <= 0L) return false
        val delta = nowElapsedMs - started
        return delta in 0L until REFRESHING_WATCHDOG_MS
    }

    /**
     * Atomically claims the refresh slot using CAS on monotonic elapsed time.
     * Returns the claimed elapsed timestamp (> 0) on success, or `0L` if another refresh is active.
     */
    fun tryStartRefresh(nowElapsedMs: Long = SystemClock.elapsedRealtime()): Long {
        val claim = nowElapsedMs.coerceAtLeast(1L)
        while (true) {
            val current = refreshingStartedElapsedMs.get()
            val expired = current <= 0L || claim < current || (claim - current) >= REFRESHING_WATCHDOG_MS
            if (!expired) return 0L
            if (refreshingStartedElapsedMs.compareAndSet(current, claim)) {
                lastError = null
                return claim
            }
        }
    }

    /** Force-marks refreshing (e.g. from foreground bridge) and returns the claim token. */
    fun forceStartRefresh(nowElapsedMs: Long = SystemClock.elapsedRealtime()): Long {
        val claim = nowElapsedMs.coerceAtLeast(1L)
        lastError = null
        refreshingStartedElapsedMs.set(claim)
        return claim
    }

    /**
     * Clears refreshing ONLY if the provided [claimToken] still owns the slot (or if 0L).
     * Returns `true` iff this caller owned the slot and cleared it, and ignores stale non-null
     * errors when a fresh snapshot already committed at or after [claimToken].
     */
    fun clearRefreshing(claimToken: Long, error: String? = null): Boolean {
        val cleared = claimToken == 0L || refreshingStartedElapsedMs.compareAndSet(claimToken, 0L)
        if (cleared) {
            val freshCommitWon = error != null && claimToken > 0L && lastSuccessfulCommitElapsedMs.get() >= claimToken
            lastError = if (freshCommitWon) null else error
        }
        return cleared
    }

    fun clearError(nowElapsedMs: Long = SystemClock.elapsedRealtime()) {
        lastSuccessfulCommitElapsedMs.set(nowElapsedMs)
        lastError = null
    }

    suspend fun hydrateFromDiskAndPublish(context: Context): WidgetRenderSnapshot {
        val appCtx = context.applicationContext
        return withContext(Dispatchers.IO) {
            refreshMutex.withLock {
                val meta = SnapshotStore.getMeta(appCtx)
                val horizon = if (meta.serverOrigin.isNotEmpty() && meta.userId.isNotEmpty()) {
                    SnapshotStore.getHorizonForScope(appCtx, meta.serverOrigin, meta.userId)
                } else {
                    null
                }
                val pending = if (meta.serverOrigin.isNotEmpty() && meta.userId.isNotEmpty()) {
                    PendingMutationQueue.snapshotAllForScope(appCtx, meta.serverOrigin, meta.userId)
                } else {
                    emptyList()
                }
                val nowMs = System.currentTimeMillis()
                val nowElapsed = SystemClock.elapsedRealtime()
                val resolved = horizon?.let { WidgetStateResolver.resolve(it, nowMs, pending) }
                val attentionCount = pending.count { it.attentionNeeded }
                val startedElapsed = refreshingStartedElapsedMs.get()
                val refreshingNow = if (startedElapsed > 0L) {
                    val delta = nowElapsed - startedElapsed
                    if (delta < 0L || delta >= REFRESHING_WATCHDOG_MS) {
                        refreshingStartedElapsedMs.compareAndSet(startedElapsed, 0L)
                        false
                    } else {
                        true
                    }
                } else {
                    false
                }
                val snapshot = WidgetRenderSnapshot(
                    renderGen = renderGenCounter.incrementAndGet(),
                    evaluatedAtMs = nowMs,
                    meta = meta,
                    horizon = horizon,
                    pending = pending,
                    resolved = resolved,
                    attentionCount = attentionCount,
                    isRefreshing = refreshingNow,
                    lastError = lastError,
                )
                mutableState.value = snapshot
                snapshot
            }
        }
    }
}
