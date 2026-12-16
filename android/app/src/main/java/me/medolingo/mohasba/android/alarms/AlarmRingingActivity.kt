package me.medolingo.mohasba.android.alarms

import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import me.medolingo.mohasba.android.MainActivity
import me.medolingo.mohasba.android.bridge.DeepLinkSanitizer

/**
 * Native RTL Lock-Screen Alarm Activity (`exported="false"`, `directBootAware="true"`).
 * Uses API 27+ `setShowWhenLocked`/`setTurnScreenOn` with API 24–26 fallback flags,
 * `enableEdgeToEdge()`, Anti-Riyaa redaction when privacy mode active or pre-unlock,
 * and large 52dp+ accessible Arabic action buttons (`إيقاف`, `غفوة`, `فتح الآن`).
 */
class AlarmRingingActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON,
            )
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        super.onCreate(savedInstanceState)

        val unlocked = AlarmPrefsRepository.isUserUnlocked(this)
        val privacyRedacted = intent.getBooleanExtra(AlarmRingingService.EXTRA_PRIVACY_REDACTED, false) || !unlocked
        val alarmKey = intent.getStringExtra(AlarmRingingService.EXTRA_ALARM_KEY).orEmpty()
        val baseAlarmKey = intent.getStringExtra(AlarmRingingService.EXTRA_BASE_ALARM_KEY).orEmpty().ifEmpty { alarmKey }
        val snoozeIndex = intent.getIntExtra(AlarmRingingService.EXTRA_SNOOZE_INDEX, 0)
        val snoozeMin = intent.getIntExtra(AlarmRingingService.EXTRA_SNOOZE_MIN, 5).coerceIn(1, 60)
        val rawMaxSnoozes = intent.getIntExtra(AlarmRingingService.EXTRA_MAX_SNOOZES, -1)
        val maxSnoozes: Int? = if (rawMaxSnoozes < 0) null else rawMaxSnoozes
        val soundId = NaturalSoundCatalog.sanitizeSoundId(intent.getStringExtra(AlarmRingingService.EXTRA_SOUND_ID))
        val periodKey = intent.getStringExtra(AlarmRingingService.EXTRA_PERIOD_KEY)
        val targetDevices = intent.getStringExtra(AlarmRingingService.EXTRA_TARGET_DEVICES)?.trim().orEmpty().ifEmpty { "all" }
        val onlyIfUnlogged = intent.getBooleanExtra(AlarmRingingService.EXTRA_ONLY_IF_UNLOGGED, periodKey != null)
        val rawTitleAr = intent.getStringExtra(AlarmRingingService.EXTRA_TITLE_AR)?.trim().orEmpty()

        val displayTitle = if (privacyRedacted) {
            AlarmNotificationHelper.NEUTRAL_PUBLIC_TITLE
        } else {
            intent.getStringExtra(AlarmRingingService.EXTRA_TITLE_AR)?.ifBlank {
                AlarmNotificationHelper.NEUTRAL_PUBLIC_TITLE
            } ?: AlarmNotificationHelper.NEUTRAL_PUBLIC_TITLE
        }
        val displayBody = if (privacyRedacted) {
            "افتح التطبيق لمتابعة أعمالك"
        } else {
            intent.getStringExtra(AlarmRingingService.EXTRA_BODY_AR)?.ifBlank {
                "تذكير هادئ لتسجيل أعمال الفترة الحالية"
            } ?: "تذكير هادئ لتسجيل أعمال الفترة الحالية"
        }

        val density = resources.displayMetrics.density
        fun dp(v: Int): Int = (v * density).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setBackgroundColor(Color.parseColor("#191919"))
            setPadding(dp(24), dp(32), dp(24), dp(32))
        }

        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(dp(24) + bars.left, dp(32) + bars.top, dp(24) + bars.right, dp(32) + bars.bottom)
            insets
        }

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(24), dp(28), dp(24), dp(28))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#202020"))
                cornerRadius = dp(16).toFloat()
                setStroke(dp(1), Color.parseColor("#2E2E2E"))
            }
        }

        val badgeView = TextView(this).apply {
            text = "جدول المحاسبة"
            textSize = 13f
            setTextColor(Color.parseColor("#5BB5AB"))
            gravity = Gravity.CENTER
        }
        val titleView = TextView(this).apply {
            text = displayTitle
            textSize = 22f
            setTextColor(Color.parseColor("#E3E3E3"))
            gravity = Gravity.CENTER
            setPadding(0, dp(12), 0, dp(8))
        }
        val bodyView = TextView(this).apply {
            text = displayBody
            textSize = 15f
            setTextColor(Color.parseColor("#9E9E9E"))
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(24))
        }

        fun makeActionButton(label: String, bgHex: String, fgHex: String, onClick: () -> Unit): Button {
            return Button(this).apply {
                text = label
                textSize = 16f
                isAllCaps = false
                setTextColor(Color.parseColor(fgHex))
                minHeight = dp(52)
                background = GradientDrawable().apply {
                    setColor(Color.parseColor(bgHex))
                    cornerRadius = dp(10).toFloat()
                }
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply { topMargin = dp(10) }
                setOnClickListener { onClick() }
            }
        }

        fun sendBroadcastAction(action: String) {
            val br = Intent(this, AlarmActionReceiver::class.java).apply {
                this.action = action
                putExtra(AlarmActionReceiver.EXTRA_ALARM_KEY, alarmKey)
                putExtra(AlarmActionReceiver.EXTRA_BASE_ALARM_KEY, baseAlarmKey)
                putExtra(AlarmActionReceiver.EXTRA_SNOOZE_INDEX, snoozeIndex)
                putExtra(AlarmActionReceiver.EXTRA_SNOOZE_MIN, snoozeMin)
                putExtra(AlarmActionReceiver.EXTRA_MAX_SNOOZES, maxSnoozes ?: -1)
                putExtra(AlarmActionReceiver.EXTRA_SOUND_ID, soundId)
                if (periodKey != null) putExtra(AlarmActionReceiver.EXTRA_PERIOD_KEY, periodKey)
                putExtra(AlarmActionReceiver.EXTRA_TARGET_DEVICES, targetDevices)
                putExtra(AlarmActionReceiver.EXTRA_ONLY_IF_UNLOGGED, onlyIfUnlogged)
                if (rawTitleAr.isNotEmpty() && !privacyRedacted) {
                    putExtra(AlarmActionReceiver.EXTRA_TITLE_AR, rawTitleAr)
                }
            }
            sendBroadcast(br)
            finish()
        }

        val dismissBtn = makeActionButton("إيقاف المنبه", "#0F5257", "#FFFFFF") {
            sendBroadcastAction(AlarmActionReceiver.ACTION_DISMISS)
        }

        card.addView(badgeView)
        card.addView(titleView)
        card.addView(bodyView)
        card.addView(dismissBtn)

        val canSnooze = maxSnoozes == null || snoozeIndex < maxSnoozes
        if (canSnooze && snoozeMin > 0) {
            val snoozeBtn = makeActionButton("غفوة ($snoozeMin دقائق)", "#2F2F2F", "#E3E3E3") {
                sendBroadcastAction(AlarmActionReceiver.ACTION_SNOOZE)
            }
            card.addView(snoozeBtn)
        }

        if (unlocked) {
            val openBtn = makeActionButton("فتح فترة الآن", "#262626", "#5BB5AB") {
                sendBroadcastAction(AlarmActionReceiver.ACTION_DISMISS)
                val openIntent = Intent(this, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                    putExtra(DeepLinkSanitizer.EXTRA_DEEP_LINK_VIEW, "now")
                }
                startActivity(openIntent)
            }
            card.addView(openBtn)
        }

        root.addView(
            card,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ),
        )
        setContentView(root)

        // Auto-close lock-screen UI cleanly when dismissed remotely (Synced Dismiss) or auto-silenced
        lifecycleScope.launch {
            AlarmRingingService.dismissEvents.collect {
                if (!isFinishing) finish()
            }
        }
    }
}
