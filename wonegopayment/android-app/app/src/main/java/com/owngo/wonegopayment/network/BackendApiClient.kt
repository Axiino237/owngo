package com.owngo.wonegopayment.network

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.google.gson.Gson
import com.owngo.wonegopayment.config.AppConfig
import com.owngo.wonegopayment.overlay.QrCodeGenerator
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.ConnectionPool
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

data class PaymentCreateResponse(
    val ok: Boolean = false,
    val rideEventId: String = "",
    val status: String = "PENDING_PAYMENT",
    val amountInr: Double = 0.0,
    val provider: String = "upi_fallback",
    val qrId: String? = null,
    val qrImageUrl: String? = null,
    val upiString: String? = null,
    val razorpayKeyId: String? = null
)

data class PaymentStatusResponse(
    val rideEventId: String = "",
    val status: String = "PENDING_PAYMENT",
    val amountInr: Double = 0.0,
    val razorpayPaymentId: String? = null
)

data class DriverProfile(
    val driverId: String = "",
    val driverName: String = "",
    val vehicleNumber: String = "",
    val phoneNumber: String = ""
)

data class TripItem(
    val rideEventId: String = "",
    val rideApp: String = "",
    val amountInr: Double = 0.0,
    val status: String = "",
    val provider: String = "",
    val razorpayPaymentId: String? = null,
    val createdAt: String = "",
    val paidAt: String? = null
)

data class CashCollectionInfo(
    val collectionId: String = "",
    val amountInr: Double = 0.0,
    val collectedBy: String = "Admin",
    val collectedAt: String = ""
)

data class DriverSummaryResponse(
    val ok: Boolean = false,
    val driver: DriverProfile? = null,
    val todayTripCount: Int = 0,
    val todayUpiPaidInr: Double = 0.0,
    val todayCashInr: Double = 0.0,
    val todayCashDepositedInr: Double = 0.0,
    val todayEarningsInr: Double = 0.0,
    val cashInHandInr: Double = 0.0,
    val totalUpiPaidInr: Double = 0.0,
    val totalCashDepositedInr: Double = 0.0,
    val totalEarningsInr: Double = 0.0,
    val todayTrips: List<TripItem> = emptyList(),
    val recentTrips: List<TripItem> = emptyList(),
    val latestCashCollection: CashCollectionInfo? = null,
    val unauthorized: Boolean = false
)

data class DriverLoginResponse(
    val ok: Boolean = false,
    val token: String? = null,
    val driver: DriverProfile? = null,
    val summary: DriverSummaryResponse? = null,
    val error: String? = null
)

data class DriverTripsPageResponse(
    val ok: Boolean = false,
    val items: List<TripItem> = emptyList(),
    val total: Int = 0,
    val page: Int = 1,
    val limit: Int = 20,
    val totalPages: Int = 1,
    val hasMore: Boolean = false,
    val unauthorized: Boolean = false
)

object BackendApiClient {
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val gson = Gson()
    private val client = OkHttpClient.Builder()
        .connectionPool(ConnectionPool(6, 5, TimeUnit.MINUTES))
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(12, TimeUnit.SECONDS)
        .build()

    fun getCachedSummary(context: Context): DriverSummaryResponse? {
        val raw = AppConfig.getCachedDriverSummary(context) ?: return null
        return runCatching { gson.fromJson(raw, DriverSummaryResponse::class.java) }.getOrNull()
    }

