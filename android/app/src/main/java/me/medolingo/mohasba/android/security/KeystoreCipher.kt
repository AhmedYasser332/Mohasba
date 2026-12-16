package me.medolingo.mohasba.android.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.MessageDigest
import java.security.UnrecoverableKeyException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class KeystoreProbeResult(
    val available: Boolean,
    val reason: String? = null,
)

/**
 * Hardware-backed AndroidKeyStore AES-256-GCM cipher helper.
 * - `decrypt()` uses strictly read-only `getExistingMasterKey()` (never regenerates/overwrites key).
 * - `encrypt()` only regenerates on `KeyPermanentlyInvalidatedException` (never on transient ProviderException).
 * - `probe()` uses an isolated alias (`mohasba_keystore_probe_v1`) so probing can never touch production tokens.
 */
object KeystoreCipher {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "mohasba_bearer_master_v1"
    private const val PROBE_KEY_ALIAS = "mohasba_keystore_probe_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128
    private const val PAYLOAD_PREFIX = "v1"
    private const val PROBE_SENTINEL = "mohasba-keystore-probe-v1"

    private val keyLock = Any()

    private fun generateKeyForAlias(alias: String): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun getExistingKey(alias: String): SecretKey = synchronized(keyLock) {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(alias, null) as? SecretKey
        existing ?: throw UnrecoverableKeyException("Master key alias '$alias' not found")
    }

    private fun getOrCreateKey(alias: String, forceRecreate: Boolean = false): SecretKey =
        synchronized(keyLock) {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (forceRecreate) {
                runCatching {
                    if (keyStore.containsAlias(alias)) {
                        keyStore.deleteEntry(alias)
                    }
                }
                return@synchronized generateKeyForAlias(alias)
            }
            if (keyStore.containsAlias(alias)) {
                val existing = keyStore.getKey(alias, null) as? SecretKey
                if (existing != null) return@synchronized existing
            }
            generateKeyForAlias(alias)
        }

    private fun encryptWithKey(plaintext: String, key: SecretKey): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv ?: throw IllegalStateException("Keystore cipher returned null IV")
        val ciphertext = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
        val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
        val ctB64 = Base64.encodeToString(ciphertext, Base64.NO_WRAP)
        return "$PAYLOAD_PREFIX:$ivB64:$ctB64"
    }

    private fun decryptWithKey(encoded: String, key: SecretKey): String {
        val parts = encoded.split(':')
        if (parts.size != 3 || parts[0] != PAYLOAD_PREFIX) {
            throw IllegalArgumentException("Malformed ciphertext envelope")
        }
        val iv = Base64.decode(parts[1], Base64.NO_WRAP)
        val ciphertext = Base64.decode(parts[2], Base64.NO_WRAP)
        if (iv.size != 12 || ciphertext.isEmpty()) {
            throw IllegalArgumentException("Invalid GCM IV or empty ciphertext")
        }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        val spec = GCMParameterSpec(GCM_TAG_BITS, iv)
        cipher.init(Cipher.DECRYPT_MODE, key, spec)
        val plain = cipher.doFinal(ciphertext)
        return String(plain, StandardCharsets.UTF_8)
    }

    fun encrypt(plaintext: String): String {
        return try {
            encryptWithKey(plaintext, getOrCreateKey(KEY_ALIAS, forceRecreate = false))
        } catch (_: KeyPermanentlyInvalidatedException) {
            // Permanently invalidated key ONLY (never recreate on transient ProviderException)
            encryptWithKey(plaintext, getOrCreateKey(KEY_ALIAS, forceRecreate = true))
        }
    }

    fun decrypt(encoded: String): String {
        return decryptWithKey(encoded, getExistingKey(KEY_ALIAS))
    }

    fun probe(): KeystoreProbeResult {
        return try {
            val probeKey = try {
                getOrCreateKey(PROBE_KEY_ALIAS, forceRecreate = false)
            } catch (_: KeyPermanentlyInvalidatedException) {
                getOrCreateKey(PROBE_KEY_ALIAS, forceRecreate = true)
            }
            val encrypted = encryptWithKey(PROBE_SENTINEL, probeKey)
            val decrypted = decryptWithKey(encrypted, probeKey)
            if (decrypted == PROBE_SENTINEL) {
                KeystoreProbeResult(available = true, reason = null)
            } else {
                KeystoreProbeResult(available = false, reason = "probe_mismatch")
            }
        } catch (e: Exception) {
            KeystoreProbeResult(available = false, reason = e.javaClass.simpleName)
        }
    }

    fun sha256Hex(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(input.toByteArray(StandardCharsets.UTF_8))
        return digest.joinToString(separator = "") { b -> "%02x".format(b) }
    }
}
