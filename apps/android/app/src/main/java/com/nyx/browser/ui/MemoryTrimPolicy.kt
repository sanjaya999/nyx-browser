package com.nyx.browser.ui

data class TabMemoryCandidate(
    val id: String,
    val isActive: Boolean,
    val isAudible: Boolean,
    val isHibernated: Boolean,
    val lastActiveAtMs: Long
)

object MemoryTrimPolicy {
    const val MAX_LIVE_WEBVIEWS = 4

    // Mirrors android.content.ComponentCallbacks2 levels for pure-JVM unit testing.
    const val TRIM_MEMORY_RUNNING_MODERATE = 5
    const val TRIM_MEMORY_RUNNING_LOW = 10
    const val TRIM_MEMORY_RUNNING_CRITICAL = 15
    const val TRIM_MEMORY_UI_HIDDEN = 20
    const val TRIM_MEMORY_BACKGROUND = 40
    const val TRIM_MEMORY_MODERATE = 60
    const val TRIM_MEMORY_COMPLETE = 80

    /**
     * Critical safety invariants:
     * NEVER hibernate the active tab or any audible/media-playing tab.
     */
    fun canHibernate(tab: TabMemoryCandidate): Boolean {
        if (tab.isHibernated) return false
        if (tab.isActive) return false
        if (tab.isAudible) return false
        return true
    }

    /**
     * Selects the oldest silent background tabs to hibernate when live
     * non-audible WebViews exceed [maxLiveWebViews].
     */
    fun selectForLiveLimit(
        tabs: List<TabMemoryCandidate>,
        maxLiveWebViews: Int = MAX_LIVE_WEBVIEWS
    ): List<String> {
        val eligible = tabs
            .filter { canHibernate(it) }
            .sortedBy { it.lastActiveAtMs }

        val liveNonAudible = tabs.count { !it.isHibernated && !it.isAudible }
        val excess = liveNonAudible - maxLiveWebViews.coerceAtLeast(1)
        if (excess <= 0) return emptyList()

        return eligible.take(excess).map { it.id }
    }

    /**
     * Selects silent background tabs to hibernate in response to Android's
     * ComponentCallbacks2.onTrimMemory(level).
     */
    fun selectForTrimMemory(
        tabs: List<TabMemoryCandidate>,
        level: Int,
        maxLiveWebViews: Int = MAX_LIVE_WEBVIEWS
    ): List<String> {
        val eligible = tabs
            .filter { canHibernate(it) }
            .sortedBy { it.lastActiveAtMs }
        if (eligible.isEmpty()) return emptyList()

        return when {
            level >= TRIM_MEMORY_COMPLETE ||
                level == TRIM_MEMORY_MODERATE ||
                level == TRIM_MEMORY_BACKGROUND ||
                level == TRIM_MEMORY_UI_HIDDEN ||
                level == TRIM_MEMORY_RUNNING_CRITICAL -> {
                eligible.map { it.id }
            }
            level == TRIM_MEMORY_RUNNING_LOW -> {
                val keepSilent = 1
                val dropCount = (eligible.size - keepSilent).coerceAtLeast(0)
                if (dropCount > 0) eligible.take(dropCount).map { it.id } else emptyList()
            }
            level == TRIM_MEMORY_RUNNING_MODERATE -> {
                selectForLiveLimit(tabs, maxLiveWebViews)
            }
            else -> emptyList()
        }
    }

    fun shouldClearRamCache(level: Int): Boolean {
        return level >= TRIM_MEMORY_RUNNING_LOW
    }
}
