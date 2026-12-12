package com.owngo.wonegopayment.config

import android.content.Context

object AppStrings {
    fun isTa(context: Context): Boolean = AppConfig.isTamilEnabled(context)

    fun appTitle(ctx: Context) = if (isTa(ctx)) "ஓன்கோ வாலட்" else "Owngo Wallet"
    fun walletReady(ctx: Context) = if (isTa(ctx)) "வாலட் செயலில்" else "Wallet Active"
    fun activeShift(ctx: Context, driverId: String) =
        if (isTa(ctx)) "$driverId • செயல்பாட்டில்" else "$driverId • Active"
    fun logout(ctx: Context) = if (isTa(ctx)) "வெளியேறு" else "Logout"

    // Tabs
    fun navWallet(ctx: Context) = if (isTa(ctx)) "வாலட்" else "Wallet"
    fun navTrips(ctx: Context) = if (isTa(ctx)) "வரலாறு" else "History"
    fun navSettings(ctx: Context) = if (isTa(ctx)) "அமைப்புகள்" else "Settings"

    // Wallet Tab
    fun shiftOnline(ctx: Context) = if (isTa(ctx)) "வாலட் செயலில்" else "WALLET ACTIVE"
    fun todaysEarnings(ctx: Context) = if (isTa(ctx)) "இன்றைய வசூல்" else "TODAY'S EARNINGS"
    fun lifetimeEarnings(ctx: Context) = if (isTa(ctx)) "மொத்த வசூல்" else "Total Earnings"
    fun refresh(ctx: Context) = if (isTa(ctx)) "புதுப்பி" else "Refresh"
    fun labelPayments(ctx: Context) = if (isTa(ctx)) "பரிவர்த்தனை" else "PAYMENTS"
    fun labelUpi(ctx: Context) = "QR (UPI)"
    fun labelCash(ctx: Context) = if (isTa(ctx)) "ரொக்கம்" else "CASH HAND"
    fun cashToDeposit(ctx: Context, amt: String) =
        if (isTa(ctx)) "அலுவலகத்தில் செலுத்த வேண்டிய ரொக்கம்: $amt"
        else "Cash in Hand to Deposit: $amt"
    fun cashSettled(ctx: Context) =
        if (isTa(ctx)) "அனைத்து ரொக்கமும் கணக்கிடப்பட்டது (₹0 நிலுவை)"
        else "All cash settled with office (₹0 pending)"

    // Amount Entry Card
    fun collectPaymentTitle(ctx: Context) =
        if (isTa(ctx)) "கட்டணம் வசூலிக்க (Amount Entry)" else "Collect Payment"
    fun enterAmountHint(ctx: Context) =
        if (isTa(ctx)) "தொகையை உள்ளிடவும் (₹)" else "Enter amount (e.g. 150)"
    fun generateQrBtn(ctx: Context) =
        if (isTa(ctx)) "UPI QR காட்டு" else "Show UPI QR"
    fun collectCashBtn(ctx: Context) =
        if (isTa(ctx)) "ரொக்கம்" else "Cash"
    fun invalidAmount(ctx: Context) =
        if (isTa(ctx)) "சரியான தொகையை உள்ளிடவும் (₹1 - ₹50,000)"
        else "Enter a valid amount (₹1 - ₹50,000)"

    fun recentActivityTitle(ctx: Context) = if (isTa(ctx)) "சமீபத்திய வசூல்" else "Recent Payments"
    fun viewAllTrips(ctx: Context) = if (isTa(ctx)) "அனைத்தும் →" else "View All →"

