package me.medolingo.mohasba.android.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.clickable
import androidx.glance.appwidget.AndroidRemoteViews
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import me.medolingo.mohasba.android.bridge.SnapshotStoreMeta
import me.medolingo.mohasba.android.bridge.WidgetHorizonSnapshotDto
import me.medolingo.mohasba.android.sync.WidgetSyncWorker

/**
 * 2x2 / 4x1 Compact Privacy-First Status Widget (Anti-Riyaa default ON).
 * Shows Hijri date, neutral/period status, remaining badge, native `<Chronometer>` countdown,
 * reactive `StateFlow` composition, and 1-tap open into `الآن`.
 */
class CompactStatusGlanceWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val appCtx = context.applicationContext
        val initialSnapshot = WidgetUiStateHub.hydrateFromDiskAndPublish(appCtx)
        if (initialSnapshot.horizon != null) {
            runCatching { WidgetSyncWorker.scheduleNextBoundaryRedraw(appCtx) }
        }

        provideContent {
            val liveSnapshot by WidgetUiStateHub.stateFlow.collectAsState()
            val snapshot = liveSnapshot ?: initialSnapshot
            CompactStatusContent(
                context = appCtx,
                meta = snapshot.meta,
                horizon = snapshot.horizon,
                resolved = snapshot.resolved,
                nowMs = snapshot.evaluatedAtMs,
                isRefreshing = snapshot.isRefreshing,
                lastError = snapshot.lastError,
            )
        }
    }
}

private val CompactBg = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFF202020))
private val CompactSubtleBg = ColorProvider(day = Color(0xFFE9EDF0), night = Color(0xFF2A2D2E))
private val CompactPillBg = ColorProvider(day = Color(0xFFE3F0F1), night = Color(0xFF1B3437))
private val CompactInkPrimary = ColorProvider(day = Color(0xFF11161A), night = Color(0xFFE8ECEC))
private val CompactInkSecondary = ColorProvider(day = Color(0xFF526068), night = Color(0xFF9EA6AA))
private val CompactAccentInk = ColorProvider(day = Color(0xFF0F5257), night = Color(0xFF5BB5AB))
private val CompactWarnInk = ColorProvider(day = Color(0xFF9A5B13), night = Color(0xFFE5B567))

private fun rtlCompact(text: String): String = "\u2067$text\u2069"

@Composable
private fun CompactStatusContent(
    context: Context,
    meta: SnapshotStoreMeta,
    horizon: WidgetHorizonSnapshotDto?,
    resolved: ResolvedWidgetState?,
    nowMs: Long,
    isRefreshing: Boolean,
    lastError: String?,
) {
    val openNowAction = actionStartActivity(
        WidgetDeepLinkIntents.buildOpenAppIntent(context, view = "now"),
    )

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(CompactBg)
            .cornerRadius(14.dp)
            .padding(10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (meta.authRequired || horizon == null || resolved == null) {
            Column(
                modifier = GlanceModifier.fillMaxSize().clickable(openNowAction),
                verticalAlignment = Alignment.CenterVertically,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = "جدول المحاسبة",
                    style = TextStyle(color = CompactInkPrimary, fontSize = 13.sp, fontWeight = FontWeight.Bold),
                )
                Spacer(modifier = GlanceModifier.height(4.dp))
                Text(
                    text = if (meta.authRequired) "أعد الدخول" else "افتح للمزامنة",
                    style = TextStyle(color = CompactInkSecondary, fontSize = 11.sp),
                )
            }
            return@Column
        }

        val active = resolved.activeWindow
        val next = resolved.nextWindow
        val privacy = meta.compactWidgetPrivacyDefault
        val hijri = active?.hijriLabel ?: next?.hijriLabel
        val totalCount = resolved.items.size
        val doneCount = (totalCount - resolved.remainingItems.size).coerceAtLeast(0)

        // Top Bar: Hijri date (start) + discrete 36x36dp manual refresh button (top-end)
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = GlanceModifier.defaultWeight().clickable(openNowAction),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (horizon.showHijriDate && !hijri.isNullOrBlank()) {
                    Text(
                        text = rtlCompact(hijri),
                        style = TextStyle(color = CompactInkSecondary, fontSize = 10.sp),
                        maxLines = 1,
                    )
                }
            }
            Box(
                modifier = GlanceModifier
                    .size(44.dp)
                    .background(CompactSubtleBg)
                    .cornerRadius(10.dp)
                    .clickable(actionRunCallback<ForceWidgetSyncAction>()),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = if (isRefreshing) "…" else "↻",
                    style = TextStyle(
                        color = CompactAccentInk,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                )
            }
        }

        Column(
            modifier = GlanceModifier
                .fillMaxWidth()
                .defaultWeight()
                .clickable(openNowAction),
            verticalAlignment = Alignment.CenterVertically,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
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
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                ),
                maxLines = 1,
            )

            Spacer(modifier = GlanceModifier.height(6.dp))

            Box(
                modifier = GlanceModifier
                    .fillMaxWidth()
                    .background(CompactPillBg)
                    .cornerRadius(9.dp)
                    .padding(vertical = 5.dp, horizontal = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                val remCount = resolved.remainingItems.size
                val pillText = when {
                    active == null -> "افتح الآن"
                    remCount == 0 -> "✓ مكتمل"
                    totalCount > 0 -> "متبقي $remCount · $doneCount/$totalCount"
                    else -> "متبقي $remCount"
                }
                Text(
                    text = rtlCompact(pillText),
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
                Spacer(modifier = GlanceModifier.height(5.dp))
                AndroidRemoteViews(
                    remoteViews = ChronometerHelper.buildCountdownRemoteViews(
                        context = context,
                        targetInstantMs = countdownTarget,
                        nowMs = nowMs,
                    ),
                )
            }
            if (!lastError.isNullOrBlank()) {
                Spacer(modifier = GlanceModifier.height(3.dp))
                Text(
                    text = rtlCompact("تعذر التحديث — اضغط ↻"),
                    style = TextStyle(color = CompactWarnInk, fontSize = 9.sp),
                    maxLines = 1,
                )
            }
        }
    }
}
