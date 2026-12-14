package com.nyx.browser.adblock

import java.util.Locale

object RequestTypeGuesser {

    const val TYPE_DOCUMENT = "document"
    const val TYPE_SUBDOCUMENT = "subdocument"
    const val TYPE_SCRIPT = "script"
    const val TYPE_STYLESHEET = "stylesheet"
    const val TYPE_IMAGE = "image"
    const val TYPE_FONT = "font"
    const val TYPE_MEDIA = "media"
    const val TYPE_XHR = "xhr"
    const val TYPE_OTHER = "other"

    fun guess(
        url: String,
        isForMainFrame: Boolean,
        headers: Map<String, String> = emptyMap()
    ): String {
        if (isForMainFrame) return TYPE_DOCUMENT

        val secFetchDest = findHeader(headers, "Sec-Fetch-Dest")?.lowercase(Locale.ROOT)
        if (!secFetchDest.isNullOrEmpty()) {
            when (secFetchDest) {
                "document" -> return TYPE_DOCUMENT
                "iframe", "frame", "embed", "object" -> return TYPE_SUBDOCUMENT
                "script", "worker", "sharedworker", "serviceworker" -> return TYPE_SCRIPT
                "style" -> return TYPE_STYLESHEET
                "image" -> return TYPE_IMAGE
                "font" -> return TYPE_FONT
                "audio", "video", "track" -> return TYPE_MEDIA
                "empty" -> return TYPE_XHR
            }
        }

        val accept = findHeader(headers, "Accept")?.lowercase(Locale.ROOT)
        if (!accept.isNullOrEmpty()) {
            when {
                accept.contains("text/css") -> return TYPE_STYLESHEET
                accept.contains("image/") -> return TYPE_IMAGE
                accept.contains("font/") -> return TYPE_FONT
                accept.contains("audio/") || accept.contains("video/") -> return TYPE_MEDIA
                accept.contains("application/json") -> return TYPE_XHR
                accept.contains("text/html") && !accept.contains("*/*") -> return TYPE_SUBDOCUMENT
            }
        }

        val path = extractPathLower(url)
        val dotIdx = path.lastIndexOf('.')
        if (dotIdx != -1 && dotIdx + 1 < path.length) {
            return when (path.substring(dotIdx + 1)) {
                "js", "mjs", "cjs" -> TYPE_SCRIPT
                "css" -> TYPE_STYLESHEET
                "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif", "bmp" -> TYPE_IMAGE
                "woff", "woff2", "ttf", "otf", "eot" -> TYPE_FONT
                "mp4", "webm", "m3u8", "mpd", "mp3", "m4a", "ogg", "opus", "aac", "flac", "wav", "ts" -> TYPE_MEDIA
                "json", "xml" -> TYPE_XHR
                else -> TYPE_OTHER
            }
        }

        return TYPE_OTHER
    }

    private fun findHeader(headers: Map<String, String>, name: String): String? {
        headers[name]?.let { return it }
        for ((k, v) in headers) {
            if (k.equals(name, ignoreCase = true)) return v
        }
        return null
    }

    private fun extractPathLower(url: String): String {
        var end = url.length
        val qIdx = url.indexOf('?')
        if (qIdx in 0 until end) end = qIdx
        val hIdx = url.indexOf('#')
        if (hIdx in 0 until end) end = hIdx
        val schemeIdx = url.indexOf("://")
        val pathStart = if (schemeIdx >= 0) {
            val slash = url.indexOf('/', schemeIdx + 3)
            if (slash in 0 until end) slash else end
        } else {
            0
        }
        return url.substring(pathStart, end).lowercase(Locale.ROOT)
    }
}
