package com.nyx.browser.browser

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView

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

    private fun configureSettings() {
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = true
            displayZoomControls = false
            setSupportZoom(true)
            setSupportMultipleWindows(false)
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            cacheMode = WebSettings.LOAD_DEFAULT
            javaScriptCanOpenWindowsAutomatically = false
            safeBrowsingEnabled = true
        }

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
    }

    fun updateRendererPriority(isActive: Boolean, isAudible: Boolean) {
        if (isActive || isAudible) {
            setRendererPriorityPolicy(RENDERER_PRIORITY_IMPORTANT, false)
            if (isAudible) {
                settings.mediaPlaybackRequiresUserGesture = false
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
