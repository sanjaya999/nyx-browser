package com.nyx.browser.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.WebChromeClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.nyx.browser.NyxApplication
import com.nyx.browser.R
import com.nyx.browser.databinding.ActivityMainBinding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private lateinit var app: NyxApplication

    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var stateJob: Job? = null
    private var attachedTabId: String? = null

    private var customFullscreenView: View? = null
    private var customFullscreenCallback: WebChromeClient.CustomViewCallback? = null

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* Permission result handled gracefully by OS */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        app = application as NyxApplication
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        setupSystemBarInsets()
        setupControls()
        setupBackNavigation()
        setupFullscreenCallbacks()
        requestNotificationPermissionIfNeeded()

        app.tabManager.ensureAtLeastOneTab()
        handleIncomingIntent(intent)

        stateJob = uiScope.launch {
            app.tabManager.state.collect { snapshot ->
                renderSnapshot(snapshot)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onPause() {
        super.onPause()
        // CRITICAL: Never call webView.pauseTimers() or webView.onPause() while background
        // audio is enabled or any tab is audible — doing so kills screen-off playback!
    }

    override fun onStop() {
        super.onStop()
        // Keep active WebViews alive for background audio playback.
    }

    override fun onDestroy() {
        stateJob?.cancel()
        uiScope.cancel()
        app.tabManager.onFullscreenEnter = null
        app.tabManager.onFullscreenExit = null
        detachCurrentWebView()
        super.onDestroy()
    }

    private fun setupSystemBarInsets() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        val topBaseLeft = binding.topBar.paddingLeft
        val topBaseTop = binding.topBar.paddingTop
        val topBaseRight = binding.topBar.paddingRight
        val topBaseBottom = binding.topBar.paddingBottom

        val bottomBaseLeft = binding.bottomBar.paddingLeft
        val bottomBaseTop = binding.bottomBar.paddingTop
        val bottomBaseRight = binding.bottomBar.paddingRight
        val bottomBaseBottom = binding.bottomBar.paddingBottom

        ViewCompat.setOnApplyWindowInsetsListener(binding.root) { _, insets ->
            val systemBars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())

            binding.topBar.setPadding(
                topBaseLeft + systemBars.left,
                topBaseTop + systemBars.top,
                topBaseRight + systemBars.right,
                topBaseBottom
            )
            binding.bottomBar.setPadding(
                bottomBaseLeft + systemBars.left,
                bottomBaseTop,
                bottomBaseRight + systemBars.right,
                bottomBaseBottom + maxOf(systemBars.bottom, ime.bottom)
            )
            insets
        }
        ViewCompat.requestApplyInsets(binding.root)
    }

    private fun setupControls() {
        binding.etOmnibox.setOnEditorActionListener { v, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_SEARCH) {
                val query = v.text?.toString().orEmpty()
                app.tabManager.loadInputInActiveTab(query)
                hideKeyboard(v)
                v.clearFocus()
                true
            } else {
                false
            }
        }

        binding.btnReload.setOnClickListener {
            val tab = app.tabManager.getActiveTab() ?: return@setOnClickListener
            val wv = tab.webView ?: app.tabManager.wakeTab(tab)
            if (tab.isLoading) {
                wv.stopLoading()
            } else {
                wv.reload()
            }
        }

        binding.btnShields.setOnClickListener {
            openShieldsSheet()
        }

        binding.btnBack.setOnClickListener {
            val wv = app.tabManager.getActiveTab()?.webView ?: return@setOnClickListener
            if (wv.canGoBack()) wv.goBack()
        }

        binding.btnForward.setOnClickListener {
            val wv = app.tabManager.getActiveTab()?.webView ?: return@setOnClickListener
            if (wv.canGoForward()) wv.goForward()
        }

        binding.btnNewTab.setOnClickListener {
            app.tabManager.createTab(select = true)
        }

        binding.btnTabs.setOnClickListener {
            TabSwitcherBottomSheet().show(supportFragmentManager, TabSwitcherBottomSheet.TAG)
        }

        binding.btnBottomShields.setOnClickListener {
            openShieldsSheet()
        }

        binding.nowPlayingBar.setOnClickListener {
            val mediaTabId = app.tabManager.state.value.activeMediaState?.tabId ?: return@setOnClickListener
            app.tabManager.selectTab(mediaTabId)
        }

        binding.btnNowPlayingToggle.setOnClickListener {
            val mediaTabId = app.tabManager.state.value.activeMediaState?.tabId
            app.tabManager.sendMediaControl("toggle", mediaTabId)
        }
    }

    private fun openShieldsSheet() {
        val sheet = ShieldsBottomSheet().apply {
            onReloadRequested = {
                app.tabManager.getActiveTab()?.webView?.reload()
            }
        }
        sheet.show(supportFragmentManager, ShieldsBottomSheet.TAG)
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customFullscreenView != null) {
                    exitFullscreen()
                    return
                }
                val wv = app.tabManager.getActiveTab()?.webView
                if (wv != null && wv.canGoBack()) {
                    wv.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }

    private fun setupFullscreenCallbacks() {
        app.tabManager.onFullscreenEnter = { view, callback ->
            enterFullscreen(view, callback)
        }
        app.tabManager.onFullscreenExit = {
            exitFullscreen()
        }
    }

    private fun enterFullscreen(view: View, callback: WebChromeClient.CustomViewCallback) {
        if (customFullscreenView != null) {
            callback.onCustomViewHidden()
            return
        }
        customFullscreenView = view
        customFullscreenCallback = callback
        binding.fullscreenContainer.removeAllViews()
        binding.fullscreenContainer.addView(
            view,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        binding.fullscreenContainer.visibility = View.VISIBLE
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    private fun exitFullscreen() {
        val view = customFullscreenView ?: return
        binding.fullscreenContainer.removeView(view)
        binding.fullscreenContainer.visibility = View.GONE
        customFullscreenView = null
        customFullscreenCallback?.onCustomViewHidden()
        customFullscreenCallback = null
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.show(WindowInsetsCompat.Type.systemBars())
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        val focusTabId = intent.getStringExtra(EXTRA_FOCUS_TAB_ID)
        if (!focusTabId.isNullOrBlank()) {
            app.tabManager.selectTab(focusTabId)
            return
        }
        if (intent.action == Intent.ACTION_VIEW) {
            val url = intent.dataString
            if (!url.isNullOrBlank()) {
                app.tabManager.createTab(initialUrl = url, select = true)
            }
        }
    }

    private fun renderSnapshot(snapshot: TabSnapshot) {
        val activeTab = snapshot.tabs.firstOrNull { it.id == snapshot.activeTabId }
            ?: snapshot.tabs.firstOrNull()

        if (activeTab != null) {
            attachTabWebView(activeTab)

            if (!binding.etOmnibox.hasFocus()) {
                if (binding.etOmnibox.text?.toString() != activeTab.url) {
                    binding.etOmnibox.setText(activeTab.url)
                }
            }

            val isHttps = activeTab.url.startsWith("https://", ignoreCase = true)
            binding.ivHttpsIcon.setImageResource(
                if (isHttps) R.drawable.ic_lock else R.drawable.ic_lock_open
            )

            binding.tvShieldsBadge.text = activeTab.blockedCount.toString()
            binding.btnTabs.text = snapshot.tabs.size.toString()

            binding.progressBar.visibility =
                if (activeTab.isLoading && activeTab.progress < 100) View.VISIBLE else View.GONE
            binding.progressBar.progress = activeTab.progress

            binding.btnBack.alpha = if (activeTab.webView?.canGoBack() == true) 1.0f else 0.4f
            binding.btnForward.alpha = if (activeTab.webView?.canGoForward() == true) 1.0f else 0.4f
        }

        val media = snapshot.activeMediaState
        val showMiniBar = media != null && media.hasMedia && media.tabId != activeTab?.id
        if (showMiniBar && media != null) {
            binding.nowPlayingBar.visibility = View.VISIBLE
            binding.tvNowPlayingTitle.text = media.title.ifBlank { getString(R.string.media_playing_in_background) }
            binding.btnNowPlayingToggle.setImageResource(
                if (media.playing) R.drawable.ic_pause else R.drawable.ic_play
            )
        } else {
            binding.nowPlayingBar.visibility = View.GONE
        }
    }

    private fun attachTabWebView(tab: BrowserTab) {
        val webView = tab.webView ?: app.tabManager.wakeTab(tab)
        if (attachedTabId == tab.id && webView.parent === binding.webViewContainer) {
            return
        }
        detachCurrentWebView()
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.attachBaseContextForActivity(this)
        binding.webViewContainer.addView(
            webView,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        attachedTabId = tab.id
    }

    private fun detachCurrentWebView() {
        val currentTab = attachedTabId?.let { id ->
            app.tabManager.getAllTabs().firstOrNull { it.id == id }
        }
        currentTab?.webView?.detachActivityContext()
        binding.webViewContainer.removeAllViews()
        attachedTabId = null
    }

    private fun hideKeyboard(view: View) {
        val imm = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
        imm.hideSoftInputFromWindow(view.windowToken, 0)
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    companion object {
        const val EXTRA_FOCUS_TAB_ID = "extra_focus_tab_id"
    }
}
