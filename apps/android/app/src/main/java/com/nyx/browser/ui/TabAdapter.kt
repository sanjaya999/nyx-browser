package com.nyx.browser.ui

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.RecyclerView
import com.nyx.browser.R
import com.nyx.browser.databinding.ItemTabBinding

class TabAdapter(
    private val onSelectTab: (String) -> Unit,
    private val onCloseTab: (String) -> Unit
) : RecyclerView.Adapter<TabAdapter.TabViewHolder>() {

    private var tabs: List<BrowserTab> = emptyList()
    private var activeTabId: String? = null

    fun submit(newTabs: List<BrowserTab>, newActiveTabId: String?) {
        tabs = newTabs
        activeTabId = newActiveTabId
        notifyDataSetChanged()
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): TabViewHolder {
        val binding = ItemTabBinding.inflate(LayoutInflater.from(parent.context), parent, false)
        return TabViewHolder(binding)
    }

    override fun onBindViewHolder(holder: TabViewHolder, position: Int) {
        val tab = tabs[position]
        holder.bind(tab, tab.id == activeTabId)
    }

    override fun getItemCount(): Int = tabs.size

    inner class TabViewHolder(
        private val binding: ItemTabBinding
    ) : RecyclerView.ViewHolder(binding.root) {

        fun bind(tab: BrowserTab, isActive: Boolean) {
            binding.tvTabTitle.text = tab.title.ifBlank { tab.url }
            binding.tvTabUrl.text = tab.url
            binding.ivAudible.visibility = if (tab.isAudible) View.VISIBLE else View.GONE
            binding.tvSleepingBadge.visibility =
                if (tab.isHibernated && !isActive && !tab.isAudible) View.VISIBLE else View.GONE

            val strokeColor = if (isActive) {
                ContextCompat.getColor(binding.root.context, R.color.nyx_accent)
            } else {
                ContextCompat.getColor(binding.root.context, R.color.nyx_border)
            }
            binding.cardTab.strokeColor = strokeColor
            binding.root.alpha = if (tab.isHibernated) 0.7f else 1.0f

            binding.root.setOnClickListener { onSelectTab(tab.id) }
            binding.btnCloseTab.setOnClickListener { onCloseTab(tab.id) }
        }
    }
}
