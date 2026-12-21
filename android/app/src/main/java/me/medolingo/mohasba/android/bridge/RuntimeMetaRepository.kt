package me.medolingo.mohasba.android.bridge

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.first
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

private val Context.runtimeMetaDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "mohasba_runtime_meta",
    corruptionHandler = ReplaceFileCorruptionHandler { emptyPreferences() },
)

/**
 * Shared in-process + DataStore runtime state for Capacitor Android.
 * Tracks MainActivity-only `webViewActive` lifecycle, installation UUIDv4 `device_id`,
 * active `(serverOrigin, userId)`, widget refresh indicator TTL, mirrored `pendingLogout`,
 * persisted FCM token/opt-in preference, and Activity-recreation-safe Google OAuth PKCE state.
 */
object RuntimeMetaRepository {
    private val KEY_INSTALL_DEVICE_ID = stringPreferencesKey("installation_device_id")
    private val KEY_ACTIVE_ORIGIN = stringPreferencesKey("active_server_origin")
    private val KEY_ACTIVE_USER_ID = stringPreferencesKey("active_user_id")
    private val KEY_PENDING_LOGOUT = booleanPreferencesKey("pending_logout")
    private val KEY_FCM_TOKEN = stringPreferencesKey("fcm_registration_token")
    private val KEY_FCM_ANNOUNCEMENTS_ENABLED = booleanPreferencesKey("fcm_announcements_enabled")
    private val KEY_OAUTH_PKCE_JSON = stringPreferencesKey("pending_oauth_pkce_json")

    private const val WIDGET_REFRESH_TTL_MS = 12_000L

    private val webViewActive = AtomicBoolean(false)
    private val refreshingStartedAtMs = AtomicLong(0L)
    private val pendingDeepLink = AtomicReference<SanitizedDeepLink?>(null)
    private val pendingOAuthCallbackUrl = AtomicReference<String?>(null)
    private val deepLinkListeners = CopyOnWriteArraySet<(SanitizedDeepLink) -> Unit>()
    private val webViewStartCallbacks = CopyOnWriteArraySet<() -> Unit>()
    private val webViewStopCallbacks = CopyOnWriteArraySet<(Context) -> Unit>()

    fun isWebViewActive(): Boolean = webViewActive.get()

    fun markWidgetRefreshing(nowMs: Long = System.currentTimeMillis()) {
        refreshingStartedAtMs.set(nowMs)
    }

    fun clearWidgetRefreshing() {
        refreshingStartedAtMs.set(0L)
    }

    fun isWidgetRefreshing(nowMs: Long = System.currentTimeMillis()): Boolean {
        val started = refreshingStartedAtMs.get()
        if (started <= 0L) return false
        return (nowMs - started) in 0L until WIDGET_REFRESH_TTL_MS
    }

    fun onMainActivityStarted() {
        webViewActive.set(true)
        for (cb in webViewStartCallbacks) {
            runCatching { cb() }
        }
    }

    fun onMainActivityStopped(context: Context) {
        webViewActive.set(false)
        val appCtx = context.applicationContext
        for (cb in webViewStopCallbacks) {
            runCatching { cb(appCtx) }
        }
    }

    fun registerWebViewLifecycleCallbacks(
        onStart: () -> Unit,
        onStop: (Context) -> Unit,
    ) {
        webViewStartCallbacks.add(onStart)
        webViewStopCallbacks.add(onStop)
    }

    fun bufferPendingDeepLink(link: SanitizedDeepLink) {
        if (deepLinkListeners.isNotEmpty()) {
            pendingDeepLink.set(null)
            for (listener in deepLinkListeners) {
                runCatching { listener(link) }
            }
        } else {
            pendingDeepLink.set(link)
        }
    }

    fun consumePendingDeepLink(): SanitizedDeepLink? = pendingDeepLink.getAndSet(null)

    fun addDeepLinkListener(listener: (SanitizedDeepLink) -> Unit) {
        deepLinkListeners.add(listener)
    }

    fun removeDeepLinkListener(listener: (SanitizedDeepLink) -> Unit) {
        deepLinkListeners.remove(listener)
    }

    fun bufferPendingOAuthCallbackUrl(url: String) {
        pendingOAuthCallbackUrl.set(url.trim())
    }

    fun consumePendingOAuthCallbackUrl(): String? = pendingOAuthCallbackUrl.getAndSet(null)

