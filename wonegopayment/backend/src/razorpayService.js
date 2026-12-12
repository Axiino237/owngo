const crypto = require('crypto');
const https = require('https');
const Razorpay = require('razorpay');
const { timingSafeEqualStr } = require('./cryptoVault');

if (!https.globalAgent || !https.globalAgent.keepAlive) {
  https.globalAgent = new https.Agent({ keepAlive: true, maxSockets: 25 });
}

let cachedRzpTag = null;
let cachedRzpInstance = null;

function isConfiguredRazorpayKey(value) {
  return Boolean(
    value &&
    !value.includes('REPLACE_WITH') &&
    String(value).trim().length > 8
  );
}

function getRazorpayClient() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (!isConfiguredRazorpayKey(keyId) || !isConfiguredRazorpayKey(keySecret)) {
    const err = new Error('Razorpay API credentials are not configured');
    err.statusCode = 401;
    throw err;
  }
  const tag = `${keyId}::${keySecret}`;
  if (!cachedRzpInstance || cachedRzpTag !== tag) {
    cachedRzpTag = tag;
    cachedRzpInstance = new Razorpay({ key_id: keyId, key_secret: keySecret });
  }
  return {
    keyId,
    keySecret,
    client: cachedRzpInstance
  };
}

function buildDirectUpiString({ vpa, merchantName, amountInr, rideEventId }) {
  const note = `Owngo Wallet ${rideEventId}`.slice(0, 45);
  const params = new URLSearchParams({
    pa: vpa,
    pn: merchantName,
    am: Number(amountInr).toFixed(2),
    cu: 'INR',
    tn: note,
    tr: rideEventId
  });
  return `upi://pay?${params.toString()}`;
}

async function createStandardOrder({ amountPaise, currency = 'INR', receipt }) {
  const paise = Number(amountPaise);
  if (!Number.isInteger(paise) || paise < 100) {
    const err = new Error('Minimum amount is 100 paise (INR 1.00)');
    err.statusCode = 400;
    throw err;
  }

  const { keyId, client } = getRazorpayClient();
  const safeCurrency = String(currency || 'INR').trim().toUpperCase();
  const safeReceipt = String(receipt || `ww_rcpt_${Date.now()}`).slice(0, 40);

  try {
    const order = await client.orders.create({
      amount: paise,
      currency: safeCurrency,
      receipt: safeReceipt
    });
    return {
      key_id: keyId,
      order_id: order.id,
      amount: order.amount,
      currency: order.currency,
      receipt: order.receipt || safeReceipt
    };
  } catch (apiErr) {
    const rawCode = Number(apiErr?.statusCode || 500);
    const desc = apiErr?.error?.description || apiErr?.message || 'Razorpay order creation failed';
    const wrapped = new Error(desc);
    wrapped.statusCode = rawCode === 401 ? 401 : 500;
    throw wrapped;
  }
}

function verifyStandardPaymentSignature({
  orderId,
  paymentId,
  signature,
  secret = process.env.RAZORPAY_KEY_SECRET
}) {
  if (!orderId || !paymentId || !signature || !isConfiguredRazorpayKey(secret)) {
    return false;
  }
  const expected = crypto
    .createHmac('sha256', String(secret).trim())
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  return timingSafeEqualStr(signature, expected);
}

async function fetchRazorpaySettlement({ qrId }) {
  if (!qrId) return { paid: false, paymentId: null };
  const keyId = process.env.RAZORPAY_KEY_ID || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
  if (!isConfiguredRazorpayKey(keyId) || !isConfiguredRazorpayKey(keySecret)) {
    return { paid: false, paymentId: null };
  }

  try {
    const { client } = getRazorpayClient();
    if (String(qrId).startsWith('qr_')) {
      const [qrObj, qrPayments] = await Promise.all([
        client.qrCode.fetch(qrId).catch(() => null),
        client.qrCode.fetchAllPayments(qrId, { count: 10 }).catch(() => null)
      ]);
      const items = qrPayments?.items || [];
      let paidItem = items.find((p) => p.status === 'captured' || p.status === 'authorized');
      if (paidItem) {
        return { paid: true, paymentId: paidItem.id };
      }
      if (qrObj && Number(qrObj.payments_amount_received || 0) > 0) {
        for (const waitMs of [700, 1100, 1500]) {
          await new Promise((r) => setTimeout(r, waitMs));
          const retryPayments = await client.qrCode.fetchAllPayments(qrId, { count: 10 }).catch(() => null);
          paidItem = (retryPayments?.items || []).find((p) => p.status === 'captured' || p.status === 'authorized');
          if (paidItem) break;
        }
        if (!paidItem && qrObj.notes?.rideEventId) {
          const recentPays = await client.payments.all({ count: 15 }).catch(() => null);
          paidItem = (recentPays?.items || []).find(
            (p) => (p.status === 'captured' || p.status === 'authorized') && p.notes?.rideEventId === qrObj.notes.rideEventId
          );
        }
        return { paid: true, failed: false, closed: false, paymentId: paidItem ? paidItem.id : null };
      }
      if (qrObj && qrObj.status === 'closed' && Number(qrObj.payments_amount_received || 0) === 0) {
        const hasFailed = items.some((p) => p.status === 'failed');
        return { paid: false, failed: hasFailed, closed: true, paymentId: null };
      }
    } else if (String(qrId).startsWith('order_')) {
      const orderPayments = await client.orders.fetchPayments(qrId);
      const items = orderPayments?.items || [];
      const paidItem = items.find((p) => p.status === 'captured' || p.status === 'authorized');
      if (paidItem) {
        return { paid: true, failed: false, closed: false, paymentId: paidItem.id };
      }
      if (items.some((p) => p.status === 'failed')) {
        return { paid: false, failed: true, closed: false, paymentId: null };
      }
    }
  } catch {
    // Ignore transient API poll error; polling retries every 2s
  }
  return { paid: false, failed: false, closed: false, paymentId: null };
}

