package com.owngo.wonegopayment.service

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.owngo.wonegopayment.parser.ParserRuleEngine

class FareAccessibilityService : AccessibilityService() {

    private var lastScanMs: Long = 0L

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val ev = event ?: return
        val pkg = ev.packageName?.toString() ?: return
        val now = System.currentTimeMillis()
        if (now - lastScanMs < 800L) return
        lastScanMs = now

        val root = rootInActiveWindow ?: return
        val sb = StringBuilder()
        collectNodeText(root, sb, 0)
        val screenText = sb.toString().trim()
        if (screenText.isNotEmpty()) {
            ParserRuleEngine.processText(this, pkg, screenText, "SCREEN")
        }
    }

    override fun onInterrupt() {
        // No-op
    }

    private fun collectNodeText(node: AccessibilityNodeInfo?, out: StringBuilder, depth: Int) {
        if (node == null || depth > 18 || out.length > 4000) return
        val text = node.text?.toString()?.trim()
        if (!text.isNullOrEmpty()) {
            out.append(text).append(' ')
        }
        val desc = node.contentDescription?.toString()?.trim()
        if (!desc.isNullOrEmpty() && desc != text) {
            out.append(desc).append(' ')
        }
        for (i in 0 until node.childCount) {
            collectNodeText(node.getChild(i), out, depth + 1)
        }
    }
}
