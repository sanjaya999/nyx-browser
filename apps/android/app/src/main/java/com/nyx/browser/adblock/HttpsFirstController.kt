package com.nyx.browser.adblock

import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

class HttpsFirstController(
    rules: HttpsFirstRules = HttpsFirstRules(),
    private val clockMs: () -> Long = { System.currentTimeMillis() }
) {
    @Volatile private var neverUpgradeHosts: HashSet<String> =
        rules.neverUpgrade.mapTo(HashSet()) { DomainUtils.normalizeHost(it) }

    /** Swap in rules loaded after startup (the bundled ruleset loads off the main thread). */
    fun update(rules: HttpsFirstRules) {
        neverUpgradeHosts = rules.neverUpgrade.mapTo(HashSet()) { DomainUtils.normalizeHost(it) }
    }

    /** Hosts that failed HTTPS or redirected back to HTTP during this session. */
    private val fallbackHosts: MutableSet<String> = ConcurrentHashMap.newKeySet()

    /** Tracks recent upgrade timestamps per host to detect HTTP -> HTTPS -> HTTP redirect loops. */
    private val recentUpgrades = ConcurrentHashMap<String, Long>()

    fun maybeUpgrade(url: String): String {
        val lower = url.lowercase(Locale.ROOT)
        if (!lower.startsWith("http://")) return url

        val host = DomainUtils.extractHost(url)
        if (host.isEmpty()) return url

        if (shouldBypass(host)) return url

        val now = clockMs()
        val lastUpgrade = recentUpgrades[host]
        if (lastUpgrade != null && (now - lastUpgrade) <= LOOP_WINDOW_MS) {
            // We just upgraded this host moments ago and landed back on HTTP -> redirect loop!
            fallbackHosts.add(host)
            recentUpgrades.remove(host)
            return url
        }

        recentUpgrades[host] = now
        return "https://" + url.substring("http://".length)
    }

    fun recordHttpsFailure(urlOrHost: String) {
        val host = if (urlOrHost.contains("://")) {
            DomainUtils.extractHost(urlOrHost)
        } else {
            DomainUtils.normalizeHost(urlOrHost)
        }
        if (host.isNotEmpty()) {
            fallbackHosts.add(host)
            recentUpgrades.remove(host)
        }
    }

    fun wasRecentlyUpgraded(urlOrHost: String): Boolean {
        val host = if (urlOrHost.contains("://")) {
            DomainUtils.extractHost(urlOrHost)
        } else {
            DomainUtils.normalizeHost(urlOrHost)
        }
        if (host.isEmpty()) return false
        val ts = recentUpgrades[host] ?: return false
        return (clockMs() - ts) <= FAILURE_GRACE_WINDOW_MS
    }

    fun isFallbackHost(host: String): Boolean {
        return fallbackHosts.contains(DomainUtils.normalizeHost(host))
    }

    fun downgradeToHttp(httpsUrl: String): String {
        return if (httpsUrl.lowercase(Locale.ROOT).startsWith("https://")) {
            "http://" + httpsUrl.substring("https://".length)
        } else {
            httpsUrl
        }
    }

    fun clearSessionFallbacks() {
        fallbackHosts.clear()
        recentUpgrades.clear()
    }

    private fun shouldBypass(host: String): Boolean {
        if (DomainUtils.isLocalOrPrivateHost(host)) return true
        if (fallbackHosts.contains(host)) return true
        if (DomainUtils.matchesAnySuffix(host, neverUpgradeHosts)) return true
        return false
    }

    companion object {
        private const val LOOP_WINDOW_MS = 10_000L
        private const val FAILURE_GRACE_WINDOW_MS = 30_000L
    }
}
