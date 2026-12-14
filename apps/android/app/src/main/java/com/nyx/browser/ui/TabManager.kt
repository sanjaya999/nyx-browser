package com.nyx.browser.ui

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.nyx.browser.adblock.AdBlockEngine
import com.nyx.browser.adblock.HttpsFirstController
import com.nyx.browser.adblock.ShieldsStore
import com.nyx.browser.adblock.UrlCleaner
import com.nyx.browser.browser.InjectableScripts
import com.nyx.browser.browser.NyxWebChromeClient
import com.nyx.browser.browser.NyxWebView
import com.nyx.browser.browser.NyxWebViewClient
import com.nyx.browser.media.MediaPlaybackService
import com.nyx.browser.media.MediaState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.net.URLEncoder
import java.util.UUID

data class BrowserTab(
    val id: String,
    val webView: NyxWebView,
    @Volatile var url: String = TabManager.DEFAULT_HOME_URL,
    @Volatile var title: String = "New Tab",
    @Volatile var progress: Int = 100,
    @Volatile var isLoading: Boolean = false,
    @Volatile var blockedCount: Int = 0,
    @Volatile var mediaState: MediaState = MediaState(tabId = id)
) {
    val isAudible: Boolean
        get() = mediaState.playing
}

data class TabSnapshot(
    val tabs: List<BrowserTab>,
    val activeTabId: String?,
    val activeMediaState: MediaState?
)

