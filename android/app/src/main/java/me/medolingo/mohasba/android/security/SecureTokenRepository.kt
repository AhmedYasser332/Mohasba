package me.medolingo.mohasba.android.security

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import android.security.keystore.KeyPermanentlyInvalidatedException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONException
import org.json.JSONObject
import java.security.InvalidKeyException
import java.security.UnrecoverableKeyException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.AEADBadTagException

private val Context.secureTokenDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "mohasba_secure_tokens",
    corruptionHandler = ReplaceFileCorruptionHandler { emptyPreferences() },
)

data class StoredTokenEntry(
    val token: String,
    val deviceId: String?,
)

data class TokenReadResult(
    val entry: StoredTokenEntry?,
    val degradedToMemory: Boolean,
)

data class TokenWriteResult(
    val ok: Boolean,
    val degradedToMemory: Boolean,
)

/**
 * Per-origin hardware-encrypted Bearer token storage backed by Jetpack DataStore + AndroidKeyStore.
 * Strictly fail-closed & Mutex-serialized: NEVER persists plaintext tokens to disk if Keystore fails,
 * and purges any stale disk entry before degrading to RAM-only so old tokens never resurrect on restart.
 */
object SecureTokenRepository {
    private val repoMutex = Mutex()
    private val ramFallbackStore = ConcurrentHashMap<String, StoredTokenEntry>()
    private val degradedOrigins = ConcurrentHashMap.newKeySet<String>()
    private val lastProbe = AtomicReference<KeystoreProbeResult?>(null)

    fun normalizeOrigin(rawOrigin: String): String =
        rawOrigin.trim().lowercase().trimEnd('/')

    private fun tokenPrefKey(normalizedOrigin: String): Preferences.Key<String> =
        stringPreferencesKey("token_${KeystoreCipher.sha256Hex(normalizedOrigin)}")

    suspend fun probe(): KeystoreProbeResult = repoMutex.withLock {
        val result = KeystoreCipher.probe()
        lastProbe.set(result)
        result
    }

    fun isDegradedForOrigin(rawOrigin: String): Boolean {
        val origin = normalizeOrigin(rawOrigin)
        val probeRes = lastProbe.get()
        return degradedOrigins.contains(origin) || (probeRes != null && !probeRes.available)
    }

    suspend fun getTokenEntry(context: Context, rawOrigin: String): TokenReadResult =
        repoMutex.withLock {
            val origin = normalizeOrigin(rawOrigin)
            if (origin.isEmpty()) {
                return@withLock TokenReadResult(entry = null, degradedToMemory = false)
            }
            ramFallbackStore[origin]?.let { memEntry ->
                return@withLock TokenReadResult(entry = memEntry, degradedToMemory = true)
            }

            val appCtx = context.applicationContext
            val key = tokenPrefKey(origin)
            val encrypted = appCtx.secureTokenDataStore.data.first()[key]
                ?: return@withLock TokenReadResult(
                    entry = null,
                    degradedToMemory = isDegradedForOrigin(origin),
                )

            return@withLock try {
                val plaintext = KeystoreCipher.decrypt(encrypted)
                val json = JSONObject(plaintext)
                val token = json.optString("token", "").trim()
                if (token.isEmpty()) {
                    TokenReadResult(entry = null, degradedToMemory = false)
                } else {
                    val deviceId = if (json.isNull("deviceId")) {
                        null
                    } else {
                        json.optString("deviceId", "").trim().ifEmpty { null }
                    }
                    TokenReadResult(
                        entry = StoredTokenEntry(token = token, deviceId = deviceId),
                        degradedToMemory = false,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Only purge persisted ciphertext on definite corruption or permanent key invalidation.
                // Transient ProviderException (Keymaster IPC hiccup) propagates without wiping stored tokens!
                if (
                    e is AEADBadTagException ||
                    e is KeyPermanentlyInvalidatedException ||
                    e is InvalidKeyException ||
                    e is UnrecoverableKeyException ||
                    e is IllegalArgumentException ||
                    e is JSONException
                ) {
                    runCatching {
                        appCtx.secureTokenDataStore.edit { prefs -> prefs.remove(key) }
                    }
                    degradedOrigins.add(origin)
                    TokenReadResult(entry = null, degradedToMemory = true)
                } else {
                    throw e
                }
            }
        }

    suspend fun setTokenEntry(
        context: Context,
        rawOrigin: String,
        token: String,
        deviceId: String?,
    ): TokenWriteResult = repoMutex.withLock {
        val origin = normalizeOrigin(rawOrigin)
        val cleanToken = token.trim()
        val cleanDeviceId = deviceId?.trim()?.ifEmpty { null }
        if (origin.isEmpty() || cleanToken.isEmpty()) {
            return@withLock TokenWriteResult(ok = false, degradedToMemory = false)
        }

        val payloadJson = JSONObject().apply {
            put("token", cleanToken)
            if (cleanDeviceId != null) {
                put("deviceId", cleanDeviceId)
            } else {
                put("deviceId", JSONObject.NULL)
            }
        }.toString()

        val appCtx = context.applicationContext
        val key = tokenPrefKey(origin)
        return@withLock try {
            val encrypted = KeystoreCipher.encrypt(payloadJson)
            appCtx.secureTokenDataStore.edit { prefs ->
                prefs[key] = encrypted
            }
            ramFallbackStore.remove(origin)
            degradedOrigins.remove(origin)
            lastProbe.set(KeystoreProbeResult(available = true, reason = null))
            TokenWriteResult(ok = true, degradedToMemory = false)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Fail-closed: remove any prior disk token so it can NEVER resurrect on cold restart,
            // and keep the new token strictly in process RAM.
            runCatching {
                appCtx.secureTokenDataStore.edit { prefs -> prefs.remove(key) }
            }
            ramFallbackStore[origin] = StoredTokenEntry(token = cleanToken, deviceId = cleanDeviceId)
            degradedOrigins.add(origin)
            lastProbe.set(KeystoreProbeResult(available = false, reason = e.javaClass.simpleName))
            TokenWriteResult(ok = true, degradedToMemory = true)
        }
    }

    suspend fun clearTokenEntry(context: Context, rawOrigin: String) = repoMutex.withLock {
        val origin = normalizeOrigin(rawOrigin)
        if (origin.isEmpty()) return@withLock
        ramFallbackStore.remove(origin)
        degradedOrigins.remove(origin)
        val appCtx = context.applicationContext
        val key = tokenPrefKey(origin)
        appCtx.secureTokenDataStore.edit { prefs ->
            prefs.remove(key)
        }
    }
}
