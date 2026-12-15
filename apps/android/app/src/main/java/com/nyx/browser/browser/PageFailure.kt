package com.nyx.browser.browser

import android.webkit.WebViewClient

enum class PageFailure(val title: String, val advice: String) {
    OFFLINE("You’re offline", "Check Wi-Fi or mobile data, then try again."),
    DNS("Site not found", "Check the spelling of the address. If it’s correct, try another network."),
    TIMEOUT("The site took too long", "The server may be busy. Check your connection or try again in a moment."),
    CONNECTION("Couldn’t connect", "The server may be unavailable. Check the address or try again later."),
    CERTIFICATE("Connection isn’t private", "Nyx couldn’t verify this site’s certificate. Check your device clock and the site address before trying again."),
    UNSAFE("Unsafe site blocked", "Safe Browsing flagged this page. Go back to keep your information safe."),
    NOT_FOUND("Page not found", "The link may be outdated or the page may have moved. Check the address or go back."),
    SERVER("The site is having trouble", "The server couldn’t complete your request. Try again in a few minutes."),
    REDIRECT("Too many redirects", "The site keeps sending you between pages. Check the address or try again later."),
    BLOCKED("Connection blocked", "Nyx needs a secure connection. Check the address and use HTTPS."),
    OTHER("Page couldn’t load", "Check your connection and the web address, then try again.");

    companion object {
        fun network(code: Int, offline: Boolean) = when {
            code == WebViewClient.ERROR_FAILED_SSL_HANDSHAKE -> CERTIFICATE
            offline -> OFFLINE
            code == WebViewClient.ERROR_HOST_LOOKUP -> DNS
            code == WebViewClient.ERROR_TIMEOUT -> TIMEOUT
            code == WebViewClient.ERROR_CONNECT -> CONNECTION
            code == WebViewClient.ERROR_REDIRECT_LOOP -> REDIRECT
            code == WebViewClient.ERROR_UNSAFE_RESOURCE -> UNSAFE
            else -> OTHER
        }

        fun http(status: Int) = when (status) {
            404, 410 -> NOT_FOUND
            408, 504 -> TIMEOUT
            500, 502, 503 -> SERVER
            else -> null
        }
    }
}
