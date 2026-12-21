package com.owngo.wonegopayment

import android.app.Dialog
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.speech.tts.TextToSpeech
import androidx.core.app.NotificationCompat
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import coil.load
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputLayout
import com.google.gson.Gson
import com.owngo.wonegopayment.config.AppConfig
import com.owngo.wonegopayment.config.AppStrings
import com.owngo.wonegopayment.network.BackendApiClient
import com.owngo.wonegopayment.network.DriverSummaryResponse
import com.owngo.wonegopayment.network.PaymentCreateResponse
import com.owngo.wonegopayment.network.TripItem
import com.owngo.wonegopayment.overlay.QrCodeGenerator
import com.owngo.wonegopayment.parser.ParserRuleEngine
import com.owngo.wonegopayment.parser.ParserRulesConfig
import com.owngo.wonegopayment.service.PendingQrGuardService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

class MainActivity : AppCompatActivity() {

    private val activityJob = SupervisorJob()
    private val uiScope = CoroutineScope(Dispatchers.Main + activityJob)

    private lateinit var btnLogout: Button
    private lateinit var tvHeaderSubtitle: TextView
    private lateinit var tvDriverAvatar: TextView
    private lateinit var tvDriverHeader: TextView
    private lateinit var tvDriverSub: TextView
    private lateinit var tvShiftBadge: TextView

    private lateinit var tabWallet: LinearLayout
    private lateinit var tabTrips: LinearLayout
    private lateinit var tabSettings: LinearLayout
    private lateinit var navWallet: MaterialButton
    private lateinit var navTrips: MaterialButton
    private lateinit var navSettings: MaterialButton

    private lateinit var tvWalletBalance: TextView
    private lateinit var tvTotalLifetime: TextView
    private lateinit var tvTodayTripsCount: TextView
    private lateinit var tvTodayUpi: TextView
    private lateinit var tvTodayCash: TextView
    private lateinit var llCashDepositBanner: LinearLayout
    private lateinit var tvCashDepositBanner: TextView
    private lateinit var tvSalaryDeductionBanner: TextView

    private lateinit var tilAmountInput: TextInputLayout
    private lateinit var tvDetectedFareBadge: TextView
    private lateinit var etManualAmount: EditText
    private lateinit var btnGenerateQr: MaterialButton
    private lateinit var btnCollectCash: MaterialButton
    private lateinit var btnEnableNotificationAccess: MaterialButton
    private lateinit var btnEnableAccessibilityAccess: MaterialButton

    private lateinit var llRecentPreviewContainer: LinearLayout
    private lateinit var llTripsContainer: LinearLayout
    private lateinit var etTripSearch: EditText
    private lateinit var tvTripsPageMeta: TextView
    private lateinit var btnLoadMoreTrips: MaterialButton

    private lateinit var btnFilterAll: MaterialButton
    private lateinit var btnFilterUpi: MaterialButton
    private lateinit var btnFilterCash: MaterialButton

    private lateinit var switchTamil: Switch
    private lateinit var tvAccountInfoBody: TextView

