package com.nyx.browser.ui

import android.app.DownloadManager
import android.net.Uri
import android.os.Environment
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.widget.Toast
import com.nyx.browser.R
import com.nyx.browser.passwords.Login
import com.nyx.browser.passwords.PasswordStore
import com.nyx.browser.passwords.SaveDecision
import org.json.JSONObject
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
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
import com.nyx.browser.browser.PageFailure
import com.nyx.browser.media.MediaPlaybackService
import com.nyx.browser.media.MediaState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.net.URLEncoder
import java.util.UUID

data class BrowserTab(
    val id: String,
    @Volatile var webView: NyxWebView?,
    @Volatile var url: String = TabManager.DEFAULT_HOME_URL,
    @Volatile var title: String = "New Tab",
    var failure: PageFailure? = null,
    var failureCode: String = "",
    var loadRevision: Long = 0,
    @Volatile var progress: Int = 100,
    @Volatile var isLoading: Boolean = false,
    @Volatile var blockedCount: Int = 0,
    @Volatile var mediaState: MediaState = MediaState(tabId = id),
    @Volatile var lastActiveAtMs: Long = System.currentTimeMillis(),
    @Volatile var isHibernated: Boolean = false,
    @Volatile var savedState: Bundle? = null
) {
    val isAudible: Boolean
        get() = mediaState.playing
}

data class TabSnapshot(
    val tabs: List<BrowserTab>,
    val activeTabId: String?,
    val activeMediaState: MediaState?,
    /**
     * Bumped on every emit. BrowserTab objects are mutated in place, so without this
     * a new snapshot compares equal to the previous one and StateFlow drops it
     * (the Shields badge, URL bar and progress then never refresh).
     */
    val revision: Long = 0L
)

