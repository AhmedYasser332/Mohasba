package me.medolingo.mohasba.android.widgets

import android.content.Context
import android.widget.RemoteViews
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.AndroidRemoteViews
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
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
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import me.medolingo.mohasba.android.R
import me.medolingo.mohasba.android.bridge.PendingMutationQueue
import me.medolingo.mohasba.android.bridge.RuntimeMetaRepository
import me.medolingo.mohasba.android.bridge.SnapshotStore
import me.medolingo.mohasba.android.bridge.SnapshotStoreMeta
import me.medolingo.mohasba.android.bridge.WidgetHorizonSnapshotDto
import me.medolingo.mohasba.android.sync.WidgetSyncWorker

/**
 * 4x2 Resizable Interactive Quick-Log Home Screen Widget (Al-Mizan Al-Ma'dani theme).
 * Supports 1-tap deed completion, Mosque/Period bulk-done, Percentage deep-link to NowView,
 * native zero-battery `<Chronometer>` countdown, and Anti-Riyaa privacy mode.
 */
class QuickLogGlanceWidget : GlanceAppWidget() {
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
        val attentionCount = pending.count { it.attentionNeeded }
        val isRefreshing = RuntimeMetaRepository.isWidgetRefreshing(nowMs)
        if (horizon != null) {
            runCatching { WidgetSyncWorker.scheduleNextBoundaryRedraw(context) }
        }

        provideContent {
            QuickLogContent(
                context = context,
                meta = meta,
                horizon = horizon,
                resolved = resolved,
                nowMs = nowMs,
                attentionCount = attentionCount,
                isRefreshing = isRefreshing,
            )
        }
    }
}

private val WidgetBg = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFF202020))
private val WidgetSubtleBg = ColorProvider(day = Color(0xFFE9EDF0), night = Color(0xFF2A2D2E))
private val WidgetRowBg = ColorProvider(day = Color(0xFFF5F7F8), night = Color(0xFF272A2B))
private val WidgetAccentBg = ColorProvider(day = Color(0xFF0F5257), night = Color(0xFF155E63))
private val WidgetAccentSoftBg = ColorProvider(day = Color(0xFFE3F0F1), night = Color(0xFF1B3437))
private val WidgetWarnSoftBg = ColorProvider(day = Color(0xFFF7EFE2), night = Color(0xFF2D2820))
private val WidgetInkPrimary = ColorProvider(day = Color(0xFF11161A), night = Color(0xFFE8ECEC))
private val WidgetInkSecondary = ColorProvider(day = Color(0xFF526068), night = Color(0xFF9EA6AA))
private val WidgetInkInverse = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFFFFFFFF))
private val WidgetAccentInk = ColorProvider(day = Color(0xFF0F5257), night = Color(0xFF5BB5AB))
private val WidgetWarnInk = ColorProvider(day = Color(0xFF9A5B13), night = Color(0xFFE5B567))

private fun rtl(text: String): String = "\u2067$text\u2069"