    private var lastSummary: DriverSummaryResponse? = null
    private var currentTripFilter: String = "ALL"
    private var tripsPage: Int = 1
    private var tripsHasMore: Boolean = false
    private val loadedTripsList = mutableListOf<TripItem>()
    private var tripsSearchJob: Job? = null
    private var tripsFetchJob: Job? = null
    private var lastSummaryFetchMs: Long = 0L
    private var activeTabIdx: Int = 0
    private var activeQrDialog: Dialog? = null
    private var activeQrImageView: ImageView? = null
    private var qrPollingJob: Job? = null
    private var detectedSourceLayer: String? = null
    private var tts: TextToSpeech? = null
    private val rapidoFareReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == ParserRuleEngine.ACTION_RAPIDO_FARE_DETECTED) {
                applyDetectedFareToUi()
            }
        }
    }
    private val utcIsoParser = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).apply {
        timeZone = TimeZone.getTimeZone("UTC")
    }
    private val localTimeFormatter = SimpleDateFormat("hh:mm a", Locale.getDefault())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!AppConfig.isLoggedIn(this)) {
            startActivity(Intent(this, LoginActivity::class.java))
            finish()
            return
        }
        setContentView(R.layout.activity_main)

        val abandonedQrId = AppConfig.getPendingQrRideEventId(this)
        if (!abandonedQrId.isNullOrBlank()) {
            AppConfig.clearPendingQrRideEventId(this)
            uiScope.launch {
                BackendApiClient.cancelPendingPayment(this@MainActivity, abandonedQrId)
                refreshDriverSummary(force = true)
            }
        }

        btnLogout = findViewById(R.id.btnLogout)
        tvHeaderSubtitle = findViewById(R.id.tvHeaderSubtitle)
        tvDriverAvatar = findViewById(R.id.tvDriverAvatar)
        tvDriverHeader = findViewById(R.id.tvDriverHeader)
        tvDriverSub = findViewById(R.id.tvDriverSub)
        tvShiftBadge = findViewById(R.id.tvShiftBadge)

        tabWallet = findViewById(R.id.tabWallet)
        tabTrips = findViewById(R.id.tabTrips)
        tabSettings = findViewById(R.id.tabSettings)
        navWallet = findViewById(R.id.navWallet)
        navTrips = findViewById(R.id.navTrips)
        navSettings = findViewById(R.id.navSettings)

        tvWalletBalance = findViewById(R.id.tvWalletBalance)
        tvTotalLifetime = findViewById(R.id.tvTotalLifetime)
        tvTodayTripsCount = findViewById(R.id.tvTodayTripsCount)
        tvTodayUpi = findViewById(R.id.tvTodayUpi)
        tvTodayCash = findViewById(R.id.tvTodayCash)
        llCashDepositBanner = findViewById(R.id.llCashDepositBanner)
        tvCashDepositBanner = findViewById(R.id.tvCashDepositBanner)
        tvSalaryDeductionBanner = findViewById(R.id.tvSalaryDeductionBanner)

        tilAmountInput = findViewById(R.id.tilAmountInput)
        tvDetectedFareBadge = findViewById(R.id.tvDetectedFareBadge)
        etManualAmount = findViewById(R.id.etManualAmount)
        btnGenerateQr = findViewById(R.id.btnGenerateQr)
        btnCollectCash = findViewById(R.id.btnCollectCash)
        btnEnableNotificationAccess = findViewById(R.id.btnEnableNotificationAccess)
        btnEnableAccessibilityAccess = findViewById(R.id.btnEnableAccessibilityAccess)
        val btnTestMockRapido = findViewById<MaterialButton>(R.id.btnTestMockRapido)

        btnEnableNotificationAccess.setOnClickListener {
            runCatching { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
        }
        btnEnableAccessibilityAccess.setOnClickListener {
            runCatching { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        }
        btnTestMockRapido.setOnClickListener {
            val mockText = "Rapido Captain | Trip Completed - Collect Cash ₹145 from customer"
            val detected = ParserRuleEngine.processText(this, "com.rapido.captain", mockText, "NOTIFICATION")
            if (detected != null) {
                applyDetectedFareToUi()
                selectTab(0)
                Toast.makeText(this, "Mock Rapido notification read: ₹$detected", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "Mock Rapido text did not match parser rules", Toast.LENGTH_SHORT).show()
            }
        }
        ContextCompat.registerReceiver(
            this,
            rapidoFareReceiver,
            IntentFilter(ParserRuleEngine.ACTION_RAPIDO_FARE_DETECTED),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        applyDetectedFareToUi()

        llRecentPreviewContainer = findViewById(R.id.llRecentPreviewContainer)
        llTripsContainer = findViewById(R.id.llTripsContainer)
        etTripSearch = findViewById(R.id.etTripSearch)
        tvTripsPageMeta = findViewById(R.id.tvTripsPageMeta)
        btnLoadMoreTrips = findViewById(R.id.btnLoadMoreTrips)

        btnFilterAll = findViewById(R.id.btnFilterAll)
        btnFilterUpi = findViewById(R.id.btnFilterUpi)
        btnFilterCash = findViewById(R.id.btnFilterCash)

        etTripSearch.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                tripsSearchJob?.cancel()
                tripsSearchJob = uiScope.launch {
                    delay(280)
                    loadDriverTripsPage(reset = true)
                }
            }
        })
        btnLoadMoreTrips.setOnClickListener {
            if (tripsHasMore) loadDriverTripsPage(reset = false)
        }

        switchTamil = findViewById(R.id.switchTamil)
        tvAccountInfoBody = findViewById(R.id.tvAccountInfoBody)

        switchTamil.isChecked = AppConfig.isTamilEnabled(this)
        switchTamil.setOnCheckedChangeListener { _, isChecked ->
            AppConfig.setTamilEnabled(this, isChecked)
            applyLanguage()
        }

        navWallet.setOnClickListener { selectTab(0) }
        navTrips.setOnClickListener {
            selectTab(1)
            loadDriverTripsPage(reset = true)
        }
        navSettings.setOnClickListener { selectTab(2) }

        findViewById<TextView>(R.id.tvViewAllTrips).setOnClickListener {
            selectTab(1)
            loadDriverTripsPage(reset = true)
        }

        btnFilterAll.setOnClickListener { setTripFilter("ALL") }
        btnFilterUpi.setOnClickListener { setTripFilter("UPI") }
        btnFilterCash.setOnClickListener { setTripFilter("CASH") }

        btnLogout.setOnClickListener {
            AppConfig.clearLoginSession(this)
            startActivity(Intent(this, LoginActivity::class.java))
            finish()
        }

        val btnRefresh = findViewById<Button>(R.id.btnRefreshSummary)
        btnRefresh.setOnClickListener {
            btnRefresh.isEnabled = false
            btnRefresh.text = "..."
            uiScope.launch {
                try {
                    val summary = BackendApiClient.fetchDriverSummary(this@MainActivity)
                    if (summary != null) {
                        if (summary.unauthorized) {
                            handleUnauthorizedSession()
                            return@launch
                        }
                        renderSummary(summary)
                        Toast.makeText(this@MainActivity, "Wallet updated", Toast.LENGTH_SHORT).show()
                    }
                } finally {
                    btnRefresh.isEnabled = true
                    btnRefresh.text = AppStrings.refresh(this@MainActivity)
                }
            }
        }

        findViewById<Button>(R.id.btnPreset50).setOnClickListener { setAmountField(50) }
        findViewById<Button>(R.id.btnPreset100).setOnClickListener { setAmountField(100) }
        findViewById<Button>(R.id.btnPreset150).setOnClickListener { setAmountField(150) }
        findViewById<Button>(R.id.btnPreset200).setOnClickListener { setAmountField(200) }

        btnGenerateQr.setOnClickListener { handleShowQrClick() }
        btnCollectCash.setOnClickListener { handleCollectCashClick() }

        val name = AppConfig.getDriverName(this)
        val driverId = AppConfig.getDriverId(this)
        val phoneNo = AppConfig.getPhoneNumber(this)
        val vehicleNo = AppConfig.getVehicleNumber(this)
        val initials = name.split(" ")
            .filter { it.isNotBlank() }
            .take(2)
            .mapNotNull { it.firstOrNull()?.uppercaseChar() }
            .joinToString("")
            .ifBlank { "WW" }
        tvDriverAvatar.text = initials
        tvDriverHeader.text = name
        tvDriverSub.text = "$driverId • $vehicleNo"
        val phoneLine = if (phoneNo.isNotBlank()) "\nPhone: $phoneNo" else ""
        tvAccountInfoBody.text = "Driver: $name$phoneLine\nID: $driverId\nVehicle: $vehicleNo\nServer: HTTPS Connected"

        applyLanguage()
        selectTab(0)
        BackendApiClient.getCachedSummary(this)?.let { cached ->
            renderSummary(cached)
        }
        uiScope.launch { BackendApiClient.warmupConnection(this@MainActivity) }
        refreshDriverSummary(force = true)
    }

    private fun handleUnauthorizedSession() {
        AppConfig.clearLoginSession(this)
        Toast.makeText(this, "Session expired — please sign in", Toast.LENGTH_LONG).show()
        startActivity(Intent(this, LoginActivity::class.java))
        finish()
    }

    private fun setAmountField(value: Int) {
        etManualAmount.setText(value.toString())
        etManualAmount.setSelection(etManualAmount.text.length)
    }

    private fun parseValidAmount(): Double? {
        val raw = etManualAmount.text.toString().trim()
        val amount = raw.toDoubleOrNull()
        if (amount == null || amount < 1.0 || amount > 50000.0) {
            Toast.makeText(this, AppStrings.invalidAmount(this), Toast.LENGTH_SHORT).show()
            return null
        }
        return amount
    }

    private fun hideKeyboard() {
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        currentFocus?.windowToken?.let { imm.hideSoftInputFromWindow(it, 0) }
        etManualAmount.clearFocus()
    }

    private fun handleShowQrClick() {
        val amount = parseValidAmount() ?: return
        hideKeyboard()

        btnGenerateQr.isEnabled = false
        btnCollectCash.isEnabled = false
        btnGenerateQr.text = if (AppStrings.isTa(this)) "QR தயார்..." else "Generating QR..."

        uiScope.launch {
            try {
                val layer = when (detectedSourceLayer) {
                    "NOTIFICATION" -> "RAPIDO_NOTIFICATION"
                    "SCREEN" -> "RAPIDO_SCREEN"
                    else -> "MANUAL_ENTRY"
                }
                val rideApp = if (detectedSourceLayer != null) "Rapido Captain" else "Owngo Wallet"
                val created = BackendApiClient.createManualPayment(
                    this@MainActivity,
                    amount,
                    "QR",
                    detectionLayer = layer,
                    rideApp = rideApp
                )
                if (created?.status == "UNAUTHORIZED") {
                    handleUnauthorizedSession()
                    return@launch
                }
                if (created == null || !created.ok || (created.qrImageUrl.isNullOrBlank() && created.upiString.isNullOrBlank())) {
                    Toast.makeText(
                        this@MainActivity,
                        "Could not generate Razorpay QR. Please check internet & try again.",
                        Toast.LENGTH_LONG
                    ).show()
                    return@launch
                }
                AppConfig.clearDetectedFare(this@MainActivity)
                detectedSourceLayer = null
                applyDetectedFareToUi()
                showInAppQrDialog(created)
            } finally {
                btnGenerateQr.isEnabled = true
                btnCollectCash.isEnabled = true
                btnGenerateQr.text = AppStrings.generateQrBtn(this@MainActivity)
            }
        }
    }

    private fun handleCollectCashClick() {
        val amount = parseValidAmount() ?: return
        hideKeyboard()

        val amtStr = "₹%.2f".format(Locale.US, amount)
        AlertDialog.Builder(this)
            .setTitle(AppStrings.confirmCashTitle(this))
            .setMessage(AppStrings.confirmCashMsg(this, amtStr))
            .setNegativeButton(AppStrings.confirmNo(this), null)
            .setPositiveButton(AppStrings.confirmCashYes(this)) { _, _ ->
                btnGenerateQr.isEnabled = false
                btnCollectCash.isEnabled = false
                uiScope.launch {
                    try {
                        val layer = when (detectedSourceLayer) {
                            "NOTIFICATION" -> "RAPIDO_NOTIFICATION"
                            "SCREEN" -> "RAPIDO_SCREEN"
                            else -> "MANUAL_ENTRY"
                        }
                        val rideApp = if (detectedSourceLayer != null) "Rapido Captain" else "Owngo Wallet"
                        val res = BackendApiClient.createManualPayment(
                            this@MainActivity,
                            amount,
                            "CASH",
                            detectionLayer = layer,
                            rideApp = rideApp
                        )
                        if (res?.status == "UNAUTHORIZED") {
                            handleUnauthorizedSession()
                            return@launch
                        }
                        if (res != null && res.ok) {
                            AppConfig.clearDetectedFare(this@MainActivity)
                            detectedSourceLayer = null
                            applyDetectedFareToUi()
                            etManualAmount.setText("")
                            loadedTripsList.clear()
                            Toast.makeText(
                                this@MainActivity,
                                "Cash $amtStr logged to Owngo Wallet",
                                Toast.LENGTH_SHORT
                            ).show()
                            refreshDriverSummary(force = true)
                        } else {
                            Toast.makeText(
                                this@MainActivity,
                                "Could not reach server. Try again.",
                                Toast.LENGTH_SHORT
                            ).show()
                        }
                    } finally {
                        btnGenerateQr.isEnabled = true
                        btnCollectCash.isEnabled = true
                    }
                }
            }
            .show()
    }

    private fun showInAppQrDialog(payment: PaymentCreateResponse) {
        dismissQrDialog()

        val dialog = Dialog(this)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        val view = LayoutInflater.from(this).inflate(R.layout.overlay_payment_qr, null)
        dialog.setContentView(view)
        val ivQr = view.findViewById<ImageView>(R.id.ivQrCode)
        activeQrImageView = ivQr
        applyQrDialogSizing(dialog, ivQr)
        dialog.setCancelable(false)
        dialog.setCanceledOnTouchOutside(false)
        dialog.setOnKeyListener { _, keyCode, _ ->
            keyCode == KeyEvent.KEYCODE_BACK
        }
        AppConfig.setPendingQrRideEventId(this, payment.rideEventId)
        runCatching { startService(Intent(this, PendingQrGuardService::class.java)) }

        val tvBadge = view.findViewById<TextView>(R.id.tvOverlayAppBadge)
        val tvAmount = view.findViewById<TextView>(R.id.tvOverlayAmount)
        val tvSubtitle = view.findViewById<TextView>(R.id.tvOverlaySubtitle)
        val tvStatus = view.findViewById<TextView>(R.id.tvPaymentStatus)
        val llSuccess = view.findViewById<View>(R.id.llPaymentSuccess)
        val tvSuccessTitle = view.findViewById<TextView>(R.id.tvSuccessTitle)
        val tvSuccessAmount = view.findViewById<TextView>(R.id.tvSuccessAmount)
        val tvSuccessSub = view.findViewById<TextView>(R.id.tvSuccessSub)
        val btnSuccessDone = view.findViewById<Button>(R.id.btnSuccessDone)
        val btnCash = view.findViewById<Button>(R.id.btnMarkCash)
        val btnClose = view.findViewById<Button>(R.id.btnCloseOverlay)
        val llActions = view.findViewById<View>(R.id.llActionButtons)
        val llConfirm = view.findViewById<View>(R.id.llConfirmPopup)
        val tvConfirmTitle = view.findViewById<TextView>(R.id.tvConfirmTitle)
        val tvConfirmMessage = view.findViewById<TextView>(R.id.tvConfirmMessage)
        val btnConfirmNo = view.findViewById<Button>(R.id.btnConfirmNo)
        val btnConfirmYes = view.findViewById<Button>(R.id.btnConfirmYes)

        tvBadge.text = AppStrings.qrBadge(this)
        tvAmount.text = "₹%.2f".format(Locale.US, payment.amountInr)
        tvSubtitle.text = AppStrings.scanSubtitle(this)
        tvStatus.text = if (payment.provider == "razorpay") {
            AppStrings.waitingRazorpay(this)
        } else {
            AppStrings.scanToPay(this)
        }
        btnCash.text = AppStrings.qrCashBtn(this)
        btnClose.text = AppStrings.qrCancelBtn(this)
        btnConfirmNo.text = AppStrings.confirmNo(this)
        btnSuccessDone.setOnClickListener {
            clearPendingQrGuard()
            dismissQrDialog()
        }

        if (!payment.qrImageUrl.isNullOrBlank()) {
            tvStatus.text = if (AppStrings.isTa(this)) "QR ஏற்றுகிறது..." else "Loading QR image..."
            uiScope.launch {
                val clean = BackendApiClient.fetchCleanQrBitmap(payment.qrImageUrl)
                if (clean != null) ivQr.setImageBitmap(clean) else ivQr.load(payment.qrImageUrl)
                tvStatus.text = if (payment.provider == "razorpay") {
                    AppStrings.waitingRazorpay(this@MainActivity)
                } else {
                    AppStrings.scanToPay(this@MainActivity)
                }
            }
        } else if (!payment.upiString.isNullOrBlank()) {
            uiScope.launch {
                val qrBmp = withContext(Dispatchers.Default) {
                    QrCodeGenerator.generateQrBitmap(payment.upiString, 520)
                }
                if (qrBmp != null) ivQr.setImageBitmap(qrBmp)
                tvStatus.text = AppStrings.scanToPay(this@MainActivity)
            }
        }

        var pendingAction = ""

        btnCash.setOnClickListener {
            pendingAction = "CASH"
            val amtStr = "₹%.2f".format(Locale.US, payment.amountInr)
            tvConfirmTitle.text = AppStrings.confirmCashTitle(this)
            tvConfirmMessage.text = AppStrings.confirmCashMsg(this, amtStr)
            btnConfirmYes.setBackgroundColor(Color.parseColor("#059669"))
            btnConfirmYes.text = AppStrings.confirmCashYes(this)
            llActions.visibility = View.GONE
            llConfirm.visibility = View.VISIBLE
        }

        btnClose.setOnClickListener {
            pendingAction = "CANCEL"
            tvConfirmTitle.text = AppStrings.confirmCancelTitle(this)
            tvConfirmMessage.text = AppStrings.confirmCancelMsg(this)
            btnConfirmYes.setBackgroundColor(Color.parseColor("#DC2626"))
            btnConfirmYes.text = AppStrings.confirmCancelYes(this)
            llActions.visibility = View.GONE
            llConfirm.visibility = View.VISIBLE
        }

        btnConfirmNo.setOnClickListener {
            pendingAction = ""
            llConfirm.visibility = View.GONE
            llActions.visibility = View.VISIBLE
        }

        btnConfirmYes.setOnClickListener {
            if (pendingAction == "CASH") {
                btnConfirmYes.isEnabled = false
                clearPendingQrGuard()
                uiScope.launch {
                    BackendApiClient.markCashCollected(this@MainActivity, payment.rideEventId)
                    etManualAmount.setText("")
                    loadedTripsList.clear()
                    dismissQrDialog()
                    refreshDriverSummary(force = true)
                }
            } else if (pendingAction == "CANCEL") {
                btnConfirmYes.isEnabled = false
                clearPendingQrGuard()
                uiScope.launch {
                    BackendApiClient.cancelPendingPayment(this@MainActivity, payment.rideEventId)
                    dismissQrDialog()
                    refreshDriverSummary(force = true)
                }
            }
        }

        dialog.setOnDismissListener {
            qrPollingJob?.cancel()
            qrPollingJob = null
            activeQrDialog = null
        }

        activeQrDialog = dialog
        dialog.show()

        startQrPolling(payment.rideEventId, payment.amountInr, tvStatus) { amt, txnId ->
            tvAmount.visibility = View.GONE
            tvSubtitle.visibility = View.GONE
            ivQr.visibility = View.GONE
            tvStatus.visibility = View.GONE
            llActions.visibility = View.GONE
            llConfirm.visibility = View.GONE
            tvSuccessTitle.text = if (AppStrings.isTa(this)) "கட்டணம் வெற்றி!" else "PAYMENT SUCCESS!"
            tvSuccessAmount.text = "₹%.2f".format(Locale.US, amt)
            val baseSub = if (AppStrings.isTa(this)) "Owngo Wallet-இல் சேர்க்கப்பட்டது" else "Added to Owngo Wallet"
            tvSuccessSub.text = if (!txnId.isNullOrBlank()) "$baseSub\nTxn: $txnId" else baseSub
            btnSuccessDone.text = if (AppStrings.isTa(this)) "முடிந்தது (Done)" else "Done"
            llSuccess.visibility = View.VISIBLE
        }
    }

    private fun startQrPolling(
        rideEventId: String,
        amountInr: Double,
        tvStatus: TextView,
        onPaidUi: ((Double, String?) -> Unit)? = null
    ) {
        qrPollingJob?.cancel()
        if (rideEventId.startsWith("OFFLINE_")) return

        qrPollingJob = uiScope.launch {
            var attempts = 0
            while (isActive && attempts < 155) {
                delay(2000)
                attempts++
                val statusResp = BackendApiClient.pollPaymentStatus(this@MainActivity, rideEventId)
                if (statusResp?.status == "PAID") {
                    clearPendingQrGuard()
                    withContext(Dispatchers.Main) {
                        val amtStr = "₹%.0f".format(Locale.US, amountInr)
                        tvStatus.text = AppStrings.paymentReceivedBanner(this@MainActivity, amtStr)
                        tvStatus.setTextColor(Color.parseColor("#16A34A"))
                        etManualAmount.setText("")
                        onPaidUi?.invoke(amountInr, statusResp.razorpayPaymentId)
                        speakPaymentConfirmed(amountInr)
                    }
                    loadedTripsList.clear()
                    refreshDriverSummary(force = true)
                    delay(5000)
                    dismissQrDialog()
                    return@launch
                } else if (statusResp?.status == "FAILED" || statusResp?.status == "CANCELLED") {
                    clearPendingQrGuard()
                    val isCancelled = statusResp.status == "CANCELLED"
                    withContext(Dispatchers.Main) {
                        tvStatus.text = if (isCancelled) {
                            if (AppStrings.isTa(this@MainActivity)) "கட்டணம் ரத்து செய்யப்பட்டது" else "Payment Cancelled"
                        } else {
                            if (AppStrings.isTa(this@MainActivity)) "கட்டணம் தோல்வியடைந்தது (FAILED)" else "Payment Failed (Timed Out)"
                        }
                        tvStatus.setTextColor(Color.parseColor("#DC2626"))
                    }
                    refreshDriverSummary(force = true)
                    delay(1800)
                    dismissQrDialog()
                    return@launch
                }
            }
            // Timed out locally without final webhook -> force server reconciliation/fail & close
            clearPendingQrGuard()
            val finalStatus = BackendApiClient.pollPaymentStatus(this@MainActivity, rideEventId)
            if (finalStatus?.status != "PAID" && finalStatus?.status != "FAILED" && finalStatus?.status != "CANCELLED") {
                BackendApiClient.cancelPendingPayment(this@MainActivity, rideEventId)
            }
            withContext(Dispatchers.Main) {
                tvStatus.text = if (AppStrings.isTa(this@MainActivity)) "கட்டணம் தோல்வியடைந்தது (FAILED)" else "Payment Failed (Timed Out)"
                tvStatus.setTextColor(Color.parseColor("#DC2626"))
            }
            refreshDriverSummary(force = true)
            delay(1800)
            dismissQrDialog()
        }
    }

    private fun clearPendingQrGuard() {
        AppConfig.clearPendingQrRideEventId(this)
        runCatching { stopService(Intent(this, PendingQrGuardService::class.java)) }
    }

    private fun dismissQrDialog() {
        qrPollingJob?.cancel()
        qrPollingJob = null
        activeQrDialog?.let { dlg ->
            if (dlg.isShowing) dlg.dismiss()
        }
        activeQrDialog = null
        activeQrImageView = null
    }

    private fun applyQrDialogSizing(dialog: Dialog, ivQr: ImageView?) {
        val dm = resources.displayMetrics
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val targetWidth = if (isLandscape) {
            minOf((dm.widthPixels * 0.72f).toInt(), (dm.heightPixels * 1.25f).toInt())
        } else {
            (dm.widthPixels * 0.94f).toInt()
        }
        val maxHeightPx = if (isLandscape) (dm.heightPixels * 0.92f).toInt() else ViewGroup.LayoutParams.WRAP_CONTENT
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setLayout(targetWidth, maxHeightPx)
        }
        ivQr?.let { img ->
            val maxQrPx = if (isLandscape) {
                (dm.heightPixels * 0.44f).toInt().coerceAtLeast(140)
            } else {
                minOf((dm.widthPixels * 0.72f).toInt(), (dm.heightPixels * 0.42f).toInt()).coerceAtLeast(180)
            }
            img.maxHeight = maxQrPx
            img.minimumHeight = (maxQrPx * 0.75f).toInt()
        }
    }

    private fun speakPaymentConfirmed(amountInr: Double) {
        val text = "Rupees ${amountInr.toInt()} received in Owngo Wallet"
        if (tts == null) {
            tts = TextToSpeech(applicationContext) { status ->
                if (status == TextToSpeech.SUCCESS) {
                    tts?.language = Locale("en", "IN")
                    tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "wongo_paid")
                }
            }
        } else {
            tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "wongo_paid")
        }
    }

    private fun setTripFilter(filter: String) {
        currentTripFilter = filter
        val activeBg = Color.parseColor("#10B981")
        val inactiveBg = Color.parseColor("#162035")
        val activeTxt = Color.parseColor("#031D14")
        val inactiveTxt = Color.parseColor("#CBD5E1")

        val chips = listOf(btnFilterAll to "ALL", btnFilterUpi to "UPI", btnFilterCash to "CASH")
        chips.forEach { (btn, key) ->
            val selected = key == filter
            btn.backgroundTintList = ColorStateList.valueOf(if (selected) activeBg else inactiveBg)
            btn.setTextColor(if (selected) activeTxt else inactiveTxt)
        }
        if (activeTabIdx == 1) {
            loadDriverTripsPage(reset = true)
        } else {
            lastSummary?.let { renderSummary(it) }
        }
    }

    private fun loadDriverTripsPage(reset: Boolean = true) {
        if (!AppConfig.isLoggedIn(this)) return
        if (reset) {
            tripsPage = 1
            tripsHasMore = false
        }
        val targetPage = if (reset) 1 else (tripsPage + 1)
        val qText = etTripSearch.text?.toString()?.trim().orEmpty()

        tripsFetchJob?.cancel()
        if (reset) {
            btnLoadMoreTrips.visibility = View.GONE
            tvTripsPageMeta.visibility = View.VISIBLE
            tvTripsPageMeta.text = if (AppStrings.isTa(this)) "ஏற்றுகிறது..." else "Loading history..."
        } else {
            btnLoadMoreTrips.isEnabled = false
            btnLoadMoreTrips.text = if (AppStrings.isTa(this)) "ஏற்றுகிறது..." else "Loading..."
        }

        tripsFetchJob = uiScope.launch {
            val res = BackendApiClient.fetchDriverTripsPage(
                context = this@MainActivity,
                mode = currentTripFilter,
                query = qText,
                page = targetPage,
                limit = 20
            )
            btnLoadMoreTrips.isEnabled = true
            btnLoadMoreTrips.text = if (AppStrings.isTa(this@MainActivity)) "மேலும் காண்க (Load More)" else "Load More"

            if (res == null) {
                tvTripsPageMeta.text = if (AppStrings.isTa(this@MainActivity)) "இணைப்பு தோல்வி" else "Offline — showing cached"
                return@launch
            }
            if (res.unauthorized) {
                handleUnauthorizedSession()
                return@launch
            }
            if (reset) loadedTripsList.clear()
            loadedTripsList.addAll(res.items)
            tripsPage = res.page
            tripsHasMore = res.hasMore
            populateTripRows(llTripsContainer, loadedTripsList)

            if (res.total > 0) {
                tvTripsPageMeta.visibility = View.VISIBLE
                tvTripsPageMeta.text = "Showing ${loadedTripsList.size} of ${res.total} (Page ${res.page}/${res.totalPages})"
            } else {
                tvTripsPageMeta.visibility = View.GONE
            }
            btnLoadMoreTrips.visibility = if (res.hasMore) View.VISIBLE else View.GONE
        }
    }

    private fun applyLanguage() {
        findViewById<TextView>(R.id.tvHeaderTitle).text = AppStrings.appTitle(this)
        tvHeaderSubtitle.text = AppStrings.walletReady(this)
        btnLogout.text = AppStrings.logout(this)
        tvShiftBadge.text = AppStrings.shiftOnline(this)
        navWallet.text = AppStrings.navWallet(this)
        navTrips.text = AppStrings.navTrips(this)
        navSettings.text = AppStrings.navSettings(this)

        findViewById<TextView>(R.id.tvTodayEarningsLabel).text = AppStrings.todaysEarnings(this)
        findViewById<Button>(R.id.btnRefreshSummary).text = AppStrings.refresh(this)
        findViewById<TextView>(R.id.tvMetricTripsLabel).text = AppStrings.labelPayments(this)
        findViewById<TextView>(R.id.tvMetricUpiLabel).text = AppStrings.labelUpi(this)
        findViewById<TextView>(R.id.tvMetricCashLabel).text = AppStrings.labelCash(this)

        findViewById<TextView>(R.id.tvCollectPaymentTitle).text = AppStrings.collectPaymentTitle(this)
        tilAmountInput.hint = AppStrings.enterAmountHint(this)
        btnGenerateQr.text = AppStrings.generateQrBtn(this)
        btnCollectCash.text = AppStrings.collectCashBtn(this)

        findViewById<TextView>(R.id.tvRecentTripsTitle).text = AppStrings.recentActivityTitle(this)
        findViewById<TextView>(R.id.tvViewAllTrips).text = AppStrings.viewAllTrips(this)

        findViewById<TextView>(R.id.tvTripsTabTitle).text = AppStrings.historyTitle(this)
        btnFilterAll.text = AppStrings.filterAll(this)
        btnFilterUpi.text = AppStrings.filterUpi(this)
        btnFilterCash.text = AppStrings.filterCash(this)

        findViewById<TextView>(R.id.tvLanguageTitle).text = AppStrings.languageTitle(this)
        switchTamil.text = AppStrings.tamilSwitchLabel(this)
        findViewById<TextView>(R.id.tvAccountInfoTitle).text = AppStrings.accountInfoTitle(this)

        lastSummary?.let { renderSummary(it) }
    }

    private fun selectTab(index: Int) {
        activeTabIdx = index
        tabWallet.visibility = if (index == 0) View.VISIBLE else View.GONE
        tabTrips.visibility = if (index == 1) View.VISIBLE else View.GONE
        tabSettings.visibility = if (index == 2) View.VISIBLE else View.GONE

        val activeColor = Color.parseColor("#10B981")
        val inactiveColor = Color.parseColor("#94A3B8")
        val tabs = listOf(navWallet, navTrips, navSettings)
        tabs.forEachIndexed { idx, btn ->
            val color = if (idx == index) activeColor else inactiveColor
            btn.setTextColor(color)
            btn.iconTint = ColorStateList.valueOf(color)
        }
    }

    private fun refreshDriverSummary(force: Boolean = false) {
        if (!AppConfig.isLoggedIn(this)) return
        val now = System.currentTimeMillis()
        if (!force && now - lastSummaryFetchMs < 4000L) return
        lastSummaryFetchMs = now
        uiScope.launch {
            val summary = BackendApiClient.fetchDriverSummary(this@MainActivity)
            if (summary != null) {
                if (summary.unauthorized) {
                    handleUnauthorizedSession()
                    return@launch
                }
                renderSummary(summary)
                if (activeTabIdx == 1 && loadedTripsList.isEmpty()) {
                    loadDriverTripsPage(reset = true)
                }
            }
        }
    }

    private fun formatLocalTime(iso: String): String {
        return runCatching {
            val date: Date = synchronized(utcIsoParser) { utcIsoParser.parse(iso.take(19)) }
                ?: return iso.substringAfter("T").take(5)
            synchronized(localTimeFormatter) { localTimeFormatter.format(date) }
        }.getOrElse { iso.substringAfter("T").take(5) }
    }

    private fun renderSummary(summary: DriverSummaryResponse) {
        lastSummary = summary
        tvWalletBalance.text = String.format(Locale.US, "₹%.2f", summary.todayEarningsInr)
        tvTotalLifetime.text = String.format(
            Locale.US,
            "${AppStrings.lifetimeEarnings(this)}: ₹%.2f",
            summary.totalEarningsInr
        )
        tvTodayTripsCount.text = summary.todayTripCount.toString()
        tvTodayUpi.text = String.format(Locale.US, "₹%.0f", summary.todayUpiPaidInr)
        tvTodayCash.text = String.format(Locale.US, "₹%.0f", summary.cashInHandInr)

        if (summary.cashInHandInr > 0) {
            llCashDepositBanner.setBackgroundResource(R.drawable.bg_badge_amber)
            tvCashDepositBanner.setTextColor(Color.parseColor("#FCD34D"))
            tvCashDepositBanner.text = AppStrings.cashToDeposit(
                this,
                String.format(Locale.US, "₹%.0f", summary.cashInHandInr)
            )
        } else {
            llCashDepositBanner.setBackgroundResource(R.drawable.bg_badge_green)
            tvCashDepositBanner.setTextColor(Color.parseColor("#34D399"))
            val latestCol = summary.latestCashCollection
            tvCashDepositBanner.text = if (latestCol != null && latestCol.amountInr > 0) {
                String.format(Locale.US, "✅ Cash Submitted: ₹%.2f (%s)", latestCol.amountInr, latestCol.collectedBy)
            } else {
                AppStrings.cashSettled(this)
            }
        }

        val cashKept = summary.cashInHandInr.coerceAtLeast(0.0)
        val netSalary = (25000.0 - cashKept).coerceAtLeast(0.0)
        tvSalaryDeductionBanner.text = String.format(
            Locale.US,
            "Salary: ₹25,000 − Cash Kept: ₹%.0f = Net Payable: ₹%.0f",
            cashKept,
            netSalary
        )

        summary.latestCashCollection?.let { col ->
            if (col.collectionId.isNotBlank() && col.collectionId != AppConfig.getLastSeenCollectionId(this)) {
                val prevId = AppConfig.getLastSeenCollectionId(this)
                AppConfig.setLastSeenCollectionId(this, col.collectionId)
                if (prevId.isNotBlank() || summary.cashInHandInr <= 0.0) {
                    showCashSubmittedNotification(col.amountInr, col.collectedBy)
                    if (!isFinishing && !isDestroyed) {
                        AlertDialog.Builder(this)
                            .setTitle("✅ Cash Submitted")
                            .setMessage(String.format(Locale.US, "₹%.2f cash submission confirmed by %s.", col.amountInr, col.collectedBy))
                            .setPositiveButton("OK", null)
                            .show()
                    }
                }
            }
        }

        val sourceTrips = summary.recentTrips.ifEmpty { summary.todayTrips }
        val activeTrips = sourceTrips.filter { it.status != "CANCELLED" && it.status != "FAILED" && it.status != "PENDING_PAYMENT" }
        populateTripRows(llRecentPreviewContainer, activeTrips.take(5))

        if (loadedTripsList.isEmpty()) {
            val filtered = activeTrips.filter { t ->
                when (currentTripFilter) {
                    "UPI" -> t.status == "PAID"
                    "CASH" -> t.status == "CASH_COLLECTED_LOGGED" || t.status == "CASH_DEPOSITED"
                    else -> true
                }
            }
            populateTripRows(llTripsContainer, filtered.take(20))
        }
    }

    private fun populateTripRows(container: LinearLayout, trips: List<TripItem>) {
        container.removeAllViews()
        if (trips.isEmpty()) {
            val emptyTv = TextView(this).apply {
                text = AppStrings.noTrips(this@MainActivity)
                setTextColor(Color.parseColor("#64748B"))
                textSize = 13f
            }
            container.addView(emptyTv)
            return
        }

        val dp = resources.displayMetrics.density
        val padH = (12 * dp).toInt()
        val padV = (11 * dp).toInt()
        val marginB = (8 * dp).toInt()
        val avatarSize = (36 * dp).toInt()

        for (t in trips) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setBackgroundResource(R.drawable.bg_wallet_pill)
                setPadding(padH, padV, padH, padV)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = marginB }
            }

            val badgeText: String
            val badgeColor: String
            when (t.status) {
                "PAID" -> {
                    badgeText = "QR"
                    badgeColor = "#10B981"
                }
                "CASH_DEPOSITED" -> {
                    badgeText = "DEP"
                    badgeColor = "#34D399"
                }
                "CASH_COLLECTED_LOGGED" -> {
                    badgeText = "CSH"
                    badgeColor = "#FBBF24"
                }
                else -> {
                    badgeText = "FAIL"
                    badgeColor = "#EF4444"
                }
            }
            val appBadge = TextView(this).apply {
                text = badgeText
                setTextColor(Color.parseColor("#080C14"))
                textSize = 10f
                setTypeface(null, Typeface.BOLD)
                gravity = Gravity.CENTER
                setBackgroundColor(Color.parseColor(badgeColor))
                layoutParams = LinearLayout.LayoutParams(avatarSize, avatarSize).apply {
                    marginEnd = (10 * dp).toInt()
                }
            }

            val leftCol = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            }
            val titleTv = TextView(this).apply {
                text = AppStrings.appTitle(this@MainActivity)
                setTextColor(Color.parseColor("#F8FAFC"))
                textSize = 14f
                setTypeface(null, Typeface.BOLD)
                maxLines = 1
            }

            val timePart = formatLocalTime(t.createdAt)
            val payLabel = when (t.status) {
                "PAID" -> AppStrings.payUpiPaid(this@MainActivity)
                "CASH_DEPOSITED" -> AppStrings.payDeposited(this@MainActivity)
                "CASH_COLLECTED_LOGGED" -> AppStrings.payCash(this@MainActivity)
                "CANCELLED" -> AppStrings.payCancelled(this@MainActivity)
                else -> AppStrings.payPending(this@MainActivity)
            }
            val ref = t.razorpayPaymentId ?: t.rideEventId.takeLast(8)
            val subTv = TextView(this).apply {
                text = "$timePart • $payLabel • #$ref"
                setTextColor(Color.parseColor("#94A3B8"))
                textSize = 11f
                maxLines = 1
            }
            leftCol.addView(titleTv)
            leftCol.addView(subTv)

            val amtColor = when (t.status) {
                "PAID", "CASH_DEPOSITED" -> "#10B981"
                "CASH_COLLECTED_LOGGED" -> "#FBBF24"
                else -> "#CBD5E1"
            }
            val amtTv = TextView(this).apply {
                text = String.format(Locale.US, "+₹%.0f", t.amountInr)
                setTextColor(Color.parseColor(amtColor))
                textSize = 15f
                setTypeface(null, Typeface.BOLD)
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { marginStart = (8 * dp).toInt() }
            }

            row.addView(appBadge)
            row.addView(leftCol)
            row.addView(amtTv)
            container.addView(row)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        activeQrDialog?.let { dlg ->
            applyQrDialogSizing(dlg, activeQrImageView)
        }
    }

    private fun applyDetectedFareToUi() {
        val detected = AppConfig.getDetectedFareAmount(this)
        val detectedAt = AppConfig.getDetectedFareTimestamp(this)
        val isFresh = detected != null && (System.currentTimeMillis() - detectedAt) < 15 * 60 * 1000L
        val presetIds = listOf(R.id.btnPreset50, R.id.btnPreset100, R.id.btnPreset150, R.id.btnPreset200)

        if (isFresh && detected != null) {
            detectedSourceLayer = AppConfig.getDetectedFareSource(this).ifBlank { "NOTIFICATION" }
            val formatted = if (detected % 1.0 == 0.0) detected.toInt().toString() else "%.2f".format(Locale.US, detected)
            etManualAmount.setText(formatted)
            etManualAmount.setSelection(etManualAmount.text.length)

            val locked = AppConfig.isDetectedAmountLocked(this)
            etManualAmount.isEnabled = !locked
            etManualAmount.isFocusable = !locked
            etManualAmount.isFocusableInTouchMode = !locked
            presetIds.forEach { findViewById<View>(it)?.visibility = if (locked) View.GONE else View.VISIBLE }

            tvDetectedFareBadge.visibility = View.VISIBLE
            tvDetectedFareBadge.text = if (locked) {
                "🔒 Rapido Fare: ₹$formatted (Locked by Admin)"
            } else {
                "⚡ Detected from Rapido: ₹$formatted"
            }
        } else {
            detectedSourceLayer = null
            etManualAmount.isEnabled = true
            etManualAmount.isFocusable = true
            etManualAmount.isFocusableInTouchMode = true
            presetIds.forEach { findViewById<View>(it)?.visibility = View.VISIBLE }
            tvDetectedFareBadge.visibility = View.GONE
        }
    }

    override fun onResume() {
        super.onResume()
        applyDetectedFareToUi()
        if (AppConfig.isLoggedIn(this)) {
            refreshDriverSummary()
            uiScope.launch {
                val rulesJson = BackendApiClient.fetchParserRules(this@MainActivity)
                if (!rulesJson.isNullOrBlank()) {
                    val parsed = runCatching { Gson().fromJson(rulesJson, ParserRulesConfig::class.java) }.getOrNull()
                    if (parsed != null) {
                        AppConfig.saveParserRulesJson(this@MainActivity, rulesJson, parsed.lockDetectedAmount)
                        applyDetectedFareToUi()
                    }
                }
            }
        }
    }

    private fun showCashSubmittedNotification(amountInr: Double, collectedBy: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channelId = "owngo_cash_submitted"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(channelId, "Cash Submissions", NotificationManager.IMPORTANCE_HIGH)
            nm.createNotificationChannel(ch)
        }
        val msg = String.format(Locale.US, "₹%.2f cash received by %s", amountInr, collectedBy)
        val notif = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.drawable.owngo_wallet_logo)
            .setContentTitle("✅ Cash Submitted")
            .setContentText(msg)
            .setAutoCancel(true)
            .build()
        runCatching { nm.notify(2002, notif) }
    }

    override fun onDestroy() {
        super.onDestroy()
        runCatching { unregisterReceiver(rapidoFareReceiver) }
        dismissQrDialog()
        tts?.stop()
        tts?.shutdown()
        activityJob.cancel()
    }
}
