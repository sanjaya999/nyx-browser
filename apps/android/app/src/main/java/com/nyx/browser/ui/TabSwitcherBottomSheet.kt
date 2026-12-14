package com.nyx.browser.ui

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.recyclerview.widget.LinearLayoutManager
import com.google.android.material.bottomsheet.BottomSheetDialogFragment
import com.nyx.browser.NyxApplication
import com.nyx.browser.databinding.BottomSheetTabsBinding

class TabSwitcherBottomSheet : BottomSheetDialogFragment() {

    private var _binding: BottomSheetTabsBinding? = null
    private val binding get() = _binding!!

    private lateinit var adapter: TabAdapter

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?
    ): View {
        _binding = BottomSheetTabsBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        val app = requireActivity().application as NyxApplication

        adapter = TabAdapter(
            onSelectTab = { tabId ->
                app.tabManager.selectTab(tabId)
                dismiss()
            },
            onCloseTab = { tabId ->
                app.tabManager.closeTab(tabId)
                refreshList(app)
            }
        )

        binding.rvTabs.layoutManager = LinearLayoutManager(requireContext())
        binding.rvTabs.adapter = adapter

        binding.btnNewTabSheet.setOnClickListener {
            app.tabManager.createTab(select = true)
            dismiss()
        }

        refreshList(app)
    }

    private fun refreshList(app: NyxApplication) {
        val snapshot = app.tabManager.state.value
        adapter.submit(snapshot.tabs, snapshot.activeTabId)
    }

    override fun onDestroyView() {
        _binding = null
        super.onDestroyView()
    }

    companion object {
        const val TAG = "TabSwitcherBottomSheet"
    }
}
