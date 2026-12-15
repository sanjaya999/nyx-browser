package com.nyx.browser.ui

import android.os.Bundle
import android.os.Debug
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import com.google.android.material.bottomsheet.BottomSheetDialogFragment
import com.nyx.browser.NyxApplication
import com.nyx.browser.R
import com.nyx.browser.adblock.DomainUtils
import com.nyx.browser.adblock.ShieldsLevel
import com.nyx.browser.databinding.BottomSheetShieldsBinding

class ShieldsBottomSheet : BottomSheetDialogFragment() {

    private var _binding: BottomSheetShieldsBinding? = null
    private val binding get() = _binding!!

    var onReloadRequested: (() -> Unit)? = null

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?
    ): View {
        _binding = BottomSheetShieldsBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        val app = requireActivity().application as NyxApplication
        val tab = app.tabManager.getActiveTab()
        val host = DomainUtils.extractHost(tab?.url)
        val blockedCount = tab?.blockedCount ?: 0

        binding.tvShieldsHost.text = host.ifBlank { getString(R.string.app_name) }
        binding.tvBlockedCount.text = getString(R.string.shields_blocked_count, blockedCount)

        val currentLevel = app.shieldsStore.getLevelForHost(host)
        val checkedId = when (currentLevel) {
            ShieldsLevel.STRICT -> R.id.btnLevelStrict
            ShieldsLevel.STANDARD -> R.id.btnLevelStandard
            ShieldsLevel.OFF -> R.id.btnLevelOff
        }
        binding.toggleShieldsLevel.check(checkedId)
        binding.switchAllowlist.isChecked = currentLevel == ShieldsLevel.OFF
        binding.switchBackgroundAudio.isChecked = app.shieldsStore.isBackgroundAudioEnabled()

        binding.toggleShieldsLevel.addOnButtonCheckedListener { _, id, isChecked ->
            if (!isChecked || host.isBlank()) return@addOnButtonCheckedListener
            val level = when (id) {
                R.id.btnLevelStrict -> ShieldsLevel.STRICT
                R.id.btnLevelStandard -> ShieldsLevel.STANDARD
                else -> ShieldsLevel.OFF
            }
            app.shieldsStore.setLevelForHost(host, level)
            binding.switchAllowlist.isChecked = level == ShieldsLevel.OFF
            onReloadRequested?.invoke()
        }

        binding.switchAllowlist.setOnCheckedChangeListener { _, isChecked ->
            if (host.isBlank()) return@setOnCheckedChangeListener
            app.shieldsStore.setAllowlisted(host, isChecked)
            val newLevel = app.shieldsStore.getLevelForHost(host)
            val targetId = when (newLevel) {
                ShieldsLevel.STRICT -> R.id.btnLevelStrict
                ShieldsLevel.STANDARD -> R.id.btnLevelStandard
                ShieldsLevel.OFF -> R.id.btnLevelOff
            }
            if (binding.toggleShieldsLevel.checkedButtonId != targetId) {
                binding.toggleShieldsLevel.check(targetId)
            }
            onReloadRequested?.invoke()
        }

        binding.switchBackgroundAudio.setOnCheckedChangeListener { _, isChecked ->
            app.tabManager.setBackgroundAudioEnabled(isChecked)
        }

        updateMemoryStats(app)
        binding.btnFreeRamNow.setOnClickListener {
            val freedTabs = app.tabManager.hibernateAllSilentTabs()
            updateMemoryStats(app)
            binding.btnFreeRamNow.text = if (freedTabs > 0) {
                getString(R.string.memory_freed_tabs, freedTabs)
            } else {
                getString(R.string.memory_already_lean)
            }
            binding.btnFreeRamNow.postDelayed({
                if (!isAdded) return@postDelayed
                _binding?.let { b ->
                    b.btnFreeRamNow.text = getString(R.string.memory_free_ram_now)
                    updateMemoryStats(app)
                }
            }, 1500L)
        }
    }

    private fun updateMemoryStats(app: NyxApplication) {
        val memMb = readAppMemoryMb()
        val sleepingCount = app.tabManager.getSleepingTabCount()
        binding.tvMemoryStats.text = getString(R.string.memory_saver_stats, memMb, sleepingCount)
    }

    private fun readAppMemoryMb(): Long {
        val pssKb = try {
            Debug.getPss()
        } catch (_: Throwable) {
            0L
        }
        if (pssKb > 0L) {
            return (pssKb / 1024L).coerceAtLeast(1L)
        }
        val runtime = Runtime.getRuntime()
        val usedBytes = (runtime.totalMemory() - runtime.freeMemory()).coerceAtLeast(0L)
        return (usedBytes / (1024L * 1024L)).coerceAtLeast(1L)
    }

    override fun onDestroyView() {
        _binding = null
        super.onDestroyView()
    }

    companion object {
        const val TAG = "ShieldsBottomSheet"
    }
}