    // History Tab
    fun historyTitle(ctx: Context) =
        if (isTa(ctx)) "கட்டண வரலாறு" else "Payment History"
    fun filterAll(ctx: Context) = if (isTa(ctx)) "அனைத்தும்" else "All"
    fun filterUpi(ctx: Context) = "UPI"
    fun filterCash(ctx: Context) = if (isTa(ctx)) "ரொக்கம்" else "Cash"
    fun noTrips(ctx: Context) =
        if (isTa(ctx)) "இன்று இன்னும் கட்டணங்கள் பதிவாகவில்லை." else "No payments recorded today yet."
    fun payUpiPaid(ctx: Context) = if (isTa(ctx)) "UPI பெறப்பட்டது" else "UPI PAID"
    fun payCash(ctx: Context) = if (isTa(ctx)) "ரொக்கம் (கையில்)" else "CASH IN HAND"
    fun payDeposited(ctx: Context) = if (isTa(ctx)) "ரொக்கம் செலுத்தப்பட்டது" else "DEPOSITED"
    fun payCancelled(ctx: Context) = if (isTa(ctx)) "ரத்து செய்யப்பட்டது" else "CANCELLED"
    fun payPending(ctx: Context) = if (isTa(ctx)) "நிலுவை" else "PENDING"

    // Settings Tab
    fun languageTitle(ctx: Context) = if (isTa(ctx)) "மொழி (Language)" else "Language / மொழி"
    fun tamilSwitchLabel(ctx: Context) =
        if (isTa(ctx)) "தமிழ் மொழி இயக்கப்பட்டது" else "Switch to Tamil (தமிழ்)"
    fun accountInfoTitle(ctx: Context) =
        if (isTa(ctx)) "கணக்கு விவரம்" else "Driver Account"

    // QR Dialog & Confirmations
    fun qrBadge(ctx: Context) = "OWNGO WALLET • UPI QR"
    fun scanSubtitle(ctx: Context) =
        if (isTa(ctx)) "GPay / PhonePe / Paytm மூலம் ஸ்கேன் செய்க" else "Scan with GPay / PhonePe / Paytm"
    fun waitingRazorpay(ctx: Context) =
        if (isTa(ctx)) "UPI பணம் வர காத்திருக்கிறது..." else "Waiting for UPI payment..."
    fun scanToPay(ctx: Context) =
        if (isTa(ctx)) "Owngo Wallet-க்கு செலுத்த QR-ஐ ஸ்கேன் செய்க" else "Scan UPI QR to Pay Owngo Wallet"
    fun qrCashBtn(ctx: Context) = if (isTa(ctx)) "ரொக்கம்" else "Cash"
    fun qrCancelBtn(ctx: Context) = if (isTa(ctx)) "ரத்து செய்" else "Cancel"
    fun confirmCashTitle(ctx: Context) =
        if (isTa(ctx)) "ரொக்கக் கட்டணத்தை உறுதிப்படுத்தவா?" else "Confirm Cash Payment?"
    fun confirmCashMsg(ctx: Context, amtFormatted: String) =
        if (isTa(ctx)) "பயணியிடம் $amtFormatted ரொக்கமாகப் பெற்றீர்களா?"
        else "Did you receive $amtFormatted in cash?"
    fun confirmCancelTitle(ctx: Context) =
        if (isTa(ctx)) "கட்டணத்தை ரத்து செய்யவா?" else "Cancel QR Payment?"
    fun confirmCancelMsg(ctx: Context) =
        if (isTa(ctx)) "உறுதியாக இந்த QR திரையை மூடவா?"
        else "Are you sure you want to close this QR?"
    fun confirmNo(ctx: Context) = if (isTa(ctx)) "இல்லை" else "No"
    fun confirmCashYes(ctx: Context) = if (isTa(ctx)) "ஆம், ரொக்கம் பெற்றேன்" else "Yes, Got Cash"
    fun confirmCancelYes(ctx: Context) = if (isTa(ctx)) "ஆம், ரத்து செய்" else "Yes, Cancel"
    fun paymentReceivedBanner(ctx: Context, amtFormatted: String) =
        if (isTa(ctx)) "கட்டணம் பெறப்பட்டது! ($amtFormatted)" else "PAYMENT RECEIVED! ($amtFormatted)"
}
