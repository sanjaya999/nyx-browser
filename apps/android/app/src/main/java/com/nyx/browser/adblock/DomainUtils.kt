package com.nyx.browser.adblock

import java.net.URI
import java.util.Locale

object DomainUtils {

    private val MULTI_PART_SUFFIXES = hashSetOf(
        "co.uk", "org.uk", "gov.uk", "ac.uk", "me.uk", "net.uk",
        "com.au", "net.au", "org.au", "edu.au", "gov.au",
        "co.jp", "ne.jp", "or.jp", "go.jp", "ac.jp",
        "com.br", "net.br", "org.br", "gov.br",
        "co.in", "net.in", "org.in", "gov.in",
        "co.nz", "net.nz", "org.nz",
        "co.kr", "or.kr", "go.kr",
        "co.za", "org.za", "gov.za",
        "com.cn", "net.cn", "org.cn", "gov.cn",
        "com.tw", "org.tw", "gov.tw",
        "com.hk", "org.hk", "gov.hk",
        "com.sg", "org.sg", "gov.sg",
        "com.mx", "org.mx", "gob.mx",
        "com.tr", "org.tr", "gov.tr",
        "com.ar", "org.ar", "gov.ar",
        "com.ua", "org.ua", "gov.ua",
        "com.pl", "net.pl", "org.pl",
        "co.id", "or.id", "go.id",
        "co.il", "org.il", "gov.il",
        "co.th", "or.th", "go.th",
        "com.my", "org.my", "gov.my",
        "com.ph", "org.ph", "gov.ph",
        "com.vn", "org.vn", "gov.vn",
        "com.eg", "org.eg", "gov.eg",
        "com.sa", "org.sa", "gov.sa",
        "appspot.com", "blogspot.com", "github.io", "pages.dev", "vercel.app", "netlify.app"
    )

    fun normalizeHost(host: String?): String {
        if (host.isNullOrBlank()) return ""
        var h = host.trim().lowercase(Locale.ROOT)
        if (h.startsWith("[") && h.endsWith("]")) {
            h = h.substring(1, h.length - 1)
        }
        while (h.endsWith(".")) {
            h = h.substring(0, h.length - 1)
        }
        return h
    }

    fun extractHost(url: String?): String {
        if (url.isNullOrBlank()) return ""
        return try {
            val uri = URI(url)
            val host = uri.host
            if (!host.isNullOrBlank()) {
                normalizeHost(host)
            } else {
                extractHostFallback(url)
            }
        } catch (_: Exception) {
            extractHostFallback(url)
        }
    }

    private fun extractHostFallback(url: String): String {
        val schemeIdx = url.indexOf("://")
        val start = if (schemeIdx >= 0) schemeIdx + 3 else 0
        var end = url.length
        for (i in start until url.length) {
            val c = url[i]
            if (c == '/' || c == '?' || c == '#') {
                end = i
                break
            }
        }
        var authority = url.substring(start, end)
        val atIdx = authority.lastIndexOf('@')
        if (atIdx >= 0) authority = authority.substring(atIdx + 1)
        if (authority.startsWith("[")) {
            val closeIdx = authority.indexOf(']')
            if (closeIdx > 0) return normalizeHost(authority.substring(1, closeIdx))
        }
        val colonIdx = authority.indexOf(':')
        if (colonIdx >= 0) authority = authority.substring(0, colonIdx)
        return normalizeHost(authority)
    }

    fun getRegistrableDomain(host: String?): String {
        val normalized = normalizeHost(host)
        if (normalized.isEmpty() || isIpAddress(normalized)) return normalized
        val parts = normalized.split('.')
        if (parts.size <= 2) return normalized
        val lastTwo = "${parts[parts.size - 2]}.${parts[parts.size - 1]}"
        return if (MULTI_PART_SUFFIXES.contains(lastTwo) && parts.size >= 3) {
            "${parts[parts.size - 3]}.$lastTwo"
        } else {
            lastTwo
        }
    }

    fun isThirdParty(requestHost: String?, pageHost: String?): Boolean {
        val reqNorm = normalizeHost(requestHost)
        val pageNorm = normalizeHost(pageHost)
        if (reqNorm.isEmpty() || pageNorm.isEmpty()) return false
        if (reqNorm == pageNorm) return false
        return getRegistrableDomain(reqNorm) != getRegistrableDomain(pageNorm)
    }

    fun matchesDomainOrSubdomain(host: String, domain: String): Boolean {
        val h = normalizeHost(host)
        val d = normalizeHost(domain)
        if (h.isEmpty() || d.isEmpty()) return false
        return h == d || (h.length > d.length && h.endsWith(d) && h[h.length - d.length - 1] == '.')
    }

    /**
     * Right-to-left label walk to check if `host` or any of its parent domains
     * is present in `domainSet` in O(labels) time without regex or list scans.
     */
    fun matchesAnySuffix(host: String, domainSet: Set<String>): Boolean {
        if (host.isEmpty() || domainSet.isEmpty()) return false
        if (domainSet.contains(host)) return true
        var idx = host.indexOf('.')
        while (idx != -1 && idx + 1 < host.length) {
            val candidate = host.substring(idx + 1)
            if (domainSet.contains(candidate)) return true
            idx = host.indexOf('.', idx + 1)
        }
        return false
    }

