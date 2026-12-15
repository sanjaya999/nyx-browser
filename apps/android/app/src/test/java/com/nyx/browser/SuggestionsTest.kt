package com.nyx.browser

import com.nyx.browser.ui.BrowserPrefs
import com.nyx.browser.ui.SavedPage
import org.junit.Assert.assertEquals
import org.junit.Test

class SuggestionsTest {
    @Test fun matchesLocalTitlesAndUrlsAndLimitsRecentResults() {
        val pages = (1L..10L).map { SavedPage("https://example.org/$it", "Visit $it", it) }
        assertEquals(pages.takeLast(5).reversed(), BrowserPrefs.matchingPages(pages + pages, "EXAMPLE"))
        assertEquals(listOf(pages[3]), BrowserPrefs.matchingPages(pages, "visit 4"))
        assertEquals(emptyList<SavedPage>(), BrowserPrefs.matchingPages(pages, "unrelated"))
    }
}
