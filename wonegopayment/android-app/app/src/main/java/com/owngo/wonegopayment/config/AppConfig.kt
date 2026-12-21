package com.owngo.wonegopayment.config

import android.content.Context
import com.owngo.wonegopayment.BuildConfig

object AppConfig {
    private const val PREFS_NAME = "wonegopayment_prefs"
    private const val KEY_DRIVER_ID = "driver_id"
    private const val KEY_DRIVER_NAME = "driver_name"
    private const val KEY_VEHICLE_NO = "vehicle_no"
    private const val KEY_PHONE_NO = "phone_no"
    private const val KEY_DRIVER_TOKEN = "driver_auth_token"
    private const val KEY_TAMIL_ENABLED = "tamil_lang_enabled"
    private const val KEY_PENDING_QR_RIDE_ID = "pending_qr_ride_id"
    private const val KEY_CACHED_SUMMARY_JSON = "cached_driver_summary_json"
    private const val KEY_BACKEND_BASE_URL = "backend_base_url"
    private const val KEY_PARSER_RULES_JSON = "parser_rules_json"
    private const val KEY_LOCK_DETECTED_AMOUNT = "lock_detected_amount"
    private const val KEY_DETECTED_FARE_AMOUNT = "detected_fare_amount"
    private const val KEY_DETECTED_FARE_SOURCE = "detected_fare_source"
    private const val KEY_DETECTED_FARE_AT = "detected_fare_at"
    private const val KEY_LAST_SEEN_COLLECTION_ID = "last_seen_collection_id"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun getDriverId(context: Context): String =
        prefs(context).getString(KEY_DRIVER_ID, "") ?: ""

    fun getDriverName(context: Context): String =
        prefs(context).getString(KEY_DRIVER_NAME, "") ?: ""

    fun getVehicleNumber(context: Context): String =
        prefs(context).getString(KEY_VEHICLE_NO, "") ?: ""

    fun getPhoneNumber(context: Context): String =
        prefs(context).getString(KEY_PHONE_NO, "") ?: ""

    fun getDriverToken(context: Context): String? =
        prefs(context).getString(KEY_DRIVER_TOKEN, null)

    fun isLoggedIn(context: Context): Boolean =
        !getDriverToken(context).isNullOrBlank()

    fun saveLoginSession(
        context: Context,
        token: String,
        driverId: String,
        driverName: String,
        vehicleNumber: String,
        phoneNumber: String = ""
    ) {
        prefs(context).edit()
            .putString(KEY_DRIVER_TOKEN, token)
            .putString(KEY_DRIVER_ID, driverId.trim())
            .putString(KEY_DRIVER_NAME, driverName.trim())
            .putString(KEY_VEHICLE_NO, vehicleNumber.trim())
            .putString(KEY_PHONE_NO, phoneNumber.trim())
            .apply()
    }

    fun clearLoginSession(context: Context) {
        prefs(context).edit()
            .remove(KEY_DRIVER_TOKEN)
            .remove(KEY_PENDING_QR_RIDE_ID)
            .remove(KEY_CACHED_SUMMARY_JSON)
            .apply()
    }

    fun saveCachedDriverSummary(context: Context, json: String) {
        prefs(context).edit().putString(KEY_CACHED_SUMMARY_JSON, json).apply()
    }

    fun getCachedDriverSummary(context: Context): String? =
        prefs(context).getString(KEY_CACHED_SUMMARY_JSON, null)

    fun getPendingQrRideEventId(context: Context): String? =
        prefs(context).getString(KEY_PENDING_QR_RIDE_ID, null)

    fun setPendingQrRideEventId(context: Context, rideEventId: String) {
        prefs(context).edit().putString(KEY_PENDING_QR_RIDE_ID, rideEventId).commit()
    }

    fun clearPendingQrRideEventId(context: Context) {
        prefs(context).edit().remove(KEY_PENDING_QR_RIDE_ID).commit()
    }

    fun getBackendBaseUrl(context: Context): String {
        val saved = prefs(context).getString(KEY_BACKEND_BASE_URL, null)?.trim()?.trimEnd('/')
        return if (!saved.isNullOrBlank()) saved else BuildConfig.BACKEND_BASE_URL.trimEnd('/')
    }

    fun setBackendBaseUrl(context: Context, url: String) {
        val normalized = url.trim().trimEnd('/')
        prefs(context).edit().apply {
            if (normalized.isBlank()) remove(KEY_BACKEND_BASE_URL)
            else putString(KEY_BACKEND_BASE_URL, normalized)
        }.apply()
    }

    fun isTamilEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_TAMIL_ENABLED, false)

    fun setTamilEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_TAMIL_ENABLED, enabled).apply()
    }

    fun getFallbackUpiVpa(): String = BuildConfig.FALLBACK_UPI_VPA
    fun getFallbackMerchantName(): String = BuildConfig.FALLBACK_MERCHANT_NAME

    fun saveParserRulesJson(context: Context, json: String, lockDetectedAmount: Boolean) {
        prefs(context).edit()
            .putString(KEY_PARSER_RULES_JSON, json)
            .putBoolean(KEY_LOCK_DETECTED_AMOUNT, lockDetectedAmount)
            .apply()
    }

    fun getParserRulesJson(context: Context): String? =
        prefs(context).getString(KEY_PARSER_RULES_JSON, null)

    fun isDetectedAmountLocked(context: Context): Boolean =
        prefs(context).getBoolean(KEY_LOCK_DETECTED_AMOUNT, false)

    fun setDetectedFare(context: Context, amountInr: Double, source: String) {
        prefs(context).edit()
            .putFloat(KEY_DETECTED_FARE_AMOUNT, amountInr.toFloat())
            .putString(KEY_DETECTED_FARE_SOURCE, source)
            .putLong(KEY_DETECTED_FARE_AT, System.currentTimeMillis())
            .apply()
    }

    fun getDetectedFareAmount(context: Context): Double? {
        if (!prefs(context).contains(KEY_DETECTED_FARE_AMOUNT)) return null
        val v = prefs(context).getFloat(KEY_DETECTED_FARE_AMOUNT, -1f).toDouble()
        return if (v > 0.0) v else null
    }

    fun getDetectedFareSource(context: Context): String =
        prefs(context).getString(KEY_DETECTED_FARE_SOURCE, "") ?: ""

    fun getDetectedFareTimestamp(context: Context): Long =
        prefs(context).getLong(KEY_DETECTED_FARE_AT, 0L)

    fun clearDetectedFare(context: Context) {
        prefs(context).edit()
            .remove(KEY_DETECTED_FARE_AMOUNT)
            .remove(KEY_DETECTED_FARE_SOURCE)
            .remove(KEY_DETECTED_FARE_AT)
            .apply()
    }

    fun getLastSeenCollectionId(context: Context): String =
        prefs(context).getString(KEY_LAST_SEEN_COLLECTION_ID, "") ?: ""

    fun setLastSeenCollectionId(context: Context, collectionId: String) {
        prefs(context).edit().putString(KEY_LAST_SEEN_COLLECTION_ID, collectionId).apply()
    }
}
