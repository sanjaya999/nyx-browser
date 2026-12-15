package com.nyx.browser.browser

import com.nyx.browser.passwords.PasswordStore
import android.net.Uri
import android.view.View
import android.webkit.ValueCallback
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView

class NyxWebChromeClient(
    private val tabId: String,
    private val onProgressChangedCallback: (tabId: String, progress: Int) -> Unit,
    private val onTitleChangedCallback: (tabId: String, title: String) -> Unit,
    private val onEnterFullscreen: (view: View, callback: CustomViewCallback) -> Unit,
    private val onExitFullscreen: () -> Unit,
    private val requestProtectedMedia: (String, (Boolean) -> Unit) -> Unit,
    private val onShowFileChooser: (ValueCallback<Array<Uri>>, FileChooserParams) -> Boolean = { _, _ -> false }
) : WebChromeClient() {

    override fun onShowFileChooser(
        webView: WebView?,
        filePathCallback: ValueCallback<Array<Uri>>?,
        fileChooserParams: FileChooserParams?
    ): Boolean {
        if (filePathCallback == null || fileChooserParams == null) return false
        return onShowFileChooser.invoke(filePathCallback, fileChooserParams)
    }

    override fun onProgressChanged(view: WebView?, newProgress: Int) {
        super.onProgressChanged(view, newProgress)
        onProgressChangedCallback(tabId, newProgress)
    }

    override fun onReceivedTitle(view: WebView?, title: String?) {
        super.onReceivedTitle(view, title)
        if (!title.isNullOrBlank()) {
            onTitleChangedCallback(tabId, title)
        }
    }

    override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
        if (view != null && callback != null) {
            onEnterFullscreen(view, callback)
        } else {
            super.onShowCustomView(view, callback)
        }
    }

    override fun onHideCustomView() {
        onExitFullscreen()
        super.onHideCustomView()
    }

    private var pendingMedia: PermissionRequest? = null

    override fun onPermissionRequest(request: PermissionRequest) {
        val origin = PasswordStore.originOf(request.origin.toString())
        val media = PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID
        if (pendingMedia != null || origin == null || request.resources.singleOrNull() != media) {
            request.deny()
            return
        }
        pendingMedia = request
        requestProtectedMedia(origin) { allowed ->
            if (pendingMedia === request) {
                pendingMedia = null
                if (allowed) request.grant(arrayOf(media)) else request.deny()
            }
        }
    }

    override fun onPermissionRequestCanceled(request: PermissionRequest) {
        if (pendingMedia === request) pendingMedia = null
    }
}
