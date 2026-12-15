package com.nyx.browser.browser

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * Custom WebView engineered for rock-solid background music playback (including screen-off).
 *
 * Uses [MutableContextWrapper] around applicationContext so Activity recreation never drops
 * a playing tab, and overrides [onWindowVisibilityChanged] to keep Chromium's media pipeline
 * alive when the window is hidden or the screen turns off.
 */
@SuppressLint("SetJavaScriptEnabled")
class NyxWebView(appContext: Context) : WebView(MutableContextWrapper(appContext.applicationContext)) {

    @Volatile
    var keepAliveInBackground: Boolean = true

    init {
        configureSettings()
        setRendererPriorityPolicy(RENDERER_PRIORITY_IMPORTANT, false)
    }

    @Suppress("DEPRECATION")
    private fun configureSettings() {
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            // Disable unused WebSQL/database, geolocation, and multi-window subsystems to cut RAM.
            databaseEnabled = false
            setGeolocationEnabled(false)
            setSupportMultipleWindows(false)
            mediaPlaybackRequiresUserGesture = true
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = true
            displayZoomControls = false
            setSupportZoom(true)
            allowFileAccess = false
            allowContentAccess = false
            allowFileAccessFromFileURLs = false
            allowUniversalAccessFromFileURLs = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
            javaScriptCanOpenWindowsAutomatically = false
            safeBrowsingEnabled = true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                // Prevent Blink from rasterizing offscreen tiles into RAM.
                offscreenPreRaster = false
            }
        }

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
    }

    /**
     * Performs a thorough native Chromium memory teardown for a silent/disposed tab.
     * Clears WebViewClient/WebChromeClient first so loading "about:blank" never clobbers
     * tab metadata, pauses only this WebView instance (never global pauseTimers()), clears
     * RAM-only cache, detaches from any parent ViewGroup, and destroys WebContents.
     */
    fun teardown() {
        keepAliveInBackground = false
        webChromeClient = null
        webViewClient = WebViewClient()
        stopLoading()
        loadUrl("about:blank")
        onPause()
        clearCache(false)
        (parent as? ViewGroup)?.removeView(this)
        removeAllViews()
        detachActivityContext()
        destroy()
    }

    fun updateRendererPriority(isActive: Boolean, isAudible: Boolean) {
        if (isActive || isAudible) {
            setRendererPriorityPolicy(RENDERER_PRIORITY_IMPORTANT, false)
            if (isAudible) {
                settings.mediaPlaybackRequiresUserGesture = true
            }
        } else {
            setRendererPriorityPolicy(RENDERER_PRIORITY_WAIVED, true)
        }
    }

    fun setAudiblePriority(audible: Boolean) {
        updateRendererPriority(isActive = false, isAudible = audible)
    }

    fun attachBaseContextForActivity(context: Context) {
        val wrapper = this.context as? MutableContextWrapper
        wrapper?.baseContext = context
    }

    fun detachActivityContext() {
        val wrapper = this.context as? MutableContextWrapper
        wrapper?.baseContext = this.context.applicationContext
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        if (keepAliveInBackground && visibility != View.VISIBLE) {
            super.onWindowVisibilityChanged(View.VISIBLE)
        } else {
            super.onWindowVisibilityChanged(visibility)
        }
    }
}
