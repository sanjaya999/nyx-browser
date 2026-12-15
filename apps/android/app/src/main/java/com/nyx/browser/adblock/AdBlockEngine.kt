package com.nyx.browser.adblock

import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.util.Collections
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

data class BlockDecision(
    val blocked: Boolean,
    val reason: String? = null,
    val resourceType: String = RequestTypeGuesser.TYPE_OTHER
)

class CompiledRuleset(
    val version: Int,
    val blockedDomains: HashSet<String>,
    val exceptionDomains: HashSet<String>,
    val tokenIndex: Map<String, List<UrlRule>>,
    val fallbackUrlRules: List<UrlRule>,
    val cosmeticGlobal: List<String>,
    val cosmeticGlobalCss: String,
    val cosmeticByDomain: Map<String, CosmeticDomainRules>,
    val urlCleanerRules: UrlCleanerRules,
    val httpsFirstRules: HttpsFirstRules
) {
    companion object {
        internal const val COSMETIC_HIDE_SUFFIX = " { display: none !important; }"

        private fun exactHashCapacity(expectedSize: Int): Int {
            if (expectedSize <= 0) return 0
            return (expectedSize / 0.75f).toInt() + 1
        }

        private fun internResourceType(raw: String): String {
            return when (val lower = raw.lowercase(Locale.ROOT)) {
                RequestTypeGuesser.TYPE_DOCUMENT -> RequestTypeGuesser.TYPE_DOCUMENT
                RequestTypeGuesser.TYPE_SUBDOCUMENT -> RequestTypeGuesser.TYPE_SUBDOCUMENT
                RequestTypeGuesser.TYPE_SCRIPT -> RequestTypeGuesser.TYPE_SCRIPT
                RequestTypeGuesser.TYPE_STYLESHEET -> RequestTypeGuesser.TYPE_STYLESHEET
                RequestTypeGuesser.TYPE_IMAGE -> RequestTypeGuesser.TYPE_IMAGE
                RequestTypeGuesser.TYPE_FONT -> RequestTypeGuesser.TYPE_FONT
                RequestTypeGuesser.TYPE_MEDIA -> RequestTypeGuesser.TYPE_MEDIA
                RequestTypeGuesser.TYPE_XHR -> RequestTypeGuesser.TYPE_XHR
                RequestTypeGuesser.TYPE_OTHER -> RequestTypeGuesser.TYPE_OTHER
                else -> lower.intern()
            }
        }

        private fun compactDomainList(items: List<String>): List<String> {
            if (items.isEmpty()) return emptyList()
            val normalized = ArrayList<String>(items.size)
            for (d in items) {
                val n = DomainUtils.normalizeHost(d)
                if (n.isNotEmpty()) normalized.add(n)
            }
            return when (normalized.size) {
                0 -> emptyList()
                1 -> Collections.singletonList(normalized[0])
                else -> {
                    normalized.trimToSize()
                    normalized
                }
            }
        }

        private fun compactStringList(items: List<String>): List<String> {
            if (items.isEmpty()) return emptyList()
            val cleaned = ArrayList<String>(items.size)
            for (item in items) {
                val trimmed = item.trim()
                if (trimmed.isNotEmpty()) cleaned.add(trimmed)
            }
            return when (cleaned.size) {
                0 -> emptyList()
                1 -> Collections.singletonList(cleaned[0])
                else -> {
                    cleaned.trimToSize()
                    cleaned
                }
            }
        }

        fun compile(raw: AndroidRulesetV1): CompiledRuleset {
            val blocked = HashSet<String>(exactHashCapacity(raw.blockedDomains.size))
            for (d in raw.blockedDomains) {
                val n = DomainUtils.normalizeHost(d)
                if (n.isNotEmpty()) blocked.add(n)
            }

            val exceptions = HashSet<String>(exactHashCapacity(raw.exceptionDomains.size))
            for (d in raw.exceptionDomains) {
                val n = DomainUtils.normalizeHost(d)
                if (n.isNotEmpty()) exceptions.add(n)
            }

            val resourceTypesPool = HashMap<List<String>, List<String>>(16)
            fun compactResourceTypes(rawTypes: List<String>): List<String> {
                if (rawTypes.isEmpty()) return emptyList()
                val interned: List<String> = if (rawTypes.size == 1) {
                    Collections.singletonList(internResourceType(rawTypes[0]))
                } else {
                    ArrayList<String>(rawTypes.size).apply {
                        for (t in rawTypes) add(internResourceType(t))
                    }
                }
                return resourceTypesPool.getOrPut(interned) { interned }
            }

            val tokenMap = HashMap<String, ArrayList<UrlRule>>(exactHashCapacity(raw.urlRules.size))
            val fallback = ArrayList<UrlRule>()
            for (rule in raw.urlRules) {
                val lowerPattern = rule.pattern.lowercase(Locale.ROOT)
                val lowerToken = rule.token.lowercase(Locale.ROOT)
                val normalizedRule = rule.copy(
                    pattern = lowerPattern,
                    token = lowerToken,
                    domains = compactDomainList(rule.domains),
                    notDomains = compactDomainList(rule.notDomains),
                    resourceTypes = compactResourceTypes(rule.resourceTypes)
                )
                val token = lowerToken.ifEmpty { extractBestToken(lowerPattern) }
                if (token.length >= 3) {
                    tokenMap.getOrPut(token) { ArrayList(2) }.add(normalizedRule)
                } else {
                    fallback.add(normalizedRule)
                }
            }

            // Tightly size the token index and replace 1-element buckets with singleton lists.
            val tokenIndex = HashMap<String, List<UrlRule>>(exactHashCapacity(tokenMap.size))
            for ((k, bucket) in tokenMap) {
                tokenIndex[k] = if (bucket.size == 1) {
                    Collections.singletonList(bucket[0])
                } else {
                    bucket.trimToSize()
                    bucket
                }
            }
            val compactFallback: List<UrlRule> = when (fallback.size) {
                0 -> emptyList()
                1 -> Collections.singletonList(fallback[0])
                else -> {
                    fallback.trimToSize()
                    fallback
                }
            }

            // Deduplicate and pre-join global cosmetic CSS once per ruleset compilation.
            val globalSeen = LinkedHashSet<String>(exactHashCapacity(raw.cosmeticGlobal.size))
            for (selector in raw.cosmeticGlobal) {
                val trimmed = selector.trim()
                if (trimmed.isNotEmpty()) globalSeen.add(trimmed)
            }
            val cosmeticGlobal: List<String> = if (globalSeen.isEmpty()) {
                emptyList()
            } else {
                ArrayList(globalSeen)
            }
            val cosmeticGlobalCss: String = if (cosmeticGlobal.isEmpty()) {
                ""
            } else {
                cosmeticGlobal.joinToString(", ") + COSMETIC_HIDE_SUFFIX
            }

            val cosmeticByDomain = HashMap<String, CosmeticDomainRules>(exactHashCapacity(raw.cosmeticByDomain.size))
            for ((domain, rules) in raw.cosmeticByDomain) {
                val n = DomainUtils.normalizeHost(domain)
                if (n.isNotEmpty()) {
                    val hide = compactStringList(rules.hide)
                    val unhide = compactStringList(rules.unhide)
                    if (hide.isNotEmpty() || unhide.isNotEmpty()) {
                        cosmeticByDomain[n] = CosmeticDomainRules(hide = hide, unhide = unhide)
                    }
                }
            }

            return CompiledRuleset(
                version = raw.version,
                blockedDomains = blocked,
                exceptionDomains = exceptions,
                tokenIndex = tokenIndex,
                fallbackUrlRules = compactFallback,
                cosmeticGlobal = cosmeticGlobal,
                cosmeticGlobalCss = cosmeticGlobalCss,
                cosmeticByDomain = cosmeticByDomain,
                urlCleanerRules = raw.urlCleaner,
                httpsFirstRules = raw.httpsFirst
            )
        }

        internal fun tokenize(text: String): List<String> {
            val tokens = ArrayList<String>(12)
            var start = -1
            for (i in text.indices) {
                val c = text[i]
                val isTokenChar = (c in 'a'..'z') || (c in '0'..'9') || c == '_'
                if (isTokenChar) {
                    if (start == -1) start = i
                } else if (start != -1) {
                    if (i - start >= 3) {
                        tokens.add(text.substring(start, i))
                    }
                    start = -1
                }
            }
            if (start != -1 && text.length - start >= 3) {
                tokens.add(text.substring(start))
            }
            return tokens
        }

        private fun extractBestToken(pattern: String): String {
            var best = ""
            for (t in tokenize(pattern)) {
                if (t == "http" || t == "https" || t == "www" || t == "com" || t == "net" || t == "org") {
                    continue
                }
                if (t.length > best.length) best = t
            }
            return best
        }
    }
}

