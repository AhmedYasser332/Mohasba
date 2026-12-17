package me.medolingo.mohasba.android.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.clickable
import androidx.glance.appwidget.AndroidRemoteViews
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import me.medolingo.mohasba.android.bridge.PendingMutationQueue
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.bridge.SnapshotStoreMeta
import me.medolingo.mohasba.android.bridge.WidgetHorizonSnapshotDto
import me.medolingo.mohasba.android.sync.WidgetSyncWorker

/**
 * 2x2 / 4x1 Compact Privacy-First Status Widget (Anti-Riyaa default ON).
 * Shows Hijri date, neutral/period status, remaining badge, native `<Chronometer>` countdown,
 * and 1-tap open into `الآن`.
 */
class CompactStatusGlanceWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val meta = SnapshotStore.getMeta(context)
        val horizon = if (meta.serverOrigin.isNotEmpty() && meta.userId.isNotEmpty()) {
            SnapshotStore.getHorizonForScope(context, meta.serverOrigin, meta.userId)
        } else {
            null
        }
        val pending = if (meta.serverOrigin.isNotEmpty() && meta.userId.isNotEmpty()) {
            PendingMutationQueue.snapshotAllForScope(context, meta.serverOrigin, meta.userId)
        } else {
            emptyList()
        }
        val nowMs = System.currentTimeMillis()
        val resolved = horizon?.let { WidgetStateResolver.resolve(it, nowMs, pending) }
        if (horizon != null) {
            runCatching { WidgetSyncWorker.scheduleNextBoundaryRedraw(context) }
        }

        provideContent {
            CompactStatusContent(
                context = context,
                meta = meta,
                horizon = horizon,
                resolved = resolved,
                nowMs = nowMs,
            )
        }
    }
}

private val CompactBg = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFF202020))
private val CompactPillBg = ColorProvider(day = Color(0xFFE3F0F1), night = Color(0xFF1B3437))
private val CompactInkPrimary = ColorProvider(day = Color(0xFF11161A), night = Color(0xFFE3E3E3))
private val CompactInkSecondary = ColorProvider(day = Color(0xFF526068), night = Color(0xFF9E9E9E))
private val CompactAccentInk = ColorProvider(day = Color(0xFF0F5257), night = Color(0xFF5BB5AB))

private fun rtlCompact(text: String): String = "\u2067$text\u2069"

@Composable
private fun CompactStatusContent(
    context: Context,
    meta: SnapshotStoreMeta,
    horizon: WidgetHorizonSnapshotDto?,
    resolved: ResolvedWidgetState?,
    nowMs: Long,
) {
    val openNowAction = actionStartActivity(
        WidgetDeepLinkIntents.buildOpenAppIntent(context, view = "now"),
    )

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(CompactBg)
            .cornerRadius(14.dp)
            .padding(10.dp)
            .clickable(openNowAction),
        verticalAlignment = Alignment.CenterVertically,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (meta.authRequired || horizon == null || resolved == null) {
            Text(
                text = "جدول المحاسبة",
                style = TextStyle(color = CompactInkPrimary, fontSize = 13.sp, fontWeight = FontWeight.Bold),
            )
            Spacer(modifier = GlanceModifier.height(4.dp))
            Text(
                text = if (meta.authRequired) "أعد الدخول" else "افتح للمزامنة",
                style = TextStyle(color = CompactInkSecondary, fontSize = 11.sp),
            )
            return@Column
        }

        val active = resolved.activeWindow
        val next = resolved.nextWindow
        val privacy = meta.compactWidgetPrivacyDefault
        val hijri = active?.hijriLabel ?: next?.hijriLabel

        if (horizon.showHijriDate && !hijri.isNullOrBlank()) {
            Text(
                text = rtlCompact(hijri),
                style = TextStyle(color = CompactInkSecondary, fontSize = 10.sp),
                maxLines = 1,
            )
            Spacer(modifier = GlanceModifier.height(2.dp))
        }

        Text(
            text = rtlCompact(
                if (privacy) {
                    if (active != null) "الحالة الحالية" else "القادم"
                } else {
                    active?.title ?: next?.title ?: "المحاسبة"
                },
            ),
            style = TextStyle(
                color = CompactInkPrimary,
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
            ),
            maxLines = 1,
        )

        Spacer(modifier = GlanceModifier.height(6.dp))

        Box(
            modifier = GlanceModifier
                .fillMaxWidth()
                .background(CompactPillBg)
                .cornerRadius(8.dp)
                .padding(vertical = 4.dp, horizontal = 8.dp),
            contentAlignment = Alignment.Center,
        ) {
            val remCount = resolved.remainingItems.size
            Text(
                text = rtlCompact(
                    when {
                        active == null -> "افتح الآن"
                        remCount == 0 -> "✓ مكتمل"
                        else -> "متبقي $remCount"
                    },
                ),
                style = TextStyle(
                    color = CompactAccentInk,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                ),
                maxLines = 1,
            )
        }

        val countdownTarget = active?.endInstantMs ?: next?.startInstantMs
        if (countdownTarget != null && countdownTarget > nowMs) {
            Spacer(modifier = GlanceModifier.height(4.dp))
            AndroidRemoteViews(
                remoteViews = ChronometerHelper.buildCountdownRemoteViews(
                    context = context,
                    targetInstantMs = countdownTarget,
                    nowMs = nowMs,
                ),
            )
        }
    }
}
