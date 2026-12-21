package me.medolingo.mohasba.android.push

import android.content.Context
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/**
 * Active FCM bridge compiled ONLY when `android/app/google-services.json` is present.
 * Degrades cleanly to `null` if Google Play Services are unavailable at runtime.
 */
object FcmBridge {
    fun isEnabled(): Boolean = true

    suspend fun fetchCurrentToken(context: Context): String? {
        return runCatching {
            withTimeoutOrNull(6_000L) {
                suspendCancellableCoroutine<String?> { cont ->
                    FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                        if (!cont.isActive) return@addOnCompleteListener
                        val token = if (task.isSuccessful) {
                            task.result?.trim()?.ifEmpty { null }
                        } else {
                            null
                        }
                        cont.resume(token)
                    }
                }
            }
        }.getOrNull()
    }
}