    suspend fun savePendingOAuthPkce(context: Context, payloadJson: String) {
        context.applicationContext.runtimeMetaDataStore.edit { prefs ->
            prefs[KEY_OAUTH_PKCE_JSON] = payloadJson
        }
    }

    suspend fun getPendingOAuthPkce(context: Context): String? {
        return context.applicationContext.runtimeMetaDataStore.data.first()[KEY_OAUTH_PKCE_JSON]
    }

    suspend fun clearPendingOAuthPkce(context: Context) {
        context.applicationContext.runtimeMetaDataStore.edit { prefs ->
            prefs.remove(KEY_OAUTH_PKCE_JSON)
        }
    }

    suspend fun setPendingLogout(context: Context, pending: Boolean) {
        context.applicationContext.runtimeMetaDataStore.edit { prefs ->
            prefs[KEY_PENDING_LOGOUT] = pending
        }
    }

    suspend fun isPendingLogout(context: Context): Boolean {
        return context.applicationContext.runtimeMetaDataStore.data.first()[KEY_PENDING_LOGOUT] == true
    }

    suspend fun setStoredFcmToken(context: Context, token: String?) {
        val clean = token?.trim().orEmpty()
        context.applicationContext.runtimeMetaDataStore.edit { prefs ->
            if (clean.isNotEmpty()) {
                prefs[KEY_FCM_TOKEN] = clean
            } else {
                prefs.remove(KEY_FCM_TOKEN)
            }
        }
    }

    suspend fun getStoredFcmToken(context: Context): String? {
        return context.applicationContext.runtimeMetaDataStore.data.first()[KEY_FCM_TOKEN]
            ?.trim()
            ?.ifEmpty { null }
    }

    suspend fun setFcmAnnouncementsEnabled(context: Context, enabled: Boolean) {
        context.applicationContext.runtimeMetaDataStore.edit { prefs ->
            prefs[KEY_FCM_ANNOUNCEMENTS_ENABLED] = enabled
        }
    }

    suspend fun getFcmAnnouncementsEnabled(context: Context): Boolean {
        return context.applicationContext.runtimeMetaDataStore.data.first()[KEY_FCM_ANNOUNCEMENTS_ENABLED] ?: true
    }

    suspend fun getOrCreateInstallationDeviceId(context: Context): String {
        val appCtx = context.applicationContext
        val existing = appCtx.runtimeMetaDataStore.data.first()[KEY_INSTALL_DEVICE_ID]
        if (!existing.isNullOrBlank()) return existing

        val generated = UUID.randomUUID().toString()
        var persisted = generated
        appCtx.runtimeMetaDataStore.edit { prefs ->
            val current = prefs[KEY_INSTALL_DEVICE_ID]
            if (!current.isNullOrBlank()) {
                persisted = current
            } else {
                prefs[KEY_INSTALL_DEVICE_ID] = generated
            }
        }
        return persisted
    }

    suspend fun setActiveScope(context: Context, serverOrigin: String, userId: String) {
        val appCtx = context.applicationContext
        val normOrigin = serverOrigin.trim().lowercase().trimEnd('/')
        val cleanUser = userId.trim()
        appCtx.runtimeMetaDataStore.edit { prefs ->
            if (normOrigin.isNotEmpty()) prefs[KEY_ACTIVE_ORIGIN] = normOrigin else prefs.remove(KEY_ACTIVE_ORIGIN)
            if (cleanUser.isNotEmpty()) prefs[KEY_ACTIVE_USER_ID] = cleanUser else prefs.remove(KEY_ACTIVE_USER_ID)
        }
    }

    suspend fun getActiveScope(context: Context): Pair<String, String>? {
        val prefs = context.applicationContext.runtimeMetaDataStore.data.first()
        val origin = prefs[KEY_ACTIVE_ORIGIN]?.trim().orEmpty()
        val userId = prefs[KEY_ACTIVE_USER_ID]?.trim().orEmpty()
        if (origin.isEmpty() || userId.isEmpty()) return null
        return origin to userId
    }

    suspend fun clearActiveScope(context: Context) {
        context.applicationContext.runtimeMetaDataStore.edit { prefs ->
            prefs.remove(KEY_ACTIVE_ORIGIN)
            prefs.remove(KEY_ACTIVE_USER_ID)
        }
    }
}
