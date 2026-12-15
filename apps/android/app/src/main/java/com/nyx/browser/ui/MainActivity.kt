package com.nyx.browser.ui

import android.Manifest
import android.webkit.WebView
import android.widget.TextView
import androidx.core.widget.doAfterTextChanged
import android.app.KeyguardManager
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.os.PersistableBundle
import com.google.android.material.snackbar.Snackbar
import com.nyx.browser.passwords.Login
import com.nyx.browser.passwords.PasswordStore
import com.nyx.browser.passwords.StoredLogin
import android.app.DownloadManager
import android.net.Uri
import android.provider.Settings
import android.webkit.ValueCallback
import android.widget.PopupMenu
import android.widget.Toast
import com.google.android.material.dialog.MaterialAlertDialogBuilder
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
import com.nyx.browser.browser.PageFailure
import com.nyx.browser.R
import com.nyx.browser.databinding.ActivityMainBinding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity(), TabManager.PasswordUi {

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

    private var pendingFilePage: Pair<String, String>? = null
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        // Only return content explicitly selected through the system document picker.
        val current = app.tabManager.getActiveTab()
        val samePage = current != null && pendingFilePage == (current.id to current.url) && current.webView?.url == current.url
        pendingFileCallback?.onReceiveValue(if (samePage) uris?.filter { it.scheme == "content" }?.toTypedArray() else null)
        pendingFilePage = null
        pendingFileCallback = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        app = application as NyxApplication
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        setupSystemBarInsets()
        setupControls()
        setupBackNavigation()
        setupFullscreenCallbacks()
        setupFileChooser()
        app.tabManager.passwordUi = this
        app.tabManager.confirmSiteAction = { title, message, respond ->
            if (isFinishing || !hasWindowFocus() || customFullscreenView != null) respond(false)
            else MaterialAlertDialogBuilder(this)
                .setTitle(title)
                .setMessage(message)
                .setPositiveButton("Allow once") { _, _ -> respond(true) }
                .setNegativeButton("Cancel") { _, _ -> respond(false) }
                .setOnCancelListener { respond(false) }
                .show()
        }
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
        if (debugging) {
            WebView.setWebContentsDebuggingEnabled(false)
            debugging = false
        }
        // Keep active WebViews alive for background audio playback.
    }

    override fun onDestroy() {
        if (debugging) WebView.setWebContentsDebuggingEnabled(false)
        stateJob?.cancel()
        uiScope.cancel()
        app.tabManager.onFullscreenEnter = null
        app.tabManager.onFullscreenExit = null
        app.tabManager.fileChooserHandler = null
        if (app.tabManager.passwordUi === this) {
            app.tabManager.passwordUi = null
            app.tabManager.confirmSiteAction = null
        }
        fillSnackbar?.dismiss()
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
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

    private var debugging = false

    private fun updateSuggestions(query: String) {
        val list = binding.suggestions
        list.removeAllViews()
        if (binding.etOmnibox.hasFocus()) {
            val density = resources.displayMetrics.density
            val count = if (resources.configuration.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE) 2 else 4
            app.browserPrefs.suggestions(query).take(count).forEach { page ->
                list.addView(TextView(this).apply {
                    text = "${page.title.take(64)}\n${page.url}"
                    maxLines = 2
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    setTextColor(ContextCompat.getColor(context, R.color.nyx_text_primary))
                    val pad = (8 * density).toInt()
                    setPadding(2 * pad, pad, 2 * pad, pad)
                    setOnClickListener {
                        binding.etOmnibox.clearFocus()
                        hideKeyboard(binding.etOmnibox)
                        app.tabManager.loadInputInActiveTab(page.url)
                    }
                })
            }
        }
        list.visibility = if (list.childCount == 0) View.GONE else View.VISIBLE
    }

    private fun setupControls() {
        binding.etOmnibox.setOnFocusChangeListener { _, focused ->
            updateSuggestions("")
            if (focused) {
                binding.ivHttpsIcon.setImageResource(R.drawable.ic_lock_open)
                binding.ivHttpsIcon.setColorFilter(ContextCompat.getColor(this, R.color.nyx_text_secondary))
            }
            if (!focused) binding.etOmnibox.setText(app.tabManager.getActiveTab()?.url.orEmpty())
        }
        binding.etOmnibox.doAfterTextChanged {
            if (binding.etOmnibox.hasFocus()) updateSuggestions(it.toString())
        }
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

        binding.errorRetry.setOnClickListener {
            val tab = app.tabManager.getActiveTab() ?: return@setOnClickListener
            app.tabManager.loadUrlInTab(tab, tab.url)
        }
        binding.errorBack.setOnClickListener {
            val tab = app.tabManager.getActiveTab() ?: return@setOnClickListener
            val view = tab.webView
            if (view?.canGoBack() == true) view.goBack()
            else app.tabManager.loadUrlInTab(tab, app.browserPrefs.searchEngine.homeUrl)
        }
        binding.btnReload.setOnClickListener {
            val tab = app.tabManager.getActiveTab() ?: return@setOnClickListener
            val wv = tab.webView ?: app.tabManager.wakeTab(tab)
            if (tab.isLoading) {
                app.tabManager.stopLoading(tab)
            } else if (tab.failure != null) {
                binding.errorRetry.performClick()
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

        binding.btnMenu.setOnClickListener { showMainMenu(it) }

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
                if (binding.etOmnibox.hasFocus()) {
                    binding.etOmnibox.clearFocus()
                    return
                }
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

    // ---- Menu: bookmarks, history, search engine, passwords, downloads -----------------

    private fun showMainMenu(anchor: View) {
        val tab = app.tabManager.getActiveTab()
        val url = tab?.url.orEmpty()
        val isWebPage = url.startsWith("http://") || url.startsWith("https://")
        val prefs = app.browserPrefs
        binding.etOmnibox.clearFocus()
        val popup = PopupMenu(this, anchor)
        val menu = popup.menu
        menu.add(0, MENU_SETTINGS, 0, "Settings")
        menu.add(0, MENU_SECURITY, 0, "Security")
        menu.add(0, MENU_FILL, 0, "Fill saved login")
        if (isWebPage) {
            menu.add(0, MENU_BOOKMARK, 0, if (prefs.isBookmarked(url)) R.string.menu_remove_bookmark else R.string.menu_add_bookmark)
        }
        menu.add(0, MENU_BOOKMARKS, 1, R.string.menu_bookmarks)
        menu.add(0, MENU_HISTORY, 2, R.string.menu_history)
        menu.add(0, MENU_DOWNLOADS, 3, R.string.menu_downloads)
        menu.add(0, MENU_SEARCH, 4, getString(R.string.menu_search_engine, prefs.searchEngine.label))
        menu.add(0, MENU_PASSWORDS, 5, R.string.menu_passwords)
        menu.add(0, MENU_SHIELDS, 6, R.string.menu_shields)
        popup.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                MENU_SETTINGS -> showSettings()
                MENU_SECURITY -> MaterialAlertDialogBuilder(this)
                    .setTitle("Security")
                    .setMessage("HTTPS required outside localhost\nMixed content blocked\nThird-party cookies blocked\nProtected media requires approval\nSafe Browsing enabled where available\n\nWebView ${WebView.getCurrentWebViewPackage()?.versionName ?: "unknown"}\nDebugging ${if (debugging) "on" else "off"}")
                    .setPositiveButton(R.string.close, null).show()
                MENU_FILL -> {
                    val origin = PasswordStore.originOf(url)
                    when {
                        !prefs.autofillEnabled -> showSettings()
                        origin == null -> toast("Open an HTTPS login page first")
                        !app.passwordStore.hasLoginsFor(origin) -> toast("No saved login for $origin. Sign in and choose Save first.")
                        else -> tab?.webView?.evaluateJavascript("window.dispatchEvent(new Event('nyx-request-fill'))", null)
                    }
                }
                MENU_BOOKMARK -> {
                    val added = prefs.toggleBookmark(url, tab?.title.orEmpty())
                    toast(if (added) R.string.bookmark_added else R.string.bookmark_removed)
                }
                MENU_BOOKMARKS -> showSavedPages(bookmarks = true)
                MENU_HISTORY -> showSavedPages(bookmarks = false)
                MENU_DOWNLOADS -> openDownloads()
                MENU_SEARCH -> chooseSearchEngine()
                MENU_PASSWORDS -> showPasswordManager()
                MENU_SHIELDS -> openShieldsSheet()
            }
            true
        }
        popup.show()
    }

    private fun showSettings() {
        val prefs = app.browserPrefs
        val options = arrayOf("Save passwords and offer autofill", "Save browsing and search history",
            "Suggest local history and bookmarks", "Developer tools · WebView debugging")
        val checked = booleanArrayOf(prefs.autofillEnabled, prefs.historyEnabled, prefs.suggestionsEnabled, debugging)
        MaterialAlertDialogBuilder(this)
            .setTitle("Settings")
            .setMultiChoiceItems(options, checked) { dialog, index, enabled ->
                when (index) {
                    0 -> {
                        prefs.autofillEnabled = enabled
                        if (!enabled) fillSnackbar?.dismiss()
                    }
                    1 -> prefs.historyEnabled = enabled
                    2 -> prefs.suggestionsEnabled = enabled
                    3 -> {
                        dialog.dismiss()
                        if (!enabled) {
                            WebView.setWebContentsDebuggingEnabled(false)
                            debugging = false
                        } else {
                            MaterialAlertDialogBuilder(this)
                                .setTitle("Enable developer tools?")
                                .setMessage("A connected computer with Android debugging access can read and change all open pages. Use only a trusted computer. Open chrome://inspect on that computer. Debugging turns off when you leave Nyx.")
                                .setPositiveButton("Enable") { _, _ ->
                                    WebView.setWebContentsDebuggingEnabled(true)
                                    debugging = true
                                }
                                .setNegativeButton("Cancel", null).show()
                        }
                    }
                }
            }
            .setNeutralButton("Search engine") { _, _ -> chooseSearchEngine() }
            .setPositiveButton(R.string.close, null).show()
    }

    private fun showSavedPages(bookmarks: Boolean) {
        val prefs = app.browserPrefs
        val pages = if (bookmarks) prefs.bookmarks() else prefs.history()
        val builder = MaterialAlertDialogBuilder(this)
            .setTitle(if (bookmarks) R.string.menu_bookmarks else R.string.menu_history)
            .setNegativeButton(R.string.close, null)
        if (pages.isEmpty()) {
            builder.setMessage(if (bookmarks) R.string.bookmarks_empty else R.string.history_empty).show()
            return
        }
        val labels = pages.map { p ->
            val host = Uri.parse(p.url).host.orEmpty()
            "${p.title.take(80)}\n$host"
        }.toTypedArray()
        builder.setItems(labels) { _, which -> app.tabManager.loadInputInActiveTab(pages[which].url) }
        if (!bookmarks) {
            builder.setNeutralButton(R.string.history_clear) { _, _ ->
                prefs.clearHistory()
                toast(R.string.history_cleared)
            }
        }
        val dialog = builder.show()
        if (bookmarks) {
            dialog.listView?.setOnItemLongClickListener { _, _, position, _ ->
                val page = pages[position]
                MaterialAlertDialogBuilder(this)
                    .setTitle(page.title)
                    .setMessage(page.url)
                    .setPositiveButton(R.string.delete) { _, _ ->
                        prefs.removeBookmark(page.url)
                        toast(R.string.bookmark_removed)
                        dialog.dismiss()
                        showSavedPages(bookmarks = true)
                    }
                    .setNegativeButton(R.string.close, null)
                    .show()
                true
            }
        }
    }

    private fun chooseSearchEngine() {
        val engines = SearchEngine.entries
        val current = engines.indexOf(app.browserPrefs.searchEngine)
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.choose_search_engine)
            .setSingleChoiceItems(engines.map { it.label }.toTypedArray(), current) { dialog, which ->
                val engine = engines[which]
                app.browserPrefs.searchEngine = engine
                TabManager.searchEngine = engine
                toast(getString(R.string.search_engine_set, engine.label))
                dialog.dismiss()
            }
            .setNegativeButton(R.string.close, null)
            .show()
    }

    // ---- Built-in password manager -------------------------------------------------

    private var fillSnackbar: Snackbar? = null
    private var fillOfferTabId: String? = null
    private var fillOfferOrigin: String? = null
    private var pendingReveal: (() -> Unit)? = null
    private val confirmCredentialLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK) pendingReveal?.invoke()
        pendingReveal = null
    }

    private fun hostOf(origin: String): String = origin.removePrefix("https://")

    override fun offerSave(tabId: String, origin: String, username: String, password: String, isUpdate: Boolean) {
        if (!app.tabManager.isActiveTab(tabId) || isFinishing) return
        val who = username.ifBlank { getString(R.string.password_no_username) }
        MaterialAlertDialogBuilder(this)
            .setTitle(if (isUpdate) R.string.password_update_title else R.string.password_save_title)
            .setMessage(getString(R.string.password_save_message, who, hostOf(origin)))
            .setPositiveButton(if (isUpdate) R.string.password_update else R.string.password_save) { _, _ ->
                app.passwordStore.save(origin, username, password)
                toast(R.string.password_saved)
            }
            .setNeutralButton(R.string.password_never) { _, _ -> app.passwordStore.neverSaveFor(origin) }
            .setNegativeButton(R.string.password_not_now, null)
            .show()
    }

    override fun offerFill(tabId: String, origin: String, logins: List<Login>, fill: (Login) -> Unit) {
        if (!app.tabManager.isActiveTab(tabId) || isFinishing) return
        fillSnackbar?.dismiss()
        val label = if (logins.size == 1) {
            getString(R.string.password_fill_one, logins[0].username.ifBlank { hostOf(origin) })
        } else {
            getString(R.string.password_fill_many, logins.size)
        }
        fillOfferTabId = tabId
        fillOfferOrigin = origin
        // Stays up until used, dismissed, or the user leaves this page / tab.
        fillSnackbar = Snackbar.make(binding.root, label, Snackbar.LENGTH_INDEFINITE)
            .setAnchorView(binding.bottomBar)
            .setAction(R.string.password_fill) {
                if (logins.size == 1) {
                    fill(logins[0])
                } else {
                    MaterialAlertDialogBuilder(this)
                        .setTitle(hostOf(origin))
                        .setItems(logins.map { it.username.ifBlank { getString(R.string.password_no_username) } }.toTypedArray()) { _, which ->
                            fill(logins[which])
                        }
                        .setNegativeButton(R.string.close, null)
                        .show()
                }
            }
            .also { it.show() }
    }

    private fun showPasswordManager() {
        val store = app.passwordStore
        val entries = store.allEntries()
        val builder = MaterialAlertDialogBuilder(this)
            .setTitle(R.string.passwords_title)
            .setNeutralButton(R.string.passwords_android_autofill) { _, _ -> showPasswordsInfo() }
            .setNegativeButton(R.string.close, null)
        if (entries.isEmpty()) {
            builder.setMessage(R.string.passwords_empty).show()
            return
        }
        val labels = entries.map { e -> "${hostOf(e.origin)}\n${e.username.ifBlank { getString(R.string.password_no_username) }}" }
        builder.setItems(labels.toTypedArray()) { _, which -> showLoginActions(entries[which]) }.show()
    }

    private fun showLoginActions(entry: StoredLogin) {
        val actions = arrayOf(
            getString(R.string.password_show),
            getString(R.string.password_copy),
            getString(R.string.delete)
        )
        MaterialAlertDialogBuilder(this)
            .setTitle(hostOf(entry.origin))
            .setItems(actions) { _, which ->
                when (which) {
                    0 -> withDeviceUnlock {
                        MaterialAlertDialogBuilder(this)
                            .setTitle(entry.username.ifBlank { hostOf(entry.origin) })
                            .setMessage(app.passwordStore.reveal(entry) ?: getString(R.string.password_unreadable))
                            .setPositiveButton(R.string.close, null)
                            .show()
                    }
                    1 -> withDeviceUnlock {
                        val secret = app.passwordStore.reveal(entry) ?: return@withDeviceUnlock
                        val clip = ClipData.newPlainText("password", secret)
                        if (Build.VERSION.SDK_INT >= 33) {
                            clip.description.extras = PersistableBundle().apply {
                                putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                            }
                        }
                        (getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(clip)
                        toast(R.string.password_copied)
                    }
                    2 -> MaterialAlertDialogBuilder(this)
                        .setTitle(R.string.password_delete_title)
                        .setMessage(getString(R.string.password_save_message, entry.username, hostOf(entry.origin)))
                        .setPositiveButton(R.string.delete) { _, _ ->
                            app.passwordStore.delete(entry.origin, entry.username)
                            showPasswordManager()
                        }
                        .setNegativeButton(R.string.close, null)
                        .show()
                }
            }
            .setNegativeButton(R.string.close, null)
            .show()
    }

    /** Ask for the phone's PIN / pattern / fingerprint before showing or copying a password. */
    @Suppress("DEPRECATION")
    private fun withDeviceUnlock(action: () -> Unit) {
        val keyguard = getSystemService(KEYGUARD_SERVICE) as KeyguardManager
        if (!keyguard.isDeviceSecure) {
            toast("Set a screen lock to view or copy passwords")
            return
        }
        val intent = keyguard.createConfirmDeviceCredentialIntent(
            getString(R.string.passwords_title),
            getString(R.string.password_unlock_reason)
        ) ?: run { toast("Device unlock unavailable"); return }
        pendingReveal = action
        confirmCredentialLauncher.launch(intent)
    }

    private fun showPasswordsInfo() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.passwords_title)
            .setMessage(R.string.passwords_message)
            .setPositiveButton(R.string.passwords_open_settings) { _, _ -> openAutofillSettings() }
            .setNegativeButton(R.string.close, null)
            .show()
    }

    private fun openAutofillSettings() {
        val candidates = buildList {
            if (Build.VERSION.SDK_INT >= 34) add(Intent("android.settings.CREDENTIAL_PROVIDER"))
            add(Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE).setData(Uri.parse("package:$packageName")))
            add(Intent(Settings.ACTION_SETTINGS))
        }
        for (intent in candidates) {
            try {
                startActivity(intent)
                return
            } catch (_: Exception) {
                // try the next one
            }
        }
    }

    private fun openDownloads() {
        try {
            startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Exception) {
            toast(R.string.download_unsupported)
        }
    }

    private fun toast(resId: Int) = Toast.makeText(this, resId, Toast.LENGTH_SHORT).show()
    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()

    private fun setupFileChooser() {
        app.tabManager.fileChooserHandler = { callback, params ->
            pendingFileCallback?.onReceiveValue(null)
            pendingFilePage = app.tabManager.getActiveTab()?.let { it.id to it.url }
            pendingFileCallback = callback
            try {
                fileChooserLauncher.launch(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = params.acceptTypes.singleOrNull()?.takeIf { it.contains('/') } ?: "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
                })
                true
            } catch (_: Exception) {
                pendingFileCallback = null
                false
            }
        }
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
            if (url != null && app.httpsFirstController.isWebAddress(url)) {
                app.tabManager.createTab(initialUrl = url, select = true)
            }
        }
    }

    private var progressTab: String? = null
    private var progressRevision = -1L
    private var displayedProgress = 0

    private fun renderLoading(tab: BrowserTab) {
        val bar = binding.progressBar
        val changed = tab.id != progressTab || tab.loadRevision != progressRevision
        if (changed || tab.failure != null) {
            bar.animate().cancel()
            bar.alpha = 1f
            bar.visibility = View.INVISIBLE
            bar.setProgress(0, false)
            displayedProgress = 0
            progressTab = tab.id
            progressRevision = tab.loadRevision
        }
        if (tab.isLoading && tab.failure == null) {
            val target = tab.progress.coerceIn(6, 96)
            if (target > displayedProgress) {
                bar.visibility = View.VISIBLE
                bar.setProgress(target, displayedProgress != 0)
                displayedProgress = target
            }
        } else if (displayedProgress in 1..99) {
            displayedProgress = 100
            bar.setProgress(100, true)
            bar.animate().alpha(0f).setStartDelay(120).setDuration(190).withEndAction {
                bar.visibility = View.INVISIBLE
            }.start()
        }
        binding.btnReload.setImageResource(if (tab.isLoading) R.drawable.ic_close else R.drawable.ic_refresh)
        binding.btnReload.contentDescription = getString(if (tab.isLoading) R.string.stop_loading else R.string.reload)
    }

    private fun renderFailure(tab: BrowserTab) {
        val failure = tab.failure
        binding.errorPage.visibility = if (failure == null) View.GONE else View.VISIBLE
        binding.webViewContainer.visibility = if (failure == null) View.VISIBLE else View.GONE
        if (failure == null) return
        fillSnackbar?.dismiss()
        val unsafe = failure == PageFailure.UNSAFE
        binding.errorIcon.setImageResource(when (failure) {
            PageFailure.CERTIFICATE, PageFailure.UNSAFE, PageFailure.BLOCKED -> R.drawable.ic_shield
            PageFailure.TIMEOUT, PageFailure.REDIRECT -> R.drawable.ic_refresh
            else -> R.drawable.ic_disconnect
        })
        binding.errorTitle.text = failure.title
        binding.errorHost.text = Uri.parse(tab.url).host.orEmpty()
        binding.errorDetail.text = failure.advice
        binding.errorCode.text = tab.failureCode
        binding.errorRetry.visibility = if (unsafe) View.GONE else View.VISIBLE
        binding.errorBack.text = if (tab.webView?.canGoBack() == true) "Go back" else "Go home"
    }

    private fun renderSnapshot(snapshot: TabSnapshot) {
        val activeTab = snapshot.tabs.firstOrNull { it.id == snapshot.activeTabId } ?: snapshot.tabs.firstOrNull()
        fillSnackbar?.let { bar ->
            if (bar.isShownOrQueued && (activeTab == null || activeTab.id != fillOfferTabId ||
                    PasswordStore.originOf(activeTab.url) != fillOfferOrigin)
            ) {
                bar.dismiss()
                fillSnackbar = null
            }
        }

        if (activeTab != null) {
            // Edit focus must never carry an old address or suggestion list across tabs.
            if (attachedTabId != activeTab.id) {
                if (binding.etOmnibox.hasFocus()) {
                    hideKeyboard(binding.etOmnibox)
                    binding.browserChromeRoot.requestFocus()
                }
                binding.suggestions.visibility = View.GONE
                binding.etOmnibox.setText(activeTab.url)
            }
            attachTabWebView(activeTab)

            if (!binding.etOmnibox.hasFocus()) {
                if (binding.etOmnibox.text?.toString() != activeTab.url) {
                    binding.etOmnibox.setText(activeTab.url)
                }
            }

            val view = activeTab.webView
            val isHttps = !binding.etOmnibox.hasFocus() && activeTab.failure == null && !activeTab.isLoading && view?.certificate != null &&
                activeTab.url.startsWith("https://", ignoreCase = true) && view.url == activeTab.url
            binding.ivHttpsIcon.setImageResource(
                if (isHttps) R.drawable.ic_lock else R.drawable.ic_lock_open
            )

            binding.ivHttpsIcon.setColorFilter(ContextCompat.getColor(this,
                if (isHttps) R.color.nyx_success else R.color.nyx_text_secondary))
            binding.tvShieldsBadge.text = activeTab.blockedCount.toString()
            binding.btnTabs.text = snapshot.tabs.size.toString()

            renderLoading(activeTab)
            renderFailure(activeTab)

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
        private const val MENU_SECURITY = 10
        private const val MENU_SETTINGS = 8
        private const val MENU_FILL = 9
        private const val MENU_BOOKMARK = 1
        private const val MENU_BOOKMARKS = 2
        private const val MENU_HISTORY = 3
        private const val MENU_DOWNLOADS = 4
        private const val MENU_SEARCH = 5
        private const val MENU_PASSWORDS = 6
        private const val MENU_SHIELDS = 7
    }
}
