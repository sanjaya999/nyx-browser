package com.nyx.browser

import com.nyx.browser.adblock.HttpsFirstController
import com.nyx.browser.adblock.HttpsFirstRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HttpsFirstControllerTest {

    @Test
    fun upgradesPublicHttpUrlsToHttps() {
        var now = 1_000L
        val controller = HttpsFirstController(
            rules = HttpsFirstRules(neverUpgrade = listOf("neverssl.com")),
            clockMs = { now }
        )

        assertEquals("https://example.com/path?a=1", controller.maybeUpgrade("http://example.com/path?a=1"))
        assertTrue(controller.wasRecentlyUpgraded("https://example.com/path?a=1"))

        // Already HTTPS stays unchanged
        assertEquals("https://example.org/test", controller.maybeUpgrade("https://example.org/test"))
    }

    @Test
    fun bypassesLocalhostPrivateIpsAndNeverUpgradeList() {
        val controller = HttpsFirstController(
            rules = HttpsFirstRules(neverUpgrade = listOf("neverssl.com", "captive.apple.com"))
        )

        val bypassUrls = listOf(
            "http://localhost:8080/app",
            "http://sub.localhost/test",
            "http://127.0.0.1:3000/",
            "http://10.0.0.1/admin",
            "http://172.16.5.4/status",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest",
            "http://[::1]:8000/",
            "http://[fd12:3456:789a::1]/",
            "http://[fe80::1]/",
            "http://router.local/",
            "http://intranet/home",
            "http://neverssl.com/",
            "http://www.neverssl.com/index.html"
        )

        for (url in bypassUrls) {
            assertEquals("Expected bypass for $url", url, controller.maybeUpgrade(url))
        }
    }

    @Test
    fun recordsFallbackHostOnFailureAndPreventsRedirectLoops() {
        var now = 10_000L
        val controller = HttpsFirstController(clockMs = { now })

        // First attempt upgrades HTTP -> HTTPS
        assertEquals("https://legacy.example.com/", controller.maybeUpgrade("http://legacy.example.com/"))

        // Server redirects back to HTTP 1 second later -> loop guard triggers fallback
        now += 1_000L
        assertEquals("http://legacy.example.com/", controller.maybeUpgrade("http://legacy.example.com/"))
        assertTrue(controller.isFallbackHost("legacy.example.com"))

        // Subsequent attempts stay on HTTP for the session
        now += 60_000L
        assertEquals("http://legacy.example.com/page", controller.maybeUpgrade("http://legacy.example.com/page"))

        // Explicit SSL/network failure fallback
        assertEquals("https://badssl.example.com/", controller.maybeUpgrade("http://badssl.example.com/"))
        controller.recordHttpsFailure("https://badssl.example.com/")
        assertTrue(controller.isFallbackHost("badssl.example.com"))
        assertEquals("http://badssl.example.com/", controller.downgradeToHttp("https://badssl.example.com/"))
        assertEquals("http://badssl.example.com/", controller.maybeUpgrade("http://badssl.example.com/"))

        // Clearing session fallbacks re-enables upgrade
        controller.clearSessionFallbacks()
        assertFalse(controller.isFallbackHost("badssl.example.com"))
        assertEquals("https://badssl.example.com/", controller.maybeUpgrade("http://badssl.example.com/"))
    }
}