class TabManager(
    private val appContext: Context,
    private val adBlockEngine: AdBlockEngine,
    private val shieldsStore: ShieldsStore,
    private val urlCleaner: UrlCleaner,
    private val httpsFirstController: HttpsFirstController,
    private val injectableScripts: InjectableScripts,
    val maxLiveWebViews: Int = resolveDeviceMaxLiveWebViews(appContext),
    private val browserPrefs: BrowserPrefs? = null,
    private val passwordStore: PasswordStore? = null
) {
    /** UI hooks for the built-in password manager (implemented by MainActivity). */
    interface PasswordUi {
        fun offerSave(tabId: String, origin: String, username: String, password: String, isUpdate: Boolean)
        fun offerFill(tabId: String, origin: String, logins: List<Login>, fill: (Login) -> Unit)
    }

    var confirmSiteAction: ((String, String, (Boolean) -> Unit) -> Unit)? = null
    var passwordUi: PasswordUi? = null

    private val mainHandler = Handler(Looper.getMainLooper())
    private val tabs = mutableListOf<BrowserTab>()
    private var activeTabId: String? = null
    private var activeMediaTabId: String? = null

    var onFullscreenEnter: ((View, WebChromeClient.CustomViewCallback) -> Unit)? = null
    var onFullscreenExit: (() -> Unit)? = null

    /** Set by MainActivity: opens the system file picker for <input type=file>. */
    var fileChooserHandler: ((ValueCallback<Array<Uri>>, WebChromeClient.FileChooserParams) -> Boolean)? = null

    private val _state = MutableStateFlow(TabSnapshot(emptyList(), null, null))
    val state: StateFlow<TabSnapshot> = _state.asStateFlow()

    fun ensureAtLeastOneTab(): BrowserTab {
        val existing = getActiveTab()
        if (existing != null) {
            if (existing.isHibernated || existing.webView == null) {
                wakeTab(existing)
                emitState()
            }
            return existing
        }
        return createTab(DEFAULT_HOME_URL, select = true)
    }

    fun createTab(initialUrl: String = DEFAULT_HOME_URL, select: Boolean = true): BrowserTab {
        val now = System.currentTimeMillis()
        val tabId = UUID.randomUUID().toString()
        val tab = BrowserTab(
            id = tabId,
            webView = null,
            url = initialUrl,
            lastActiveAtMs = now,
            isHibernated = false
        )
        tab.webView = createConfiguredWebView(tab)

        tabs.add(tab)
        if (select || activeTabId == null) {
            getActiveTab()?.let { prev ->
                if (prev.id != tabId) prev.lastActiveAtMs = now
            }
            activeTabId = tabId
        }

        loadUrlInTab(tab, initialUrl)
        enforceLiveWebViewLimit()
        updateAllRendererPriorities()
        emitState()
        return tab
    }

    fun selectTab(tabId: String) {
        val target = findTab(tabId) ?: return
        val now = System.currentTimeMillis()
        getActiveTab()?.let { prev ->
            if (prev.id != tabId) prev.lastActiveAtMs = now
        }
        activeTabId = tabId
        target.lastActiveAtMs = now
        if (target.isHibernated || target.webView == null) {
            wakeTab(target)
        }
        enforceLiveWebViewLimit()
        updateAllRendererPriorities()
        emitState()
    }

    fun wakeTab(tab: BrowserTab): NyxWebView {
        tab.webView?.let { existing ->
            tab.isHibernated = false
            return existing
        }
        val webView = createConfiguredWebView(tab)
        tab.webView = webView
        tab.isHibernated = false
        tab.lastActiveAtMs = System.currentTimeMillis()
        webView.updateRendererPriority(isActive = tab.id == activeTabId, isAudible = tab.isAudible)

        val stateToRestore = tab.savedState
        tab.savedState = null
        val restored = if (stateToRestore != null) {
            try {
                webView.restoreState(stateToRestore)
            } catch (_: Throwable) {
                null
            }
        } else {
            null
        }
        if (restored == null) {
            val target = tab.url.takeIf { httpsFirstController.isWebAddress(it) } ?: DEFAULT_HOME_URL
            webView.loadUrl(httpsFirstController.maybeUpgrade(target))
        }
        return webView
    }

    fun closeTab(tabId: String) {
        val index = tabs.indexOfFirst { it.id == tabId }
        if (index == -1) return
        val tab = tabs.removeAt(index)
        adBlockEngine.removeTabCounter(tabId)
        tab.savedState = null

        destroyWebView(tab)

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
            getActiveTab()?.let { nextActive ->
                nextActive.lastActiveAtMs = System.currentTimeMillis()
                if (nextActive.isHibernated || nextActive.webView == null) {
                    wakeTab(nextActive)
                }
            }
            updateAllRendererPriorities()
            emitState()
        }
    }

    fun trimMemory(level: Int) {
        mainHandler.post {
            val candidates = snapshotMemoryCandidates()
            val toHibernate = MemoryTrimPolicy.selectForTrimMemory(
                tabs = candidates,
                level = level,
                maxLiveWebViews = maxLiveWebViews
            )
            var changed = false
            for (id in toHibernate) {
                val tab = findTab(id) ?: continue
                if (hibernateTab(tab)) {
                    changed = true
                }
            }

            if (MemoryTrimPolicy.shouldClearRamCache(level)) {
                for (tab in tabs) {
                    if (tab.isAudible) continue
                    // includeDiskFiles = false trims RAM cache only, preserving disk cache, cookies & logins.
                    tab.webView?.clearCache(false)
                }
            }

            updateAllRendererPriorities()
            if (changed) emitState()
        }
    }

    /**
     * Immediately hibernates ALL silent background tabs (never touching the active tab
     * or any audible/playing tab) and trims RAM-only caches on remaining non-audible WebViews.
     * Returns the number of tabs newly put to sleep when invoked on the main thread.
     */
    fun hibernateAllSilentTabs(): Int {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post { hibernateAllSilentTabs() }
            return 0
        }
        val toHibernate = MemoryTrimPolicy.selectAllSilentTabs(snapshotMemoryCandidates())
        var hibernatedCount = 0
        for (id in toHibernate) {
            val tab = findTab(id) ?: continue
            if (hibernateTab(tab)) {
                hibernatedCount++
            }
        }
        for (tab in tabs) {
            if (tab.isAudible) continue
            tab.webView?.clearCache(false)
        }
        updateAllRendererPriorities()
        if (hibernatedCount > 0) {
            emitState()
        }
        return hibernatedCount
    }

    fun getSleepingTabCount(): Int = tabs.count { it.isHibernated }

    fun getLiveTabCount(): Int = tabs.count { !it.isHibernated && it.webView != null }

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
        if (rawInput.isNotBlank() && httpsFirstController.isWebAddress(resolved)) {
            browserPrefs?.recordVisit(httpsFirstController.maybeUpgrade(urlCleaner.clean(resolved)), rawInput.trim())
        }
        loadUrlInTab(tab, resolved)
    }

    fun loadUrlInTab(tab: BrowserTab, rawUrl: String) {
        if (!httpsFirstController.isWebAddress(rawUrl)) {
            Toast.makeText(appContext, "Invalid web address", Toast.LENGTH_SHORT).show()
            return
        }
        val cleaned = urlCleaner.clean(rawUrl)
        val upgraded = httpsFirstController.maybeUpgrade(cleaned)
        tab.url = upgraded
        tab.savedState = null
        val webView = tab.webView ?: createConfiguredWebView(tab).also {
            tab.webView = it
            tab.isHibernated = false
        }
        beginLoading(tab)
        webView.loadUrl(upgraded)
        emitState()
    }

    private fun beginLoading(tab: BrowserTab) {
        if (!tab.isLoading) tab.loadRevision++
        tab.failure = null
        tab.progress = 6
        tab.isLoading = true
    }

    fun stopLoading(tab: BrowserTab) {
        tab.webView?.stopLoading()
        tab.isLoading = false
        emitState()
    }

    fun setBackgroundAudioEnabled(enabled: Boolean) {
        shieldsStore.setBackgroundAudioEnabled(enabled)
        for (tab in tabs) {
            tab.webView?.keepAliveInBackground = enabled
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
            tab.webView?.evaluateJavascript(
                "if(window.__nyxMediaControl){window.__nyxMediaControl('$safeCmd');}",
                null
            )
        }
    }

    private fun createConfiguredWebView(tab: BrowserTab): NyxWebView {
        val tabId = tab.id
        val webView = NyxWebView(appContext).apply {
            keepAliveInBackground = shieldsStore.isBackgroundAudioEnabled()
        }

        injectableScripts.installOnWebView(webView)
        installMediaBridge(tabId, webView)
        installPasswordBridge(tab, webView)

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
            onFailure = { url, failure, code ->
                mainHandler.post {
                    val current = findTab(tabId) ?: return@post
                    if (current.webView !== webView || (url != current.url && url != webView.url)) return@post
                    if (current.failure == PageFailure.UNSAFE || current.failure == PageFailure.CERTIFICATE) return@post
                    current.url = url
                    current.failure = failure
                    current.failureCode = code
                    current.title = failure.title
                    current.isLoading = false
                    emitState()
                }
            },
            onLoadingStateChanged = { id, loading ->
                mainHandler.post {
                    findTab(id)?.let {
                        if (it.webView !== webView) return@post
                        if (loading) beginLoading(it)
                        else {
                            it.isLoading = false
                            if (it.failure == null) browserPrefs?.recordVisit(it.url, it.title)
                        }
                        emitState()
                    }
                }
            }
        )

        webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            val origin = PasswordStore.originOf(url)
            if (origin == null || !httpsFirstController.isWebAddress(url) || !isActiveTab(tabId)) {
                Toast.makeText(appContext, R.string.download_unsupported, Toast.LENGTH_SHORT).show()
            } else {
                val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
                if (name.any { it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' || it.isISOControl() }) {
                    Toast.makeText(appContext, R.string.download_unsupported, Toast.LENGTH_SHORT).show()
                    return@setDownloadListener
                }
                confirmSiteAction?.invoke("Download file?", "$origin\n$name") { allowed ->
                    if (allowed && isActiveTab(tabId) && tab.webView === webView) {
                        startDownload(url, userAgent, contentDisposition, mimeType)
                    }
                }
            }
        }

        webView.webChromeClient = NyxWebChromeClient(
            tabId = tabId,
            onProgressChangedCallback = { id, progress ->
                mainHandler.post {
                    findTab(id)?.let {
                        if (it.webView !== webView || it.failure != null) return@post
                        it.progress = progress
                        emitState()
                    }
                }
            },
            onTitleChangedCallback = { id, title ->
                mainHandler.post {
                    findTab(id)?.let {
                        if (it.webView !== webView || it.failure != null) return@post
                        it.title = title
                        browserPrefs?.recordVisit(it.url, title)
                        emitState()
                    }
                }
            },
            requestProtectedMedia = { origin, respond ->
                val ask = confirmSiteAction
                fun matches() = isActiveTab(tabId) && tab.webView === webView &&
                    PasswordStore.originOf(webView.url) == origin && PasswordStore.originOf(tab.url) == origin
                if (ask == null || !matches()) respond(false)
                else ask("Allow protected playback?", "$origin wants to use a protected media identifier for this request.") {
                    respond(it && matches())
                }
            },
            onShowFileChooser = { callback, params ->
                if (isActiveTab(tabId) && PasswordStore.originOf(webView.url) != null)
                    fileChooserHandler?.invoke(callback, params) ?: false
                else false
            },
            onEnterFullscreen = { view, callback ->
                onFullscreenEnter?.invoke(view, callback)
            },
            onExitFullscreen = {
                onFullscreenExit?.invoke()
            }
        )

        return webView
    }

    private fun startDownload(url: String, userAgent: String?, contentDisposition: String?, mimeType: String?) {
        if (PasswordStore.originOf(url) == null) {
            Toast.makeText(appContext, R.string.download_unsupported, Toast.LENGTH_SHORT).show()
            return
        }
        try {
            val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
            val request = DownloadManager.Request(Uri.parse(url)).apply {
                setMimeType(mimeType)
                if (!userAgent.isNullOrBlank()) addRequestHeader("User-Agent", userAgent)
                setTitle(fileName)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                } else {
                    // No storage permission needed for the app-specific folder on Android 8-9.
                    setDestinationInExternalFilesDir(appContext, Environment.DIRECTORY_DOWNLOADS, fileName)
                }
            }
            val dm = appContext.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            dm.enqueue(request)
            Toast.makeText(appContext, appContext.getString(R.string.download_started, fileName), Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(appContext, appContext.getString(R.string.download_failed, e.message ?: ""), Toast.LENGTH_LONG).show()
        }
    }

    private fun hibernateTab(tab: BrowserTab): Boolean {
        if (tab.isHibernated) return false
        if (tab.id == activeTabId || tab.isAudible) return false
        val wv = tab.webView
        if (wv == null) {
            tab.isHibernated = true
            return false
        }
        val state = Bundle()
        val savedList = try {
            wv.saveState(state)
        } catch (_: Throwable) {
            null
        }
        tab.savedState = if (savedList != null && !state.isEmpty) state else null

        destroyWebView(tab)
        tab.isHibernated = true
        tab.isLoading = false
        tab.progress = 100
        return true
    }

    private fun destroyWebView(tab: BrowserTab) {
        val wv = tab.webView ?: return
        tab.webView = null
        wv.teardown()
    }

    private fun enforceLiveWebViewLimit() {
        val toHibernate = MemoryTrimPolicy.selectForLiveLimit(
            tabs = snapshotMemoryCandidates(),
            maxLiveWebViews = maxLiveWebViews
        )
        for (id in toHibernate) {
            val tab = findTab(id) ?: continue
            hibernateTab(tab)
        }
    }

    private fun snapshotMemoryCandidates(): List<TabMemoryCandidate> {
        return tabs.map { tab ->
            TabMemoryCandidate(
                id = tab.id,
                isActive = tab.id == activeTabId,
                isAudible = tab.isAudible,
                isHibernated = tab.isHibernated || tab.webView == null,
                lastActiveAtMs = tab.lastActiveAtMs
            )
        }
    }

    private fun updateAllRendererPriorities() {
        for (tab in tabs) {
            val wv = tab.webView ?: continue
            wv.updateRendererPriority(
                isActive = tab.id == activeTabId,
                isAudible = tab.isAudible
            )
        }
    }

    /**
     * Built-in password manager bridge. Messages are trusted only when they come from
     * the main frame of the tab's current https origin; credentials are posted back
     * only to that frame, and only after the user taps "Fill".
     */
    private fun installPasswordBridge(tab: BrowserTab, webView: NyxWebView) {
        val store = passwordStore ?: return
        val script = injectableScripts.passwordsScript
        if (script.isBlank() ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        ) return

        var previousUser = ""
        var previousOrigin = ""
        var previousAt = 0L
        WebViewCompat.addWebMessageListener(webView, "nyxPasswords", setOf("*")) { _, message, sourceOrigin, isMainFrame, reply ->
            if (!isMainFrame || browserPrefs?.autofillEnabled == false || !isActiveTab(tab.id) ||
                tab.webView !== webView) return@addWebMessageListener
            val origin = PasswordStore.originOf(sourceOrigin.toString()) ?: return@addWebMessageListener
            if (origin != PasswordStore.originOf(tab.url)) return@addWebMessageListener
            val msg = try {
                val payload = message.data ?: return@addWebMessageListener
                if (payload.length > 8192) return@addWebMessageListener
                JSONObject(payload)
            } catch (_: Exception) {
                return@addWebMessageListener
            }
            when (msg.optString("type")) {
                "login-user" -> {
                    previousUser = msg.optString("username").take(256)
                    previousOrigin = origin
                    previousAt = android.os.SystemClock.elapsedRealtime()
                }
                "submit" -> {
                    val username = msg.optString("username").take(256).ifBlank {
                        if (previousOrigin == origin && android.os.SystemClock.elapsedRealtime() - previousAt < 120000L)
                            previousUser else ""
                    }
                    previousUser = ""
                    val password = msg.optString("password")
                    if (password.isEmpty() || password.length > 512) return@addWebMessageListener
                    when (store.decide(origin, username, password)) {
                        SaveDecision.NEW -> passwordUi?.offerSave(tab.id, origin, username, password, isUpdate = false)
                        SaveDecision.UPDATE -> passwordUi?.offerSave(tab.id, origin, username, password, isUpdate = true)
                        else -> Unit
                    }
                }
                "login-form" -> {
                    if (!store.hasLoginsFor(origin)) return@addWebMessageListener
                    val logins = store.loginsFor(origin)
                    if (logins.isEmpty()) return@addWebMessageListener
                    passwordUi?.offerFill(tab.id, origin, logins) { login ->
                        // Re-check: the tab may have navigated away since the offer.
                        if (isActiveTab(tab.id) && tab.webView === webView && browserPrefs?.autofillEnabled != false &&
                            PasswordStore.originOf(webView.url) == origin && PasswordStore.originOf(tab.url) == origin &&
                            store.loginsFor(origin).contains(login)) {
                            reply.postMessage(
                                JSONObject()
                                    .put("type", "fill")
                                    .put("username", login.username)
                                    .put("password", login.password)
                                    .toString()
                            )
                        }
                    }
                }
            }
        }
        WebViewCompat.addDocumentStartJavaScript(webView, script, setOf("*"))
    }

    fun isActiveTab(tabId: String): Boolean = activeTabId == tabId

    private fun installMediaBridge(tabId: String, webView: NyxWebView) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                webView,
                "nyxMedia",
                setOf("*")
            ) { _, message, source, mainFrame, _ ->
                if (!mainFrame || PasswordStore.originOf(source.toString()) == null ||
                    PasswordStore.originOf(source.toString()) != PasswordStore.originOf(webView.url)) {
                    return@addWebMessageListener
                }
                val payload = message.data ?: return@addWebMessageListener
                if (payload.length <= 65536) handleMediaMessage(tabId, payload)
            }
        }
    }

    private fun handleMediaMessage(tabId: String, payload: String) {
        val parsed = MediaState.fromJson(payload, tabId) ?: return
        mainHandler.post {
            val tab = findTab(tabId) ?: return@post
            tab.mediaState = parsed
            tab.webView?.updateRendererPriority(
                isActive = tab.id == activeTabId,
                isAudible = parsed.playing
            )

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

    private var stateRevision = 0L

    private fun emitState() {
        val mediaTab = getAudibleTab()
        _state.value = TabSnapshot(
            tabs = tabs.toList(),
            activeTabId = activeTabId,
            activeMediaState = mediaTab?.mediaState?.takeIf { it.hasMedia },
            revision = ++stateRevision
        )
    }

    companion object {
        /** Chosen in the menu; persisted by BrowserPrefs and restored at startup. */
        @Volatile var searchEngine: SearchEngine = SearchEngine.DUCKDUCKGO

        val DEFAULT_HOME_URL: String
            get() = searchEngine.homeUrl
        const val MAX_LIVE_WEBVIEWS = MemoryTrimPolicy.MAX_LIVE_WEBVIEWS

        fun resolveDeviceMaxLiveWebViews(context: Context): Int {
            return try {
                val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                if (am == null) {
                    MemoryTrimPolicy.MAX_LIVE_WEBVIEWS_STANDARD
                } else {
                    val memInfo = ActivityManager.MemoryInfo()
                    am.getMemoryInfo(memInfo)
                    MemoryTrimPolicy.maxLiveWebViewsForDevice(
                        isLowRamDevice = am.isLowRamDevice,
                        totalRamBytes = memInfo.totalMem
                    )
                }
            } catch (_: Throwable) {
                MemoryTrimPolicy.MAX_LIVE_WEBVIEWS_STANDARD
            }
        }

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
                searchEngine.searchUrl(trimmed)
            }
        }
    }
}
