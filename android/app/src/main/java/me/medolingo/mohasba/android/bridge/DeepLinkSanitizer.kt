package me.medolingo.mohasba.android.bridge

import android.content.Intent
import android.os.Bundle

data class SanitizedDeepLink(
    val view: String,
    val actionId: String?,
    val openPercent: Boolean,
) {
    fun toAppUrl(): String {
        val params = mutableListOf("view=$view")
        if (actionId != null) {
            params.add("actionId=$actionId")
        }
        if (openPercent && actionId != null) {
            params.add("openPercent=1")
        }
        return "/?${params.joinToString("&")}"
    }
}

/**
 * Strict allowlist sanitizer for internal widget/notification deep-link extras.
 * Rejects arbitrary query strings, nested Intents, or non-UUID action IDs.
 */
object DeepLinkSanitizer {
    const val EXTRA_DEEP_LINK_VIEW = "mohasba_deep_link_view"
    const val EXTRA_DEEP_LINK_ACTION_ID = "mohasba_deep_link_action_id"
    const val EXTRA_DEEP_LINK_OPEN_PERCENT = "mohasba_deep_link_open_percent"

    private val ALLOWED_VIEWS = setOf("now", "week", "analytics", "qadaa", "settings")
    private val UUID_REGEX = Regex(
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
    )

    fun sanitize(
        rawView: String?,
        rawActionId: String?,
        openPercent: Boolean,
    ): SanitizedDeepLink? {
        val view = rawView?.trim()?.lowercase() ?: return null
        if (view !in ALLOWED_VIEWS) return null

        val cleanActionId = rawActionId?.trim()?.takeIf { UUID_REGEX.matches(it) }
        val safeOpenPercent = openPercent && view == "now" && cleanActionId != null
        return SanitizedDeepLink(
            view = view,
            actionId = cleanActionId,
            openPercent = safeOpenPercent,
        )
    }

    fun extractAndClearFromIntent(intent: Intent?): SanitizedDeepLink? {
        if (intent == null) return null
        return try {
            val rawView = intent.getStringExtra(EXTRA_DEEP_LINK_VIEW)
            val rawActionId = intent.getStringExtra(EXTRA_DEEP_LINK_ACTION_ID)
            val openPercent = intent.getBooleanExtra(EXTRA_DEEP_LINK_OPEN_PERCENT, false)

            // Always clear internal deep-link extras immediately so activity recreation never replays them
            if (intent.hasExtra(EXTRA_DEEP_LINK_VIEW)) {
                intent.removeExtra(EXTRA_DEEP_LINK_VIEW)
            }
            if (intent.hasExtra(EXTRA_DEEP_LINK_ACTION_ID)) {
                intent.removeExtra(EXTRA_DEEP_LINK_ACTION_ID)
            }
            if (intent.hasExtra(EXTRA_DEEP_LINK_OPEN_PERCENT)) {
                intent.removeExtra(EXTRA_DEEP_LINK_OPEN_PERCENT)
            }

            sanitize(rawView, rawActionId, openPercent)
        } catch (_: Exception) {
            // Defend exported MainActivity against malicious/unknown Parcelable extras (BadParcelableException DoS)
            runCatching { intent.replaceExtras(null as Bundle?) }
            null
        }
    }
}
