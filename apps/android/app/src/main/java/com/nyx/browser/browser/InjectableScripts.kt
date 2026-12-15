package com.nyx.browser.browser

import android.content.Context
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class InjectableScripts(context: Context) {

    val visibilityScript: String = readAsset(context, "adblock/injectables/nyx-visibility.js")
    val mediaBridgeScript: String = readAsset(context, "adblock/injectables/nyx-media-bridge.js")
    val ytDefuserScript: String = readAsset(context, "adblock/injectables/nyx-yt-defuser.js")
    val cosmeticHelperScript: String = readAsset(context, "adblock/injectables/nyx-cosmetic-android.js")

    val allScripts: List<String> = listOf(
        visibilityScript,
        mediaBridgeScript,
        ytDefuserScript,
        cosmeticHelperScript
    ).filter { it.isNotBlank() }

    /** Built-in password manager (page side); installed only with a message bridge. */
    val passwordsScript: String = readAsset(context, "browser/nyx-passwords.js")

    val supportsDocumentStart: Boolean
        get() = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

    fun installOnWebView(webView: WebView) {
        if (!supportsDocumentStart) return
        val origins = setOf("*")
        for (script in allScripts) {
            WebViewCompat.addDocumentStartJavaScript(webView, script, origins)
        }
    }

    fun injectFallbackScripts(webView: WebView) {
        if (supportsDocumentStart) return
        for (script in allScripts) {
            webView.evaluateJavascript(script, null)
        }
    }

    fun applyCosmeticCss(webView: WebView, css: String) {
        if (css.isBlank()) return
        val quotedCss = JSONObject.quote(css)
        val js = "if(window.__nyxApplyCosmeticCss){window.__nyxApplyCosmeticCss($quotedCss);}else{(function(){var s=document.getElementById('nyx-cosmetic-style')||document.createElement('style');s.id='nyx-cosmetic-style';s.textContent=$quotedCss;var p=document.head||document.documentElement;if(p){p.appendChild(s);}else{document.addEventListener('DOMContentLoaded',function(){(document.head||document.documentElement).appendChild(s);},{once:true});}})();}"
        webView.evaluateJavascript(js, null)
    }

    private fun readAsset(context: Context, path: String): String {
        return try {
            context.assets.open(path).bufferedReader(Charsets.UTF_8).use { it.readText() }
        } catch (_: Exception) {
            ""
        }
    }
}
