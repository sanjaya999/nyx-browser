package com.nyx.browser

import android.webkit.WebViewClient
import com.nyx.browser.browser.PageFailure
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PageFailureTest {
    @Test fun differentiatesNetworkAndServerProblems() {
        assertEquals(PageFailure.DNS, PageFailure.network(WebViewClient.ERROR_HOST_LOOKUP, false))
        assertEquals(PageFailure.OFFLINE, PageFailure.network(WebViewClient.ERROR_HOST_LOOKUP, true))
        assertEquals(PageFailure.CERTIFICATE, PageFailure.network(WebViewClient.ERROR_FAILED_SSL_HANDSHAKE, true))
        assertEquals(PageFailure.TIMEOUT, PageFailure.http(504))
        assertEquals(PageFailure.NOT_FOUND, PageFailure.http(404))
        assertEquals(PageFailure.SERVER, PageFailure.http(503))
        assertNull(PageFailure.http(200))
        assertNull(PageFailure.http(401))
    }
}
