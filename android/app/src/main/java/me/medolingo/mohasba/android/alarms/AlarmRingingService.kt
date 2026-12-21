package me.medolingo.mohasba.android.alarms

import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.ServiceCompat
import androidx.media.AudioAttributesCompat
import androidx.media.AudioFocusRequestCompat
import androidx.media.AudioManagerCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicLong

/**
 * Direct-Boot-aware Foreground Service (`foregroundServiceType="mediaPlayback"`) executing
 * offline natural-audio alarms (`design.md` §4.2):
 * - Dual notification ID promotion (`GRACE_NOTIF_ID` -> `RINGING_NOTIF_ID`) for BAL-safe FSI.
 * - Cancels any overlapping `ringJob` / `MediaPlayer` cleanly before starting a new alarm.
 * - In-call vibrate-only downgrade + `minSdk 24`-safe `AudioManagerCompat`/`AudioFocusRequestCompat`.
 * - 15s Gentle Volume Ramp + configurable Auto-Silence (default 120s) + 3s `Synced Dismiss` poller.
 */
class AlarmRingingService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val playbackLock = Any()
    private val runIdCounter = AtomicLong(0L)

    @Volatile
    private var activeRunId: Long = 0L
    private var ringJob: Job? = null
    private var mediaPlayer: MediaPlayer? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var audioFocusRequest: AudioFocusRequestCompat? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null || intent.action == ACTION_STOP) {
            synchronized(playbackLock) {
                activeRunId = runIdCounter.incrementAndGet()
            }
            stopEverythingAndFinish(expectedRunId = null, startId = null)
            return START_NOT_STICKY
        }

        val alarmKey = intent.getStringExtra(EXTRA_ALARM_KEY)?.trim().orEmpty()
        val baseAlarmKey = intent.getStringExtra(EXTRA_BASE_ALARM_KEY)?.trim().orEmpty().ifEmpty { alarmKey }
        val snoozeIndex = intent.getIntExtra(EXTRA_SNOOZE_INDEX, 0)
        val snoozeMin = intent.getIntExtra(EXTRA_SNOOZE_MIN, 5).coerceIn(1, 60)
        val rawMaxSnoozes = intent.getIntExtra(EXTRA_MAX_SNOOZES, -1)
        val maxSnoozes: Int? = if (rawMaxSnoozes < 0) null else rawMaxSnoozes
        val soundId = NaturalSoundCatalog.sanitizeSoundId(intent.getStringExtra(EXTRA_SOUND_ID))
        val titleAr = intent.getStringExtra(EXTRA_TITLE_AR)?.trim().orEmpty()
            .ifEmpty { AlarmNotificationHelper.NEUTRAL_PUBLIC_TITLE }
        val bodyAr = intent.getStringExtra(EXTRA_BODY_AR)?.trim().orEmpty()
        val periodKey = intent.getStringExtra(EXTRA_PERIOD_KEY)?.trim()?.ifEmpty { null }
        val targetDevices = intent.getStringExtra(EXTRA_TARGET_DEVICES)?.trim().orEmpty().ifEmpty { "all" }
        val onlyIfUnlogged = intent.getBooleanExtra(EXTRA_ONLY_IF_UNLOGGED, periodKey != null)
        val followUpMin = intent.getIntExtra(EXTRA_FOLLOW_UP_MIN, -1).takeIf { it > 0 }
        val privacyRedacted = intent.getBooleanExtra(EXTRA_PRIVACY_REDACTED, false)
        val desktopDelaySec = intent.getIntExtra(EXTRA_DESKTOP_DELAY_SEC, 15).coerceIn(0, 30)
        val autoSilenceSec = intent.getIntExtra(EXTRA_AUTO_SILENCE_SEC, 120).coerceIn(30, 300)
        val gentleRamp = intent.getBooleanExtra(EXTRA_GENTLE_RAMP, true)
        val alarmVolume = intent.getFloatExtra(EXTRA_ALARM_VOLUME, 0.85f).coerceIn(0.1f, 1.0f)
        val alarmVibrate = intent.getBooleanExtra(EXTRA_ALARM_VIBRATE, true)

        val unlocked = AlarmPrefsRepository.isUserUnlocked(this)
        val shouldRunGrace = unlocked &&
            targetDevices == "all" &&
            desktopDelaySec > 0 &&
            AlarmAckClient.isNetworkConnected(this)

        // Synchronous foreground start required by Android 8–16 within 5s of startForegroundService()
        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        } else {
            0
        }

        val initialNotif = if (shouldRunGrace) {
            AlarmNotificationHelper.buildGraceNotification(this)
        } else {
            AlarmNotificationHelper.buildRingingNotification(
                context = this,
                alarmKey = alarmKey,
                baseAlarmKey = baseAlarmKey,
                snoozeIndex = snoozeIndex,
                snoozeMin = snoozeMin,
                maxSnoozes = maxSnoozes,
                soundId = soundId,
                periodKey = periodKey,
                titleAr = titleAr,
                bodyAr = bodyAr,
                privacyRedacted = privacyRedacted || !unlocked,
                targetDevices = targetDevices,
                onlyIfUnlogged = onlyIfUnlogged,
            )
        }

        val myRunId: Long
        synchronized(playbackLock) {
            myRunId = runIdCounter.incrementAndGet()
            activeRunId = myRunId
            activeAlarmKey = alarmKey.ifEmpty { null }
            activeBaseAlarmKey = baseAlarmKey.ifEmpty { null }
            cancelActivePlaybackOnlyLocked()

            val nmOnStart = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            if (shouldRunGrace) {
                ServiceCompat.startForeground(
                    this,
                    AlarmNotificationHelper.GRACE_NOTIF_ID,
                    initialNotif,
                    fgsType,
                )
                nmOnStart?.cancel(AlarmNotificationHelper.RINGING_NOTIF_ID)
            } else {
                ServiceCompat.startForeground(
                    this,
                    AlarmNotificationHelper.RINGING_NOTIF_ID,
                    initialNotif,
                    fgsType,
                )
                nmOnStart?.cancel(AlarmNotificationHelper.GRACE_NOTIF_ID)
            }

            acquireBoundedWakeLockLocked((desktopDelaySec + autoSilenceSec + 15) * 1_000L)

            ringJob = serviceScope.launch {
            try {
                if (unlocked) {
                    AlarmPrefsRepository.ensureDeReconciled(applicationContext)
                }

                // Phase 1: Desktop-First Grace Delay (monotonic elapsedRealtime, online + unlocked + targetDevices == 'all')
                if (shouldRunGrace) {
                    val graceDeadline = SystemClock.elapsedRealtime() + desktopDelaySec * 1_000L
                    var rateLimited = false
                    while (isActive && activeRunId == myRunId && SystemClock.elapsedRealtime() < graceDeadline) {
                        if (!rateLimited) {
                            val ack = AlarmAckClient.checkAckStatus(applicationContext, alarmKey, periodKey)
                            if (!isActive || activeRunId != myRunId) return@launch
                            if (ack.ackedByOtherDevice || ack.periodCompleted) {
                                if (alarmKey.isNotEmpty()) {
                                    AlarmPrefsRepository.markFiredCe(applicationContext, alarmKey)
                                }
                                stopEverythingAndFinish(expectedRunId = myRunId, startId = startId)
                                return@launch
                            }
                            if (ack.rateLimited429) rateLimited = true
                        }
                        val remain = graceDeadline - SystemClock.elapsedRealtime()
                        if (remain <= 0L) break
                        delay(minOf(3_000L, remain))
                    }

                    // Strict guard against zombie promotion after cancellation or successor alarm replacement
                    if (!isActive || activeRunId != myRunId) return@launch

                    // Promote from GRACE_NOTIF_ID -> RINGING_NOTIF_ID for BAL-safe fullScreenIntent
                    val ringNotif = AlarmNotificationHelper.buildRingingNotification(
                        context = applicationContext,
                        alarmKey = alarmKey,
                        baseAlarmKey = baseAlarmKey,
                        snoozeIndex = snoozeIndex,
                        snoozeMin = snoozeMin,
                        maxSnoozes = maxSnoozes,
                        soundId = soundId,
                        periodKey = periodKey,
                        titleAr = titleAr,
                        bodyAr = bodyAr,
                        privacyRedacted = privacyRedacted || !unlocked,
                        targetDevices = targetDevices,
                        onlyIfUnlogged = onlyIfUnlogged,
                    )
                    synchronized(playbackLock) {
                        if (!isActive || activeRunId != myRunId) return@launch
                        ServiceCompat.startForeground(
                            this@AlarmRingingService,
                            AlarmNotificationHelper.RINGING_NOTIF_ID,
                            ringNotif,
                            fgsType,
                        )
                        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                        nm?.cancel(AlarmNotificationHelper.GRACE_NOTIF_ID)
                    }
                }

                if (!isActive || activeRunId != myRunId) return@launch

                // Schedule follow-up check if configured & unlocked
                if (unlocked && followUpMin != null && alarmKey.isNotEmpty()) {
                    val fuKey = "$baseAlarmKey|followup"
                    val fuAtMs = System.currentTimeMillis() + followUpMin * 60_000L
                    AlarmPrefsRepository.updateCeState(applicationContext) { st ->
                        st.copy(
                            pendingFollowUps = st.pendingFollowUps.filterNot { it.followUpKey == fuKey } +
                                PendingFollowUpEntry(
                                    followUpKey = fuKey,
                                    baseAlarmKey = baseAlarmKey,
                                    fireAtMs = fuAtMs,
                                    periodKey = periodKey,
                                    soundId = soundId,
                                    titleAr = "متابعة: $titleAr",
                                    bodyAr = "هل أتممت العمل المطلوب؟",
                                    deepLinkUrl = "/?view=now",
                                    targetDevices = targetDevices,
                                ),
                        )
                    }
                    AlarmScheduleManager.rescheduleAll(applicationContext)
                }

                // Phase 2: Ringing (In-call safe + Natural Audio + 15s Gentle Volume Ramp)
                val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                val inCall = audioManager?.mode == AudioManager.MODE_IN_CALL ||
                    audioManager?.mode == AudioManager.MODE_IN_COMMUNICATION

                if (!inCall) {
                    startNaturalAlarmAudio(myRunId, soundId, if (gentleRamp) 0.05f else alarmVolume)
                }
                if (alarmVibrate) {
                    synchronized(playbackLock) {
                        if (activeRunId == myRunId) {
                            startAlarmVibration()
                        }
                    }
                }

                val rampJob = if (!inCall && gentleRamp && synchronized(playbackLock) { mediaPlayer != null && activeRunId == myRunId }) {
                    launch {
                        val steps = 15
                        for (step in 1..steps) {
                            if (!isActive || activeRunId != myRunId) break
                            delay(1_000L)
                            val frac = step.toFloat() / steps.toFloat()
                            val vol = (0.05f + (alarmVolume - 0.05f) * frac).coerceIn(0.05f, 1.0f)
                            synchronized(playbackLock) {
                                if (activeRunId == myRunId) {
                                    runCatching { mediaPlayer?.setVolume(vol, vol) }
                                }
                            }
                        }
                    }
                } else {
                    null
                }

                // Ringing-window 3s Synced Dismiss poller + monotonic Auto-Silence deadline
                val ringDeadline = SystemClock.elapsedRealtime() + autoSilenceSec * 1_000L
                var rateLimited = false
                while (isActive && activeRunId == myRunId && SystemClock.elapsedRealtime() < ringDeadline) {
                    if (
                        unlocked &&
                        targetDevices == "all" &&
                        !rateLimited &&
                        AlarmAckClient.isNetworkConnected(applicationContext)
                    ) {
                        val ack = AlarmAckClient.checkAckStatus(applicationContext, alarmKey, periodKey)
                        if (!isActive || activeRunId != myRunId) return@launch
                        if (ack.ackedByOtherDevice || ack.periodCompleted) {
                            if (alarmKey.isNotEmpty()) {
                                AlarmPrefsRepository.markFiredCe(applicationContext, alarmKey)
                            }
                            rampJob?.cancel()
                            stopEverythingAndFinish(expectedRunId = myRunId, startId = startId)
                            return@launch
                        }
                        if (ack.rateLimited429) {
                            // Fail-safe on 429: stop polling this ring instance, keep ringing locally
                            rateLimited = true
                        }
                    }
                    val remain = ringDeadline - SystemClock.elapsedRealtime()
                    if (remain <= 0L) break
                    delay(minOf(3_000L, remain))
                }

                rampJob?.cancel()
                if (activeRunId != myRunId) return@launch

                // Auto-Silence reached: downgrade to calm missed-reminder notification
                if (alarmKey.isNotEmpty()) {
                    if (unlocked) {
                        AlarmPrefsRepository.markFiredCe(applicationContext, alarmKey)
                    } else {
                        AlarmPrefsRepository.markFiredDe(applicationContext, alarmKey)
                    }
                }
                AlarmNotificationHelper.postMissedAlarmNotification(
                    context = applicationContext,
                    alarmKey = alarmKey,
                    titleAr = titleAr,
                    privacyRedacted = privacyRedacted || !unlocked,
                )
                stopEverythingAndFinish(expectedRunId = myRunId, startId = startId)
            } catch (e: CancellationException) {
                // Never kill a successor alarm when an older ringJob is cancelled!
                throw e
            } catch (_: Exception) {
                stopEverythingAndFinish(expectedRunId = myRunId, startId = startId)
            }
            }
        }

        return START_NOT_STICKY
    }

    private fun startNaturalAlarmAudio(myRunId: Long, soundId: String, initialVolume: Float) {
        val uriStr = AlarmNotificationHelper.buildRawSoundUriString(packageName, soundId) ?: return
        val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return

        val focusAttrs = AudioAttributesCompat.Builder()
            .setUsage(AudioAttributesCompat.USAGE_ALARM)
            .setContentType(AudioAttributesCompat.CONTENT_TYPE_SONIFICATION)
            .build()
        val focusReq = AudioFocusRequestCompat.Builder(AudioManagerCompat.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(focusAttrs)
            .setOnAudioFocusChangeListener { /* alarm keeps focus until dismissed or auto-silenced */ }
            .build()

        synchronized(playbackLock) {
            if (activeRunId != myRunId) return
            audioFocusRequest = focusReq
            runCatching { AudioManagerCompat.requestAudioFocus(am, focusReq) }
        }

        val mp = MediaPlayer()
        try {
            mp.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build(),
            )
            mp.setDataSource(applicationContext, Uri.parse(uriStr))
            mp.isLooping = true
            mp.setVolume(initialVolume, initialVolume)
            mp.prepare()

            synchronized(playbackLock) {
                if (activeRunId != myRunId) {
                    runCatching { mp.release() }
                    return
                }
                mp.start()
                mediaPlayer = mp
            }
        } catch (_: Exception) {
            runCatching { mp.release() }
        }
    }

    private fun startAlarmVibration() {
        val pattern = longArrayOf(0L, 450L, 650L)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            val attrs = VibrationAttributes.Builder()
                .setUsage(VibrationAttributes.USAGE_ALARM)
                .build()
            vm?.defaultVibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0), attrs)
        } else {
            val audioAttrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                @Suppress("DEPRECATION")
                vm?.defaultVibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0), audioAttrs)
            } else {
                @Suppress("DEPRECATION")
                val vib = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    @Suppress("DEPRECATION")
                    vib?.vibrate(VibrationEffect.createWaveform(pattern, 0), audioAttrs)
                } else {
                    @Suppress("DEPRECATION")
                    vib?.vibrate(pattern, 0, audioAttrs)
                }
            }
        }
    }

    private fun stopAlarmVibration() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            runCatching { vm?.defaultVibrator?.cancel() }
        } else {
            @Suppress("DEPRECATION")
            val vib = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            runCatching { vib?.cancel() }
        }
    }

    private fun acquireBoundedWakeLockLocked(timeoutMs: Long) {
        releaseWakeLockLocked()
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mohasba:alarm_ringing")
        wl.setReferenceCounted(false)
        runCatching { wl.acquire(timeoutMs) }
        wakeLock = wl
    }

    private fun releaseWakeLockLocked() {
        wakeLock?.let { wl ->
            runCatching { if (wl.isHeld) wl.release() }
        }
        wakeLock = null
    }

    private fun cancelActivePlaybackOnlyLocked() {
        ringJob?.cancel()
        ringJob = null
        mediaPlayer?.let { mp ->
            runCatching { if (mp.isPlaying) mp.stop() }
            runCatching { mp.release() }
        }
        mediaPlayer = null
        stopAlarmVibration()
        audioFocusRequest?.let { req ->
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            if (am != null) runCatching { AudioManagerCompat.abandonAudioFocusRequest(am, req) }
        }
        audioFocusRequest = null
    }

    private fun stopEverythingAndFinish(expectedRunId: Long?, startId: Int?) {
        synchronized(playbackLock) {
            if (expectedRunId != null && activeRunId != expectedRunId) return
            activeAlarmKey = null
            activeBaseAlarmKey = null
            cancelActivePlaybackOnlyLocked()
            releaseWakeLockLocked()
            _dismissEvents.tryEmit(Unit)
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(AlarmNotificationHelper.GRACE_NOTIF_ID)
            nm?.cancel(AlarmNotificationHelper.RINGING_NOTIF_ID)
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            if (startId != null) {
                stopSelfResult(startId)
            } else {
                stopSelf()
            }
        }
    }

    override fun onDestroy() {
        synchronized(playbackLock) {
            activeRunId = runIdCounter.incrementAndGet()
            activeAlarmKey = null
            activeBaseAlarmKey = null
            cancelActivePlaybackOnlyLocked()
            releaseWakeLockLocked()
        }
        serviceScope.cancel()
        super.onDestroy()
    }

    companion object {
        const val ACTION_STOP = "me.medolingo.mohasba.android.action.STOP_RINGING"

        const val EXTRA_ALARM_KEY = "extra_alarm_key"
        const val EXTRA_BASE_ALARM_KEY = "extra_base_alarm_key"
        const val EXTRA_SNOOZE_INDEX = "extra_snooze_index"
        const val EXTRA_SNOOZE_MIN = "extra_snooze_min"
        const val EXTRA_MAX_SNOOZES = "extra_max_snoozes"
        const val EXTRA_SOUND_ID = "extra_sound_id"
        const val EXTRA_TITLE_AR = "extra_title_ar"
        const val EXTRA_BODY_AR = "extra_body_ar"
        const val EXTRA_PERIOD_KEY = "extra_period_key"
        const val EXTRA_TARGET_DEVICES = "extra_target_devices"
        const val EXTRA_ONLY_IF_UNLOGGED = "extra_only_if_unlogged"
        const val EXTRA_FOLLOW_UP_MIN = "extra_follow_up_min"
        const val EXTRA_PRIVACY_REDACTED = "extra_privacy_redacted"
        const val EXTRA_DESKTOP_DELAY_SEC = "extra_desktop_delay_sec"
        const val EXTRA_AUTO_SILENCE_SEC = "extra_auto_silence_sec"
        const val EXTRA_GENTLE_RAMP = "extra_gentle_ramp"
        const val EXTRA_ALARM_VOLUME = "extra_alarm_volume"
        const val EXTRA_ALARM_VIBRATE = "extra_alarm_vibrate"

        @Volatile
        private var activeAlarmKey: String? = null

        @Volatile
        private var activeBaseAlarmKey: String? = null

        private val _dismissEvents = MutableSharedFlow<Unit>(extraBufferCapacity = 4)
        val dismissEvents: SharedFlow<Unit> = _dismissEvents

        fun stopActiveRinging(context: Context) {
            activeAlarmKey = null
            activeBaseAlarmKey = null
            _dismissEvents.tryEmit(Unit)
            runCatching {
                context.applicationContext.stopService(
                    Intent(context.applicationContext, AlarmRingingService::class.java),
                )
            }
        }

        /**
         * Stops ringing only when `targetAlarmKey` is blank OR matches the currently active
         * `alarmKey`/`baseAlarmKey`, preventing a delayed FCM `alarm_ack` from silencing a newer alarm.
         */
        fun stopIfMatchingAlarmKey(context: Context, targetAlarmKey: String?): Boolean {
            val clean = targetAlarmKey?.trim().orEmpty()
            val curKey = activeAlarmKey
            val curBase = activeBaseAlarmKey
            if (clean.isNotEmpty() && curKey != null && curKey != clean && curBase != clean) {
                return false
            }
            if (curKey == null && curBase == null) {
                return false
            }
            stopActiveRinging(context)
            return true
        }
    }
}
