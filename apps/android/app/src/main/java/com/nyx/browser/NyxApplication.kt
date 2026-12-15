package com.nyx.browser

import android.app.Application
import android.content.ComponentCallbacks2
import com.nyx.browser.adblock.AdBlockEngine
import com.nyx.browser.adblock.AndroidRulesetV1
import com.nyx.browser.adblock.HttpsFirstController
import com.nyx.browser.adblock.RulesetJson
import com.nyx.browser.adblock.SharedPrefsShieldsPersistence
import com.nyx.browser.adblock.ShieldsStore
import com.nyx.browser.adblock.UrlCleaner
import com.nyx.browser.browser.InjectableScripts
import com.nyx.browser.browser.NyxServiceWorkerClient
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

    override fun onCreate() {
        super.onCreate()

        var ruleset: AndroidRulesetV1? = loadBundledRuleset()
        val loaded = ruleset!!
        adBlockEngine = AdBlockEngine(loaded)
        shieldsStore = ShieldsStore(SharedPrefsShieldsPersistence(this))
        urlCleaner = UrlCleaner(loaded.urlCleaner)
        httpsFirstController = HttpsFirstController(loaded.httpsFirst)
        ruleset = null
        injectableScripts = InjectableScripts(this)

        tabManager = TabManager(
            appContext = this,
            adBlockEngine = adBlockEngine,
            shieldsStore = shieldsStore,
            urlCleaner = urlCleaner,
            httpsFirstController = httpsFirstController,
            injectableScripts = injectableScripts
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
            assets.open("adblock/ruleset.v1.json")
                .bufferedReader(Charsets.UTF_8)
                .use { RulesetJson.decode(it.readText()) }
        } catch (_: Exception) {
            AndroidRulesetV1()
        }
    }
}
