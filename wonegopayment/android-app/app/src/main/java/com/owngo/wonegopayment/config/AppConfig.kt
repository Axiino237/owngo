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
}
