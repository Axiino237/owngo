package com.owngo.wonegopayment.overlay

import android.graphics.Bitmap
import android.graphics.Color
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter

object QrCodeGenerator {
    fun generateQrBitmap(content: String, sizePx: Int = 520): Bitmap? = runCatching {
        val hints = mapOf(EncodeHintType.MARGIN to 1)
        val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
        val bmp = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.RGB_565)
        for (x in 0 until sizePx) {
            for (y in 0 until sizePx) {
                bmp.setPixel(x, y, if (matrix[x, y]) Color.BLACK else Color.WHITE)
            }
        }
        bmp
    }.getOrNull()

    /**
     * Directly crops the official Razorpay QR square out of Razorpay's 674x1644 poster PNG
     * (no custom QR generation — preserves Razorpay's exact QR pixels at crisp high resolution).
     */
    fun cropRazorpayQrFromPoster(poster: Bitmap, targetSizePx: Int = 520): Bitmap {
        val w = poster.width
        val h = poster.height
        val cropped = if (h > w * 1.5f) {
            val cropX = (w * 0.195f).toInt().coerceIn(0, w - 1)
            val cropW = (w * 0.610f).toInt().coerceIn(1, w - cropX)
            val cropY = (h * 0.391f).toInt().coerceIn(0, h - 1)
            val cropH = cropW.coerceAtMost(h - cropY)
            Bitmap.createBitmap(poster, cropX, cropY, cropW, cropH)
        } else {
            poster
        }
        if (cropped.width == targetSizePx && cropped.height == targetSizePx) return cropped
        val scaled = Bitmap.createScaledBitmap(cropped, targetSizePx, targetSizePx, false)
        if (cropped !== poster && cropped !== scaled) cropped.recycle()
        return scaled
    }
}
