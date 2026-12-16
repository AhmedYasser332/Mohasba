package me.medolingo.mohasba.android.widgets

import android.content.Context
import android.os.SystemClock
import android.widget.RemoteViews
import me.medolingo.mohasba.android.R

/**
 * Builds an Android native `<Chronometer>` RemoteViews countdown clamped >= 0 so
 * Glance widgets render a live second-by-second countdown with zero CPU/battery wakeups.
 */
object ChronometerHelper {
    fun buildCountdownRemoteViews(
        context: Context,
        targetInstantMs: Long,
        nowMs: Long = System.currentTimeMillis(),
        prefixText: String = "",
    ): RemoteViews {
        val remainingMs = maxOf(0L, targetInstantMs - nowMs)
        val baseElapsed = SystemClock.elapsedRealtime() + remainingMs
        val format = if (prefixText.isNotEmpty()) "$prefixText %s" else "%s"
        return RemoteViews(context.packageName, R.layout.widget_chronometer).apply {
            setChronometerCountDown(R.id.widget_chronometer, true)
            setChronometer(R.id.widget_chronometer, baseElapsed, format, true)
        }
    }
}
