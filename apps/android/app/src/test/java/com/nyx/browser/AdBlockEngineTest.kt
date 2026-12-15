package com.nyx.browser

import com.nyx.browser.adblock.AdBlockEngine
import com.nyx.browser.adblock.AndroidRulesetV1
import com.nyx.browser.adblock.CosmeticDomainRules
import com.nyx.browser.adblock.DomainUtils
import com.nyx.browser.adblock.InMemoryShieldsPersistence
import com.nyx.browser.adblock.RequestTypeGuesser
import com.nyx.browser.adblock.RulesetJson
import com.nyx.browser.adblock.ShieldsLevel
import com.nyx.browser.adblock.ShieldsStore
import com.nyx.browser.adblock.UrlRule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import com.nyx.browser.adblock.AbpPattern
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AdBlockEngineTest {

    private fun createEngine(): AdBlockEngine {
        val ruleset = AndroidRulesetV1(
            version = 1,
            blockedDomains = listOf(
                "doubleclick.net",
                "googlesyndication.com",
                "adnxs.com"
            ),
            exceptionDomains = listOf(
                "googlevideo.com",
                "safe.doubleclick.net"
            ),
            urlRules = listOf(
                UrlRule(
                    pattern = "/api/stats/ads",
                    token = "stats",
                    domains = listOf("youtube.com", "music.youtube.com"),
                    resourceTypes = listOf("xhr", "other")
                ),
                UrlRule(
                    pattern = "/adserver/",
                    token = "adserver",
                    thirdParty = true
                ),
                UrlRule(
                    pattern = "/beacon.min.js",
                    token = "beacon",
                    thirdParty = true,
                    resourceTypes = listOf("script"),
                    strictOnly = true
                ),
                UrlRule(
                    pattern = "/adserver/allowed.js",
                    token = "adserver",
                    isException = true
                )
            ),
            cosmeticGlobal = listOf(".adsbygoogle", ".ad-banner"),
            cosmeticByDomain = mapOf(
                "youtube.com" to CosmeticDomainRules(
                    hide = listOf("ytd-ad-slot-renderer", ".ytp-ad-module"),
                    unhide = listOf(".ad-banner")
                ),
                "music.youtube.com" to CosmeticDomainRules(
                    hide = listOf("ytmusic-mealbar-promo-renderer"),
                    unhide = emptyList()
                )
            )
        )
        return AdBlockEngine(ruleset)
    }

    @Test
    fun blocksExactDomainAndSubdomains() {
        val engine = createEngine()

        val exact = engine.shouldBlock(
            requestUrl = "https://doubleclick.net/pixel.gif",
            pageUrl = "https://example.com",
            isForMainFrame = false
        )
        assertTrue(exact.blocked)

        val subdomain = engine.shouldBlock(
            requestUrl = "https://stats.g.doubleclick.net/collect?v=1",
            pageUrl = "https://example.com",
            isForMainFrame = false
        )
        assertTrue(subdomain.blocked)
    }

    @Test
    fun respectsDomainExceptionsAndNeverBlocksGooglevideo() {
        val engine = createEngine()

        val exceptionSub = engine.shouldBlock(
            requestUrl = "https://safe.doubleclick.net/ok.js",
            pageUrl = "https://example.com",
            isForMainFrame = false
        )
        assertFalse(exceptionSub.blocked)

        val youtubeStream = engine.shouldBlock(
            requestUrl = "https://rr3---sn-ab5l6nzy.googlevideo.com/videoplayback?expire=123",
            pageUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            isForMainFrame = false
        )
        assertFalse("googlevideo.com media streams must never be blocked", youtubeStream.blocked)
    }

    @Test
    fun matchesTokenIndexedUrlRulesWithDomainAndThirdPartyChecks() {
        val engine = createEngine()

        // Domain-scoped YouTube ad stats XHR
        val ytAdStats = engine.shouldBlock(
            requestUrl = "https://www.youtube.com/api/stats/ads?adformat=1",
            pageUrl = "https://www.youtube.com/watch?v=abc",
            isForMainFrame = false,
            requestHeaders = mapOf("Sec-Fetch-Dest" to "empty")
        )
        assertTrue(ytAdStats.blocked)

        // Same path on unrelated domain must NOT match
        val otherSite = engine.shouldBlock(
            requestUrl = "https://example.org/api/stats/ads",
            pageUrl = "https://example.org/page",
            isForMainFrame = false
        )
        assertFalse(otherSite.blocked)

        // Third-party rule matches cross-site, does NOT match first-party
        val thirdParty = engine.shouldBlock(
            requestUrl = "https://cdn.tracker-example.com/adserver/banner.js",
            pageUrl = "https://news.example.co.uk/story",
            isForMainFrame = false
        )
        assertTrue(thirdParty.blocked)

        val firstParty = engine.shouldBlock(
            requestUrl = "https://cdn.example.co.uk/adserver/banner.js",
            pageUrl = "https://news.example.co.uk/story",
            isForMainFrame = false
        )
        assertFalse(firstParty.blocked)

        // URL exception overrides URL block rule
        val urlException = engine.shouldBlock(
            requestUrl = "https://cdn.tracker-example.com/adserver/allowed.js",
            pageUrl = "https://news.example.co.uk/story",
            isForMainFrame = false
        )
        assertFalse(urlException.blocked)
    }

    @Test
    fun respectsShieldsLevels() {
        val engine = createEngine()

        val strictDecision = engine.shouldBlock(
            requestUrl = "https://analytics.thirdparty.io/beacon.min.js",
            pageUrl = "https://example.com",
            isForMainFrame = false,
            shieldsLevel = ShieldsLevel.STRICT
        )
        assertTrue(strictDecision.blocked)

        val standardDecision = engine.shouldBlock(
            requestUrl = "https://analytics.thirdparty.io/beacon.min.js",
            pageUrl = "https://example.com",
            isForMainFrame = false,
            shieldsLevel = ShieldsLevel.STANDARD
        )
        assertFalse(standardDecision.blocked)

        val offDecision = engine.shouldBlock(
            requestUrl = "https://doubleclick.net/ad.js",
            pageUrl = "https://example.com",
            isForMainFrame = false,
            shieldsLevel = ShieldsLevel.OFF
        )
        assertFalse(offDecision.blocked)
    }

    @Test
    fun buildsCosmeticCssWithSuffixMergeAndUnhide() {
        val engine = createEngine()

        val ytMusicCss = engine.getCosmeticCssForHost("music.youtube.com")
        assertTrue(ytMusicCss.contains(".adsbygoogle"))
        assertTrue(ytMusicCss.contains("ytd-ad-slot-renderer"))
        assertTrue(ytMusicCss.contains("ytmusic-mealbar-promo-renderer"))
        assertFalse(".ad-banner should be unhidden on youtube.com", ytMusicCss.contains(".ad-banner"))
        assertTrue(ytMusicCss.endsWith("{ display: none !important; }"))

        assertEquals("", engine.getCosmeticCssForHost("music.youtube.com", ShieldsLevel.OFF))
    }

    @Test
    fun cachesGlobalCosmeticCssAndInternsResourceTypes() {
        val engine = createEngine()
        val ruleset = engine.currentRuleset()

        val cssA = engine.getCosmeticCssForHost("example.com")
        val cssB = engine.getCosmeticCssForHost("another-site.org")
        assertEquals(".adsbygoogle, .ad-banner { display: none !important; }", ruleset.cosmeticGlobalCss)
        assertSame(ruleset.cosmeticGlobalCss, cssA)
        assertSame(cssA, cssB)

        val beaconRules = ruleset.blockIndex["beacon"]
        assertTrue(beaconRules != null && beaconRules.size == 1)
        assertEquals(listOf("script"), beaconRules!![0].rule.resourceTypes)

        // Domain with hide-only rules appends compact domain CSS without rebuilding global selectors
        val hideOnlyEngine = AdBlockEngine(
            AndroidRulesetV1(
                cosmeticGlobal = listOf(".global-ad"),
                cosmeticByDomain = mapOf(
                    "news.example.com" to CosmeticDomainRules(hide = listOf(".promo-box"))
                )
            )
        )
        val newsCss = hideOnlyEngine.getCosmeticCssForHost("news.example.com")
        assertTrue(newsCss.contains(".global-ad"))
        assertTrue(newsCss.contains(".promo-box"))
        assertTrue(newsCss.endsWith("{ display: none !important; }"))
    }

    @Test
    fun bundledAssetRulesetParsesCleanlyAndAllowsGooglevideo() {
        val assetFile = File("src/main/assets/adblock/ruleset.v1.json")
        assertTrue("Bundled ruleset.v1.json must exist", assetFile.exists())
        val raw = assetFile.inputStream().buffered().use { RulesetJson.decodeStream(it) }
        val engine = AdBlockEngine(raw)

        assertTrue(
            engine.shouldBlock(
                "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
                "https://example.com",
                false
            ).blocked
        )
        assertFalse(
            engine.shouldBlock(
                "https://rr1---sn-abc.googlevideo.com/videoplayback?id=1",
                "https://m.youtube.com/watch?v=123",
                false
            ).blocked
        )
    }

    @Test
    fun shieldsStoreAndDomainUtilsWorkInPureJvm() {
        val store = ShieldsStore(InMemoryShieldsPersistence())
        assertEquals(ShieldsLevel.STRICT, store.getLevelForHost("youtube.com"))
        store.setLevelForHost("youtube.com", ShieldsLevel.STANDARD)
        assertEquals(ShieldsLevel.STANDARD, store.getLevelForHost("YOUTUBE.COM"))
        store.setAllowlisted("example.com", true)
        assertTrue(store.isAllowlisted("example.com"))

        assertEquals("example.co.uk", DomainUtils.getRegistrableDomain("sub.news.example.co.uk"))
        assertEquals(RequestTypeGuesser.TYPE_SCRIPT, RequestTypeGuesser.guess("https://a.com/app.js?v=1", false))
    }

    @Test
    fun abpPatternSyntaxMatchesLikeUblockOrigin() {
        fun m(p: String, url: String) = AbpPattern.toRegex(p).matcher(url).find()
        assertTrue(m("||google-analytics.com^", "https://www.google-analytics.com/analytics.js"))
        assertTrue(m("||google-analytics.com^", "https://google-analytics.com"))
        assertFalse(m("||google-analytics.com^", "https://notgoogle-analytics.com/x"))
        assertFalse(m("||google-analytics.com^", "https://example.com/?u=google-analytics.com"))
        assertTrue(m("/ads/*/banner^", "https://x.com/ads/a/b/banner?x=1"))
        assertTrue(m("|https://ads.", "https://ads.example.com/"))
        assertFalse(m("|https://ads.", "https://x.com/?https://ads."))
        assertTrue(m(".gif|", "https://x.com/a.gif"))
        assertFalse(m(".gif|", "https://x.com/a.gif?x"))
    }

    @Test
    fun blockedResponseBodyFailsLikeANetworkError() {
        val stream = com.nyx.browser.adblock.BlockedInputStream()
        for (op in listOf<() -> Unit>({ stream.available() }, { stream.read() }, { stream.read(ByteArray(8), 0, 8) })) {
            var threw = false
            try {
                op()
            } catch (_: java.io.IOException) {
                threw = true
            }
            assertTrue("blocked body must fail so WebView raises net::ERR_FAILED", threw)
        }
    }

    @Test
    fun exceptionOnlyOverridesWhenSomethingBlocked() {
        val engine = AdBlockEngine(
            AndroidRulesetV1(
                blockedDomains = listOf("tracker.example"),
                urlRules = listOf(
                    UrlRule(pattern = "||cdn.example.org^", token = "cdn", isException = true),
                    UrlRule(pattern = "||ads.example.org^", token = "ads", thirdParty = true),
                    UrlRule(pattern = "||px.example.org^", token = "", excludedDomains = listOf("example.org"))
                )
            )
        )
        assertTrue(engine.shouldBlock("https://a.tracker.example/p", "https://site.test/", false).blocked)
        assertTrue(engine.shouldBlock("https://ads.example.org/x.js", "https://site.test/", false).blocked)
        assertFalse(engine.shouldBlock("https://ads.example.org/x.js", "https://www.example.org/", false).blocked)
        assertTrue(engine.shouldBlock("https://px.example.org/1.gif", "https://site.test/", false).blocked)
        assertFalse(engine.shouldBlock("https://px.example.org/1.gif", "https://www.example.org/", false).blocked)
        assertFalse(engine.shouldBlock("https://cdn.example.org/lib.js", "https://site.test/", false).blocked)
    }
}