async function createDynamicPaymentQr({ rideEventId, driverId, rideApp, amountInr }) {
  const mode = (process.env.PAYMENT_MODE || 'razorpay').toLowerCase();
  const keyId = process.env.RAZORPAY_KEY_ID || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
  const closeSeconds = Math.max(120, Number(process.env.RAZORPAY_QR_CLOSE_SECONDS || 300));
  const vpa = process.env.UPI_FALLBACK_VPA || 'owngo@icici';
  const merchantName = process.env.UPI_MERCHANT_NAME || 'Owngo Wallet';

  const canCallRazorpay =
    mode === 'razorpay' &&
    isConfiguredRazorpayKey(keyId) &&
    isConfiguredRazorpayKey(keySecret);

  if (!canCallRazorpay) {
    const upiString = buildDirectUpiString({ vpa, merchantName, amountInr, rideEventId });
    return {
      provider: 'upi_fallback',
      qrId: `upi_${rideEventId}`,
      qrImageUrl: null,
      upiString,
      expiresAt: new Date(Date.now() + closeSeconds * 1000).toISOString(),
      note: 'Using Direct UPI QR fallback.'
    };
  }

  try {
    const closeByUnix = Math.floor(Date.now() / 1000) + closeSeconds;
    const payload = {
      type: 'upi_qr',
      name: `Owngo Wallet ${driverId}`,
      usage: 'single_use',
      fixed_amount: true,
      payment_amount: Math.round(Number(amountInr) * 100),
      description: `Owngo Wallet Payment - ${rideEventId}`,
      close_by: closeByUnix,
      notes: {
        rideEventId,
        driverId,
        rideApp
      }
    };

    const { client } = getRazorpayClient();
    const data = await client.qrCode.create(payload);
    return {
      provider: 'razorpay',
      qrId: data.id,
      qrImageUrl: data.image_url || null,
      upiString: data.image_content || null,
      expiresAt: new Date((data.close_by || closeByUnix) * 1000).toISOString(),
      rawStatus: data.status || 'active'
    };
  } catch (qrErr) {
    const wrapped = new Error(qrErr?.error?.description || qrErr?.message || 'Razorpay QR generation failed');
    wrapped.statusCode = Number(qrErr?.statusCode || 502);
    throw wrapped;
  }
}

async function closeRazorpayQr(qrId) {
  const keyId = process.env.RAZORPAY_KEY_ID || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
  if (!qrId || !String(qrId).startsWith('qr_') || !isConfiguredRazorpayKey(keyId) || !isConfiguredRazorpayKey(keySecret)) {
    return false;
  }
  try {
    const { client } = getRazorpayClient();
    await client.qrCode.close(qrId);
    return true;
  } catch {
    return false;
  }
}

function verifyWebhookSignature(rawBody, signatureHeader, secret = process.env.RAZORPAY_WEBHOOK_SECRET) {
  if (!signatureHeader || !isConfiguredRazorpayKey(secret)) {
    return false;
  }
  const expected = crypto
    .createHmac('sha256', String(secret).trim())
    .update(rawBody)
    .digest('hex');

  return timingSafeEqualStr(signatureHeader, expected);
}

module.exports = {
  createStandardOrder,
  verifyStandardPaymentSignature,
  fetchRazorpaySettlement,
  createDynamicPaymentQr,
  closeRazorpayQr,
  verifyWebhookSignature,
  buildDirectUpiString
};
