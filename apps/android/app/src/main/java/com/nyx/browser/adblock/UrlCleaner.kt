package com.nyx.browser.adblock

import java.util.Locale

class UrlCleaner(
    rules: UrlCleanerRules = UrlCleanerRules()
) {
    private class State(rules: UrlCleanerRules) {
        val globalPrefixes: List<String> = rules.globalPrefixes.map { it.lowercase(Locale.ROOT) }
        val globalExact: HashSet<String> = rules.global.mapTo(HashSet()) { it.lowercase(Locale.ROOT) }
        val scopedByHost: Map<String, Set<String>> = rules.scoped.entries.associate { (host, params) ->
            DomainUtils.normalizeHost(host) to params.mapTo(HashSet()) { it.lowercase(Locale.ROOT) }
        }
        val exceptHosts: HashSet<String> = rules.exceptHosts.mapTo(HashSet()) { DomainUtils.normalizeHost(it) }
    }

    @Volatile private var state = State(rules)
    private val globalPrefixes get() = state.globalPrefixes
    private val globalExact get() = state.globalExact
    private val scopedByHost get() = state.scopedByHost
    private val exceptHosts get() = state.exceptHosts

    /** Swap in rules loaded after startup (the bundled ruleset loads off the main thread). */
    fun update(rules: UrlCleanerRules) {
        state = State(rules)
    }

    fun clean(url: String): String {
        val qIdx = url.indexOf('?')
        if (qIdx == -1) return url

        val host = DomainUtils.extractHost(url)
        if (host.isEmpty()) return url
        if (DomainUtils.matchesAnySuffix(host, exceptHosts)) return url

        val hashIdx = url.indexOf('#', qIdx + 1)
        val base = url.substring(0, qIdx)
        val query = if (hashIdx == -1) url.substring(qIdx + 1) else url.substring(qIdx + 1, hashIdx)
        val fragment = if (hashIdx == -1) "" else url.substring(hashIdx)

        if (query.isEmpty()) return url

        val scopedMatches = DomainUtils.collectSuffixMatches(host, scopedByHost)
        val parts = query.split('&')
        val kept = ArrayList<String>(parts.size)
        var changed = false

        for (part in parts) {
            if (part.isEmpty()) {
                kept.add(part)
                continue
            }
            val eqIdx = part.indexOf('=')
            val rawName = if (eqIdx == -1) part else part.substring(0, eqIdx)
            val lowerName = rawName.lowercase(Locale.ROOT)

            if (shouldStrip(lowerName, scopedMatches)) {
                changed = true
            } else {
                kept.add(part)
            }
        }

        if (!changed) return url

        return if (kept.isEmpty()) {
            base + fragment
        } else {
            base + "?" + kept.joinToString("&") + fragment
        }
    }

    private fun shouldStrip(lowerName: String, scopedMatches: List<Set<String>>): Boolean {
        if (globalExact.contains(lowerName)) return true
        for (prefix in globalPrefixes) {
            if (lowerName.startsWith(prefix)) return true
        }
        for (scopedSet in scopedMatches) {
            if (scopedSet.contains(lowerName)) return true
        }
        return false
    }
}
