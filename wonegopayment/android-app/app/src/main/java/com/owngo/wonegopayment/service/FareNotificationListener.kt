package com.owngo.wonegopayment.service

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.owngo.wonegopayment.parser.ParserRuleEngine

class FareNotificationListener : NotificationListenerService() {

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val item = sbn ?: return
        val pkg = item.packageName ?: return
        val extras = item.notification?.extras ?: return

        val parts = listOfNotNull(
            extras.getCharSequence(Notification.EXTRA_TITLE)?.toString(),
            extras.getCharSequence(Notification.EXTRA_TEXT)?.toString(),
            extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString(),
            extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()
        ).filter { it.isNotBlank() }

        if (parts.isEmpty()) return
        val combined = parts.joinToString(" | ")
        ParserRuleEngine.processText(this, pkg, combined, "NOTIFICATION")
    }
}
