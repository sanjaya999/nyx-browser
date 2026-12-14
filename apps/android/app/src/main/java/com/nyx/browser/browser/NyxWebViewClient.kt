package com.nyx.browser.browser

import android.graphics.Bitmap
import android.net.http.SslError
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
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
    private val onLoadingStateChanged: (tabId: String, loading: Boolean) -> Unit
) : WebViewClient() {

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
        val rawUrl = request?.url?.toString() ?: return false
        if (!rawUrl.startsWith("http://", ignoreCase = true) &&
            !rawUrl.startsWith("https://", ignoreCase = true)
        ) {
            return false
        }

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
        val failedUrl = error?.url ?: return
        if (httpsFirstController.wasRecentlyUpgraded(failedUrl)) {
            httpsFirstController.recordHttpsFailure(failedUrl)
            val downgraded = httpsFirstController.downgradeToHttp(failedUrl)
            if (downgraded != failedUrl) {
                view?.post { view.loadUrl(downgraded) }
            }
        }
    }

    override fun onReceivedError(
        view: WebView?,
        request: WebResourceRequest?,
        error: WebResourceError?
    ) {
        super.onReceivedError(view, request, error)
        if (request?.isForMainFrame == true) {
            val failedUrl = request.url?.toString() ?: return
            if (httpsFirstController.wasRecentlyUpgraded(failedUrl)) {
                httpsFirstController.recordHttpsFailure(failedUrl)
                val downgraded = httpsFirstController.downgradeToHttp(failedUrl)
                if (downgraded != failedUrl) {
                    view?.post { view.loadUrl(downgraded) }
                }
            }
        }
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
