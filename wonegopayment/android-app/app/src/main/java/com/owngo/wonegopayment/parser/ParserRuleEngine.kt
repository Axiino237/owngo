package com.owngo.wonegopayment.parser

import android.content.Context
import android.content.Intent
import com.google.gson.Gson
import com.owngo.wonegopayment.config.AppConfig
import java.util.Locale

data class ParserAppRule(
    val appKey: String = "rapido",
    val displayName: String = "Rapido Captain",
    val packageNames: List<String> = emptyList(),
    val collectCashKeywords: List<String> = emptyList(),
    val rideEndScreenMarkers: List<String> = emptyList(),
    val onlinePaidBlockKeywords: List<String> = emptyList(),
    val amountRegex: String = "(?:₹|rs\\.?|inr)\\s*([0-9]{2,4}(?:\\.[0-9]{1,2})?)"
)

data class ParserRulesConfig(
    val version: String = "1.1.0-rapido",
    val dedupWindowSeconds: Int = 90,
    val minFareInr: Double = 10.0,
    val maxFareInr: Double = 5000.0,
    val lockDetectedAmount: Boolean = false,
    val apps: List<ParserAppRule> = emptyList()
)

object ParserRuleEngine {
    const val ACTION_RAPIDO_FARE_DETECTED = "com.owngo.wonegopayment.RAPIDO_FARE_DETECTED"
    const val EXTRA_AMOUNT = "amount_inr"
    const val EXTRA_SOURCE = "source"

    private val gson = Gson()

    private val defaultRules = ParserRulesConfig(
        apps = listOf(
            ParserAppRule(
                appKey = "rapido",
                displayName = "Rapido Captain",
                packageNames = listOf("com.rapido.rider", "com.rapido.captain"),
                collectCashKeywords = listOf(
                    "collect cash", "cash to collect", "collect from customer",
                    "collect amount", "payable cash", "amount to collect"
                ),
                rideEndScreenMarkers = listOf(
                    "trip completed", "ride completed", "collect cash",
                    "cash to collect", "total fare", "rate customer"
                ),
                onlinePaidBlockKeywords = listOf(
                    "paid online", "online payment", "prepaid", "wallet paid",
                    "collect ₹0", "collect rs 0", "₹0 to collect", "already paid"
                )
            )
        )
    )

    fun loadRules(context: Context): ParserRulesConfig {
        val raw = AppConfig.getParserRulesJson(context)
        if (!raw.isNullOrBlank()) {
            val parsed = runCatching { gson.fromJson(raw, ParserRulesConfig::class.java) }.getOrNull()
            if (parsed != null && parsed.apps.isNotEmpty()) return parsed
        }
        return defaultRules
    }

    fun processText(context: Context, packageName: String?, rawText: String, source: String): Double? {
        val pkg = packageName?.trim()?.lowercase(Locale.US) ?: return null
        val text = rawText.trim()
        if (text.isEmpty()) return null

        val rules = loadRules(context)
        val matchedApp = rules.apps.firstOrNull { app ->
            app.packageNames.any { it.equals(pkg, ignoreCase = true) }
        } ?: return null

        val lower = text.lowercase(Locale.US)

        if (matchedApp.onlinePaidBlockKeywords.any { lower.contains(it.lowercase(Locale.US)) }) {
            return null
        }

        val hasCashOrEndMarker =
            matchedApp.collectCashKeywords.any { lower.contains(it.lowercase(Locale.US)) } ||
                matchedApp.rideEndScreenMarkers.any { lower.contains(it.lowercase(Locale.US)) }

        if (!hasCashOrEndMarker) return null

        val regex = runCatching { Regex(matchedApp.amountRegex, RegexOption.IGNORE_CASE) }.getOrNull()
            ?: return null

        val matches = regex.findAll(text).mapNotNull { m ->
            m.groupValues.getOrNull(1)?.toDoubleOrNull()
        }.filter { amt ->
            amt >= rules.minFareInr && amt <= rules.maxFareInr
        }.toList()

        val detected = matches.lastOrNull() ?: return null

        val lastAmt = AppConfig.getDetectedFareAmount(context)
        val lastAt = AppConfig.getDetectedFareTimestamp(context)
        val dedupMs = rules.dedupWindowSeconds.coerceAtLeast(10) * 1000L
        if (lastAmt != null && kotlin.math.abs(lastAmt - detected) < 0.01 && (System.currentTimeMillis() - lastAt) < dedupMs) {
            return detected
        }

        AppConfig.setDetectedFare(context, detected, source)
        val intent = Intent(ACTION_RAPIDO_FARE_DETECTED).apply {
            setPackage(context.packageName)
            putExtra(EXTRA_AMOUNT, detected)
            putExtra(EXTRA_SOURCE, source)
        }
        context.sendBroadcast(intent)
        return detected
    }
}
