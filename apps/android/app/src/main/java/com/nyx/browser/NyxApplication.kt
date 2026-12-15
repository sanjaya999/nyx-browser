package com.nyx.browser

import android.app.Application
import android.content.ComponentCallbacks2
import android.util.Log
import com.nyx.browser.adblock.AdBlockEngine
import com.nyx.browser.adblock.AndroidRulesetV1
import com.nyx.browser.adblock.HttpsFirstController
import com.nyx.browser.adblock.RulesetJson
import com.nyx.browser.adblock.SharedPrefsShieldsPersistence
import com.nyx.browser.adblock.ShieldsStore
import com.nyx.browser.adblock.UrlCleaner
import com.nyx.browser.browser.InjectableScripts
import com.nyx.browser.browser.NyxServiceWorkerClient
import com.nyx.browser.passwords.KeystoreCipher
import com.nyx.browser.passwords.PasswordStore
import com.nyx.browser.passwords.SharedPrefsStorage
import com.nyx.browser.ui.BrowserPrefs
import com.nyx.browser.ui.TabManager

class NyxApplication : Application() {

    lateinit var adBlockEngine: AdBlockEngine
        private set
    lateinit var shieldsStore: ShieldsStore
        private set
    lateinit var urlCleaner: UrlCleaner
        private set
    lateinit var httpsFirstController: HttpsFirstController
        private set
    lateinit var injectableScripts: InjectableScripts
        private set
    lateinit var tabManager: TabManager
        private set
    lateinit var browserPrefs: BrowserPrefs
        private set
    lateinit var passwordStore: PasswordStore
        private set

    override fun onCreate() {
        super.onCreate()
        android.webkit.WebView.setWebContentsDebuggingEnabled(false)

        // The bundled ruleset is large (~300k domains), so it is decoded off the main
        // thread. Network requests made before it is ready wait briefly for it
        // (AdBlockEngine.awaitReady) instead of slipping through unfiltered.
        adBlockEngine = AdBlockEngine(initialRuleset = null)
        shieldsStore = ShieldsStore(SharedPrefsShieldsPersistence(this))
        urlCleaner = UrlCleaner()
        httpsFirstController = HttpsFirstController()
        Thread({
            try {
                val loaded = loadBundledRuleset()
                urlCleaner.update(loaded.effectiveUrlCleaner)
                adBlockEngine.updateRuleset(loaded)
            } catch (t: Throwable) {
                Log.e(TAG, "Failed to load bundled adblock ruleset", t)
            } finally {
                adBlockEngine.markReady()
            }
        }, "nyx-ruleset-loader").apply { priority = Thread.NORM_PRIORITY + 1 }.start()
        injectableScripts = InjectableScripts(this)
        browserPrefs = BrowserPrefs(this)
        passwordStore = PasswordStore(SharedPrefsStorage(this), KeystoreCipher())
        TabManager.searchEngine = browserPrefs.searchEngine

        tabManager = TabManager(
            appContext = this,
            adBlockEngine = adBlockEngine,
            shieldsStore = shieldsStore,
            urlCleaner = urlCleaner,
            httpsFirstController = httpsFirstController,
            injectableScripts = injectableScripts,
            browserPrefs = browserPrefs,
            passwordStore = passwordStore
        )

        val swClient = NyxServiceWorkerClient(
            adBlockEngine = adBlockEngine,
            shieldsStore = shieldsStore,
            getActivePageUrl = { tabManager.getActiveTab()?.url.orEmpty() },
            onBlockedInActiveTab = { tabManager.incrementActiveTabBlockedCount() }
        )
        NyxServiceWorkerClient.installIfSupported(swClient)
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (::tabManager.isInitialized) {
            tabManager.trimMemory(level)
        }
    }

    override fun onLowMemory() {
        super.onLowMemory()
        if (::tabManager.isInitialized) {
            tabManager.trimMemory(ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
        }
    }

    private fun loadBundledRuleset(): AndroidRulesetV1 {
        return try {
            // Stream-decode: avoids materialising the whole ~14 MB file as one String.
            assets.open("adblock/ruleset.v1.json").buffered(64 * 1024).use { RulesetJson.decodeStream(it) }
        } catch (e: Exception) {
            Log.e(TAG, "Bundled adblock ruleset could not be decoded", e)
            AndroidRulesetV1()
        }
    }

    companion object {
        private const val TAG = "NyxApplication"
    }
}