    suspend fun warmupConnection(context: Context) = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url("${AppConfig.getBackendBaseUrl(context)}/api/health")
                .get()
                .build()
            client.newCall(req).execute().close()
        }
        runCatching {
            val rzpReq = Request.Builder()
                .url("https://rzp.io/")
                .head()
                .build()
            client.newCall(rzpReq).execute().close()
        }
    }

    suspend fun createManualPayment(
        context: Context,
        amountInr: Double,
        paymentMethod: String, // "QR" or "CASH"
        detectionLayer: String = "MANUAL_ENTRY",
        rideApp: String = "Owngo Wallet"
    ): PaymentCreateResponse? = withContext(Dispatchers.IO) {
        val token = AppConfig.getDriverToken(context) ?: return@withContext null
        val url = "${AppConfig.getBackendBaseUrl(context)}/api/rides/detect"
        val payload = mapOf(
            "driverId" to AppConfig.getDriverId(context),
            "rideApp" to rideApp,
            "amountInr" to amountInr,
            "detectionLayer" to detectionLayer,
            "paymentMethod" to paymentMethod,
            "rawSnippet" to "$detectionLayer $paymentMethod ₹$amountInr"
        )
        runCatching {
            val req = Request.Builder()
                .url(url)
                .addHeader("Authorization", "Bearer $token")
                .post(gson.toJson(payload).toRequestBody(jsonMediaType))
                .build()
            client.newCall(req).execute().use { res ->
                if (res.code == 401) return@use PaymentCreateResponse(ok = false, status = "UNAUTHORIZED")
                if (!res.isSuccessful) return@use null
                val body = res.body?.string() ?: return@use null
                gson.fromJson(body, PaymentCreateResponse::class.java)
            }
        }.getOrNull()
    }

    suspend fun pollPaymentStatus(
        context: Context,
        rideEventId: String
    ): PaymentStatusResponse? = withContext(Dispatchers.IO) {
        val url = "${AppConfig.getBackendBaseUrl(context)}/api/payments/$rideEventId/status"
        runCatching {
            val req = Request.Builder().url(url).get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                val body = res.body?.string() ?: return@use null
                gson.fromJson(body, PaymentStatusResponse::class.java)
            }
        }.getOrNull()
    }

    suspend fun verifyRazorpayPayment(
        context: Context,
        orderId: String,
        paymentId: String,
        signature: String
    ): Boolean = withContext(Dispatchers.IO) {
        val token = AppConfig.getDriverToken(context) ?: return@withContext false
        val url = "${AppConfig.getBackendBaseUrl(context)}/api/verify-payment"
        val payload = mapOf(
            "razorpay_order_id" to orderId,
            "razorpay_payment_id" to paymentId,
            "razorpay_signature" to signature
        )
        runCatching {
            val req = Request.Builder()
                .url(url)
                .addHeader("Authorization", "Bearer $token")
                .post(gson.toJson(payload).toRequestBody(jsonMediaType))
                .build()
            client.newCall(req).execute().use { res -> res.isSuccessful }
        }.getOrDefault(false)
    }

    suspend fun markCashCollected(context: Context, rideEventId: String) = withContext(Dispatchers.IO) {
        val token = AppConfig.getDriverToken(context) ?: return@withContext
        val url = "${AppConfig.getBackendBaseUrl(context)}/api/rides/$rideEventId/manual-mark-cash"
        runCatching {
            val req = Request.Builder()
                .url(url)
                .addHeader("Authorization", "Bearer $token")
                .post("{}".toRequestBody(jsonMediaType))
                .build()
            client.newCall(req).execute().close()
        }
    }

    suspend fun cancelPendingPayment(context: Context, rideEventId: String) = withContext(Dispatchers.IO) {
        if (rideEventId.startsWith("OFFLINE_")) return@withContext
        val token = AppConfig.getDriverToken(context) ?: return@withContext
        val url = "${AppConfig.getBackendBaseUrl(context)}/api/rides/$rideEventId/cancel"
        runCatching {
            val req = Request.Builder()
                .url(url)
                .addHeader("Authorization", "Bearer $token")
                .post("{}".toRequestBody(jsonMediaType))
                .build()
            client.newCall(req).execute().close()
        }
    }

    suspend fun loginDriver(
        context: Context,
        phoneOrId: String,
        password: String
    ): DriverLoginResponse? = withContext(Dispatchers.IO) {
        val url = "${AppConfig.getBackendBaseUrl(context)}/api/auth/driver/login"
        val payload = mapOf(
            "phoneNumber" to phoneOrId,
            "driverId" to phoneOrId,
            "password" to password
        )
        runCatching {
            val req = Request.Builder()
                .url(url)
                .post(gson.toJson(payload).toRequestBody(jsonMediaType))
                .build()
            client.newCall(req).execute().use { res ->
                val body = res.body?.string() ?: return@use null
                val parsed = gson.fromJson(body, DriverLoginResponse::class.java)
                if (parsed?.ok == true && parsed.summary != null) {
                    AppConfig.saveCachedDriverSummary(context, gson.toJson(parsed.summary))
                }
                parsed
            }
        }.getOrNull()
    }

    suspend fun fetchDriverSummary(context: Context): DriverSummaryResponse? = withContext(Dispatchers.IO) {
        val token = AppConfig.getDriverToken(context) ?: return@withContext DriverSummaryResponse(unauthorized = true)
        val url = "${AppConfig.getBackendBaseUrl(context)}/api/driver/me/summary"
        runCatching {
            val req = Request.Builder()
                .url(url)
                .addHeader("Authorization", "Bearer $token")
                .get()
                .build()
            client.newCall(req).execute().use { res ->
                if (res.code == 401) return@use DriverSummaryResponse(unauthorized = true)
                if (!res.isSuccessful) return@use null
                val body = res.body?.string() ?: return@use null
                AppConfig.saveCachedDriverSummary(context, body)
                gson.fromJson(body, DriverSummaryResponse::class.java)
            }
        }.getOrNull()
    }

    suspend fun fetchDriverTripsPage(
        context: Context,
        mode: String = "ALL",
        query: String = "",
        page: Int = 1,
        limit: Int = 20
    ): DriverTripsPageResponse? = withContext(Dispatchers.IO) {
        val token = AppConfig.getDriverToken(context) ?: return@withContext DriverTripsPageResponse(unauthorized = true)
        val encodedQ = java.net.URLEncoder.encode(query.trim(), "UTF-8")
        val url = "${AppConfig.getBackendBaseUrl(context)}/api/driver/me/trips?mode=$mode&q=$encodedQ&page=$page&limit=$limit"
        runCatching {
            val req = Request.Builder()
                .url(url)
                .addHeader("Authorization", "Bearer $token")
                .get()
                .build()
            client.newCall(req).execute().use { res ->
                if (res.code == 401) return@use DriverTripsPageResponse(unauthorized = true)
                if (!res.isSuccessful) return@use null
                val body = res.body?.string() ?: return@use null
                gson.fromJson(body, DriverTripsPageResponse::class.java)
            }
        }.getOrNull()
    }

    suspend fun fetchParserRules(context: Context): String? = withContext(Dispatchers.IO) {
        val url = "${AppConfig.getBackendBaseUrl(context)}/api/config/parser-rules"
        runCatching {
            val req = Request.Builder().url(url).get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                res.body?.string()
            }
        }.getOrNull()
    }

    suspend fun fetchCleanQrBitmap(imageUrl: String): Bitmap? = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder().url(imageUrl).get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                val stream = res.body?.byteStream() ?: return@use null
                val opts = BitmapFactory.Options().apply {
                    inPreferredConfig = Bitmap.Config.RGB_565
                }
                val decoded = BitmapFactory.decodeStream(stream, null, opts) ?: return@use null
                val cropped = QrCodeGenerator.cropRazorpayQrFromPoster(decoded, 520)
                if (cropped !== decoded) decoded.recycle()
                cropped
            }
        }.getOrNull()
    }
}
