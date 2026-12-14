package com.nyx.browser

import com.nyx.browser.adblock.UrlCleaner
import com.nyx.browser.adblock.UrlCleanerRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class UrlCleanerTest {

    private fun createCleaner(): UrlCleaner {
        return UrlCleaner(
            UrlCleanerRules(
                globalPrefixes = listOf("utm_", "mc_"),
                global = listOf("fbclid", "gclid", "igshid"),
                scoped = mapOf(
                    "youtube.com" to listOf("si", "pp", "feature"),
                    "youtu.be" to listOf("si")
                ),
                exceptHosts = listOf("accounts.google.com")
            )
        )
    }

    @Test
    fun stripsGlobalPrefixesAndExactTrackingParamsPreservingOrderAndFragment() {
        val cleaner = createCleaner()
        val input = "https://example.com/article?id=42&utm_source=newsletter&UTM_MEDIUM=email&fbclid=abc123&page=2#section-3"
        val expected = "https://example.com/article?id=42&page=2#section-3"
        assertEquals(expected, cleaner.clean(input))
    }

    @Test
    fun stripsYouTubeScopedParamsSiAndPpOnSubdomains() {
        val cleaner = createCleaner()
        val input = "https://m.youtube.com/watch?v=dQw4w9WgXcQ&si=trackingToken&pp=ygUIdGVzdA%3D%3D&t=30s#comments"
        val expected = "https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=30s#comments"
        assertEquals(expected, cleaner.clean(input))

        // `si` on unrelated site must NOT be stripped
        val other = "https://example.com/search?si=keepme&q=hello"
        assertEquals(other, cleaner.clean(other))
    }

    @Test
    fun respectsExceptHosts() {
        val cleaner = createCleaner()
        val oauthUrl = "https://accounts.google.com/o/oauth2/auth?utm_source=app&fbclid=keep&client_id=123"
        assertEquals(oauthUrl, cleaner.clean(oauthUrl))
    }

    @Test
    fun removesQueryDelimiterWhenAllParamsStripped() {
        val cleaner = createCleaner()
        val input = "https://youtu.be/dQw4w9WgXcQ?si=xyz123#t=10"
        val expected = "https://youtu.be/dQw4w9WgXcQ#t=10"
        assertEquals(expected, cleaner.clean(input))
    }

    @Test
    fun returnsOriginalInstanceWhenUnchanged() {
        val cleaner = createCleaner()
        val cleanUrl = "https://example.com/docs?lang=en&version=2#top"
        assertSame(cleanUrl, cleaner.clean(cleanUrl))

        val noQuery = "https://example.com/about"
        assertSame(noQuery, cleaner.clean(noQuery))
    }
}
