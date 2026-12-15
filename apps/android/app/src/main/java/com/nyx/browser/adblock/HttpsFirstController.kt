package com.nyx.browser.adblock

import java.net.URI

/** The transport policy is independent of ad blocking and downloaded filter data. */
class HttpsFirstController {
    fun isWebAddress(raw: String): Boolean {
        val uri = runCatching { URI(raw) }.getOrNull() ?: return false
        return (uri.scheme.equals("https", true) || uri.scheme.equals("http", true)) &&
            !uri.rawAuthority.isNullOrBlank() && uri.rawUserInfo == null &&
            !uri.rawAuthority.contains('@') && !uri.rawAuthority.contains('%') &&
            !uri.rawAuthority.startsWith(':')
    }

    fun maybeUpgrade(url: String): String {
        if (!url.startsWith("http://", ignoreCase = true)) return url
        val host = runCatching { URI(url).host }.getOrNull()
        if (host.equals("localhost", true) || host == "127.0.0.1") return url
        return "https://" + url.substring(7)
    }
}
