package com.nyx.browser.adblock

import android.content.Context
import android.content.SharedPreferences
import java.util.concurrent.ConcurrentHashMap

enum class ShieldsLevel {
    STRICT,
    STANDARD,
    OFF
}

interface ShieldsPersistence {
    fun getString(key: String, defaultValue: String?): String?
    fun putString(key: String, value: String?)
    fun getBoolean(key: String, defaultValue: Boolean): Boolean
    fun putBoolean(key: String, value: Boolean)
    fun getAll(): Map<String, *>
}

class InMemoryShieldsPersistence : ShieldsPersistence {
    private val map = ConcurrentHashMap<String, Any>()

    override fun getString(key: String, defaultValue: String?): String? =
        map[key] as? String ?: defaultValue

    override fun putString(key: String, value: String?) {
        if (value == null) map.remove(key) else map[key] = value
    }

    override fun getBoolean(key: String, defaultValue: Boolean): Boolean =
        map[key] as? Boolean ?: defaultValue

    override fun putBoolean(key: String, value: Boolean) {
        map[key] = value
    }

    override fun getAll(): Map<String, *> = HashMap(map)
}

class SharedPrefsShieldsPersistence(context: Context) : ShieldsPersistence {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override fun getString(key: String, defaultValue: String?): String? =
        prefs.getString(key, defaultValue)

    override fun putString(key: String, value: String?) {
        prefs.edit().apply {
            if (value == null) remove(key) else putString(key, value)
        }.apply()
    }

    override fun getBoolean(key: String, defaultValue: Boolean): Boolean =
        prefs.getBoolean(key, defaultValue)

    override fun putBoolean(key: String, value: Boolean) {
        prefs.edit().putBoolean(key, value).apply()
    }

    override fun getAll(): Map<String, *> = prefs.all

    companion object {
        private const val PREFS_NAME = "nyx_shields_store"
    }
}

class ShieldsStore(
    private val persistence: ShieldsPersistence
) {
    private val hostLevels = ConcurrentHashMap<String, ShieldsLevel>()
    @Volatile
    private var defaultLevel: ShieldsLevel = ShieldsLevel.STRICT
    @Volatile
    private var backgroundAudioEnabled: Boolean = true

    init {
        loadFromPersistence()
    }

    private fun loadFromPersistence() {
        val defaultStr = persistence.getString(KEY_DEFAULT_LEVEL, ShieldsLevel.STRICT.name)
        defaultLevel = parseLevel(defaultStr) ?: ShieldsLevel.STRICT
        backgroundAudioEnabled = persistence.getBoolean(KEY_BACKGROUND_AUDIO, true)

        for ((key, value) in persistence.getAll()) {
            if (key.startsWith(PREFIX_HOST_LEVEL) && value is String) {
                val host = key.removePrefix(PREFIX_HOST_LEVEL)
                parseLevel(value)?.let { hostLevels[host] = it }
            }
        }
    }

    fun getDefaultLevel(): ShieldsLevel = defaultLevel

    fun setDefaultLevel(level: ShieldsLevel) {
        defaultLevel = level
        persistence.putString(KEY_DEFAULT_LEVEL, level.name)
    }

    fun getLevelForHost(host: String?): ShieldsLevel {
        val normalized = DomainUtils.normalizeHost(host)
        if (normalized.isEmpty()) return defaultLevel
        return hostLevels[normalized] ?: defaultLevel
    }

    fun setLevelForHost(host: String, level: ShieldsLevel) {
        val normalized = DomainUtils.normalizeHost(host)
        if (normalized.isEmpty()) return
        hostLevels[normalized] = level
        persistence.putString(PREFIX_HOST_LEVEL + normalized, level.name)
    }

    fun isAllowlisted(host: String?): Boolean = getLevelForHost(host) == ShieldsLevel.OFF

    fun setAllowlisted(host: String, allowlisted: Boolean) {
        setLevelForHost(host, if (allowlisted) ShieldsLevel.OFF else defaultLevel)
    }

    fun isBackgroundAudioEnabled(): Boolean = backgroundAudioEnabled

    fun setBackgroundAudioEnabled(enabled: Boolean) {
        backgroundAudioEnabled = enabled
        persistence.putBoolean(KEY_BACKGROUND_AUDIO, enabled)
    }

    private fun parseLevel(name: String?): ShieldsLevel? =
        if (name == null) null else ShieldsLevel.entries.firstOrNull { it.name == name }

    companion object {
        private const val KEY_DEFAULT_LEVEL = "default_level"
        private const val KEY_BACKGROUND_AUDIO = "background_audio_enabled"
        private const val PREFIX_HOST_LEVEL = "host_level:"
    }
}