    /**
     * Collects all matching suffixes from most general to most specific (or exact)
     * in a map keyed by domain.
     */
    fun <T> collectSuffixMatches(host: String, domainMap: Map<String, T>): List<T> {
        if (host.isEmpty() || domainMap.isEmpty()) return emptyList()
        val matches = ArrayList<T>(2)
        // Walk from root-most suffix down to exact host so specific rules can override general ones
        val candidates = ArrayList<String>(4)
        candidates.add(host)
        var idx = host.indexOf('.')
        while (idx != -1 && idx + 1 < host.length) {
            candidates.add(host.substring(idx + 1))
            idx = host.indexOf('.', idx + 1)
        }
        for (i in candidates.size - 1 downTo 0) {
            domainMap[candidates[i]]?.let { matches.add(it) }
        }
        return matches
    }

    /** `www.google.co.uk` -> `www.google` (host without its public suffix), or null. */
    fun hostWithoutPublicSuffix(host: String): String? {
        val h = normalizeHost(host)
        if (h.isEmpty() || isIpAddress(h)) return null
        val reg = getRegistrableDomain(h)
        val firstDot = reg.indexOf('.')
        if (firstDot <= 0) return null
        val suffixLen = reg.length - firstDot - 1
        val stripped = h.substring(0, h.length - suffixLen - 1)
        return stripped.ifEmpty { null }
    }

    /** True when `host` equals `domain` or is a subdomain of it. */
    fun isSameOrSubdomain(host: String, domain: String): Boolean =
        host == domain || (host.length > domain.length && host.endsWith(domain) && host[host.length - domain.length - 1] == '.')

    /**
     * Match a source host against an ABP domain entry: `example.com` (host or
     * subdomain) or entity `example.*` (any public suffix). Mirrors adblock-core.
     */
    fun hostMatchesDomainEntry(host: String, entry: String): Boolean {
        if (entry.endsWith(".*")) {
            val stripped = hostWithoutPublicSuffix(host) ?: return false
            return isSameOrSubdomain(stripped, entry.substring(0, entry.length - 2))
        }
        return isSameOrSubdomain(host, entry)
    }

    /** Keys of `cosmeticByDomain` that apply to `host` (hostnames and `entity.*`). */
    fun cosmeticKeysForHost(host: String): List<String> {
        val keys = ArrayList<String>(8)
        var h = host
        while (true) {
            keys.add(h)
            val dot = h.indexOf('.')
            if (dot == -1) break
            h = h.substring(dot + 1)
        }
        var s = hostWithoutPublicSuffix(host)
        while (s != null) {
            keys.add("$s.*")
            val dot = s.indexOf('.')
            s = if (dot == -1) null else s.substring(dot + 1)
        }
        return keys
    }

    fun isIpAddress(host: String): Boolean {
        val h = normalizeHost(host)
        if (h.isEmpty()) return false
        return parseIpv4(h) != null || isIpv6(h)
    }

    fun isLocalOrPrivateHost(host: String?): Boolean {
        val h = normalizeHost(host)
        if (h.isEmpty()) return true
        if (h == "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")) {
            return true
        }
        // Single-label hostnames (e.g. intranet, router)
        if (!h.contains('.') && !h.contains(':')) {
            return true
        }

        val ipv4 = parseIpv4(h)
        if (ipv4 != null) {
            val a = ipv4[0]
            val b = ipv4[1]
            // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
            if (a == 0 || a == 10 || a == 127) return true
            // 169.254.0.0/16 (link-local)
            if (a == 169 && b == 254) return true
            // 172.16.0.0/12
            if (a == 172 && b in 16..31) return true
            // 192.168.0.0/16
            if (a == 192 && b == 168) return true
            // 100.64.0.0/10 (CGNAT)
            if (a == 100 && b in 64..127) return true
            return false
        }

        if (isIpv6(h)) {
            if (h == "::1" || h == "::" || h == "0:0:0:0:0:0:0:1") return true
            val lower = h.lowercase(Locale.ROOT)
            // fc00::/7 (fc.. or fd..) Unique Local Address
            if (lower.startsWith("fc") || lower.startsWith("fd")) return true
            // fe80::/10 Link-local (fe80..febf)
            if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true
            // IPv4-mapped ::ffff:127.0.0.1 etc.
            if (lower.startsWith("::ffff:")) {
                return isLocalOrPrivateHost(lower.removePrefix("::ffff:"))
            }
            return false
        }

        return false
    }

    private fun parseIpv4(host: String): IntArray? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val octets = IntArray(4)
        for (i in 0 until 4) {
            val part = parts[i]
            if (part.isEmpty() || part.length > 3) return null
            val v = part.toIntOrNull() ?: return null
            if (v !in 0..255) return null
            octets[i] = v
        }
        return octets
    }

    private fun isIpv6(host: String): Boolean {
        if (!host.contains(':')) return false
        for (c in host) {
            val ok = c == ':' || c == '.' || (c in '0'..'9') || (c in 'a'..'f') || (c in 'A'..'F')
            if (!ok) return false
        }
        return true
    }
}
