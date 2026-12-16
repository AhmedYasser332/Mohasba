package me.medolingo.mohasba.android.bridge

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.first
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

private val Context.runtimeMetaDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "mohasba_runtime_meta",
    corruptionHandler = ReplaceFileCorruptionHandler { emptyPreferences() },
)

/**
 * Shared in-process + DataStore runtime state for Capacitor Android.
 * Tracks MainActivity-only `webViewActive` lifecycle (NEVER ProcessLifecycleOwner so
 * AlarmRingingActivity never pauses or cancels background widget flushes), installation
 * UUIDv4 `device_id`, active `(serverOrigin, userId)`, and one-shot buffered deep links.
 */
object RuntimeMetaRepository {
    private val KEY_INSTALL_DEVICE_ID = stringPreferencesKey("installation_device_id")
    private val KEY_ACTIVE_ORIGIN = stringPreferencesKey("active_server_origin")
    private val KEY_ACTIVE_USER_ID = stringPreferencesKey("active_user_id")

    private val webViewActive = AtomicBoolean(false)
    private val pendingDeepLink = AtomicReference<SanitizedDeepLink?>(null)
    private val deepLinkListeners = CopyOnWriteArraySet<(SanitizedDeepLink) -> Unit>()
    private val webViewStartCallbacks = CopyOnWriteArraySet<() -> Unit>()
    private val webViewStopCallbacks = CopyOnWriteArraySet<(Context) -> Unit>()

    fun isWebViewActive(): Boolean = webViewActive.get()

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
            // Deliver directly to live WebView listener without leaving a stale duplicate in pendingDeepLink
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
