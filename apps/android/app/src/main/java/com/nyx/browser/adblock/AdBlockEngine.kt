package com.nyx.browser.adblock

import android.webkit.WebResourceResponse
import java.io.IOException
import java.io.InputStream
import java.util.Collections
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.regex.Pattern

data class BlockDecision(
    val blocked: Boolean,
    val reason: String? = null,
    val resourceType: String = RequestTypeGuesser.TYPE_OTHER
)

/**
 * Compact, allocation-free set of hostnames stored as a sorted array of 64-bit
 * hashes (~8 bytes per domain instead of ~100 bytes for a HashSet<String>).
 * A 64-bit collision across a few hundred thousand entries is astronomically
 * unlikely (~1e-9), so a hit is treated as a match.
 */
class DomainHashSet private constructor(private val hashes: LongArray) {

    val size: Int get() = hashes.size

    /** True if `host` or any parent domain of it is in the set (O(labels * log n)). */
    fun containsHostOrParent(host: String): Boolean {
        if (hashes.isEmpty() || host.isEmpty()) return false
        var start = 0
        while (true) {
            if (java.util.Arrays.binarySearch(hashes, hashRange(host, start)) >= 0) return true
            val dot = host.indexOf('.', start)
            if (dot == -1) return false
            start = dot + 1
        }
    }

    companion object {
        val EMPTY = DomainHashSet(LongArray(0))

        fun of(domains: Collection<String>): DomainHashSet {
            val arr = LongArray(domains.size)
            var n = 0
            for (d in domains) {
                val h = DomainUtils.normalizeHost(d)
                if (h.isNotEmpty()) arr[n++] = hashRange(h, 0)
            }
            val sorted = arr.copyOf(n)
            sorted.sort()
            // Deduplicate in place.
            var w = 0
            for (i in sorted.indices) {
                if (w == 0 || sorted[w - 1] != sorted[i]) sorted[w++] = sorted[i]
            }
            return DomainHashSet(if (w == sorted.size) sorted else sorted.copyOf(w))
        }

        /** FNV-1a 64 over host[start..] followed by a murmur3 fmix64 finalizer. */
        internal fun hashRange(s: String, start: Int): Long {
            var h = -0x340d631b7bdddcdbL // FNV offset basis
            for (i in start until s.length) {
                h = h xor s[i].code.toLong()
                h *= 0x100000001b3L
            }
            h = h xor (h ushr 33)
            h *= -0xae502812aa7333L
            h = h xor (h ushr 33)
            h *= -0x3b314601e57a13adL
            h = h xor (h ushr 33)
            return h
        }
    }
}

/** A urlRule with its type mask precomputed and its RegExp compiled lazily. */
class CompiledUrlRule(val rule: UrlRule, val typeMask: Int) {
    @Volatile private var compiled = false
    @Volatile private var regex: Pattern? = null

    fun pattern(): Pattern? {
        if (!compiled) {
            regex = try {
                AbpPattern.toRegex(rule.pattern)
            } catch (_: Exception) {
                null // invalid pattern: the rule never applies
            }
            compiled = true
        }
        return regex
    }
}

/** ABP pattern -> java.util.regex (mirror of adblock-core `patternToRegExp`). */
object AbpPattern {
    private const val SEPARATOR = "(?:[^a-z0-9_.%-]|$)"
    private const val HOST_ANCHOR = "^[a-z][a-z0-9+.-]*://(?:[^/?#@]*@)?(?:[^/?#]*\\.)?"

    fun toRegex(pattern: String): Pattern {
        val sb = StringBuilder(pattern.length + 48)
        var i = 0
        var end = pattern.length
        if (pattern.startsWith("||")) {
            sb.append(HOST_ANCHOR)
            i = 2
        } else if (pattern.startsWith("|")) {
            sb.append('^')
            i = 1
        }
        var endAnchor = false
        if (end > i && pattern.endsWith("|")) {
            end--
            endAnchor = true
        }
        while (i < end) {
            when (val ch = pattern[i]) {
                '*' -> sb.append(".*")
                '^' -> sb.append(SEPARATOR)
                '.', '+', '?', '$', '{', '}', '(', ')', '|', '[', ']', '\\', '/' -> sb.append('\\').append(ch)
                else -> sb.append(ch)
            }
            i++
        }
        if (endAnchor) sb.append('$')
        return Pattern.compile(sb.toString())
    }
}

