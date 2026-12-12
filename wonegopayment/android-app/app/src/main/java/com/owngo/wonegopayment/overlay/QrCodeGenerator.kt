package com.owngo.wonegopayment.overlay

import android.graphics.Bitmap

object QrCodeGenerator {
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
