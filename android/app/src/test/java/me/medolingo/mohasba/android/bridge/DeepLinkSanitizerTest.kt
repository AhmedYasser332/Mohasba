package me.medolingo.mohasba.android.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DeepLinkSanitizerTest {
    @Test
    fun `accepts allowlisted view with valid UUID and openPercent`() {
        val uuid = "11111111-2222-4333-8444-555555555555"
        val res = DeepLinkSanitizer.sanitize("NOW", uuid, openPercent = true)
        assertEquals(
            SanitizedDeepLink(view = "now", actionId = uuid, openPercent = true),
            res,
        )
        assertEquals("/?view=now&actionId=$uuid&openPercent=1", res?.toAppUrl())
    }

    @Test
    fun `rejects unknown views and strips malformed actionId`() {
        assertNull(DeepLinkSanitizer.sanitize("javascript:alert(1)", null, false))
        assertNull(DeepLinkSanitizer.sanitize("../../etc/passwd", null, false))

        val res = DeepLinkSanitizer.sanitize("now", "not-a-uuid&evil=1", openPercent = true)
        assertEquals(
            SanitizedDeepLink(view = "now", actionId = null, openPercent = false),
            res,
        )
        assertEquals("/?view=now", res?.toAppUrl())
    }

    @Test
    fun `only allows openPercent on now view with valid actionId`() {
        val uuid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
        val res = DeepLinkSanitizer.sanitize("settings", uuid, openPercent = true)
        assertEquals(
            SanitizedDeepLink(view = "settings", actionId = uuid, openPercent = false),
            res,
        )
        assertEquals("/?view=settings&actionId=$uuid", res?.toAppUrl())
    }
}
