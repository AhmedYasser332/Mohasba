package me.medolingo.mohasba.android.updater

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import me.medolingo.mohasba.android.BuildConfig
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * GitHub Distribution Flavor APK Self-Updater (`design.md` §5.2):
 * - Per-hop HTTPS + GitHub host allowlist (`followRedirects(false)` max 5 hops).
 * - Strict `versionCode > BuildConfig.VERSION_CODE` and `SDK_INT >= minAndroidSdk` guards.
 * - Streaming SHA-256 verification with constant-time equality before exposing APK to installer.
 * - Deletes stale/unverified APKs immediately on boot and on any verification error.
 */
object ApkSelfUpdaterImpl : ApkSelfUpdater {
    private const val APK_DIR = "apk-updates"
    private const val APK_FILENAME = "mohasba-update.apk"
    private const val APK_TMP_FILENAME = "mohasba-update.apk.tmp"

    private val json = Json { ignoreUnknownKeys = true }

    // Redirects disabled so EVERY 3xx Location hop is validated against UpdatePolicyHelper.ALLOWED_HOSTS!
    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .cache(null)
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }

    private val downloadMutex = Mutex()

    @Volatile
    private var lastVerifiedSha256: String? = null

    @Volatile
    private var lastCheckedManifest: AndroidReleaseManifest? = null

    override fun isEnabled(): Boolean = BuildConfig.ENABLE_SELF_UPDATER

    override fun canRequestPackageInstalls(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
    }

    override fun cleanupStaleApks(context: Context) {
        runBlocking {
            downloadMutex.withLock {
                cleanupStaleApksLocked(context)
            }
        }
    }

    private fun cleanupStaleApksLocked(context: Context) {
        lastVerifiedSha256 = null
        val dir = File(context.cacheDir, APK_DIR)
        if (dir.exists()) {
            dir.listFiles()?.forEach { f -> runCatching { f.delete() } }
        }
    }

    override suspend fun checkForUpdate(context: Context): UpdateCheckOutcome = withContext(Dispatchers.IO) {
        val rawJson = executeValidatedGet(UpdatePolicyHelper.DEFAULT_MANIFEST_URL).use { resp ->
            if (!resp.isSuccessful) {
                throw IOException("GitHub release manifest HTTP ${resp.code}")
            }
            resp.body?.string() ?: throw IOException("Empty release manifest")
        }
        val manifest = json.decodeFromString(AndroidReleaseManifest.serializer(), rawJson)
        if (!UpdatePolicyHelper.isAllowedUpdateUrl(manifest.apkUrl)) {
            throw SecurityException("Manifest apkUrl failed GitHub HTTPS allowlist")
        }
        if (!UpdatePolicyHelper.isValidSha256Hex(manifest.sha256)) {
            throw SecurityException("Manifest sha256 is malformed")
        }
        lastCheckedManifest = manifest

        val isNewer = manifest.versionCode > BuildConfig.VERSION_CODE
        val isCompatible = Build.VERSION.SDK_INT >= manifest.minAndroidSdk
        UpdateCheckOutcome(
            enabled = true,
            updateAvailable = isNewer && isCompatible,
            currentVersion = BuildConfig.VERSION_NAME,
            currentVersionCode = BuildConfig.VERSION_CODE,
            latestVersion = manifest.version,
            latestVersionCode = manifest.versionCode,
            apkUrl = manifest.apkUrl,
            sha256 = manifest.sha256.lowercase(),
            minAndroidSdk = manifest.minAndroidSdk,
            publishedAt = manifest.publishedAt,
            incompatibleSdk = isNewer && !isCompatible,
        )
    }

    override suspend fun downloadAndVerify(
        context: Context,
        apkUrl: String,
        expectedSha256: String,
        versionCode: Int,
        minAndroidSdk: Int,
    ): UpdateDownloadOutcome = withContext(Dispatchers.IO) {
        downloadMutex.withLock {
            // Fail closed: ALWAYS fetch/pin the signed release manifest from github.com/AhmedYasser332/Mohasba/releases
            // rather than trusting caller-supplied apkUrl/sha256/versionCode/minAndroidSdk!
            val verifiedManifest = lastCheckedManifest ?: runCatching {
                val rawJson = executeValidatedGet(UpdatePolicyHelper.DEFAULT_MANIFEST_URL).use { resp ->
                    if (!resp.isSuccessful) throw IOException("GitHub release manifest HTTP ${resp.code}")
                    resp.body?.string() ?: throw IOException("Empty release manifest")
                }
                val parsed = json.decodeFromString(AndroidReleaseManifest.serializer(), rawJson)
                if (!UpdatePolicyHelper.isAllowedUpdateUrl(parsed.apkUrl, isRedirectHop = false) ||
                    !UpdatePolicyHelper.isValidSha256Hex(parsed.sha256)
                ) {
                    throw SecurityException("Manifest failed policy validation")
                }
                lastCheckedManifest = parsed
                parsed
            }.getOrNull() ?: return@withLock UpdateDownloadOutcome(
                ok = false,
                errorCode = "MANIFEST_NOT_VERIFIED",
                errorMessage = "يرجى فحص التحديثات أولاً للتحقق من بيان الإصدار الرسمي",
            )

            val targetUrl = verifiedManifest.apkUrl
            val targetSha = verifiedManifest.sha256
            val targetVersionCode = verifiedManifest.versionCode
            val targetMinSdk = verifiedManifest.minAndroidSdk

            if (!UpdatePolicyHelper.isAllowedUpdateUrl(targetUrl, isRedirectHop = false)) {
                return@withLock UpdateDownloadOutcome(
                    ok = false,
                    errorCode = "DISALLOWED_URL",
                    errorMessage = "رابط التحديث غير مصرح به",
                )
            }
            if (!UpdatePolicyHelper.isValidSha256Hex(targetSha)) {
                return@withLock UpdateDownloadOutcome(
                    ok = false,
                    errorCode = "INVALID_SHA256",
                    errorMessage = "بصمة التحقق SHA-256 غير صالحة",
                )
            }
            if (!UpdatePolicyHelper.isNewerCompatibleRelease(
                    currentVersionCode = BuildConfig.VERSION_CODE,
                    currentSdkInt = Build.VERSION.SDK_INT,
                    manifestVersionCode = targetVersionCode,
                    manifestMinSdk = targetMinSdk,
                )
            ) {
                return@withLock UpdateDownloadOutcome(
                    ok = false,
                    errorCode = "INCOMPATIBLE_OR_NOT_NEWER",
                    errorMessage = "الإصدار غير أحدث أو غير متوافق مع نسخة أندرويد الحالية",
                )
            }

            cleanupStaleApksLocked(context)
            val dir = File(context.cacheDir, APK_DIR).apply { mkdirs() }
            val tmpFile = File(dir, APK_TMP_FILENAME)
            val finalFile = File(dir, APK_FILENAME)

            try {
                val computedHex = executeValidatedGet(targetUrl).use { resp ->
                    if (!resp.isSuccessful) {
                        return@withLock UpdateDownloadOutcome(
                            ok = false,
                            errorCode = "HTTP_${resp.code}",
                            errorMessage = "فشل تحميل ملف التحديث (HTTP ${resp.code})",
                        )
                    }
                    val body = resp.body ?: return@withLock UpdateDownloadOutcome(
                        ok = false,
                        errorCode = "EMPTY_BODY",
                        errorMessage = "ملف التحديث فارغ",
                    )
                    val digest = MessageDigest.getInstance("SHA-256")
                    var totalBytes = 0L
                    val buffer = ByteArray(16 * 1024)
                    body.byteStream().use { input ->
                        FileOutputStream(tmpFile).use { output ->
                            while (true) {
                                val read = input.read(buffer)
                                if (read < 0) break
                                totalBytes += read
                                if (totalBytes > UpdatePolicyHelper.MAX_APK_BYTES) {
                                    throw IOException("APK exceeded max size cap")
                                }
                                digest.update(buffer, 0, read)
                                output.write(buffer, 0, read)
                            }
                            output.fd.sync()
                        }
                    }
                    digest.digest().joinToString("") { "%02x".format(it) }
                }

                if (!UpdatePolicyHelper.constantTimeSha256Equals(computedHex, targetSha)) {
                    runCatching { tmpFile.delete() }
                    return@withLock UpdateDownloadOutcome(
                        ok = false,
                        errorCode = "SHA256_MISMATCH",
                        errorMessage = "فشل التحقق من سلامة ملف التحديث (SHA-256 غير مطابق)",
                    )
                }

                if (finalFile.exists()) finalFile.delete()
                if (!tmpFile.renameTo(finalFile)) {
                    tmpFile.copyTo(finalFile, overwrite = true)
                    tmpFile.delete()
                }
                lastVerifiedSha256 = computedHex
                UpdateDownloadOutcome(ok = true, verifiedSha256 = computedHex)
            } catch (e: CancellationException) {
                runCatching { tmpFile.delete() }
                throw e
            } catch (e: Exception) {
                runCatching { tmpFile.delete() }
                runCatching { finalFile.delete() }
                lastVerifiedSha256 = null
                UpdateDownloadOutcome(
                    ok = false,
                    errorCode = "DOWNLOAD_FAILED",
                    errorMessage = e.message ?: "تعذر تحميل ملف التحديث",
                )
            }
        }
    }

    override fun launchVerifiedInstall(context: Context): UpdateInstallOutcome {
        val dir = File(context.cacheDir, APK_DIR)
        val apkFile = File(dir, APK_FILENAME)
        if (!apkFile.exists() || lastVerifiedSha256 == null) {
            return UpdateInstallOutcome(
                ok = false,
                errorCode = "NO_VERIFIED_APK",
                errorMessage = "لم يتم تحميل ملف تحديث موثّق بعد",
            )
        }

        if (!canRequestPackageInstalls(context)) {
            openUnknownSourcesSettings(context)
            return UpdateInstallOutcome(
                ok = false,
                needsUnknownSourcesPermission = true,
                errorCode = "UNKNOWN_SOURCES_REQUIRED",
                errorMessage = "يرجى تفعيل إذن تثبيت التطبيقات من هذا المصدر ثم إعادة الضغط",
            )
        }

        val contentUri: Uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.apkupdate.fileprovider",
            apkFile,
        )
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return runCatching {
            context.startActivity(installIntent)
            UpdateInstallOutcome(ok = true)
        }.getOrElse {
            UpdateInstallOutcome(
                ok = false,
                errorCode = "INSTALLER_UNAVAILABLE",
                errorMessage = "تعذر فتح مثبّت الحزم على هذا الجهاز",
            )
        }
    }

    override fun openUnknownSourcesSettings(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        val intent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}"),
        ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return runCatching {
            context.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    private fun executeValidatedGet(startUrl: String): Response {
        var currentUrl = startUrl
        for (hop in 0..UpdatePolicyHelper.MAX_REDIRECT_HOPS) {
            if (!UpdatePolicyHelper.isAllowedUpdateUrl(currentUrl, isRedirectHop = hop > 0)) {
                throw SecurityException("Blocked redirect or URL outside GitHub allowlist")
            }
            val req = Request.Builder()
                .url(currentUrl)
                .header("Accept", "application/octet-stream, application/json")
                .header("User-Agent", "Mohasba-Android/${BuildConfig.VERSION_NAME}")
                .get()
                .build()
            val response = httpClient.newCall(req).execute()
            if (response.code in 301..308 && response.code != 304) {
                val location = response.header("Location")
                response.close()
                if (location.isNullOrBlank()) {
                    throw IOException("Redirect without Location header")
                }
                val resolved = java.net.URI(currentUrl).resolve(location).toString()
                currentUrl = resolved
                continue
            }
            return response
        }
        throw IOException("Too many redirects (>${UpdatePolicyHelper.MAX_REDIRECT_HOPS})")
    }
}
