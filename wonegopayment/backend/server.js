const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { loadEnv } = require('./src/envLoader');
loadEnv();

const { createStore } = require('./src/db');
const {
  createStandardOrder,
  verifyStandardPaymentSignature,
  fetchRazorpaySettlement,
  createDynamicPaymentQr,
  closeRazorpayQr,
  verifyWebhookSignature
} = require('./src/razorpayService');
const { hashPin, verifyPin, hashPinAsync, verifyPinAsync, signToken, verifyToken } = require('./src/auth');
const { timingSafeEqualStr } = require('./src/cryptoVault');
const { sendAdminResetOtpEmail } = require('./src/mailer');

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB limit
const DEFAULT_API_DELAY_MS = 3000; // Artificial delay across all /api/* routes (remove when requested)
const rateLimitBuckets = new Map();
const lastStatusRazorpayCheckAt = new Map();
let lastSweepTriggerAt = 0;

function checkRateLimit(req, limit = 90, windowMs = 60000) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  if (rateLimitBuckets.size > 5000) {
    for (const [k, v] of rateLimitBuckets.entries()) {
      if (now > v.resetAt) rateLimitBuckets.delete(k);
    }
  }
  const entry = rateLimitBuckets.get(ip) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }
  entry.count += 1;
  rateLimitBuckets.set(ip, entry);
  return entry.count <= limit;
}

function getAllowedCorsOrigin(req) {
  const origin = String(req?.headers?.origin || '').trim();
  if (!origin) return 'https://wallet.owngo.in';
  if (origin === 'https://wallet.owngo.in' || origin === 'https://owngo.in') return origin;
  if (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
    return origin;
  }
  return 'https://wallet.owngo.in';
}

const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload, req = null) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': getAllowedCorsOrigin(req),
    'Vary': 'Origin',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key, X-Admin-Token, X-Razorpay-Signature',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS'
  });
  res.end(body);
}

function getBearerDriver(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  const payload = verifyToken(auth.slice(7).trim());
  if (!payload || payload.role !== 'driver' || !payload.driverId) return null;
  return payload;
}

