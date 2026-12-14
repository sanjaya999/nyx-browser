package com.nyx.browser

import com.nyx.browser.ui.MemoryTrimPolicy
import com.nyx.browser.ui.TabMemoryCandidate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MemoryTrimPolicyTest {

    private fun tab(
        id: String,
        isActive: Boolean = false,
        isAudible: Boolean = false,
        isHibernated: Boolean = false,
        lastActiveAtMs: Long = 0L
    ) = TabMemoryCandidate(
        id = id,
        isActive = isActive,
        isAudible = isAudible,
        isHibernated = isHibernated,
        lastActiveAtMs = lastActiveAtMs
    )

    @Test
    fun neverHibernatesActiveOrAudibleTabsUnderAnyPressure() {
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 1_000L),
            tab(id = "music", isAudible = true, lastActiveAtMs = 500L)
        )

        assertFalse(MemoryTrimPolicy.canHibernate(tabs[0]))
        assertFalse(MemoryTrimPolicy.canHibernate(tabs[1]))

        assertTrue(MemoryTrimPolicy.selectForLiveLimit(tabs, maxLiveWebViews = 1).isEmpty())
        assertTrue(
            MemoryTrimPolicy.selectForTrimMemory(tabs, MemoryTrimPolicy.TRIM_MEMORY_RUNNING_LOW).isEmpty()
        )
        assertTrue(
            MemoryTrimPolicy.selectForTrimMemory(tabs, MemoryTrimPolicy.TRIM_MEMORY_RUNNING_CRITICAL).isEmpty()
        )
        assertTrue(
            MemoryTrimPolicy.selectForTrimMemory(tabs, MemoryTrimPolicy.TRIM_MEMORY_UI_HIDDEN).isEmpty()
        )
        assertTrue(
            MemoryTrimPolicy.selectForTrimMemory(tabs, MemoryTrimPolicy.TRIM_MEMORY_BACKGROUND).isEmpty()
        )
        assertTrue(
            MemoryTrimPolicy.selectForTrimMemory(tabs, MemoryTrimPolicy.TRIM_MEMORY_COMPLETE).isEmpty()
        )
    }

    @Test
    fun enforcesMaxLiveWebViewsBySleepingOldestSilentTabsFirst() {
        // 1 active + 1 audible + 5 silent live tabs = 6 non-audible live tabs.
        // With MAX_LIVE_WEBVIEWS = 4, the 2 oldest silent tabs ("t1", "t2") must be hibernated.
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 600L),
            tab(id = "audible", isAudible = true, lastActiveAtMs = 50L),
            tab(id = "t1", lastActiveAtMs = 100L),
            tab(id = "t2", lastActiveAtMs = 200L),
            tab(id = "t3", lastActiveAtMs = 300L),
            tab(id = "t4", lastActiveAtMs = 400L),
            tab(id = "t5", lastActiveAtMs = 500L)
        )

        val toSleep = MemoryTrimPolicy.selectForLiveLimit(tabs, MemoryTrimPolicy.MAX_LIVE_WEBVIEWS)
        assertEquals(listOf("t1", "t2"), toSleep)
    }

    @Test
    fun skipsAlreadyHibernatedTabsWhenEnforcingLimit() {
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 500L),
            tab(id = "sleeping-old", isHibernated = true, lastActiveAtMs = 10L),
            tab(id = "t1", lastActiveAtMs = 100L),
            tab(id = "t2", lastActiveAtMs = 200L),
            tab(id = "t3", lastActiveAtMs = 300L)
        )

        // Live non-audible count is 4 (active + t1 + t2 + t3) == MAX_LIVE_WEBVIEWS -> none hibernated
        assertTrue(MemoryTrimPolicy.selectForLiveLimit(tabs, MemoryTrimPolicy.MAX_LIVE_WEBVIEWS).isEmpty())
    }

    @Test
    fun runningLowKeepsAtMostOneSilentBackgroundTab() {
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 500L),
            tab(id = "audible", isAudible = true, lastActiveAtMs = 10L),
            tab(id = "oldest", lastActiveAtMs = 100L),
            tab(id = "middle", lastActiveAtMs = 200L),
            tab(id = "recent", lastActiveAtMs = 300L)
        )

        val toSleep = MemoryTrimPolicy.selectForTrimMemory(
            tabs = tabs,
            level = MemoryTrimPolicy.TRIM_MEMORY_RUNNING_LOW
        )
        assertEquals(listOf("oldest", "middle"), toSleep)
    }

    @Test
    fun criticalOrBackgroundTrimSleepsAllSilentBackgroundTabsOnly() {
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 500L),
            tab(id = "audible", isAudible = true, lastActiveAtMs = 10L),
            tab(id = "t2", lastActiveAtMs = 200L),
            tab(id = "t1", lastActiveAtMs = 100L)
        )

        val critical = MemoryTrimPolicy.selectForTrimMemory(
            tabs = tabs,
            level = MemoryTrimPolicy.TRIM_MEMORY_RUNNING_CRITICAL
        )
        assertEquals(listOf("t1", "t2"), critical)

        val uiHidden = MemoryTrimPolicy.selectForTrimMemory(
            tabs = tabs,
            level = MemoryTrimPolicy.TRIM_MEMORY_UI_HIDDEN
        )
        assertEquals(listOf("t1", "t2"), uiHidden)

        val background = MemoryTrimPolicy.selectForTrimMemory(
            tabs = tabs,
            level = MemoryTrimPolicy.TRIM_MEMORY_BACKGROUND
        )
        assertEquals(listOf("t1", "t2"), background)
    }

    @Test
    fun ramCacheClearTriggersAtLowMemoryAndAbove() {
        assertFalse(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_RUNNING_MODERATE))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_RUNNING_LOW))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_RUNNING_CRITICAL))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_UI_HIDDEN))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_BACKGROUND))
    }
}
