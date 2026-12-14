package com.nyx.browser.media

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@Serializable
data class MediaState(
    val tabId: String = "",
    val playing: Boolean = false,
    val paused: Boolean = false,
    val hasMedia: Boolean = false,
    val title: String = "",
    val artist: String = "",
    val album: String = "",
    val artworkUrl: String = "",
    val duration: Long = 0L,
    val position: Long = 0L,
    val url: String = ""
) {
    companion object {
        private val json = Json {
            ignoreUnknownKeys = true
            coerceInputValues = true
            isLenient = true
        }

        fun fromJson(raw: String, tabId: String): MediaState? {
            return try {
                val root = json.parseToJsonElement(raw).jsonObject
                if (root.containsKey("playbackState")) {
                    val pb = root["playbackState"]?.jsonPrimitive?.contentOrNull ?: "none"
                    val playing = pb == "playing"
                    val paused = pb == "paused"
                    val hasMedia = playing || paused || root["mediaKind"]?.jsonPrimitive?.contentOrNull != null
                    val md = root["metadata"] as? JsonObject
                    val title = md?.get("title")?.jsonPrimitive?.contentOrNull ?: ""
                    val artist = md?.get("artist")?.jsonPrimitive?.contentOrNull ?: ""
                    val album = md?.get("album")?.jsonPrimitive?.contentOrNull ?: ""
                    val artworkUrl = try {
                        md?.get("artwork")?.jsonArray?.firstOrNull()?.jsonObject?.get("src")?.jsonPrimitive?.contentOrNull ?: ""
                    } catch (_: Exception) {
                        ""
                    }
                    val durationSec = root["duration"]?.jsonPrimitive?.doubleOrNull ?: 0.0
                    val positionSec = root["position"]?.jsonPrimitive?.doubleOrNull ?: 0.0
                    val pageUrl = root["pageUrl"]?.jsonPrimitive?.contentOrNull ?: ""
                    MediaState(
                        tabId = tabId,
                        playing = playing,
                        paused = paused,
                        hasMedia = hasMedia,
                        title = title,
                        artist = artist,
                        album = album,
                        artworkUrl = artworkUrl,
                        duration = (durationSec * 1000.0).toLong().coerceAtLeast(0L),
                        position = (positionSec * 1000.0).toLong().coerceAtLeast(0L),
                        url = pageUrl
                    )
                } else {
                    json.decodeFromString(serializer(), raw).copy(tabId = tabId)
                }
            } catch (_: Exception) {
                null
            }
        }
    }
}