class CompiledRuleset(
    val version: Int,
    val blockedDomains: DomainHashSet,
    val exceptionDomains: HashSet<String>,
    val blockIndex: Map<String, List<CompiledUrlRule>>,
    val exceptionIndex: Map<String, List<CompiledUrlRule>>,
    val cosmeticGlobal: List<String>,
    val cosmeticGlobalCss: String,
    val cosmeticByDomain: Map<String, CosmeticDomainRules>,
    val urlCleanerRules: UrlCleanerRules,
    val httpsFirstRules: HttpsFirstRules
) {
    val urlRuleCount: Int
        get() = blockIndex.values.sumOf { it.size } + exceptionIndex.values.sumOf { it.size }

    companion object {
        internal const val COSMETIC_HIDE_SUFFIX = " { display: none !important; }"

        // Canonical resource-type bits (mirror of adblock-core TYPE_BITS).
        const val T_SCRIPT = 1 shl 0
        const val T_IMAGE = 1 shl 1
        const val T_STYLESHEET = 1 shl 2
        const val T_XHR = 1 shl 3
        const val T_SUBDOCUMENT = 1 shl 4
        const val T_MEDIA = 1 shl 5
        const val T_FONT = 1 shl 6
        const val T_OBJECT = 1 shl 7
        const val T_PING = 1 shl 8
        const val T_WEBSOCKET = 1 shl 9
        const val T_OTHER = 1 shl 10
        const val T_DOCUMENT = 1 shl 11

        fun typeBit(raw: String?): Int = when ((raw ?: "other").lowercase(Locale.ROOT)) {
            "script" -> T_SCRIPT
            "image", "img" -> T_IMAGE
            "stylesheet", "css" -> T_STYLESHEET
            "xmlhttprequest", "xhr", "fetch" -> T_XHR
            "subdocument", "sub_frame", "frame" -> T_SUBDOCUMENT
            "media" -> T_MEDIA
            "font" -> T_FONT
            "object" -> T_OBJECT
            "ping", "beacon" -> T_PING
            "websocket" -> T_WEBSOCKET
            "document", "main_frame" -> T_DOCUMENT
            "other" -> T_OTHER
            else -> 0 // unknown names set no bit, so they never match
        }

        private fun exactHashCapacity(expectedSize: Int): Int {
            if (expectedSize <= 0) return 0
            return (expectedSize / 0.75f).toInt() + 1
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
                else -> normalized.also { it.trimToSize() }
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
                else -> cleaned.also { it.trimToSize() }
            }
        }

        private fun freeze(map: HashMap<String, ArrayList<CompiledUrlRule>>): Map<String, List<CompiledUrlRule>> {
            val out = HashMap<String, List<CompiledUrlRule>>(exactHashCapacity(map.size))
            for ((k, bucket) in map) {
                out[k] = if (bucket.size == 1) Collections.singletonList(bucket[0]) else bucket.also { it.trimToSize() }
            }
            return out
        }

        fun compile(raw: AndroidRulesetV1): CompiledRuleset {
            val blocked = DomainHashSet.of(raw.blockedDomains)

            val exceptions = HashSet<String>(exactHashCapacity(raw.exceptionDomains.size))
            for (d in raw.exceptionDomains) {
                val n = DomainUtils.normalizeHost(d)
                if (n.isNotEmpty()) exceptions.add(n)
            }

            val blockMap = HashMap<String, ArrayList<CompiledUrlRule>>()
            val exceptionMap = HashMap<String, ArrayList<CompiledUrlRule>>()
            for (rule in raw.urlRules) {
                var mask = 0
                for (t in rule.resourceTypes) mask = mask or typeBit(t)
                val normalized = rule.copy(
                    pattern = rule.pattern.lowercase(Locale.ROOT),
                    token = rule.token.lowercase(Locale.ROOT),
                    domains = compactDomainList(rule.domains),
                    excludedDomains = compactDomainList(rule.excludedDomains)
                )
                val target = if (rule.isException) exceptionMap else blockMap
                target.getOrPut(normalized.token) { ArrayList(2) }.add(CompiledUrlRule(normalized, mask))
            }

            // Deduplicate and pre-join global cosmetic CSS once per ruleset compilation.
            val globalSeen = LinkedHashSet<String>(exactHashCapacity(raw.cosmeticGlobal.size))
            for (selector in raw.cosmeticGlobal) {
                val trimmed = selector.trim()
                if (trimmed.isNotEmpty()) globalSeen.add(trimmed)
            }
            val cosmeticGlobal: List<String> = if (globalSeen.isEmpty()) emptyList() else ArrayList(globalSeen)
            val cosmeticGlobalCss = if (cosmeticGlobal.isEmpty()) "" else cosmeticGlobal.joinToString(", ") + COSMETIC_HIDE_SUFFIX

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
                blockIndex = freeze(blockMap),
                exceptionIndex = freeze(exceptionMap),
                cosmeticGlobal = cosmeticGlobal,
                cosmeticGlobalCss = cosmeticGlobalCss,
                cosmeticByDomain = cosmeticByDomain,
                urlCleanerRules = raw.effectiveUrlCleaner,
                httpsFirstRules = raw.httpsFirst
            )
        }

        /** `[a-z0-9]{3,}` runs of the lower-cased URL, in order (mirror of adblock-core `tokenizeUrl`). */
        internal fun tokenize(text: String): List<String> {
            val tokens = ArrayList<String>(12)
            var start = -1
            for (i in 0..text.length) {
                val c = if (i < text.length) text[i] else ' '
                if ((c in 'a'..'z') || (c in '0'..'9')) {
                    if (start == -1) start = i
                } else if (start != -1) {
                    if (i - start >= 3) tokens.add(text.substring(start, i))
                    start = -1
                }
            }
            return tokens
        }
    }
}

