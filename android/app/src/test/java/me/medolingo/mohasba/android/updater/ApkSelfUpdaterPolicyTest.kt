package me.medolingo.mohasba.android.updater

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ApkSelfUpdaterPolicyTest {
    @Test
    fun enforcesHttpsAndGithubHostAllowlist() {
        assertTrue(
            UpdatePolicyHelper.isAllowedUpdateUrl(
                "https://github.com/AhmedYasser332/Mohasba/releases/download/v2.4.0/mohasba-android-v2.4.0.apk",
                isRedirectHop = false,
            ),
        )
        // CDN hosts allowed ONLY on 3xx redirects, NEVER on hop 0
        assertFalse(
            UpdatePolicyHelper.isAllowedUpdateUrl(
                "https://objects.githubusercontent.com/github-production-release-asset-2e65be/test.apk",
                isRedirectHop = false,
            ),
        )
        assertTrue(
            UpdatePolicyHelper.isAllowedUpdateUrl(
                "https://objects.githubusercontent.com/github-production-release-asset-2e65be/test.apk",
                isRedirectHop = true,
            ),
        )
        assertTrue(
            UpdatePolicyHelper.isAllowedUpdateUrl(
                "https://release-assets.githubusercontent.com/assets/test.apk",
                isRedirectHop = true,
            ),
        )

        // Reject HTTP, lookalike hosts, foreign github repos, traversal, embedded credentials, and non-443 ports
        assertFalse(UpdatePolicyHelper.isAllowedUpdateUrl("http://github.com/AhmedYasser332/Mohasba/releases/download/v2.4.0/test.apk"))
        assertFalse(UpdatePolicyHelper.isAllowedUpdateUrl("https://github.com/other-org/other-repo/releases/download/v1.0.0/evil.apk"))
        assertFalse(UpdatePolicyHelper.isAllowedUpdateUrl("https://github.com/AhmedYasser332/Mohasba/releases/../../other/evil.apk"))
        assertFalse(UpdatePolicyHelper.isAllowedUpdateUrl("https://github.com/AhmedYasser332/Mohasba/releases/%2e%2e/%2e%2e/other/evil.apk"))
        assertFalse(UpdatePolicyHelper.isAllowedUpdateUrl("https://evil-github.com/test.apk"))
        assertFalse(UpdatePolicyHelper.isAllowedUpdateUrl("https://github.com.evil.org/test.apk"))
        assertFalse(UpdatePolicyHelper.isAllowedUpdateUrl("https://user:pass@github.com/AhmedYasser332/Mohasba/releases/download/v2.4.0/test.apk"))
        assertFalse(UpdatePolicyHelper.isAllowedUpdateUrl("https://github.com:8443/AhmedYasser332/Mohasba/releases/download/v2.4.0/test.apk"))
    }

    @Test
    fun enforcesStrictVersionCodeAndMinSdkAndConstantTimeSha256() {
        assertTrue(UpdatePolicyHelper.isNewerCompatibleRelease(20303, 34, 20400, 24))
        assertFalse(UpdatePolicyHelper.isNewerCompatibleRelease(20400, 34, 20400, 24))
        assertFalse(UpdatePolicyHelper.isNewerCompatibleRelease(20400, 34, 20303, 24))
        assertFalse(UpdatePolicyHelper.isNewerCompatibleRelease(20303, 24, 20400, 26))

        val valid = "a".repeat(64)
        val other = "a".repeat(63) + "b"
        assertTrue(UpdatePolicyHelper.constantTimeSha256Equals(valid, valid.uppercase()))
        assertFalse(UpdatePolicyHelper.constantTimeSha256Equals(valid, other))
        assertFalse(UpdatePolicyHelper.constantTimeSha256Equals("short", "short"))
    }
}
