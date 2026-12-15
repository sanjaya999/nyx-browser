package com.nyx.browser

import com.nyx.browser.adblock.HttpsFirstController
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HttpsFirstControllerTest {
    private val policy = HttpsFirstController()

    @Test fun repeatedNavigationsNeverDowngrade() {
        repeat(3) {
            assertEquals("https://example.com/path?a=1", policy.maybeUpgrade("http://example.com/path?a=1"))
            assertEquals("https://example.com", policy.maybeUpgrade("https://example.com"))
            assertEquals("https://192.168.1.1/", policy.maybeUpgrade("http://192.168.1.1/"))
        }
    }

    @Test fun permitsExplicitLoopbackDevelopment() {
        for (host in listOf("localhost", "127.0.0.1")) {
            val url = "http://$host:8080/app"
            assertEquals(url, policy.maybeUpgrade(url))
        }
        assertEquals("https://localhost.example.org/", policy.maybeUpgrade("http://localhost.example.org/"))
    }

    @Test fun acceptsOnlyWebAddressesWithoutEmbeddedCredentials() {
        for (url in listOf("https://example.org/a", "http://localhost:8080/", "https://example.org/?q=a+b")) {
            assertTrue(url, policy.isWebAddress(url))
        }
        for (url in listOf("file:///test", "javascript:1", "content://test", "data:text/html,hello",
            "https://user:password@example.org", "https:///empty", "https://test@host")) {
            assertFalse(url, policy.isWebAddress(url))
        }
    }
}
