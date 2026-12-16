package me.medolingo.mohasba.android.updater

import android.content.Context
import me.medolingo.mohasba.android.BuildConfig

/**
 * Play Store Distribution Flavor no-op updater (`design.md` §5.1):
 * Strictly zero `REQUEST_INSTALL_PACKAGES`, zero `FileProvider`, and zero APK download/install code.
 */
object ApkSelfUpdaterImpl : ApkSelfUpdater {
    override fun isEnabled(): Boolean = false

    override fun canRequestPackageInstalls(context: Context): Boolean = false

    override fun cleanupStaleApks(context: Context) {
        // No-op on Play flavor
    }

    override suspend fun checkForUpdate(context: Context): UpdateCheckOutcome {
        return UpdateCheckOutcome(
            enabled = false,
            updateAvailable = false,
            currentVersion = BuildConfig.VERSION_NAME,
            currentVersionCode = BuildConfig.VERSION_CODE,
        )
    }

    override suspend fun downloadAndVerify(
        context: Context,
        apkUrl: String,
        expectedSha256: String,
        versionCode: Int,
        minAndroidSdk: Int,
    ): UpdateDownloadOutcome {
        return UpdateDownloadOutcome(
            ok = false,
            errorCode = "PLAY_FLAVOR_MANAGED",
            errorMessage = "يتم تحديث هذه النسخة تلقائياً عبر متجر Google Play",
        )
    }

    override fun launchVerifiedInstall(context: Context): UpdateInstallOutcome {
        return UpdateInstallOutcome(
            ok = false,
            errorCode = "PLAY_FLAVOR_MANAGED",
            errorMessage = "يتم تحديث هذه النسخة تلقائياً عبر متجر Google Play",
        )
    }

    override fun openUnknownSourcesSettings(context: Context): Boolean = false
}