class AdBlockEngine(
    initialRuleset: AndroidRulesetV1 = AndroidRulesetV1()
) {
    private val compiledRef = AtomicReference(CompiledRuleset.compile(initialRuleset))
    private val tabBlockedCounts = ConcurrentHashMap<String, AtomicInteger>()

    fun updateRuleset(raw: AndroidRulesetV1) {
        compiledRef.set(CompiledRuleset.compile(raw))
    }

    fun updateRulesetFromJson(json: String) {
        updateRuleset(RulesetJson.decode(json))
    }

    fun currentRuleset(): CompiledRuleset = compiledRef.get()

    fun shouldBlock(
        requestUrl: String,
        pageUrl: String?,
        isForMainFrame: Boolean,
        requestHeaders: Map<String, String> = emptyMap(),
        shieldsLevel: ShieldsLevel = ShieldsLevel.STRICT
    ): BlockDecision {
        if (shieldsLevel == ShieldsLevel.OFF) {
            return BlockDecision(blocked = false)
        }

        val resourceType = RequestTypeGuesser.guess(requestUrl, isForMainFrame, requestHeaders)

        // Never block top-level main frame documents via subresource domain/URL rules
        if (isForMainFrame) {
            return BlockDecision(blocked = false, resourceType = resourceType)
        }

        val lowerUrl = requestUrl.lowercase(Locale.ROOT)
        if (!lowerUrl.startsWith("http://") && !lowerUrl.startsWith("https://")) {
            return BlockDecision(blocked = false, resourceType = resourceType)
        }

        val ruleset = compiledRef.get()
        val reqHost = DomainUtils.extractHost(lowerUrl)
        if (reqHost.isEmpty()) {
            return BlockDecision(blocked = false, resourceType = resourceType)
        }

        val pageHost = DomainUtils.extractHost(pageUrl)
        val isThirdParty = DomainUtils.isThirdParty(reqHost, pageHost)

        // 1. Check domain-level exceptions first (e.g., googlevideo.com, ytimg.com)
        if (DomainUtils.matchesAnySuffix(reqHost, ruleset.exceptionDomains)) {
            return BlockDecision(blocked = false, reason = "exception-domain", resourceType = resourceType)
        }

        // 2. Collect candidate URL rules lazily from inverted token index + fallback
        var candidateRules: ArrayList<UrlRule>? = null
        var seen: HashSet<UrlRule>? = null
        val tokens = CompiledRuleset.tokenize(lowerUrl)
        for (token in tokens) {
            val list = ruleset.tokenIndex[token] ?: continue
            if (candidateRules == null) {
                candidateRules = ArrayList(8)
                seen = HashSet(8)
            }
            for (rule in list) {
                if (seen!!.add(rule)) {
                    candidateRules.add(rule)
                }
            }
        }
        if (ruleset.fallbackUrlRules.isNotEmpty()) {
            if (candidateRules == null) {
                candidateRules = ArrayList(ruleset.fallbackUrlRules.size)
                seen = HashSet(ruleset.fallbackUrlRules.size)
            }
            for (rule in ruleset.fallbackUrlRules) {
                if (seen!!.add(rule)) {
                    candidateRules.add(rule)
                }
            }
        }

        // 2a. URL exception rules override everything
        if (candidateRules != null) {
            for (rule in candidateRules) {
                if (rule.isException && matchesUrlRule(rule, lowerUrl, pageHost, isThirdParty, resourceType, shieldsLevel)) {
                    return BlockDecision(blocked = false, reason = "exception-url:${rule.pattern}", resourceType = resourceType)
                }
            }
        }

        // 3. Domain/subdomain suffix match (O(labels) HashSet lookup)
        if (DomainUtils.matchesAnySuffix(reqHost, ruleset.blockedDomains)) {
            return BlockDecision(blocked = true, reason = "domain:$reqHost", resourceType = resourceType)
        }

        // 4. URL blocking rules
        if (candidateRules != null) {
            for (rule in candidateRules) {
                if (!rule.isException && matchesUrlRule(rule, lowerUrl, pageHost, isThirdParty, resourceType, shieldsLevel)) {
                    return BlockDecision(blocked = true, reason = "url:${rule.pattern}", resourceType = resourceType)
                }
            }
        }

        return BlockDecision(blocked = false, resourceType = resourceType)
    }

    private fun matchesUrlRule(
        rule: UrlRule,
        lowerUrl: String,
        pageHost: String,
        isThirdParty: Boolean,
        resourceType: String,
        shieldsLevel: ShieldsLevel
    ): Boolean {
        if (rule.strictOnly && shieldsLevel != ShieldsLevel.STRICT) return false
        if (rule.thirdParty != null && rule.thirdParty != isThirdParty) return false
        if (rule.resourceTypes.isNotEmpty() && !rule.resourceTypes.contains(resourceType)) return false

        if (rule.domains.isNotEmpty()) {
            if (pageHost.isEmpty()) return false
            val matched = rule.domains.any { DomainUtils.matchesDomainOrSubdomain(pageHost, it) }
            if (!matched) return false
        }
        if (rule.notDomains.isNotEmpty() && pageHost.isNotEmpty()) {
            val excluded = rule.notDomains.any { DomainUtils.matchesDomainOrSubdomain(pageHost, it) }
            if (excluded) return false
        }

        return lowerUrl.contains(rule.pattern)
    }

    fun getCosmeticCssForHost(host: String?, shieldsLevel: ShieldsLevel = ShieldsLevel.STRICT): String {
        if (shieldsLevel == ShieldsLevel.OFF) return ""
        val ruleset = compiledRef.get()
        val normalized = DomainUtils.normalizeHost(host)

        if (normalized.isEmpty()) {
            return ruleset.cosmeticGlobalCss
        }

        val domainRulesList = DomainUtils.collectSuffixMatches(normalized, ruleset.cosmeticByDomain)
        if (domainRulesList.isEmpty()) {
            // Fast path (~95% of sites): zero-allocation reuse of pre-joined global cosmetic CSS.
            return ruleset.cosmeticGlobalCss
        }

        val hasUnhide = domainRulesList.any { it.unhide.isNotEmpty() }
        if (!hasUnhide) {
            val domainHide = LinkedHashSet<String>(8)
            for (rules in domainRulesList) {
                domainHide.addAll(rules.hide)
            }
            if (domainHide.isEmpty()) {
                return ruleset.cosmeticGlobalCss
            }
            val domainCss = domainHide.joinToString(", ") + CompiledRuleset.COSMETIC_HIDE_SUFFIX
            return if (ruleset.cosmeticGlobalCss.isEmpty()) {
                domainCss
            } else {
                "${ruleset.cosmeticGlobalCss}\n$domainCss"
            }
        }

        val hideSet = LinkedHashSet<String>(ruleset.cosmeticGlobal.size + 16)
        hideSet.addAll(ruleset.cosmeticGlobal)
        for (rules in domainRulesList) {
            hideSet.addAll(rules.hide)
        }
        for (rules in domainRulesList) {
            for (unhide in rules.unhide) {
                hideSet.remove(unhide)
            }
        }

        if (hideSet.isEmpty()) return ""
        return hideSet.joinToString(", ") + CompiledRuleset.COSMETIC_HIDE_SUFFIX
    }

    fun incrementBlockedCount(tabId: String): Int {
        return tabBlockedCounts.getOrPut(tabId) { AtomicInteger(0) }.incrementAndGet()
    }

    fun getBlockedCount(tabId: String): Int {
        return tabBlockedCounts[tabId]?.get() ?: 0
    }

    fun resetBlockedCount(tabId: String) {
        tabBlockedCounts[tabId]?.set(0)
    }

    fun removeTabCounter(tabId: String) {
        tabBlockedCounts.remove(tabId)
    }

    fun createBlockedResponse(resourceType: String = RequestTypeGuesser.TYPE_OTHER): WebResourceResponse {
        val (mimeType, statusCode, reasonPhrase) = when (resourceType) {
            RequestTypeGuesser.TYPE_SCRIPT -> Triple("application/javascript", 200, "OK")
            RequestTypeGuesser.TYPE_STYLESHEET -> Triple("text/css", 200, "OK")
            RequestTypeGuesser.TYPE_IMAGE -> Triple("image/gif", 204, "No Content")
            else -> Triple("text/plain", 204, "No Content")
        }
        return WebResourceResponse(
            mimeType,
            "utf-8",
            statusCode,
            reasonPhrase,
            BLOCKED_RESPONSE_HEADERS,
            ByteArrayInputStream(EMPTY_BYTES)
        )
    }

    companion object {
        private val BLOCKED_RESPONSE_HEADERS = mapOf("X-Nyx-Blocked" to "1")
        private val EMPTY_BYTES = ByteArray(0)
    }
}
