package com.nyx.browser.browser

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewFeature
import com.nyx.browser.adblock.AdBlockEngine
import com.nyx.browser.adblock.DomainUtils
import com.nyx.browser.adblock.ShieldsStore

class NyxServiceWorkerClient(
    private val adBlockEngine: AdBlockEngine,
    private val shieldsStore: ShieldsStore,
    private val getActivePageUrl: () -> String,
    private val onBlockedInActiveTab: () -> Unit
) : ServiceWorkerClientCompat() {

    override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? {
        val url = request.url?.toString() ?: return null
        val pageUrl = getActivePageUrl()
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
            onBlockedInActiveTab()
            return adBlockEngine.createBlockedResponse(decision.resourceType)
        }

        return null
    }

    companion object {
        fun installIfSupported(client: NyxServiceWorkerClient) {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)
            ) {
                ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(client)
            }
        }
    }
}
