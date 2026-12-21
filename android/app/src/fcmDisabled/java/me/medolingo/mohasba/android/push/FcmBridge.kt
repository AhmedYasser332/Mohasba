package me.medolingo.mohasba.android.push

import android.content.Context

/**
 * No-op FOSS stub compiled when `android/app/google-services.json` is absent.
 * Preserves 100% reproducible self-hosted FOSS builds without Firebase SDK dependencies.
 */
object FcmBridge {
    fun isEnabled(): Boolean = false

    suspend fun fetchCurrentToken(context: Context): String? = null
}
