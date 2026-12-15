package com.nyx.browser.browser

import android.graphics.Bitmap
import android.net.http.SslError
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.SafeBrowsingResponse
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import com.nyx.browser.adblock.AdBlockEngine
import com.nyx.browser.adblock.DomainUtils
import com.nyx.browser.adblock.HttpsFirstController
import com.nyx.browser.adblock.ShieldsStore
import com.nyx.browser.adblock.UrlCleaner

class NyxWebViewClient(
    private val tabId: String,
    private val adBlockEngine: AdBlockEngine,
    private val shieldsStore: ShieldsStore,
    private val urlCleaner: UrlCleaner,
    private val httpsFirstController: HttpsFirstController,
    private val injectableScripts: InjectableScripts,
    private val getCurrentPageUrl: () -> String,
    private val onPageUrlChanged: (tabId: String, url: String) -> Unit,
    private val onBlockedCountChanged: (tabId: String, count: Int) -> Unit,
    private val onFailure: (String, PageFailure, String) -> Unit,
    private val onLoadingStateChanged: (tabId: String, loading: Boolean) -> Unit
) : WebViewClient() {

    private var startedUrl: String? = null

    override fun shouldInterceptRequest(
        view: WebView?,
        request: WebResourceRequest?
    ): WebResourceResponse? {
        if (request == null) return null
        val url = request.url?.toString() ?: return null
        val pageUrl = getCurrentPageUrl()
        val pageHost = DomainUtils.extractHost(pageUrl)
        val shieldsLevel = shieldsStore.getLevelForHost(pageHost)

        val decision = adBlockEngine.shouldBlock(
            requestUrl = url,
            pageUrl = pageUrl,
            isForMainFrame = request.isForMainFrame,
            requestHeaders = request.requestHeaders ?: emptyMap(),
            shieldsLevel = shieldsLevel
        )

        if (decision.blocked) {
            val count = adBlockEngine.incrementBlockedCount(tabId)
            onBlockedCountChanged(tabId, count)
            return adBlockEngine.createBlockedResponse(decision.resourceType)
        }

        return null
    }

    override fun shouldOverrideUrlLoading(
        view: WebView?,
        request: WebResourceRequest?
    ): Boolean {
        if (request == null || !request.isForMainFrame) return false
        val rawUrl = request.url.toString()
        if (!httpsFirstController.isWebAddress(rawUrl)) return true
        // Never replay a form submission as a GET.
        if (request.method != "GET") return httpsFirstController.maybeUpgrade(rawUrl) != rawUrl

        val cleaned = urlCleaner.clean(rawUrl)
        val upgraded = httpsFirstController.maybeUpgrade(cleaned)
        if (upgraded != rawUrl) {
            view?.loadUrl(upgraded)
            return true
        }
        return false
    }

    override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
        super.onPageStarted(view, url, favicon)
        startedUrl = url
        if (!url.isNullOrBlank()) {
            adBlockEngine.resetBlockedCount(tabId)
            onBlockedCountChanged(tabId, 0)
            onPageUrlChanged(tabId, url)
        }
        onLoadingStateChanged(tabId, true)
        if (view != null) {
            injectableScripts.injectFallbackScripts(view)
            applyCosmetics(view, url)
        }
    }

    override fun onPageFinished(view: WebView?, url: String?) {
        super.onPageFinished(view, url)
        if (startedUrl != null && startedUrl != url && view?.url != url) return
        onLoadingStateChanged(tabId, false)
        if (view != null) {
            applyCosmetics(view, url)
        }
    }

    override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
        super.doUpdateVisitedHistory(view, url, isReload)
        if (!url.isNullOrBlank()) {
            onPageUrlChanged(tabId, url)
            if (view != null) {
                applyCosmetics(view, url)
            }
        }
    }

    override fun onReceivedSslError(
        view: WebView?,
        handler: SslErrorHandler?,
        error: SslError?
    ) {
        handler?.cancel()
        val url = error?.url ?: return
        if (url == startedUrl || url == view?.url) onFailure(url, PageFailure.CERTIFICATE, "TLS")
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (!request.isForMainFrame) return
        val network = view.context.getSystemService(ConnectivityManager::class.java)
        val offline = network?.getNetworkCapabilities(network.activeNetwork)
            ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) != true
        val failure = if (error.description.toString().contains("CLEARTEXT_NOT_PERMITTED"))
            PageFailure.BLOCKED else PageFailure.network(error.errorCode, offline)
        onFailure(request.url.toString(), failure, failure.name)
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (!request.isForMainFrame) return
        val failure = PageFailure.http(response.statusCode) ?: return
        onFailure(request.url.toString(), failure, "HTTP ${response.statusCode}")
    }

    @androidx.annotation.RequiresApi(27)
    override fun onSafeBrowsingHit(view: WebView, request: WebResourceRequest, threatType: Int, callback: SafeBrowsingResponse) {
        callback.backToSafety(false)
        if (request.isForMainFrame) onFailure(request.url.toString(), PageFailure.UNSAFE, "SAFE BROWSING")
    }

    private fun applyCosmetics(view: WebView, url: String?) {
        val host = DomainUtils.extractHost(url)
        val level = shieldsStore.getLevelForHost(host)
        val css = adBlockEngine.getCosmeticCssForHost(host, level)
        if (css.isNotEmpty()) {
            injectableScripts.applyCosmeticCss(view, css)
        }
    }
}
