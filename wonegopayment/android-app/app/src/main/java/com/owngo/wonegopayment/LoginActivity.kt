package com.owngo.wonegopayment

import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import com.owngo.wonegopayment.config.AppConfig
import com.owngo.wonegopayment.network.BackendApiClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class LoginActivity : AppCompatActivity() {

    private val activityJob = SupervisorJob()
    private val uiScope = CoroutineScope(Dispatchers.Main + activityJob)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (AppConfig.isLoggedIn(this)) {
            startActivity(Intent(this, MainActivity::class.java))
            finish()
            return
        }

        setContentView(R.layout.activity_login)
        uiScope.launch { BackendApiClient.warmupConnection(this@LoginActivity) }

        val etPhone = findViewById<EditText>(R.id.etLoginPhone)
        val etPass = findViewById<EditText>(R.id.etLoginPin)
        val etBackendUrl = findViewById<EditText>(R.id.etBackendUrl)
        val btnLogin = findViewById<Button>(R.id.btnLogin)

        val savedPhone = AppConfig.getPhoneNumber(this).ifBlank { AppConfig.getDriverId(this) }
        if (savedPhone.isNotBlank()) etPhone.setText(savedPhone)
        etBackendUrl.setText(AppConfig.getBackendBaseUrl(this))

        btnLogin.setOnClickListener {
            val phoneOrId = etPhone.text.toString().trim()
            val password = etPass.text.toString().trim()

            if (phoneOrId.isEmpty() || password.isEmpty()) {
                Toast.makeText(this, "Enter Phone Number & Password", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }

            val rawUrl = etBackendUrl.text.toString().trim()
            if (rawUrl.isNotEmpty()) {
                val normalizedUrl = if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
                    rawUrl
                } else {
                    "http://$rawUrl"
                }
                AppConfig.setBackendBaseUrl(this, normalizedUrl)
                etBackendUrl.setText(AppConfig.getBackendBaseUrl(this))
            }

            btnLogin.isEnabled = false
            btnLogin.text = "Signing in..."
            uiScope.launch {
                try {
                    val res = BackendApiClient.loginDriver(this@LoginActivity, phoneOrId, password)
                    if (res != null && res.ok && !res.token.isNullOrBlank() && res.driver != null) {
                        AppConfig.saveLoginSession(
                            context = this@LoginActivity,
                            token = res.token,
                            driverId = res.driver.driverId,
                            driverName = res.driver.driverName,
                            vehicleNumber = res.driver.vehicleNumber,
                            phoneNumber = res.driver.phoneNumber.ifBlank { phoneOrId }
                        )
                        Toast.makeText(this@LoginActivity, "Welcome, ${res.driver.driverName}!", Toast.LENGTH_SHORT).show()
                        startActivity(Intent(this@LoginActivity, MainActivity::class.java))
                        finish()
                    } else {
                        Toast.makeText(
                            this@LoginActivity,
                            res?.error ?: "Login failed (check connection)",
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                } finally {
                    btnLogin.isEnabled = true
                    btnLogin.text = "Sign In to Wallet"
                }
            }
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        activityJob.cancel()
    }
}
