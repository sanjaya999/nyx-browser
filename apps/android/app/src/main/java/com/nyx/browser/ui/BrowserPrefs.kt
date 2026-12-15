package com.nyx.browser.ui

import android.content.Context
import android.content.SharedPreferences
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import java.net.URLEncoder
import java.net.URLDecoder

enum class SearchEngine(val label: String, val homeUrl: String, private val queryPrefix: String) {
    DUCKDUCKGO("DuckDuckGo", "https://duckduckgo.com", "https://duckduckgo.com/?q="),
    GOOGLE("Google", "https://www.google.com", "https://www.google.com/search?q="),
    BRAVE("Brave Search", "https://search.brave.com", "https://search.brave.com/search?q="),
    STARTPAGE("Startpage", "https://www.startpage.com", "https://www.startpage.com/do/search?q="),
    BING("Bing", "https://www.bing.com", "https://www.bing.com/search?q=");

    fun searchUrl(query: String): String = queryPrefix + URLEncoder.encode(query, "UTF-8")

    companion object {
        fun fromName(name: String?): SearchEngine = entries.firstOrNull { it.name == name } ?: DUCKDUCKGO
    }
}

@Serializable
data class SavedPage(val url: String, val title: String, val time: Long)

/** Search engine, bookmarks and history (normal tabs only), persisted in SharedPreferences. */
class BrowserPrefs(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("nyx_browser_prefs", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val listSerializer = ListSerializer(SavedPage.serializer())
    private val lock = Any()

    private var bookmarksCache: MutableList<SavedPage>? = null
    private var historyCache: MutableList<SavedPage>? = null

    var searchEngine: SearchEngine
        get() = SearchEngine.fromName(prefs.getString(KEY_ENGINE, null))
        set(value) {
            prefs.edit().putString(KEY_ENGINE, value.name).apply()
        }

    var suggestionsEnabled: Boolean
        get() = prefs.getBoolean("suggestions", true)
        set(value) { prefs.edit().putBoolean("suggestions", value).apply() }

    var autofillEnabled: Boolean
        get() = prefs.getBoolean("autofill", true)
        set(value) { prefs.edit().putBoolean("autofill", value).apply() }

    var historyEnabled: Boolean
        get() = prefs.getBoolean("history_enabled", true)
        set(value) { prefs.edit().putBoolean("history_enabled", value).apply() }

    // ---- Bookmarks -------------------------------------------------------

    fun bookmarks(): List<SavedPage> = synchronized(lock) { loadBookmarks().toList() }

    fun isBookmarked(url: String): Boolean = synchronized(lock) { loadBookmarks().any { it.url == url } }

    /** Adds the page, or removes it if already bookmarked. Returns true if it is now bookmarked. */
    fun toggleBookmark(url: String, title: String): Boolean = synchronized(lock) {
        val list = loadBookmarks()
        val existing = list.indexOfFirst { it.url == url }
        val nowBookmarked = if (existing >= 0) {
            list.removeAt(existing)
            false
        } else {
            list.add(0, SavedPage(url, title.ifBlank { url }, System.currentTimeMillis()))
            true
        }
        save(KEY_BOOKMARKS, list)
        nowBookmarked
    }

    fun removeBookmark(url: String) = synchronized(lock) {
        val list = loadBookmarks()
        if (list.removeAll { it.url == url }) save(KEY_BOOKMARKS, list)
    }

    // ---- History ---------------------------------------------------------

    fun history(): List<SavedPage> = synchronized(lock) { loadHistory().toList() }

    fun recordVisit(url: String, title: String) {
        if (!historyEnabled || runCatching { android.net.Uri.parse(url).userInfo }.getOrNull() != null) return
        if (!url.startsWith("http://") && !url.startsWith("https://")) return
        synchronized(lock) {
            val list = loadHistory()
            if (list.firstOrNull()?.url == url) {
                // Same page again (title update / reload): refresh it in place.
                list[0] = SavedPage(url, title.ifBlank { list[0].title }, System.currentTimeMillis())
            } else {
                list.removeAll { it.url == url }
                list.add(0, SavedPage(url, title.ifBlank { url }, System.currentTimeMillis()))
                while (list.size > MAX_HISTORY) list.removeAt(list.size - 1)
            }
            save(KEY_HISTORY, list)
        }
    }

    fun clearHistory() = synchronized(lock) {
        loadHistory().clear()
        prefs.edit().remove(KEY_HISTORY).apply()
    }

    fun suggestions(input: String): List<SavedPage> {
        if (!suggestionsEnabled) return emptyList()
        return matchingPages(bookmarks() + history(), input)
    }

    // ---- Storage ---------------------------------------------------------

    private fun loadBookmarks(): MutableList<SavedPage> =
        bookmarksCache ?: decode(KEY_BOOKMARKS).also { bookmarksCache = it }

    private fun loadHistory(): MutableList<SavedPage> =
        historyCache ?: decode(KEY_HISTORY).also { historyCache = it }

    private fun decode(key: String): MutableList<SavedPage> {
        val raw = prefs.getString(key, null) ?: return ArrayList()
        return try {
            json.decodeFromString(listSerializer, raw).toMutableList()
        } catch (_: Exception) {
            ArrayList()
        }
    }

    private fun save(key: String, list: List<SavedPage>) {
        prefs.edit().putString(key, json.encodeToString(listSerializer, list)).apply()
    }

    companion object {
        fun matchingPages(pages: List<SavedPage>, input: String): List<SavedPage> {
            val query = input.trim()
            return pages.asSequence().distinctBy { it.url }.filter {
                it.title.contains(query, true) || it.url.contains(query, true) ||
                    runCatching { URLDecoder.decode(it.url, "UTF-8").contains(query, true) }.getOrDefault(false)
            }.sortedByDescending { it.time }.take(5).toList()
        }

        private const val KEY_ENGINE = "search_engine"
        private const val KEY_BOOKMARKS = "bookmarks_v1"
        private const val KEY_HISTORY = "history_v1"
        private const val MAX_HISTORY = 500
    }
}