class TabManager(
    private val appContext: Context,
    private val adBlockEngine: AdBlockEngine,
    private val shieldsStore: ShieldsStore,
    private val urlCleaner: UrlCleaner,
    private val httpsFirstController: HttpsFirstController,
    private val injectableScripts: InjectableScripts
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val tabs = mutableListOf<BrowserTab>()
    private var activeTabId: String? = null
    private var activeMediaTabId: String? = null

    var onFullscreenEnter: ((View, WebChromeClient.CustomViewCallback) -> Unit)? = null
    var onFullscreenExit: (() -> Unit)? = null

    private val _state = MutableStateFlow(TabSnapshot(emptyList(), null, null))
    val state: StateFlow<TabSnapshot> = _state.asStateFlow()

    fun ensureAtLeastOneTab(): BrowserTab {
        val existing = getActiveTab()
        if (existing != null) return existing
        return createTab(DEFAULT_HOME_URL, select = true)
    }

    fun createTab(initialUrl: String = DEFAULT_HOME_URL, select: Boolean = true): BrowserTab {
        val tabId = UUID.randomUUID().toString()
        val webView = NyxWebView(appContext).apply {
            keepAliveInBackground = shieldsStore.isBackgroundAudioEnabled()
        }

        val tab = BrowserTab(
            id = tabId,
            webView = webView,
            url = initialUrl
        )

        injectableScripts.installOnWebView(webView)
        installMediaBridge(tabId, webView)

        webView.webViewClient = NyxWebViewClient(
            tabId = tabId,
            adBlockEngine = adBlockEngine,
            shieldsStore = shieldsStore,
            urlCleaner = urlCleaner,
            httpsFirstController = httpsFirstController,
            injectableScripts = injectableScripts,
            getCurrentPageUrl = { tab.url },
            onPageUrlChanged = { id, newUrl ->
                mainHandler.post {
                    findTab(id)?.let {
                        it.url = newUrl
                        emitState()
                    }
                }
            },
            onBlockedCountChanged = { id, count ->
                mainHandler.post {
                    findTab(id)?.let {
                        it.blockedCount = count
                        emitState()
                    }
                }
            },
            onLoadingStateChanged = { id, loading ->
                mainHandler.post {
                    findTab(id)?.let {
                        it.isLoading = loading
                        emitState()
                    }
                }
            }
        )

        webView.webChromeClient = NyxWebChromeClient(
            tabId = tabId,
            onProgressChangedCallback = { id, progress ->
                mainHandler.post {
                    findTab(id)?.let {
                        it.progress = progress
                        emitState()
                    }
                }
            },
            onTitleChangedCallback = { id, title ->
                mainHandler.post {
                    findTab(id)?.let {
                        it.title = title
                        emitState()
                    }
                }
            },
            onEnterFullscreen = { view, callback ->
                onFullscreenEnter?.invoke(view, callback)
            },
            onExitFullscreen = {
                onFullscreenExit?.invoke()
            }
        )

        tabs.add(tab)
        if (select || activeTabId == null) {
            activeTabId = tabId
        }

        loadUrlInTab(tab, initialUrl)
        emitState()
        return tab
    }

    fun selectTab(tabId: String) {
        if (tabs.any { it.id == tabId }) {
            activeTabId = tabId
            emitState()
        }
    }

    fun closeTab(tabId: String) {
        val index = tabs.indexOfFirst { it.id == tabId }
        if (index == -1) return
        val tab = tabs.removeAt(index)
        adBlockEngine.removeTabCounter(tabId)

        tab.webView.stopLoading()
        tab.webView.loadUrl("about:blank")
        tab.webView.destroy()

        if (activeMediaTabId == tabId) {
            activeMediaTabId = tabs.firstOrNull { it.isAudible }?.id
            if (activeMediaTabId == null) {
                MediaPlaybackService.stop(appContext)
            }
        }

        if (activeTabId == tabId) {
            activeTabId = when {
                tabs.isEmpty() -> null
                index < tabs.size -> tabs[index].id
                else -> tabs.last().id
            }
        }

        if (tabs.isEmpty()) {
            createTab(DEFAULT_HOME_URL, select = true)
        } else {
            emitState()
        }
    }

    fun getActiveTab(): BrowserTab? = activeTabId?.let { findTab(it) }

    fun getAudibleTab(): BrowserTab? {
        activeMediaTabId?.let { id ->
            findTab(id)?.takeIf { it.mediaState.hasMedia }?.let { return it }
        }
        return tabs.firstOrNull { it.isAudible }
    }

    fun hasAnyAudibleTab(): Boolean = tabs.any { it.isAudible }

    fun getAllTabs(): List<BrowserTab> = tabs.toList()

    fun loadInputInActiveTab(rawInput: String) {
        val tab = ensureAtLeastOneTab()
        val resolved = resolveUserInput(rawInput)
        loadUrlInTab(tab, resolved)
    }

    fun loadUrlInTab(tab: BrowserTab, rawUrl: String) {
        val cleaned = urlCleaner.clean(rawUrl)
        val upgraded = httpsFirstController.maybeUpgrade(cleaned)
        tab.url = upgraded
        tab.webView.loadUrl(upgraded)
        emitState()
    }

    fun setBackgroundAudioEnabled(enabled: Boolean) {
        shieldsStore.setBackgroundAudioEnabled(enabled)
        for (tab in tabs) {
            tab.webView.keepAliveInBackground = enabled
        }
        if (!enabled) {
            MediaPlaybackService.stop(appContext)
        }
    }

    fun incrementActiveTabBlockedCount() {
        val active = getActiveTab() ?: return
        val count = adBlockEngine.incrementBlockedCount(active.id)
        mainHandler.post {
            active.blockedCount = count
            emitState()
        }
    }

    fun sendMediaControl(command: String, targetTabId: String? = null) {
        mainHandler.post {
            val tab = targetTabId?.let { findTab(it) } ?: getAudibleTab() ?: getActiveTab() ?: return@post
            val safeCmd = command.replace("'", "")
            tab.webView.evaluateJavascript(
                "if(window.__nyxMediaControl){window.__nyxMediaControl('$safeCmd');}",
                null
            )
        }
    }

    private fun installMediaBridge(tabId: String, webView: NyxWebView) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                webView,
                "nyxMedia",
                setOf("*")
            ) { _, message, _, _, _ ->
                val payload = message.data ?: return@addWebMessageListener
                handleMediaMessage(tabId, payload)
            }
        } else {
            webView.addJavascriptInterface(
                object {
                    @JavascriptInterface
                    fun onMediaState(payload: String) {
                        handleMediaMessage(tabId, payload)
                    }
                },
                "__nyxMediaFallback"
            )
        }
    }

    private fun handleMediaMessage(tabId: String, payload: String) {
        val parsed = MediaState.fromJson(payload, tabId) ?: return
        mainHandler.post {
            val tab = findTab(tabId) ?: return@post
            tab.mediaState = parsed
            tab.webView.setAudiblePriority(parsed.playing)

            if (parsed.playing) {
                activeMediaTabId = tabId
            } else if (activeMediaTabId == tabId && !parsed.hasMedia) {
                activeMediaTabId = tabs.firstOrNull { it.isAudible }?.id
            }

            if (shieldsStore.isBackgroundAudioEnabled()) {
                val activeMedia = getAudibleTab()?.mediaState
                if (activeMedia != null && activeMedia.hasMedia) {
                    MediaPlaybackService.updateState(appContext, activeMedia)
                } else {
                    MediaPlaybackService.stop(appContext)
                }
            }
            emitState()
        }
    }

    private fun findTab(tabId: String): BrowserTab? = tabs.firstOrNull { it.id == tabId }

    private fun emitState() {
        val mediaTab = getAudibleTab()
        _state.value = TabSnapshot(
            tabs = tabs.toList(),
            activeTabId = activeTabId,
            activeMediaState = mediaTab?.mediaState?.takeIf { it.hasMedia }
        )
    }

    companion object {
        const val DEFAULT_HOME_URL = "https://duckduckgo.com"

        fun resolveUserInput(input: String): String {
            val trimmed = input.trim()
            if (trimmed.isEmpty()) return DEFAULT_HOME_URL
            if (trimmed.startsWith("http://", ignoreCase = true) ||
                trimmed.startsWith("https://", ignoreCase = true)
            ) {
                return trimmed
            }
            val looksLikeHost = !trimmed.contains(' ') &&
                (trimmed.contains('.') || trimmed.equals("localhost", ignoreCase = true))
            return if (looksLikeHost) {
                "https://$trimmed"
            } else {
                "https://duckduckgo.com/?q=" + URLEncoder.encode(trimmed, "UTF-8")
            }
        }
    }
}
