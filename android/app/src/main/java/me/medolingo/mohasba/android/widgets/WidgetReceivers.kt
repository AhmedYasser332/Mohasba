package me.medolingo.mohasba.android.widgets

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import me.medolingo.mohasba.android.sync.WidgetSyncWorker

class QuickLogWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = QuickLogGlanceWidget()
}

class CompactStatusWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = CompactStatusGlanceWidget()
}

/**
 * Triggered by `AlarmManager.setAndAllowWhileIdle()` on the exact next period boundary or
 * Islamic day rollover so Glance widgets advance cleanly under Doze without ticking negative.
 */
class WidgetBoundaryReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pendingResult = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                WidgetRefreshCoordinator.refreshAllWidgets(context)
                WidgetSyncWorker.scheduleNextBoundaryRedraw(context)
            } finally {
                pendingResult.finish()
            }
        }
    }
}
