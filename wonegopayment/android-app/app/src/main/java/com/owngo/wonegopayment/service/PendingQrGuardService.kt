package com.owngo.wonegopayment.service

import android.app.Service
import android.content.Intent
import android.os.IBinder
import com.owngo.wonegopayment.config.AppConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

class PendingQrGuardService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        val rideEventId = AppConfig.getPendingQrRideEventId(applicationContext)
        val token = AppConfig.getDriverToken(applicationContext)
        val baseUrl = AppConfig.getBackendBaseUrl(applicationContext)
        if (!rideEventId.isNullOrBlank() && !token.isNullOrBlank()) {
            AppConfig.clearPendingQrRideEventId(applicationContext)
            val thread = Thread {
                runCatching {
                    val client = OkHttpClient.Builder()
                        .connectTimeout(4, TimeUnit.SECONDS)
                        .readTimeout(4, TimeUnit.SECONDS)
                        .build()
                    val req = Request.Builder()
                        .url("$baseUrl/api/rides/$rideEventId/cancel")
                        .addHeader("Authorization", "Bearer $token")
                        .post("{}".toRequestBody("application/json; charset=utf-8".toMediaType()))
                        .build()
                    client.newCall(req).execute().close()
                }
            }
            thread.start()
            runCatching { thread.join(3500) }
        }
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }
}