@Composable
private fun QuickLogContent(
    context: Context,
    meta: SnapshotStoreMeta,
    horizon: WidgetHorizonSnapshotDto?,
    resolved: ResolvedWidgetState?,
    nowMs: Long,
    attentionCount: Int,
    isRefreshing: Boolean,
) {
    val openNowAction = actionStartActivity(
        WidgetDeepLinkIntents.buildOpenAppIntent(context, view = "now"),
    )

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(WidgetBg)
            .cornerRadius(14.dp)
            .padding(10.dp),
    ) {
        if (meta.authRequired || horizon == null || resolved == null) {
            Column(
                modifier = GlanceModifier.fillMaxSize().clickable(openNowAction),
                verticalAlignment = Alignment.CenterVertically,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = if (meta.authRequired) "انتهت الجلسة — اضغط لتسجيل الدخول" else "افتح جدول المحاسبة لمزامنة أعمالك",
                    style = TextStyle(
                        color = WidgetInkPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                    ),
                )
            }
            return@Column
        }

        val active = resolved.activeWindow
        val next = resolved.nextWindow
        val privacyMode = meta.widgetPrivacyDefault
        val totalCount = resolved.items.size
        val doneCount = (totalCount - resolved.remainingItems.size).coerceAtLeast(0)

        // Header Row: Period Title + Progress + Countdown + 48dp Refresh
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = GlanceModifier.defaultWeight().clickable(openNowAction)) {
                Text(
                    text = rtl(
                        if (privacyMode) {
                            if (active != null) "فترة حالية" else "خارج وقت الفترة"
                        } else {
                            active?.title ?: (next?.let { "القادم: ${it.title}" } ?: "لا توجد فترة حالية")
                        },
                    ),
                    style = TextStyle(
                        color = WidgetInkPrimary,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                    maxLines = 1,
                )
                val hijri = active?.hijriLabel ?: next?.hijriLabel
                val metaSubtitle = buildString {
                    if (horizon.showHijriDate && !hijri.isNullOrBlank()) {
                        append(hijri)
                    }
                    if (!privacyMode && active != null && totalCount > 0) {
                        if (isNotEmpty()) append(" · ")
                        append("$doneCount / $totalCount")
                    }
                }
                if (metaSubtitle.isNotEmpty()) {
                    Text(
                        text = rtl(metaSubtitle),
                        style = TextStyle(color = WidgetInkSecondary, fontSize = 11.sp),
                        maxLines = 1,
                    )
                }
            }

            val countdownTarget = active?.endInstantMs ?: next?.startInstantMs
            if (countdownTarget != null && countdownTarget > nowMs) {
                AndroidRemoteViews(
                    remoteViews = ChronometerHelper.buildCountdownRemoteViews(
                        context = context,
                        targetInstantMs = countdownTarget,
                        nowMs = nowMs,
                    ),
                    modifier = GlanceModifier.padding(horizontal = 6.dp),
                )
            }

            Box(
                modifier = GlanceModifier
                    .size(48.dp)
                    .background(WidgetSubtleBg)
                    .cornerRadius(10.dp)
                    .clickable(actionRunCallback<ForceWidgetSyncAction>()),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = if (isRefreshing) "…" else "↻",
                    style = TextStyle(
                        color = WidgetAccentInk,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                )
            }
        }

        // Thin 3dp Al-Mizan progress bar below header (hidden in Anti-Riyaa privacy mode)
        if (!privacyMode && active != null && totalCount > 0) {
            Spacer(modifier = GlanceModifier.height(6.dp))
            val progressViews = RemoteViews(context.packageName, R.layout.widget_progress_bar).apply {
                setProgressBar(R.id.widget_progress_bar, totalCount, doneCount, false)
            }
            AndroidRemoteViews(
                remoteViews = progressViews,
                modifier = GlanceModifier.fillMaxWidth().height(3.dp),
            )
        }

        Spacer(modifier = GlanceModifier.height(8.dp))

        // Bulk Quick Action Strip (Mosque + Full Period)
        if (!privacyMode && active != null && resolved.remainingItems.isNotEmpty()) {
            val hasMosque = resolved.remainingBulkMosqueActionIds.isNotEmpty()
            val hasPeriod = resolved.remainingBulkPeriodActionIds.isNotEmpty()
            if (hasMosque || hasPeriod) {
                Row(modifier = GlanceModifier.fillMaxWidth()) {
                    if (hasMosque) {
                        Box(
                            modifier = GlanceModifier
                                .defaultWeight()
                                .height(44.dp)
                                .background(WidgetAccentSoftBg)
                                .cornerRadius(10.dp)
                                .clickable(actionRunCallback<BulkMosqueDoneAction>()),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = rtl("تم المسجد (${resolved.remainingBulkMosqueActionIds.size})"),
                                style = TextStyle(
                                    color = WidgetAccentInk,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                                maxLines = 1,
                            )
                        }
                        if (hasPeriod) Spacer(modifier = GlanceModifier.width(6.dp))
                    }
                    if (hasPeriod) {
                        Box(
                            modifier = GlanceModifier
                                .defaultWeight()
                                .height(44.dp)
                                .background(WidgetAccentBg)
                                .cornerRadius(10.dp)
                                .clickable(actionRunCallback<BulkPeriodDoneAction>()),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = rtl("✓ تم الكل (${resolved.remainingBulkPeriodActionIds.size})"),
                                style = TextStyle(
                                    color = WidgetInkInverse,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                ),
                                maxLines = 1,
                            )
                        }
                    }
                }
                Spacer(modifier = GlanceModifier.height(8.dp))
            }
        }

        // Body: Privacy Mode OR Interactive Remaining Deeds List
        if (privacyMode) {
            Box(
                modifier = GlanceModifier
                    .fillMaxWidth()
                    .defaultWeight()
                    .background(WidgetSubtleBg)
                    .cornerRadius(10.dp)
                    .padding(10.dp)
                    .clickable(openNowAction),
                contentAlignment = Alignment.Center,
            ) {
                val remCount = resolved.remainingItems.size
                Text(
                    text = if (active == null) {
                        "افتح جدول المحاسبة"
                    } else if (remCount == 0) {
                        "✓ اكتملت الفترة الحالية"
                    } else {
                        "المتبقي في الفترة: $remCount"
                    },
                    style = TextStyle(
                        color = WidgetInkPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                    ),
                )
            }
        } else if (active == null) {
            Box(
                modifier = GlanceModifier.fillMaxWidth().defaultWeight().clickable(openNowAction),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = next?.let { "الفترة القادمة: ${it.title}" } ?: "لا توجد فترة مفتوحة حالياً",
                    style = TextStyle(color = WidgetInkSecondary, fontSize = 12.sp),
                )
            }
        } else if (resolved.remainingItems.isEmpty()) {
            Box(
                modifier = GlanceModifier
                    .fillMaxWidth()
                    .defaultWeight()
                    .background(WidgetAccentSoftBg)
                    .cornerRadius(10.dp)
                    .clickable(openNowAction),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "✓ أتممت أعمال ${active.title} بحمد الله",
                    style = TextStyle(
                        color = WidgetAccentInk,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                )
            }
        } else {
            LazyColumn(modifier = GlanceModifier.fillMaxWidth().defaultWeight()) {
                items(
                    resolved.remainingItems,
                    itemId = { (it.action.actionId.hashCode().toLong() and 0x7FFF_FFFFL) + 1L },
                ) { item ->
                    val tapDone = actionRunCallback<LogSingleDoneAction>(
                        actionParametersOf(
                            WidgetActionParams.ACTION_ID to item.action.actionId,
                            WidgetActionParams.LOG_DATE to active.islamicDate,
                        ),
                    )
                    val tapRow = if (item.action.supportsPercentage) {
                        actionStartActivity(
                            WidgetDeepLinkIntents.buildOpenAppIntent(
                                context = context,
                                view = "now",
                                actionId = item.action.actionId,
                                openPercent = true,
                            ),
                        )
                    } else {
                        openNowAction
                    }

                    Column(modifier = GlanceModifier.fillMaxWidth()) {
                        Row(
                            modifier = GlanceModifier
                                .fillMaxWidth()
                                .background(WidgetRowBg)
                                .cornerRadius(10.dp)
                                .padding(horizontal = 8.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(
                                modifier = GlanceModifier
                                    .defaultWeight()
                                    .clickable(tapRow)
                                    .padding(horizontal = 4.dp),
                            ) {
                                Text(
                                    text = rtl(item.action.title),
                                    style = TextStyle(
                                        color = WidgetInkPrimary,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Medium,
                                    ),
                                    maxLines = 1,
                                )
                                val sub = buildString {
                                    if (!item.action.targetLabel.isNullOrBlank()) append(item.action.targetLabel)
                                    if (item.action.isMosqueAction) {
                                        if (isNotEmpty()) append(" · ")
                                        append("مسجد")
                                    }
                                }
                                if (sub.isNotEmpty()) {
                                    Text(
                                        text = rtl(sub),
                                        style = TextStyle(color = WidgetInkSecondary, fontSize = 10.sp),
                                        maxLines = 1,
                                    )
                                }
                            }

                            if (item.action.supportsPercentage) {
                                Box(
                                    modifier = GlanceModifier
                                        .size(width = 44.dp, height = 44.dp)
                                        .background(WidgetWarnSoftBg)
                                        .cornerRadius(9.dp)
                                        .clickable(tapRow),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = "%",
                                        style = TextStyle(
                                            color = WidgetWarnInk,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.Bold,
                                        ),
                                    )
                                }
                                Spacer(modifier = GlanceModifier.width(6.dp))
                            }

                            // 48x44dp accessible tap target for 1-tap Done
                            Box(
                                modifier = GlanceModifier
                                    .size(width = 48.dp, height = 44.dp)
                                    .background(WidgetAccentSoftBg)
                                    .cornerRadius(9.dp)
                                    .clickable(tapDone),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = "✓",
                                    style = TextStyle(
                                        color = WidgetAccentInk,
                                        fontSize = 17.sp,
                                        fontWeight = FontWeight.Bold,
                                    ),
                                )
                            }
                        }
                        Spacer(modifier = GlanceModifier.height(5.dp))
                    }
                }
            }
        }

        // Calm status footer for 426 update required or rejected mutations
        if (meta.clientUpdateRequired || attentionCount > 0) {
            Spacer(modifier = GlanceModifier.height(4.dp))
            Text(
                text = when {
                    meta.clientUpdateRequired -> "يتوفر تحديث مطلوب للتطبيق — افتح الإعدادات"
                    else -> "توجد $attentionCount تعديلات تحتاج مراجعة داخل التطبيق"
                },
                style = TextStyle(color = WidgetWarnInk, fontSize = 10.sp),
                maxLines = 1,
            )
        }
    }
}
