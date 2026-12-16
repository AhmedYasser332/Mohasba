package me.medolingo.mohasba.android.alarms

import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import me.medolingo.mohasba.android.sync.WidgetSyncWorker
import me.medolingo.mohasba.android.widgets.WidgetRefreshCoordinator

/**
 * Direct-Boot-aware system broadcast receiver (`design.md` §2.2 & §4.1).
 * Handles strictly OS Protected Broadcasts (omitting non-deliverable manifest USER_UNLOCKED).
 * Never launches a Foreground Service or Activity on boot (Android 14–16 compliant).
 */
class BootRescheduleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action !in ALLOWED_ACTIONS) return

        val pendingResult = goAsync()
        val appCtx = context.applicationContext
        CoroutineScope(Dispatchers.IO).launch {
            try {
                // `rescheduleAll` respects isUserUnlocked(): DE mirror if locked, ensureDeReconciled() + CE if unlocked
                AlarmScheduleManager.rescheduleAll(appCtx)
                if (AlarmPrefsRepository.isUserUnlocked(appCtx)) {
                    WidgetSyncWorker.scheduleNextBoundaryRedraw(appCtx)
                    WidgetRefreshCoordinator.refreshAllWidgets(appCtx)
                }
            } finally {
                pendingResult.finish()
            }
        }
    }

    companion object {
        private val ALLOWED_ACTIONS = setOf(
            Intent.ACTION_LOCKED_BOOT_COMPLETED,
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED,
        )
    }
}
