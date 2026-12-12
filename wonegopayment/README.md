# OWNGO — `wonegopayment` (3-Layer Auto Fare Reader + Razorpay Dynamic UPI QR)

Extract this archive into:
```text
D:\projects\Aravindhan\Aravindhan\wonegopayment
```

## Folder Structure

- `backend/` — Zero-dependency Node.js 18+ server (Razorpay Dynamic UPI QR Codes API, HMAC-SHA256 Webhook verification, 90s Ride Deduplication, Driver Reconciliation & Tamper Alerts, Remote `parserRules.json`, Live Admin Dashboard).
- `android-app/` — Native Kotlin Android Studio project with:
  - **Layer 1:** `FareAccessibilityService` (reads live Rapido/Ola/Uber/Namma Yatri "Collect Cash" screen)
  - **Layer 2:** Android 11+ silent `takeScreenshot()` + **Google ML Kit Offline OCR** fallback
  - **Layer 3:** `FareNotificationListener` (push notification safety net)
  - **Anti-Cheat:** 90s `RideDeduplicator`, Cash-vs-Online-Paid filter, `HeartbeatWorker` tamper alerts, locked full-screen `PaymentQrOverlayManager` + Android TextToSpeech Soundbox voice confirmation (`"Rupees 145 received in OWNGO"`).

---

## Step 1: Backend + Razorpay `.env` Setup

1. Open PowerShell / Command Prompt:
   ```powershell
   cd D:\projects\Aravindhan\Aravindhan\wonegopayment\backend
   copy .env.example .env
   ```
2. Open `backend\.env` and paste your Razorpay credentials:
   ```env
   PORT=4000
   PAYMENT_MODE=razorpay
   RAZORPAY_KEY_ID=rzp_live_xxxxxxxxxxxxxx
   RAZORPAY_KEY_SECRET=xxxxxxxxxxxxxxxxxxxxxx
   RAZORPAY_WEBHOOK_SECRET=whsec_xxxxxxxxxxxxxxxx
   UPI_FALLBACK_VPA=owngo@icici
   UPI_MERCHANT_NAME=OWNGO Fleet
   ```
   *(Security note: Never put `RAZORPAY_KEY_SECRET` inside the Android app. Keep all Razorpay keys strictly inside `backend\.env`.)*

3. Run automated tests and start the server (Node 18+ required — no `npm install` needed):
   ```powershell
   npm test
   npm start
   ```
4. Open the **Live Fleet Anti-Cheat Dashboard** in your browser:
   `http://localhost:4000/`

5. **Connect Razorpay Webhook** (so payments auto-close the QR and trigger Soundbox voice):
   - Expose your local port for testing (`ngrok http 4000`) or deploy `backend/` to a VPS/Render/Railway.
   - In Razorpay Dashboard → **Settings → Webhooks → Add New Webhook**:
     - **Webhook URL:** `https://<your-domain>/api/webhooks/razorpay`
     - **Secret:** Same value as `RAZORPAY_WEBHOOK_SECRET` in `backend\.env`
     - **Active Events:** `qr_code.credited`, `payment.captured`

---

## Step 2: Android App Setup (Android Studio)

1. Copy the client env file:
   ```powershell
   cd D:\projects\Aravindhan\Aravindhan\wonegopayment\android-app
   copy .env.example .env
   ```
2. Edit `android-app\.env` and set `BACKEND_BASE_URL` to your PC's LAN IP (e.g., `http://192.168.1.10:4000`) or deployed HTTPS server URL.
3. Open `D:\projects\Aravindhan\Aravindhan\wonegopayment\android-app` in **Android Studio**, let Gradle sync, and build/install the APK on your Android test phone.
4. Inside the **OWNGO Pay** app on the phone:
   - Enter Driver ID, EV Auto Number, and Backend URL → tap **Save & Sync Parser Rules**.
   - Tap all 3 permission buttons (**Accessibility Service**, **Display Over Other Apps**, **Notification Access**).
   - Tap **Test Auto-QR Overlay (Simulate ₹145 Rapido Ride)** to verify Razorpay QR generation and overlay popup immediately.

---

## Step 3: Tuning Live Rapido / Ola Screens (No APK Rebuild Needed)

If Rapido or Ola updates their screen wording:
1. Turn ON **Upload Debug Screen Text to Dashboard** inside the Android app.
2. Complete 1 test ride and view the exact screen text in `http://localhost:4000/` under **Debug Screen Dumps**.
3. Update `backend/src/parserRules.json` (or `PUT /api/config/parser-rules`) — all driver phones automatically sync the updated rules!