/**
 * Network + cosmetic filtering engine. Matching semantics mirror
 * `packages/adblock-core/src/match-android.ts` (the reference implementation
 * validated by `test/vectors/adblock-match.json`):
 *  1. blocked = host (or a parent) in blockedDomains, OR a block urlRule matches.
 *  2. If blocked and (host in exceptionDomains OR an exception urlRule matches) -> allowed.
 */
class AdBlockEngine(
    initialRuleset: AndroidRulesetV1? = AndroidRulesetV1()
) {
    private val compiledRef = AtomicReference(CompiledRuleset.compile(initialRuleset ?: AndroidRulesetV1()))
    private val readyLatch = CountDownLatch(if (initialRuleset == null) 1 else 0)
    private val tabBlockedCounts = ConcurrentHashMap<String, AtomicInteger>()

    fun updateRuleset(raw: AndroidRulesetV1) {
        compiledRef.set(CompiledRuleset.compile(raw))
        readyLatch.countDown()
    }

    /** Unblock any requests waiting for the first ruleset, even if loading failed. */
    fun markReady() = readyLatch.countDown()

    fun updateRulesetFromJson(json: String) {
        updateRuleset(RulesetJson.decode(json))
    }

    fun currentRuleset(): CompiledRuleset = compiledRef.get()

    private fun awaitReady() {
        if (readyLatch.count == 0L) return
        try {
            readyLatch.await(READY_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
    }

    fun shouldBlock(
        requestUrl: String,
        pageUrl: String?,
        isForMainFrame: Boolean,
        requestHeaders: Map<String, String> = emptyMap(),
        shieldsLevel: ShieldsLevel = ShieldsLevel.STRICT,
        /** Canonical type when the caller already knows it (tests / parity vectors). */
        resourceTypeOverride: String? = null
    ): BlockDecision {
        if (shieldsLevel == ShieldsLevel.OFF) return BlockDecision(blocked = false)

        val resourceType = resourceTypeOverride ?: RequestTypeGuesser.guess(requestUrl, isForMainFrame, requestHeaders)

        // Never block top-level documents: a blocked page is worse than an ad.
        if (isForMainFrame) return BlockDecision(blocked = false, resourceType = resourceType)

        val lowerUrl = requestUrl.lowercase(Locale.ROOT)
        if (!lowerUrl.startsWith("http://") && !lowerUrl.startsWith("https://") &&
            !lowerUrl.startsWith("ws://") && !lowerUrl.startsWith("wss://")
        ) {
            return BlockDecision(blocked = false, resourceType = resourceType)
        }

        val reqHost = DomainUtils.extractHost(lowerUrl)
        if (reqHost.isEmpty()) return BlockDecision(blocked = false, resourceType = resourceType)

        awaitReady()
        val ruleset = compiledRef.get()
        val ctx = MatchContext(lowerUrl, reqHost, CompiledRuleset.typeBit(resourceType), pageUrl, shieldsLevel)
        val tokens = CompiledRuleset.tokenize(lowerUrl)

        var reason: String? = null
        if (ruleset.blockedDomains.containsHostOrParent(reqHost)) {
            reason = "domain:$reqHost"
        } else {
            val hit = findRule(ruleset.blockIndex, tokens, ctx)
            if (hit != null) reason = "url:${hit.rule.pattern}"
        }
        if (reason == null) return BlockDecision(blocked = false, resourceType = resourceType)

        if (DomainUtils.matchesAnySuffix(reqHost, ruleset.exceptionDomains)) {
            return BlockDecision(blocked = false, reason = "exception-domain", resourceType = resourceType)
        }
        val ex = findRule(ruleset.exceptionIndex, tokens, ctx)
        if (ex != null) {
            return BlockDecision(blocked = false, reason = "exception-url:${ex.rule.pattern}", resourceType = resourceType)
        }
        return BlockDecision(blocked = true, reason = reason, resourceType = resourceType)
    }

    /** Per-request state; source host / party computed only when a rule needs them. */
    private class MatchContext(
        val lowerUrl: String,
        val host: String,
        val typeBit: Int,
        val pageUrl: String?,
        val shieldsLevel: ShieldsLevel
    ) {
        private var srcComputed = false
        private var src: String = ""
        private var partyComputed = false
        private var party: Boolean? = null

        fun srcHost(): String {
            if (!srcComputed) {
                src = DomainUtils.extractHost(pageUrl)
                srcComputed = true
            }
            return src
        }

        /** true = third-party, false = first-party (or a document), null = unknown. */
        fun thirdParty(): Boolean? {
            if (!partyComputed) {
                party = when {
                    typeBit == CompiledRuleset.T_DOCUMENT -> false
                    srcHost().isEmpty() -> null
                    else -> DomainUtils.getRegistrableDomain(host) != DomainUtils.getRegistrableDomain(srcHost())
                }
                partyComputed = true
            }
            return party
        }
    }

    private fun findRule(
        index: Map<String, List<CompiledUrlRule>>,
        tokens: List<String>,
        ctx: MatchContext
    ): CompiledUrlRule? {
        if (index.isEmpty()) return null
        var visited: ArrayList<List<CompiledUrlRule>>? = null
        for (t in tokens) {
            val bucket = index[t] ?: continue
            if (visited == null) {
                visited = ArrayList(4)
            } else if (visited.any { it === bucket }) {
                continue // token repeated in the URL
            }
            visited.add(bucket)
            for (c in bucket) if (ruleApplies(c, ctx)) return c
        }
        index[""]?.let { wildcard -> for (c in wildcard) if (ruleApplies(c, ctx)) return c }
        return null
    }

    private fun ruleApplies(c: CompiledUrlRule, ctx: MatchContext): Boolean {
        val r = c.rule
        if (r.strictOnly && ctx.shieldsLevel != ShieldsLevel.STRICT) return false
        if (r.resourceTypes.isNotEmpty()) {
            if ((c.typeMask and ctx.typeBit) == 0) return false
        } else if (ctx.typeBit == CompiledRuleset.T_DOCUMENT) {
            return false
        }
        if (r.thirdParty != null && r.thirdParty != ctx.thirdParty()) return false
        if (r.domains.isNotEmpty()) {
            val src = ctx.srcHost()
            if (src.isEmpty()) return false
            if (r.domains.none { DomainUtils.hostMatchesDomainEntry(src, it) }) return false
        }
        if (r.excludedDomains.isNotEmpty()) {
            val src = ctx.srcHost()
            if (src.isNotEmpty() && r.excludedDomains.any { DomainUtils.hostMatchesDomainEntry(src, it) }) return false
        }
        val re = c.pattern() ?: return false
        return re.matcher(ctx.lowerUrl).find()
    }

    fun getCosmeticCssForHost(host: String?, shieldsLevel: ShieldsLevel = ShieldsLevel.STRICT): String {
        if (shieldsLevel == ShieldsLevel.OFF) return ""
        val ruleset = compiledRef.get()
        val normalized = DomainUtils.normalizeHost(host)
        if (normalized.isEmpty()) return ruleset.cosmeticGlobalCss

        val domainRulesList = ArrayList<CosmeticDomainRules>(4)
        for (key in DomainUtils.cosmeticKeysForHost(normalized)) {
            ruleset.cosmeticByDomain[key]?.let { domainRulesList.add(it) }
        }
        if (domainRulesList.isEmpty()) {
            // Fast path (~95% of sites): zero-allocation reuse of pre-joined global cosmetic CSS.
            return ruleset.cosmeticGlobalCss
        }

        val hasUnhide = domainRulesList.any { it.unhide.isNotEmpty() }
        if (!hasUnhide) {
            val domainHide = LinkedHashSet<String>(8)
            for (rules in domainRulesList) domainHide.addAll(rules.hide)
            if (domainHide.isEmpty()) return ruleset.cosmeticGlobalCss
            val domainCss = domainHide.joinToString(", ") + CompiledRuleset.COSMETIC_HIDE_SUFFIX
            return if (ruleset.cosmeticGlobalCss.isEmpty()) domainCss else "${ruleset.cosmeticGlobalCss}\n$domainCss"
        }

        val hideSet = LinkedHashSet<String>(ruleset.cosmeticGlobal.size + 16)
        hideSet.addAll(ruleset.cosmeticGlobal)
        for (rules in domainRulesList) hideSet.addAll(rules.hide)
        for (rules in domainRulesList) for (unhide in rules.unhide) hideSet.remove(unhide)

        if (hideSet.isEmpty()) return ""
        return hideSet.joinToString(", ") + CompiledRuleset.COSMETIC_HIDE_SUFFIX
    }

    fun incrementBlockedCount(tabId: String): Int =
        tabBlockedCounts.getOrPut(tabId) { AtomicInteger(0) }.incrementAndGet()

    fun getBlockedCount(tabId: String): Int = tabBlockedCounts[tabId]?.get() ?: 0

    fun resetBlockedCount(tabId: String) {
        tabBlockedCounts[tabId]?.set(0)
    }

    fun removeTabCounter(tabId: String) {
        tabBlockedCounts.remove(tabId)
    }

    /**
     * Response for a blocked request. Its body stream fails on first access,
     * which makes Chromium abort the load with net::ERR_FAILED: the page sees
     * a real network error (fetch() rejects, <img>/<script> fire onerror),
     * exactly like uBlock Origin / Brave, instead of an empty "success" that
     * ad scripts and adblock tests treat as loaded.
     */
    fun createBlockedResponse(resourceType: String = RequestTypeGuesser.TYPE_OTHER): WebResourceResponse {
        val mimeType = when (resourceType) {
            RequestTypeGuesser.TYPE_SCRIPT -> "application/javascript"
            RequestTypeGuesser.TYPE_STYLESHEET -> "text/css"
            RequestTypeGuesser.TYPE_IMAGE -> "image/gif"
            else -> "text/plain"
        }
        return WebResourceResponse(mimeType, "utf-8", BlockedInputStream())
    }

    companion object {
        private const val READY_TIMEOUT_MS = 6_000L
    }
}

/** Body of a blocked response: fails on first access so Chromium aborts with net::ERR_FAILED. */
internal class BlockedInputStream : InputStream() {
    override fun available(): Int = throw IOException(MESSAGE)
    override fun read(): Int = throw IOException(MESSAGE)
    override fun read(b: ByteArray, off: Int, len: Int): Int = throw IOException(MESSAGE)
    override fun skip(n: Long): Long = throw IOException(MESSAGE)

    private companion object {
        const val MESSAGE = "Blocked by Nyx Shields"
    }
}
