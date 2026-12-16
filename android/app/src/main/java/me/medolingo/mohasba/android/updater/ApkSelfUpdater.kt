package me.medolingo.mohasba.android.updater

import android.content.Context
import kotlinx.serialization.Serializable
import java.net.URI
import java.security.MessageDigest

@Serializable
data class AndroidReleaseManifest(
    val version: String,
    val versionCode: Int,
    val apkUrl: String,
    val sha256: String,
    val minAndroidSdk: Int = 24,
    val publishedAt: String = "",
)

data class UpdateCheckOutcome(
    val enabled: Boolean,
    val updateAvailable: Boolean,
    val currentVersion: String,
    val currentVersionCode: Int,
    val latestVersion: String? = null,
    val latestVersionCode: Int? = null,
    val apkUrl: String? = null,
    val sha256: String? = null,
    val minAndroidSdk: Int? = null,
    val publishedAt: String? = null,
    val incompatibleSdk: Boolean = false,
)

data class UpdateDownloadOutcome(
    val ok: Boolean,
    val verifiedSha256: String? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null,
)

data class UpdateInstallOutcome(
    val ok: Boolean,
    val needsUnknownSourcesPermission: Boolean = false,
    val errorCode: String? = null,
    val errorMessage: String? = null,
)

interface ApkSelfUpdater {
    fun isEnabled(): Boolean
    fun canRequestPackageInstalls(context: Context): Boolean
    fun cleanupStaleApks(context: Context)
    suspend fun checkForUpdate(context: Context): UpdateCheckOutcome
    suspend fun downloadAndVerify(
        context: Context,
        apkUrl: String,
        expectedSha256: String,
        versionCode: Int,
        minAndroidSdk: Int,
    ): UpdateDownloadOutcome
    fun launchVerifiedInstall(context: Context): UpdateInstallOutcome
    fun openUnknownSourcesSettings(context: Context): Boolean
}

/**
 * Pure-Kotlin updater security policy (`design.md` §5.2):
 * - Enforces HTTPS + GitHub host allowlist on every URL & every redirect hop.
 * - Validates 64-hex SHA-256 format & constant-time equality.
 * - Enforces strictly newer `versionCode` and compatible `minAndroidSdk`.
 */
object UpdatePolicyHelper {
    const val DEFAULT_MANIFEST_URL =
        "https://github.com/AhmedYasser332/Mohasba/releases/latest/download/android-latest.json"
    const val MAX_REDIRECT_HOPS = 5
    const val MAX_APK_BYTES = 180L * 1024L * 1024L // 180 MiB upper safety cap

    private val REDIRECT_CDN_HOSTS = setOf(
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    )

    private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")

    private const val ALLOWED_GITHUB_RELEASES_PREFIX = "/ahmedyasser332/mohasba/releases/"

    fun isAllowedUpdateUrl(rawUrl: String, isRedirectHop: Boolean = false): Boolean {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return false
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return false
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        if (uri.userInfo != null) return false
        val host = uri.host?.lowercase() ?: return false
        if (uri.port != -1 && uri.port != 443) return false
        if (host == "github.com") {
            val rawPathLower = (uri.rawPath ?: "").lowercase()
            if (rawPathLower.contains("%2e") || rawPathLower.contains("%2f") || rawPathLower.contains("%5c")) {
                return false
            }
            val decodedPath = (uri.path ?: "").lowercase()
            if (decodedPath.split('/').any { it == ".." || it == "." }) {
                return false
            }
            val normalizedPath = (uri.normalize().path ?: "").lowercase()
            return normalizedPath.startsWith(ALLOWED_GITHUB_RELEASES_PREFIX)
        }
        return isRedirectHop && host in REDIRECT_CDN_HOSTS
    }

    fun isValidSha256Hex(hash: String): Boolean {
        return SHA256_REGEX.matches(hash.trim().lowercase())
    }

    fun constantTimeSha256Equals(computedHex: String, expectedHex: String): Boolean {
        val a = computedHex.trim().lowercase()
        val b = expectedHex.trim().lowercase()
        if (!isValidSha256Hex(a) || !isValidSha256Hex(b)) return false
        return MessageDigest.isEqual(a.toByteArray(Charsets.US_ASCII), b.toByteArray(Charsets.US_ASCII))
    }

    fun isNewerCompatibleRelease(
        currentVersionCode: Int,
        currentSdkInt: Int,
        manifestVersionCode: Int,
        manifestMinSdk: Int,
    ): Boolean {
        return manifestVersionCode > currentVersionCode && currentSdkInt >= manifestMinSdk
    }
}