function createServer(options = {}) {
  const store = createStore(options);
  const landingPath = path.join(__dirname, 'public', 'index.html');
  const dashboardPath = path.join(__dirname, 'public', 'dashboard.html');
  const apkDownloadPath = path.join(__dirname, 'public', 'downloads', 'owngo-pay.apk');
  const fallbackApkPath = path.join(__dirname, '..', 'android-app', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');

  async function getAuthenticatedAdmin(req) {
    const authHeader = String(req.headers.authorization || '');
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const altToken = String(req.headers['x-admin-token'] || '').trim();
    const tokenToCheck = bearerToken || altToken;
    if (tokenToCheck) {
      const payload = verifyToken(tokenToCheck);
      const email = String(payload?.email || payload?.username || '').trim().toLowerCase();
      if (payload && payload.role === 'admin' && email) {
        const adm = await store.getAdminAccount(email);
        if (adm && adm.isActive !== false) {
          return { email: adm.email, name: adm.name || adm.email };
        }
      }
    }

    if (process.env.NODE_ENV !== 'production') {
      const testKey = (process.env.ADMIN_API_KEY || '').trim();
      const providedKey = String(req.headers['x-admin-key'] || '').trim();
      if (testKey && providedKey && timingSafeEqualStr(providedKey, testKey)) {
        return { email: 'info@owngo.in', name: 'Owngo Admin' };
      }
    }
    return null;
  }

  async function isAdminAuthorized(req) {
    return Boolean(await getAuthenticatedAdmin(req));
  }

  let expireSweepPromise = null;

  async function settleOrCancelPendingRide(ride, targetStatus = 'CANCELLED') {
    if (!ride || ride.status !== 'PENDING_PAYMENT') return ride;
    if (ride.qrId && (String(ride.qrId).startsWith('qr_') || String(ride.qrId).startsWith('order_'))) {
      const settlement = await fetchRazorpaySettlement({ qrId: ride.qrId });
      if (settlement.paid) {
        return (await store.markRidePaid({
          rideEventId: ride.rideEventId,
          qrId: ride.qrId,
          razorpayPaymentId: settlement.paymentId
        })) || ride;
      }
      if (settlement.failed) targetStatus = 'FAILED';
    }
    if (ride.qrId && String(ride.qrId).startsWith('qr_')) {
      await closeRazorpayQr(ride.qrId).catch(() => false);
    }
    if (targetStatus === 'FAILED') {
      return (await store.failPendingRide({ rideEventId: ride.rideEventId })) || ride;
    }
    return (await store.cancelPendingRide(ride.rideEventId)) || ride;
  }

  async function finalizeExpiredPendingRides() {
    if (expireSweepPromise) return expireSweepPromise;
    expireSweepPromise = (async () => {
      try {
        const expired = await store.listPendingRides({ onlyExpiredBeforeIso: new Date().toISOString() });
        for (const r of expired) {
          await settleOrCancelPendingRide(r, 'FAILED');
        }
      } catch {
        // Ignore sweep error; next poll/request retries
      } finally {
        expireSweepPromise = null;
      }
    })();
    return expireSweepPromise;
  }

  function triggerSweepBackground() {
    const now = Date.now();
    if (now - lastSweepTriggerAt < 10000) return;
    lastSweepTriggerAt = now;
    setImmediate(() => {
      finalizeExpiredPendingRides().catch(() => {});
    });
  }

  const sweepTimer = setInterval(() => {
    finalizeExpiredPendingRides().catch(() => {});
  }, 20000);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  let cachedLandingHtml = null;
  let cachedDashboardHtml = null;
  function readCachedHtml(filePath, isDashboard) {
    if (process.env.NODE_ENV === 'production') {
      if (isDashboard && cachedDashboardHtml) return cachedDashboardHtml;
      if (!isDashboard && cachedLandingHtml) return cachedLandingHtml;
      const html = fs.readFileSync(filePath, 'utf8');
      if (isDashboard) cachedDashboardHtml = html;
      else cachedLandingHtml = html;
      return html;
    }
    return fs.readFileSync(filePath, 'utf8');
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...SECURITY_HEADERS,
          'Access-Control-Allow-Origin': getAllowedCorsOrigin(req),
          'Vary': 'Origin',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key, X-Admin-Token, X-Razorpay-Signature',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS'
        });
        return res.end();
      }

      const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = parsedUrl.pathname;

      const apiDelayMs = Number(options.apiDelayMs ?? process.env.API_DELAY_MS ?? DEFAULT_API_DELAY_MS);
      if (Number.isFinite(apiDelayMs) && apiDelayMs > 0 && pathname.startsWith('/api/')) {
        await new Promise((resolve) => setTimeout(resolve, apiDelayMs));
      }

      if (pathname.startsWith('/api/auth/') || pathname === '/api/create-order' || pathname === '/api/verify-payment' || pathname.startsWith('/api/rides') || pathname === '/api/drivers/heartbeat') {
        if (!checkRateLimit(req, 120, 60000)) {
          return sendJson(res, 429, { error: 'Too many requests, please wait a moment' }, req);
        }
      }

      // 1. Official Landing Website
      if (req.method === 'GET' && pathname === '/') {
        const html = readCachedHtml(landingPath, false);
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      // 1a. Admin Dashboard HTML
      if (req.method === 'GET' && pathname === '/admin') {
        const html = readCachedHtml(dashboardPath, true);
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      // 1a2. Official Logo Asset
      if (req.method === 'GET' && pathname === '/assets/owngo-wallet-logo.jpg') {
        const logoPath = path.join(__dirname, 'public', 'assets', 'owngo-wallet-logo.jpg');
        if (!fs.existsSync(logoPath)) return sendJson(res, 404, { error: 'Logo not found' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        return fs.createReadStream(logoPath).pipe(res);
      }

      // 1b. Official Driver APK Download
      if (req.method === 'GET' && (pathname === '/download/wongo-wallet.apk' || pathname === '/download/owngo-wallet.apk' || pathname === '/download/owngo-pay.apk')) {
        const targetApk = fs.existsSync(apkDownloadPath)
          ? apkDownloadPath
          : (fs.existsSync(fallbackApkPath) ? fallbackApkPath : null);
        if (!targetApk) {
          return sendJson(res, 404, { error: 'APK file not built yet' });
        }
        const stat = fs.statSync(targetApk);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': 'attachment; filename="Owngo-Wallet.apk"',
          'Content-Length': stat.size
        });
        return fs.createReadStream(targetApk).pipe(res);
      }

      // 2. Health check
      if (req.method === 'GET' && pathname === '/api/health') {
        await store.init();
        return sendJson(res, 200, {
          ok: true,
          service: 'wonegopayment-backend',
          storage: store.pool ? 'postgres' : 'json',
          paymentMode: process.env.PAYMENT_MODE || 'razorpay',
          timestamp: new Date().toISOString()
        });
      }

      // 2b. Public non-PII live wallet summary for landing page
      if (req.method === 'GET' && pathname === '/api/public/stats') {
        triggerSweepBackground();
        const timeoutMin = Number(process.env.HEARTBEAT_TIMEOUT_MINUTES || 5);
        const dash = await store.getDashboardData(timeoutMin, { lite: true });
        const todayTrips = dash.drivers.reduce((s, d) => s + d.todayTripCount, 0);
        const todayEarningsInr = dash.drivers.reduce((s, d) => s + d.todayEarningsInr, 0);
        const todayUpiPaidInr = dash.drivers.reduce((s, d) => s + d.todayUpiPaidInr, 0);
        const totalCashInHandInr = dash.drivers.reduce((s, d) => s + d.cashInHandInr, 0);
        return sendJson(res, 200, {
          ok: true,
          todayPayments: todayTrips,
          todayEarningsInr: Number(todayEarningsInr.toFixed(2)),
          todayUpiPaidInr: Number(todayUpiPaidInr.toFixed(2)),
          cashInHandInr: Number(totalCashInHandInr.toFixed(2))
        });
      }

      // 2a. Driver Login (Phone Number or Driver ID + Password/PIN)
      if (req.method === 'POST' && pathname === '/api/auth/driver/login') {
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const loginIdentifier = String(body.phoneNumber || body.phone || body.driverId || body.identifier || '').trim();
        const driverName = String(body.driverName || '').trim();
        const password = String(body.password || body.pin || '').trim();

        if (!loginIdentifier || !password) {
          return sendJson(res, 400, { error: 'Phone Number and Password are required' });
        }

        const account = await store.findDriverAccountByLogin(loginIdentifier);
        if (!account || !(await verifyPinAsync(password, account.pinHash))) {
          return sendJson(res, 401, { error: 'Invalid Phone Number or Password' });
        }

        if (driverName && driverName !== account.driverName) {
          await store.upsertDriverAccount({
            driverId: account.driverId,
            driverName,
            vehicleNumber: account.vehicleNumber,
            phoneNumber: account.phoneNumber,
            pinHash: account.pinHash
          });
        }

        const token = signToken({ role: 'driver', driverId: account.driverId }, 30 * 24 * 3600);
        const summary = await store.getDriverSummary(account.driverId);
        return sendJson(res, 200, {
          ok: true,
          token,
          driver: summary.driver,
          summary
        });
      }

      // 2b. Driver Per-Trip & Today Summary (non-blocking sweep & txn backfill for fast mobile load)
      if (req.method === 'GET' && pathname === '/api/driver/me/summary') {
        const authDriver = getBearerDriver(req);
        if (!authDriver) {
          return sendJson(res, 401, { error: 'Unauthorized: Driver login required' });
        }
        triggerSweepBackground();
        const summary = await store.getDriverSummary(authDriver.driverId);
        const missingTxn = (summary.recentTrips || []).filter((t) => t.status === 'PAID' && !t.razorpayPaymentId).slice(0, 3);
        if (missingTxn.length > 0) {
          setImmediate(async () => {
            for (const t of missingTxn) {
              try {
                const fullRide = await store.getRideById(t.rideEventId);
                if (fullRide?.qrId) {
                  const s = await fetchRazorpaySettlement({ qrId: fullRide.qrId });
                  if (s.paid && s.paymentId) {
                    await store.markRidePaid({ rideEventId: fullRide.rideEventId, qrId: fullRide.qrId, razorpayPaymentId: s.paymentId });
                  }
                }
              } catch { /* non-blocking */ }
            }
          });
        }
        return sendJson(res, 200, { ok: true, ...summary });
      }

      // 2b-2. Driver Paginated & Searchable Trips History
      if (req.method === 'GET' && pathname === '/api/driver/me/trips') {
        const authDriver = getBearerDriver(req);
        if (!authDriver) {
          return sendJson(res, 401, { error: 'Unauthorized: Driver login required' });
        }
        const mode = parsedUrl.searchParams.get('mode') || 'ALL';
        const q = parsedUrl.searchParams.get('q') || '';
        const page = Number(parsedUrl.searchParams.get('page') || 1);
        const limit = Number(parsedUrl.searchParams.get('limit') || 20);
        const result = await store.getDriverTripsPage({
          driverId: authDriver.driverId,
          mode,
          q,
          page,
          limit
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      // 2c. Admin Login (DB-backed Multi-Admin email + password -> signed HMAC session token)
      if (req.method === 'POST' && pathname === '/api/auth/admin/login') {
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const email = String(body.email || body.username || body.adminId || '').trim().toLowerCase();
        const password = String(body.password || body.adminKey || '').trim();

        if (!email || !password) {
          return sendJson(res, 400, { error: 'Email and Password are required' });
        }

        const account = await store.getAdminAccount(email);
        if (!account || account.isActive === false || !(await verifyPinAsync(password, account.passwordHash))) {
          return sendJson(res, 401, { error: 'Invalid Email or Password' });
        }

        const token = signToken(
          { role: 'admin', email: account.email, username: account.email, name: account.name || account.email },
          43200
        );
        return sendJson(res, 200, {
          ok: true,
          token,
          username: account.email,
          admin: { email: account.email, name: account.name || account.email }
        });
      }

      // 2c-0. Admin Forgot Password -> Send 6-digit OTP via Zoho SMTP (socialmedia@owngo.in)
      if (req.method === 'POST' && pathname === '/api/auth/admin/forgot-password') {
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const email = String(body.email || '').trim().toLowerCase();

        if (!email || !email.includes('@')) {
          return sendJson(res, 400, { error: 'Valid admin email is required' });
        }

        const genericMsg = 'If this admin email is registered, a 6-digit OTP has been sent.';
        const account = await store.getAdminAccount(email);
        if (!account || account.isActive === false) {
          return sendJson(res, 200, { ok: true, message: genericMsg });
        }

        const existingReset = await store.getAdminPasswordReset(email);
        if (existingReset && Date.now() - new Date(existingReset.createdAt).getTime() < 30000) {
          return sendJson(res, 429, { error: 'Please wait 30 seconds before requesting another OTP' });
        }

        const otp = String(crypto.randomInt(100000, 1000000));
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        await store.saveAdminPasswordReset({
          email,
          otpHash: await hashPinAsync(otp),
          expiresAt
        });

        try {
          await sendAdminResetOtpEmail({
            toEmail: account.email,
            toName: account.name || 'Admin',
            otp
          });
        } catch (mailErr) {
          await store.clearAdminPasswordReset(email);
          return sendJson(res, 502, { error: `Failed to send OTP email: ${mailErr.message}` });
        }

        return sendJson(res, 200, { ok: true, message: genericMsg });
      }

      // 2c-0b. Admin Verify OTP & Set New Password
      if (req.method === 'POST' && pathname === '/api/auth/admin/reset-password') {
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const email = String(body.email || '').trim().toLowerCase();
        const otp = String(body.otp || '').trim();
        const newPassword = String(body.newPassword || body.password || '').trim();

        if (!email || !/^\d{6}$/.test(otp) || newPassword.length < 6) {
          return sendJson(res, 400, { error: 'Email, 6-digit OTP, and Password (min 6 chars) are required' });
        }

        const account = await store.getAdminAccount(email);
        const resetRec = await store.getAdminPasswordReset(email);
        if (!account || account.isActive === false || !resetRec) {
          return sendJson(res, 400, { error: 'Invalid or expired OTP' });
        }
        if (Date.now() >= new Date(resetRec.expiresAt).getTime() || resetRec.attempts >= 5) {
          await store.clearAdminPasswordReset(email);
          return sendJson(res, 400, { error: 'OTP expired or too many wrong attempts. Request a new OTP.' });
        }
        if (!(await verifyPinAsync(otp, resetRec.otpHash))) {
          await store.incrementAdminResetAttempts(email);
          return sendJson(res, 400, { error: 'Invalid OTP code' });
        }

        await store.upsertAdminAccount({
          email,
          name: account.name,
          passwordHash: await hashPinAsync(newPassword),
          isActive: true
        });
        await store.clearAdminPasswordReset(email);
        return sendJson(res, 200, { ok: true, message: 'Password reset successful. Sign in with your new password.' });
      }

      // 2c-1. Multi-Admin Account Management (list / create / reset / delete)
      if (req.method === 'GET' && pathname === '/api/admin/admins') {
        if (!(await isAdminAuthorized(req))) {
          return sendJson(res, 401, { error: 'Admin login required' });
        }
        const admins = await store.listAdminAccounts();
        return sendJson(res, 200, { ok: true, admins });
      }

      if ((req.method === 'POST' || req.method === 'PUT') && pathname === '/api/admin/admins') {
        const currentAdmin = await getAuthenticatedAdmin(req);
        if (!currentAdmin) {
          return sendJson(res, 401, { error: 'Admin login required' });
        }
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const email = String(body.email || '').trim().toLowerCase();
        const originalEmail = String(body.originalEmail || '').trim().toLowerCase();
        const name = String(body.name || '').trim();
        const password = String(body.password || '').trim();

        if (!email || !email.includes('@')) {
          return sendJson(res, 400, { error: 'Valid admin email is required' });
        }
        const lookupEmail = originalEmail || email;
        const existing = await store.getAdminAccount(lookupEmail);
        if (originalEmail && !existing) {
          return sendJson(res, 404, { error: 'Original admin account not found' });
        }
        if (!existing && !password) {
          return sendJson(res, 400, { error: 'Password is required when creating a new admin' });
        }
        if (!originalEmail && Boolean(body.editMode) && !existing) {
          return sendJson(res, 404, { error: 'Admin account not found' });
        }

        try {
          const passwordHash = password ? await hashPinAsync(password) : existing.passwordHash;
          const saved = await store.upsertAdminAccount({
            email,
            originalEmail: originalEmail || undefined,
            name: name || existing?.name || email.split('@')[0],
            passwordHash,
            isActive: true
          });
          let refreshedToken = null;
          if (originalEmail && currentAdmin.email === originalEmail && saved.email !== originalEmail) {
            refreshedToken = signToken(
              { role: 'admin', email: saved.email, username: saved.email, name: saved.name || saved.email },
              43200
            );
          }
          return sendJson(res, existing ? 200 : 201, {
            ok: true,
            updated: Boolean(existing),
            admin: saved,
            ...(refreshedToken ? { token: refreshedToken } : {})
          });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { error: err.message || 'Could not save admin account' });
        }
      }

      const deleteAdminMatch = pathname.match(/^\/api\/admin\/admins\/([^/]+)$/);
      if (req.method === 'DELETE' && deleteAdminMatch) {
        const currentAdmin = await getAuthenticatedAdmin(req);
        if (!currentAdmin) {
          return sendJson(res, 401, { error: 'Admin login required' });
        }
        const targetEmail = decodeURIComponent(deleteAdminMatch[1]).trim().toLowerCase();
        if (targetEmail === currentAdmin.email) {
          return sendJson(res, 400, { error: 'Cannot remove your own currently signed-in admin account' });
        }
        const result = await store.deleteAdminAccount(targetEmail);
        if (!result.deleted) {
          return sendJson(res, 400, { error: result.reason || 'Could not remove admin' });
        }
        return sendJson(res, 200, { ok: true, email: targetEmail });
      }

      // 2d. Admin Create / Update Driver Login
      if ((req.method === 'POST' || req.method === 'PUT') && pathname === '/api/admin/drivers') {
        if (!(await isAdminAuthorized(req))) {
          return sendJson(res, 401, { error: 'Admin login required' });
        }
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const driverId = String(body.driverId || '').trim();
        const originalDriverId = String(body.originalDriverId || '').trim();
        const driverName = String(body.driverName || '').trim();
        const vehicleNumber = String(body.vehicleNumber || '').trim();
        const phoneNumber = String(body.phoneNumber || body.phone || '').trim();
        const pin = String(body.pin || '').trim();

        if (!driverId) {
          return sendJson(res, 400, { error: 'Driver ID is required' });
        }
        const lookupId = originalDriverId || driverId;
        const existing = await store.getDriverAccount(lookupId);
        if (originalDriverId && !existing) {
          return sendJson(res, 404, { error: 'Original driver account not found' });
        }
        if (!existing && !pin) {
          return sendJson(res, 400, { error: 'driverId and pin are required when creating a new driver' });
        }

        try {
          const pinHash = pin ? await hashPinAsync(pin) : existing.pinHash;
          const saved = await store.upsertDriverAccount({
            driverId,
            originalDriverId: originalDriverId || undefined,
            driverName: driverName || existing?.driverName || driverId,
            vehicleNumber: vehicleNumber || existing?.vehicleNumber || '-',
            phoneNumber,
            pinHash
          });
          return sendJson(res, existing ? 200 : 201, {
            ok: true,
            updated: Boolean(existing),
            driver: {
              driverId: saved.driverId,
              driverName: saved.driverName,
              vehicleNumber: saved.vehicleNumber,
              phoneNumber: saved.phoneNumber || ''
            }
          });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { error: err.message || 'Could not save driver account' });
        }
      }

      // 3. Remote Parser Rules (GET)
      if (req.method === 'GET' && pathname === '/api/config/parser-rules') {
        const rules = await store.getParserRules();
        return sendJson(res, 200, rules);
      }

      // 4. Remote Parser Rules (PUT - Admin protected)
      if (req.method === 'PUT' && pathname === '/api/config/parser-rules') {
        if (!(await isAdminAuthorized(req))) {
          return sendJson(res, 401, { error: 'Admin login required' });
        }
        const raw = await readRequestBody(req);
        const updatedRules = JSON.parse(raw);
        if (!Array.isArray(updatedRules.apps)) {
          return sendJson(res, 400, { error: 'Invalid parserRules payload: apps array required' });
        }
        await store.saveParserRules(updatedRules);
        return sendJson(res, 200, { ok: true, version: updatedRules.version || 'custom' });
      }

      // 5. Create Manual Payment / Dynamic Razorpay UPI QR
      if (req.method === 'POST' && pathname === '/api/rides/detect') {
        const authDriver = getBearerDriver(req);
        const isAdmin = await isAdminAuthorized(req);
        if (!authDriver && !isAdmin) {
          return sendJson(res, 401, { error: 'Unauthorized: Driver or Admin authentication required' }, req);
        }

        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const {
          driverId,
          rideApp = 'Owngo Wallet',
          amountInr,
          detectionLayer = 'MANUAL_ENTRY',
          paymentMethod = 'QR',
          rawSnippet = '',
          unparsedRideEnd = false
        } = body;

        if (!driverId) {
          return sendJson(res, 400, { error: 'driverId is required' }, req);
        }
        if (authDriver && !isAdmin && authDriver.driverId !== driverId) {
          return sendJson(res, 403, { error: 'Forbidden: driverId mismatch with session token' }, req);
        }

        if (unparsedRideEnd) {
          const eventId = `UNP_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
          const record = {
            rideEventId: eventId,
            driverId,
            rideApp,
            amountInr: 0,
            status: 'UNPARSED_RIDE_END',
            detectedByLayers: [detectionLayer],
            confidence: 'NEEDS_REVIEW',
            rawSnippet: String(rawSnippet).slice(0, 400),
            createdAt: new Date().toISOString()
          };
          await store.insertRide(record);
          return sendJson(res, 201, { ok: true, rideEventId: eventId, status: 'UNPARSED_RIDE_END' });
        }

        const numericAmount = Number(amountInr);
        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
          return sendJson(res, 400, { error: 'Valid positive amountInr is required' });
        }

        const isManualEntry = detectionLayer === 'MANUAL_ENTRY';
        if (!isManualEntry) {
          const dedupWindowSeconds = Number(process.env.DEDUP_WINDOW_SECONDS || 90);
          const existing = await store.findDuplicateRide({
            driverId,
            rideApp,
            amountInr: numericAmount,
            dedupWindowSeconds
          });

          if (existing) {
            const updated = await store.addRideDetectionLayer(existing.rideEventId, detectionLayer) || existing;
            return sendJson(res, 200, {
              ok: true,
              isDuplicate: true,
              rideEventId: updated.rideEventId,
              status: updated.status,
              amountInr: updated.amountInr,
              provider: updated.provider,
              qrId: updated.qrId,
              qrImageUrl: updated.qrImageUrl,
              upiString: updated.upiString,
              expiresAt: updated.expiresAt,
              confidence: updated.confidence,
              razorpayKeyId: process.env.RAZORPAY_KEY_ID || null
            });
          }
        }

        const rideEventId = `WW_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const nowIso = new Date().toISOString();

        // Ensure driver cannot leave an older PENDING_PAYMENT ride open when starting a new transaction
        const priorPending = await store.listPendingRides({ driverId });
        for (const prev of priorPending) {
          await store.cancelPendingRide(prev.rideEventId);
          if (prev.qrId && String(prev.qrId).startsWith('qr_')) {
            setImmediate(() => {
              closeRazorpayQr(prev.qrId).catch(() => {});
            });
          }
        }

        if (String(paymentMethod).toUpperCase() === 'CASH') {
          const cashRecord = {
            rideEventId,
            driverId,
            rideApp,
            amountInr: Number(numericAmount.toFixed(2)),
            status: 'CASH_COLLECTED_LOGGED',
            detectedByLayers: [detectionLayer],
            confidence: 'MANUAL_ENTRY',
            rawSnippet: String(rawSnippet).slice(0, 400),
            provider: 'manual_cash',
            qrId: null,
            qrImageUrl: null,
            upiString: null,
            expiresAt: null,
            razorpayPaymentId: null,
            paidAt: null,
            cashLoggedAt: nowIso,
            createdAt: nowIso
          };
          await store.insertRide(cashRecord);
          return sendJson(res, 201, { ok: true, isDuplicate: false, ...cashRecord });
        }

        let qrResult;
        try {
          qrResult = await createDynamicPaymentQr({
            rideEventId,
            driverId,
            rideApp,
            amountInr: numericAmount
          });
        } catch (qrErr) {
          return sendJson(res, qrErr.statusCode || 502, { error: qrErr.message || 'Razorpay QR creation failed' }, req);
        }

        const rideRecord = {
          rideEventId,
          driverId,
          rideApp,
          amountInr: Number(numericAmount.toFixed(2)),
          status: 'PENDING_PAYMENT',
          detectedByLayers: [detectionLayer],
          confidence: isManualEntry ? 'MANUAL_ENTRY' : 'MEDIUM_SINGLE_LAYER',
          rawSnippet: String(rawSnippet).slice(0, 400),
          provider: qrResult.provider,
          qrId: qrResult.qrId,
          qrImageUrl: qrResult.qrImageUrl,
          upiString: qrResult.upiString,
          expiresAt: qrResult.expiresAt,
          razorpayPaymentId: null,
          paidAt: null,
          createdAt: nowIso
        };

        await store.insertRide(rideRecord);

        return sendJson(res, 201, {
          ok: true,
          isDuplicate: false,
          ...rideRecord,
          razorpayKeyId: process.env.RAZORPAY_KEY_ID || null
        });
      }

      // 5a. Razorpay Standard Web Checkout — Create Order
      if (req.method === 'POST' && pathname === '/api/create-order') {
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const amountPaise = Number(body.amount);
        const currency = String(body.currency || 'INR').trim().toUpperCase();
        const receipt = String(body.receipt || `ww_ord_${Date.now()}`).slice(0, 40);
        const driverId = String(body.driverId || '').trim();

        if (!Number.isInteger(amountPaise) || amountPaise < 100) {
          return sendJson(res, 400, { error: 'Minimum order amount is 100 paise (₹1.00)' });
        }

        let order;
        try {
          order = await createStandardOrder({ amountPaise, currency, receipt });
        } catch (err) {
          const code = err.statusCode === 401 ? 401 : (err.statusCode === 400 ? 400 : 500);
          return sendJson(res, code, { error: err.message || 'Failed to create Razorpay order' });
        }

        if (driverId) {
          const nowIso = new Date().toISOString();
          const rideEventId = `WW_CHK_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
          await store.insertRide({
            rideEventId,
            driverId,
            rideApp: 'Owngo Wallet',
            amountInr: Number((order.amount / 100).toFixed(2)),
            status: 'PENDING_PAYMENT',
            detectedByLayers: ['WEB_CHECKOUT'],
            confidence: 'RAZORPAY_ORDER',
            rawSnippet: `Standard Checkout Order ${order.order_id}`,
            provider: 'razorpay_checkout',
            qrId: order.order_id,
            qrImageUrl: null,
            upiString: null,
            expiresAt: null,
            razorpayPaymentId: null,
            paidAt: null,
            createdAt: nowIso
          });
        }

        return sendJson(res, 200, {
          ok: true,
          order_id: order.order_id,
          amount: order.amount,
          currency: order.currency,
          key_id: order.key_id
        });
      }

      // 5b. Razorpay Standard Web Checkout — Verify Payment Signature
      if (req.method === 'POST' && pathname === '/api/verify-payment') {
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const orderId = String(body.razorpay_order_id || '').trim();
        const paymentId = String(body.razorpay_payment_id || '').trim();
        const signature = String(body.razorpay_signature || '').trim();

        if (!orderId || !paymentId || !signature) {
          return sendJson(res, 400, {
            ok: false,
            verified: false,
            error: 'Missing razorpay_order_id, razorpay_payment_id, or razorpay_signature'
          });
        }

        const isValid = verifyStandardPaymentSignature({
          orderId,
          paymentId,
          signature
        });

        if (!isValid) {
          return sendJson(res, 400, {
            ok: false,
            verified: false,
            error: 'Invalid payment signature'
          });
        }

        await store.markRidePaid({
          qrId: orderId,
          razorpayPaymentId: paymentId
        });

        return sendJson(res, 200, {
          ok: true,
          verified: true,
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId
        });
      }

      // 5c. Hosted Razorpay UPI QR / Checkout page for Android WebView & Browser
      if (req.method === 'GET' && pathname === '/pay/checkout') {
        const rideEventId = parsedUrl.searchParams.get('rideEventId') || '';
        const ride = rideEventId ? await store.getRideById(rideEventId) : null;
        if (!ride || !ride.qrId || !String(ride.qrId).startsWith('order_')) {
          res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
          return res.end('<html><body style="background:#080c14;color:#f8fafc;font-family:sans-serif;display:grid;place-items:center;min-height:100vh;"><h3>Payment order not found or expired.</h3></body></html>');
        }
        const safeKeyId = String(process.env.RAZORPAY_KEY_ID || '').replace(/"/g, '');
        const paise = Math.max(100, Math.round(Number(ride.amountInr) * 100));
        const checkoutHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Owngo Wallet — Razorpay UPI QR</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <style>
    body { margin:0; background:#080c14; color:#f8fafc; font-family:system-ui,-apple-system,sans-serif; display:grid; place-items:center; min-height:100vh; padding:16px; }
    .box { width:100%; max-width:400px; background:#0f1726; border:1px solid rgba(255,255,255,0.12); border-radius:16px; padding:22px; text-align:center; }
    .amt { font-size:2rem; font-weight:800; color:#10b981; margin:8px 0; }
    .msg { font-size:0.9rem; color:#cbd5e1; margin-bottom:16px; }
    .btn { background:#10b981; color:#031d14; border:none; border-radius:10px; padding:12px 18px; font-weight:700; font-size:0.95rem; cursor:pointer; width:100%; }
    .done { color:#10b981; font-weight:800; font-size:1.25rem; }
  </style>
</head>
<body>
  <div class="box">
    <div style="font-size:0.78rem;letter-spacing:0.06em;color:#fbbf24;font-weight:700;">OWNGO WALLET • RAZORPAY</div>
    <div class="amt">₹${Number(ride.amountInr).toFixed(2)}</div>
    <div class="msg" id="statusMsg">${ride.status === 'PAID' ? '<span class="done">PAYMENT DONE!</span>' : 'Opening Razorpay QR & UPI Checkout...'}</div>
    <button id="reopenBtn" class="btn" onclick="openCheckout()" style="${ride.status === 'PAID' ? 'display:none;' : ''}">Show Razorpay QR / Pay</button>
  </div>
  <script>
    const alreadyPaid = ${JSON.stringify(ride.status === 'PAID')};
    const opts = {
      key: ${JSON.stringify(safeKeyId)},
      amount: ${paise},
      currency: "INR",
      order_id: ${JSON.stringify(ride.qrId)},
      name: "Owngo Wallet",
      description: "UPI Payment #" + ${JSON.stringify(ride.rideEventId.slice(-8))},
      theme: { color: "#10b981" },
      prefill: {
        name: "Customer",
        email: ${JSON.stringify(process.env.RAZORPAY_PREFILL_EMAIL || 'payments@owngo.in')},
        contact: ${JSON.stringify(process.env.RAZORPAY_PREFILL_CONTACT || '9876543210')}
      },
      config: {
        display: {
          hide: [
            { method: "card" },
            { method: "netbanking" },
            { method: "wallet" },
            { method: "emi" },
            { method: "paylater" },
            { method: "cardless_emi" }
          ],
          preferences: { show_default_blocks: true }
        }
      },
      modal: {
        ondismiss: function () {
          document.getElementById("statusMsg").textContent = "Checkout paused. Tap below to reopen QR or Pay.";
        }
      },
      handler: async function (resp) {
        const el = document.getElementById("statusMsg");
        el.textContent = "Verifying Razorpay payment...";
        try {
          const r = await fetch("/api/verify-payment", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              razorpay_order_id: resp.razorpay_order_id,
              razorpay_payment_id: resp.razorpay_payment_id,
              razorpay_signature: resp.razorpay_signature
            })
          });
          const data = await r.json();
          if (r.ok && data.verified) {
            el.innerHTML = '<span class="done">PAYMENT DONE!</span><br><small style="color:#94a3b8;">' + resp.razorpay_payment_id + '</small>';
            document.getElementById("reopenBtn").style.display = "none";
            if (window.WongoBridge && window.WongoBridge.onPaymentDone) {
              window.WongoBridge.onPaymentDone(resp.razorpay_payment_id || "");
            }
          } else {
            el.textContent = data.error || "Verification failed";
          }
        } catch (err) {
          el.textContent = "Verification error: " + err.message;
        }
      }
    };
    function openCheckout() {
      if (typeof window.Razorpay !== "function") {
        setTimeout(openCheckout, 400);
        return;
      }
      const rzp = new window.Razorpay(opts);
      rzp.on("payment.failed", function (resp) {
        document.getElementById("statusMsg").textContent = "Payment failed: " + (resp?.error?.description || "Try again");
      });
      rzp.open();
    }
    if (!alreadyPaid) {
      window.addEventListener("load", openCheckout);
    }
  </script>
</body>
</html>`;
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(checkoutHtml);
      }

      // 6. Poll Payment Status (checks DB + active Razorpay Order/QR settlement -> PAID or FAILED/CANCELLED)
      const statusMatch = pathname.match(/^\/api\/payments\/([^/]+)\/status$/);
      if (req.method === 'GET' && statusMatch) {
        const rideEventId = decodeURIComponent(statusMatch[1]);
        let ride = await store.getRideById(rideEventId);
        if (!ride) {
          return sendJson(res, 404, { error: 'Ride event not found' });
        }
        const needsSettlementCheck =
          (ride.status === 'PENDING_PAYMENT' || (ride.status === 'PAID' && !ride.razorpayPaymentId)) &&
          ride.qrId &&
          (String(ride.qrId).startsWith('qr_') || String(ride.qrId).startsWith('order_'));
        const nowPollMs = Date.now();
        const lastCheckMs = lastStatusRazorpayCheckAt.get(rideEventId) || 0;
        const isExpired = ride.status === 'PENDING_PAYMENT' && ride.expiresAt && nowPollMs >= new Date(ride.expiresAt).getTime();
        if (needsSettlementCheck && (isExpired || nowPollMs - lastCheckMs >= 4500)) {
          lastStatusRazorpayCheckAt.set(rideEventId, nowPollMs);
          if (lastStatusRazorpayCheckAt.size > 2000) {
            const firstKey = lastStatusRazorpayCheckAt.keys().next().value;
            if (firstKey) lastStatusRazorpayCheckAt.delete(firstKey);
          }
          const settlement = await fetchRazorpaySettlement({ qrId: ride.qrId });
          if (settlement.paid) {
            ride = await store.markRidePaid({
              rideEventId: ride.rideEventId,
              qrId: ride.qrId,
              razorpayPaymentId: settlement.paymentId
            }) || ride;
          } else if (ride.status === 'PENDING_PAYMENT' && (settlement.failed || settlement.closed)) {
            ride = await store.failPendingRide({ rideEventId: ride.rideEventId }) || ride;
          }
        }
        if (ride.status !== 'PENDING_PAYMENT' && ride.razorpayPaymentId) {
          lastStatusRazorpayCheckAt.delete(rideEventId);
        }
        if (isExpired && ride.status === 'PENDING_PAYMENT') {
          ride = await settleOrCancelPendingRide(ride, 'FAILED');
        }
        return sendJson(res, 200, {
          rideEventId: ride.rideEventId,
          status: ride.status,
          amountInr: ride.amountInr,
          paidAt: ride.paidAt,
          razorpayPaymentId: ride.razorpayPaymentId
        });
      }

      // 7. Razorpay Webhook Endpoint (HMAC-SHA256 verified)
      if (req.method === 'POST' && pathname === '/api/webhooks/razorpay') {
        const rawBody = await readRequestBody(req);
        const signature = req.headers['x-razorpay-signature'];

        if (!verifyWebhookSignature(rawBody, signature)) {
          return sendJson(res, 400, { error: 'Invalid Razorpay webhook signature' });
        }

        const event = JSON.parse(rawBody);
        const eventType = event.event;

        if (eventType === 'qr_code.credited' || eventType === 'payment.captured') {
          const qrEntity = event.payload?.qr_code?.entity;
          const paymentEntity = event.payload?.payment?.entity;

          const qrId = qrEntity?.id || paymentEntity?.notes?.qrId || null;
          const rideEventId = qrEntity?.notes?.rideEventId || paymentEntity?.notes?.rideEventId || null;

          await store.markRidePaid({
            rideEventId,
            qrId,
            razorpayPaymentId: paymentEntity?.id || null
          });
        } else if (eventType === 'payment.failed') {
          const paymentEntity = event.payload?.payment?.entity;
          await store.failPendingRide({
            rideEventId: paymentEntity?.notes?.rideEventId || null,
            qrId: paymentEntity?.notes?.qrId || null
          });
        } else if (eventType === 'qr_code.closed') {
          const qrEntity = event.payload?.qr_code?.entity;
          if (Number(qrEntity?.payments_amount_received || 0) === 0) {
            await store.failPendingRide({
              rideEventId: qrEntity?.notes?.rideEventId || null,
              qrId: qrEntity?.id || null
            });
          }
        }

        return sendJson(res, 200, { ok: true, received: eventType });
      }

      // 8. Log Cash Fallback (transparently logged for shift reconciliation)
      const cashMatch = pathname.match(/^\/api\/rides\/([^/]+)\/manual-mark-cash$/);
      if (req.method === 'POST' && cashMatch) {
        const authDriver = getBearerDriver(req);
        const isAdmin = await isAdminAuthorized(req);
        if (!authDriver && !isAdmin) {
          return sendJson(res, 401, { error: 'Unauthorized: Driver or Admin authentication required' }, req);
        }
        const rideEventId = decodeURIComponent(cashMatch[1]);
        const existingRide = await store.getRideById(rideEventId);
        if (!existingRide) {
          return sendJson(res, 404, { error: 'Ride event not found' }, req);
        }
        if (authDriver && !isAdmin && authDriver.driverId !== existingRide.driverId) {
          return sendJson(res, 403, { error: 'Forbidden: cannot modify another driver ride' }, req);
        }
        const ride = await store.markRideCash(rideEventId);
        if (existingRide.qrId && String(existingRide.qrId).startsWith('qr_')) {
          closeRazorpayQr(existingRide.qrId).catch(() => {});
        }
        return sendJson(res, 200, { ok: true, rideEventId: ride.rideEventId, status: ride.status }, req);
      }

      // 8a. Driver cancels unpaid PENDING_PAYMENT QR
      const cancelMatch = pathname.match(/^\/api\/rides\/([^/]+)\/cancel$/);
      if (req.method === 'POST' && cancelMatch) {
        const authDriver = getBearerDriver(req);
        const isAdmin = await isAdminAuthorized(req);
        if (!authDriver && !isAdmin) {
          return sendJson(res, 401, { error: 'Unauthorized: Driver or Admin authentication required' }, req);
        }
        const rideEventId = decodeURIComponent(cancelMatch[1]);
        const existingRide = await store.getRideById(rideEventId);
        if (!existingRide) {
          return sendJson(res, 404, { error: 'Payment not found' }, req);
        }
        if (authDriver && !isAdmin && authDriver.driverId !== existingRide.driverId) {
          return sendJson(res, 403, { error: 'Forbidden: cannot cancel another driver payment' }, req);
        }
        const ride = existingRide.status === 'PENDING_PAYMENT'
          ? (await store.cancelPendingRide(rideEventId)) || existingRide
          : existingRide;
        if (existingRide.status === 'PENDING_PAYMENT' && existingRide.qrId && String(existingRide.qrId).startsWith('qr_')) {
          setImmediate(async () => {
            try {
              const settlement = await fetchRazorpaySettlement({ qrId: existingRide.qrId });
              if (settlement.paid) {
                await store.markRidePaid({
                  rideEventId: existingRide.rideEventId,
                  qrId: existingRide.qrId,
                  razorpayPaymentId: settlement.paymentId
                });
                return;
              }
              await closeRazorpayQr(existingRide.qrId);
            } catch { /* non-blocking background close */ }
          });
        }
        return sendJson(res, 200, { ok: true, rideEventId: ride.rideEventId, status: ride.status }, req);
      }

      // 8b. Admin Manual Reconciliation Status Update
      const adminStatusMatch = pathname.match(/^\/api\/admin\/rides\/([^/]+)\/status$/);
      if (req.method === 'POST' && adminStatusMatch) {
        if (!(await isAdminAuthorized(req))) {
          return sendJson(res, 401, { error: 'Admin login required' });
        }
        const rideEventId = decodeURIComponent(adminStatusMatch[1]);
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const allowed = new Set(['PAID', 'CASH_COLLECTED_LOGGED', 'CASH_DEPOSITED', 'CANCELLED', 'FAILED', 'PENDING_PAYMENT']);
        if (!allowed.has(body.status)) {
          return sendJson(res, 400, { error: 'Invalid status' });
        }
        const updated = await store.adminSetRideStatus(rideEventId, body.status);
        if (!updated) {
          return sendJson(res, 404, { error: 'Ride event not found' });
        }
        return sendJson(res, 200, { ok: true, ride: updated });
      }

      // 8c. Admin Collect Driver Cash Deposit (records which Admin collected cash per day)
      const collectCashMatch = pathname.match(/^\/api\/admin\/drivers\/([^/]+)\/collect-cash$/);
      if (req.method === 'POST' && collectCashMatch) {
        const currentAdmin = await getAuthenticatedAdmin(req);
        if (!currentAdmin) {
          return sendJson(res, 401, { error: 'Admin login required' });
        }
        const driverId = decodeURIComponent(collectCashMatch[1]);
        const result = await store.collectDriverCash(driverId, {
          collectedByEmail: currentAdmin.email,
          collectedByName: currentAdmin.name
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      // 9. Driver Heartbeat & Tamper Alert
      if (req.method === 'POST' && pathname === '/api/drivers/heartbeat') {
        const authDriver = getBearerDriver(req);
        const isAdmin = await isAdminAuthorized(req);
        if (!authDriver && !isAdmin) {
          return sendJson(res, 401, { error: 'Unauthorized: Driver or Admin authentication required' }, req);
        }
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        const {
          driverId,
          driverName,
          vehicleNumber,
          accessibilityEnabled = false,
          overlayEnabled = false,
          notificationListenerEnabled = false,
          batteryPct = null
        } = body;

        if (!driverId) {
          return sendJson(res, 400, { error: 'driverId is required' }, req);
        }
        if (authDriver && !isAdmin && authDriver.driverId !== driverId) {
          return sendJson(res, 403, { error: 'Forbidden: driverId mismatch' }, req);
        }

        const nowIso = new Date().toISOString();
        const driverRecord = {
          driverId,
          driverName: driverName || driverId,
          vehicleNumber: vehicleNumber || '-',
          accessibilityEnabled: Boolean(accessibilityEnabled),
          overlayEnabled: Boolean(overlayEnabled),
          notificationListenerEnabled: Boolean(notificationListenerEnabled),
          batteryPct,
          lastSeenAt: nowIso
        };

        const tamperAlert = (!accessibilityEnabled || !overlayEnabled)
          ? {
              id: `ALT_${Date.now()}`,
              driverId,
              reason: !accessibilityEnabled
                ? 'Shift Screen Capture / Accessibility DISABLED by driver'
                : 'Overlay permission DISABLED by driver',
              timestamp: nowIso
            }
          : null;

        await store.upsertDriverHeartbeat(driverRecord, tamperAlert);
        return sendJson(res, 200, { ok: true, lastSeenAt: nowIso });
      }

      // 10. Debug Screen Dump (for tuning Rapido/Ola text patterns)
      if (req.method === 'POST' && pathname === '/api/debug/screen-dump') {
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw || '{}');
        await store.insertDebugDump({
          id: `DBG_${Date.now()}`,
          driverId: body.driverId || 'unknown',
          packageName: body.packageName || 'unknown',
          extractedText: String(body.extractedText || '').slice(0, 3000),
          timestamp: new Date().toISOString()
        });
        return sendJson(res, 201, { ok: true });
      }

      // 11. Admin Dashboard Data API (Protected by DB-verified Admin Bearer Token, supports unified period/date/month/year/range & driverId)
      if (req.method === 'GET' && pathname === '/api/admin/dashboard') {
        const currentAdmin = await getAuthenticatedAdmin(req);
        if (!currentAdmin) {
          return sendJson(res, 401, { error: 'Admin login required' });
        }
        triggerSweepBackground();
        const timeoutMin = Number(process.env.HEARTBEAT_TIMEOUT_MINUTES || 5);
        const filterPeriod = parsedUrl.searchParams.get('period') || '';
        const filterDate = parsedUrl.searchParams.get('date') || '';
        const filterMonth = parsedUrl.searchParams.get('month') || 'ALL';
        const filterYear = parsedUrl.searchParams.get('year') || 'ALL';
        const filterFrom = parsedUrl.searchParams.get('from') || '';
        const filterTo = parsedUrl.searchParams.get('to') || '';
        const filterDriverId = parsedUrl.searchParams.get('driverId') || 'ALL';
        const lite = parsedUrl.searchParams.get('lite') === '1';

        const filters = {
          period: filterPeriod,
          date: filterDate,
          month: filterMonth,
          year: filterYear,
          from: filterFrom,
          to: filterTo,
          driverId: filterDriverId,
          lite
        };
        const dash = await store.getDashboardData(timeoutMin, filters);
        const todayTrips = dash.drivers.reduce((s, d) => s + d.todayTripCount, 0);
        const todayEarnings = dash.drivers.reduce((s, d) => s + d.todayEarningsInr, 0);
        const totalEarnings = dash.drivers.reduce((s, d) => s + d.totalEarningsInr, 0);
        const totalDetected = dash.drivers.reduce((s, d) => s + d.totalDetectedFareInr, 0);
        const totalPaid = dash.drivers.reduce((s, d) => s + d.totalUpiPaidInr, 0);
        const totalCashInHand = dash.drivers.reduce((s, d) => s + d.cashInHandInr, 0);
        const totalCashDeposited = dash.drivers.reduce((s, d) => s + d.totalCashDepositedInr, 0);
        const totalCollected = dash.drivers.reduce((s, d) => s + d.totalCollectedInr, 0);
        const totalPending = dash.drivers.reduce((s, d) => s + d.unpaidPendingInr, 0);
        const totalFailed = dash.drivers.reduce((s, d) => s + (d.failedInr || 0), 0);
        const failedCount = dash.drivers.reduce((s, d) => s + (d.failedCount || 0), 0);
        const totalCancelled = dash.drivers.reduce((s, d) => s + (d.cancelledInr || 0), 0);
        const cancelledCount = dash.drivers.reduce((s, d) => s + (d.cancelledCount || 0), 0);

        return sendJson(res, 200, {
          filters: {
            period: filterPeriod || (filterDate ? 'DATE' : (filterMonth !== 'ALL' ? 'MONTH' : (filterYear !== 'ALL' ? 'YEAR' : ((filterFrom || filterTo) ? 'RANGE' : 'ALL')))),
            date: filterDate,
            month: filterMonth,
            year: filterYear,
            from: filterFrom,
            to: filterTo,
            driverId: filterDriverId
          },
          kpis: {
            todayTrips,
            todayEarningsInr: Number(todayEarnings.toFixed(2)),
            totalEarningsInr: Number(totalEarnings.toFixed(2)),
            totalRides: dash.totalRides,
            totalDetectedFareInr: Number(totalDetected.toFixed(2)),
            totalUpiPaidInr: Number(totalPaid.toFixed(2)),
            totalCashInHandInr: Number(totalCashInHand.toFixed(2)),
            totalCashDepositedInr: Number(totalCashDeposited.toFixed(2)),
            totalCollectedInr: Number(totalCollected.toFixed(2)),
            totalPendingOrMismatchInr: Number(totalPending.toFixed(2)),
            totalFailedInr: Number(totalFailed.toFixed(2)),
            failedCount,
            totalCancelledInr: Number(totalCancelled.toFixed(2)),
            cancelledCount,
            activeAlertsCount: dash.tamperAlerts.length
          },
          salesSummary: dash.salesSummary,
          paymentMode: process.env.PAYMENT_MODE || 'razorpay',
          currentAdmin,
          drivers: dash.drivers,
          dailyBreakdown: dash.dailyBreakdown || [],
          monthlyBreakdown: dash.monthlyBreakdown || [],
          yearlyBreakdown: dash.yearlyBreakdown || [],
          availableMonths: dash.availableMonths || [],
          availableYears: dash.availableYears || [],
          accounts: dash.accounts || [],
          adminAccounts: dash.adminAccounts || [],
          cashCollections: lite ? [] : (dash.cashCollections || []),
          parserRules: lite ? undefined : (dash.parserRules || null),
          recentRides: lite ? [] : dash.recentRides,
          tamperAlerts: dash.tamperAlerts,
          debugDumps: lite ? [] : dash.debugDumps
        });
      }

      // 11b. Admin Paginated + Searchable + Filtered Rides Ledger
      if (req.method === 'GET' && pathname === '/api/admin/rides') {
        const currentAdmin = await getAuthenticatedAdmin(req);
        if (!currentAdmin) return sendJson(res, 401, { error: 'Admin login required' });
        const result = await store.getAdminRidesPage({
          period: parsedUrl.searchParams.get('period') || 'ALL',
          date: parsedUrl.searchParams.get('date') || '',
          month: parsedUrl.searchParams.get('month') || 'ALL',
          year: parsedUrl.searchParams.get('year') || 'ALL',
          from: parsedUrl.searchParams.get('from') || '',
          to: parsedUrl.searchParams.get('to') || '',
          driverId: parsedUrl.searchParams.get('driverId') || 'ALL',
          status: parsedUrl.searchParams.get('status') || 'ALL',
          q: parsedUrl.searchParams.get('q') || '',
          page: Number(parsedUrl.searchParams.get('page') || 1),
          limit: Number(parsedUrl.searchParams.get('limit') || 25)
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      // 11c. Admin Single Ride Detail (for Inspect modal without sending rawSnippet in bulk lists)
      const rideDetailMatch = pathname.match(/^\/api\/admin\/rides\/([^/]+)$/);
      if (req.method === 'GET' && rideDetailMatch) {
        const currentAdmin = await getAuthenticatedAdmin(req);
        if (!currentAdmin) return sendJson(res, 401, { error: 'Admin login required' });
        const rideEventId = decodeURIComponent(rideDetailMatch[1]);
        const ride = await store.getRideById(rideEventId);
        if (!ride) return sendJson(res, 404, { error: 'Ride not found' });
        return sendJson(res, 200, { ok: true, ride });
      }

      // 11d. Admin Paginated + Searchable Cash Collections Register
      if (req.method === 'GET' && pathname === '/api/admin/collections') {
        const currentAdmin = await getAuthenticatedAdmin(req);
        if (!currentAdmin) return sendJson(res, 401, { error: 'Admin login required' });
        const result = await store.getAdminCollectionsPage({
          period: parsedUrl.searchParams.get('period') || 'ALL',
          date: parsedUrl.searchParams.get('date') || '',
          month: parsedUrl.searchParams.get('month') || 'ALL',
          year: parsedUrl.searchParams.get('year') || 'ALL',
          from: parsedUrl.searchParams.get('from') || '',
          to: parsedUrl.searchParams.get('to') || '',
          driverId: parsedUrl.searchParams.get('driverId') || 'ALL',
          q: parsedUrl.searchParams.get('q') || '',
          page: Number(parsedUrl.searchParams.get('page') || 1),
          limit: Number(parsedUrl.searchParams.get('limit') || 25)
        });
        return sendJson(res, 200, { ok: true, ...result });
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    }
  });

  return { server, store };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 4000);
  const { server, store } = createServer();
  store
    .init()
    .then(() => {
      server.listen(port, () => {
        console.log(`[wonegopayment] Backend running at http://localhost:${port}`);
        console.log(`[wonegopayment] Admin Dashboard: http://localhost:${port}/`);
        console.log(`[wonegopayment] Storage: ${store.pool ? 'PostgreSQL (Docker)' : 'JSON File'}`);
        console.log(`[wonegopayment] Payment Mode: ${process.env.PAYMENT_MODE || 'razorpay'}`);
      });
    })
    .catch((err) => {
      console.error('[wonegopayment] Failed to initialize store:', err);
      process.exit(1);
    });
}

module.exports = { createServer };
