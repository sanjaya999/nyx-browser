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
    fun deviceAdaptiveCapReturnsTwoForLowRamAndThreeForStandard() {
        assertEquals(2, MemoryTrimPolicy.MAX_LIVE_WEBVIEWS_LOW_RAM)
        assertEquals(3, MemoryTrimPolicy.MAX_LIVE_WEBVIEWS_STANDARD)

        val gb = 1024L * 1024L * 1024L
        // isLowRamDevice always forces low-RAM cap of 2 regardless of reported total RAM
        assertEquals(2, MemoryTrimPolicy.maxLiveWebViewsForDevice(isLowRamDevice = true, totalRamBytes = 8L * gb))
        // Devices strictly under 4 GiB RAM get cap of 2
        assertEquals(2, MemoryTrimPolicy.maxLiveWebViewsForDevice(isLowRamDevice = false, totalRamBytes = 2L * gb))
        assertEquals(2, MemoryTrimPolicy.maxLiveWebViewsForDevice(isLowRamDevice = false, totalRamBytes = 3L * gb))
        assertEquals(
            2,
            MemoryTrimPolicy.maxLiveWebViewsForDevice(
                isLowRamDevice = false,
                totalRamBytes = MemoryTrimPolicy.LOW_RAM_THRESHOLD_BYTES - 1L
            )
        )

        // Standard phones (>= 4 GiB RAM, not low-RAM) get cap of 3
        assertEquals(
            3,
            MemoryTrimPolicy.maxLiveWebViewsForDevice(
                isLowRamDevice = false,
                totalRamBytes = MemoryTrimPolicy.LOW_RAM_THRESHOLD_BYTES
            )
        )
        assertEquals(3, MemoryTrimPolicy.maxLiveWebViewsForDevice(isLowRamDevice = false, totalRamBytes = 6L * gb))
        assertEquals(3, MemoryTrimPolicy.maxLiveWebViewsForDevice(isLowRamDevice = false, totalRamBytes = 12L * gb))
        // Unknown (0) RAM falls back safely to standard cap
        assertEquals(3, MemoryTrimPolicy.maxLiveWebViewsForDevice(isLowRamDevice = false, totalRamBytes = 0L))
    }

    @Test
    fun neverHibernatesActiveOrAudibleTabsUnderAnyPressure() {
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 1_000L),
            tab(id = "music", isAudible = true, lastActiveAtMs = 500L)
        )

        assertFalse(MemoryTrimPolicy.canHibernate(tabs[0]))
        assertFalse(MemoryTrimPolicy.canHibernate(tabs[1]))

        assertTrue(MemoryTrimPolicy.selectForLiveLimit(tabs, maxLiveWebViews = 1).isEmpty())
        assertTrue(MemoryTrimPolicy.selectAllSilentTabs(tabs).isEmpty())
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
    fun lowRamCapOfTwoKeepsActiveOneWarmAndAllAudibleTabs() {
        // 1 active + 1 audible + 3 silent live tabs = 4 non-audible live tabs.
        // On a low-RAM phone (cap = 2), oldest 2 silent tabs ("t1", "t2") must hibernate,
        // keeping "active", "audible", and the warm background tab "t3".
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 600L),
            tab(id = "audible", isAudible = true, lastActiveAtMs = 50L),
            tab(id = "t1", lastActiveAtMs = 100L),
            tab(id = "t2", lastActiveAtMs = 200L),
            tab(id = "t3", lastActiveAtMs = 300L)
        )

        val toSleep = MemoryTrimPolicy.selectForLiveLimit(tabs, MemoryTrimPolicy.MAX_LIVE_WEBVIEWS_LOW_RAM)
        assertEquals(listOf("t1", "t2"), toSleep)
    }

    @Test
    fun standardCapOfThreeKeepsActiveTwoWarmAndAllAudibleTabs() {
        // 1 active + 1 audible + 5 silent live tabs = 6 non-audible live tabs.
        // On a standard phone (cap = 3), the 3 oldest silent tabs ("t1", "t2", "t3") must hibernate,
        // keeping "active", "audible", and the 2 warmest background tabs ("t4", "t5").
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 600L),
            tab(id = "audible", isAudible = true, lastActiveAtMs = 50L),
            tab(id = "t1", lastActiveAtMs = 100L),
            tab(id = "t2", lastActiveAtMs = 200L),
            tab(id = "t3", lastActiveAtMs = 300L),
            tab(id = "t4", lastActiveAtMs = 400L),
            tab(id = "t5", lastActiveAtMs = 500L)
        )

        val toSleep = MemoryTrimPolicy.selectForLiveLimit(tabs, MemoryTrimPolicy.MAX_LIVE_WEBVIEWS_STANDARD)
        assertEquals(listOf("t1", "t2", "t3"), toSleep)
    }

    @Test
    fun skipsAlreadyHibernatedTabsWhenEnforcingLimit() {
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 500L),
            tab(id = "sleeping-old", isHibernated = true, lastActiveAtMs = 10L),
            tab(id = "t1", lastActiveAtMs = 100L),
            tab(id = "t2", lastActiveAtMs = 200L)
        )

        // Live non-audible count is 3 (active + t1 + t2) == standard cap (3) -> none hibernated
        assertTrue(
            MemoryTrimPolicy.selectForLiveLimit(tabs, MemoryTrimPolicy.MAX_LIVE_WEBVIEWS_STANDARD).isEmpty()
        )
        // Under low-RAM cap (2), only the oldest live silent tab ("t1") hibernates; sleeping-old is skipped
        assertEquals(
            listOf("t1"),
            MemoryTrimPolicy.selectForLiveLimit(tabs, MemoryTrimPolicy.MAX_LIVE_WEBVIEWS_LOW_RAM)
        )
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
    fun criticalCompleteAndBackgroundTrimSleepsAllSilentBackgroundTabsOnly() {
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

        // TRIM_MEMORY_COMPLETE is also the level routed from Application.onLowMemory()
        val complete = MemoryTrimPolicy.selectForTrimMemory(
            tabs = tabs,
            level = MemoryTrimPolicy.TRIM_MEMORY_COMPLETE
        )
        assertEquals(listOf("t1", "t2"), complete)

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

        val moderate = MemoryTrimPolicy.selectForTrimMemory(
            tabs = tabs,
            level = MemoryTrimPolicy.TRIM_MEMORY_MODERATE
        )
        assertEquals(listOf("t1", "t2"), moderate)
    }

    @Test
    fun hibernateAllSilentTabsSelectsAllLiveSilentTabsAndProtectsActiveAndAudible() {
        val tabs = listOf(
            tab(id = "active", isActive = true, lastActiveAtMs = 600L),
            tab(id = "music-1", isAudible = true, lastActiveAtMs = 10L),
            tab(id = "music-2", isAudible = true, lastActiveAtMs = 20L),
            tab(id = "already-sleeping", isHibernated = true, lastActiveAtMs = 5L),
            tab(id = "silent-new", lastActiveAtMs = 300L),
            tab(id = "silent-old", lastActiveAtMs = 100L),
            tab(id = "silent-mid", lastActiveAtMs = 200L)
        )

        val selected = MemoryTrimPolicy.selectAllSilentTabs(tabs)
        assertEquals(listOf("silent-old", "silent-mid", "silent-new"), selected)

        // Once those silent tabs are hibernated, a second pass returns nothing
        val afterSleep = tabs.map { t ->
            if (t.id in selected) t.copy(isHibernated = true) else t
        }
        assertTrue(MemoryTrimPolicy.selectAllSilentTabs(afterSleep).isEmpty())
    }

    @Test
    fun ramCacheClearTriggersAtLowMemoryAndAbove() {
        assertFalse(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_RUNNING_MODERATE))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_RUNNING_LOW))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_RUNNING_CRITICAL))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_UI_HIDDEN))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_BACKGROUND))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_MODERATE))
        assertTrue(MemoryTrimPolicy.shouldClearRamCache(MemoryTrimPolicy.TRIM_MEMORY_COMPLETE))
    }
}
