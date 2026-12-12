const crypto = require('crypto');
const { timingSafeEqualStr } = require('./cryptoVault');

let ephemeralAuthSecret = null;

function getAuthSecret() {
  const configured = (process.env.AUTH_SECRET || '').trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('AUTH_SECRET (>= 16 chars) must be set in production .env');
  }
  if (!ephemeralAuthSecret) {
    ephemeralAuthSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralAuthSecret;
}

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPin(pin, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  const actualBuf = crypto.scryptSync(String(pin), salt, 32);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function hashPinAsync(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(pin), salt, 32, (err, derived) => {
      if (err) return reject(err);
      resolve(`${salt}:${derived.toString('hex')}`);
    });
  });
}

function verifyPinAsync(pin, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return Promise.resolve(false);
  const [salt, expectedHex] = storedHash.split(':');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  return new Promise((resolve) => {
    crypto.scrypt(String(pin), salt, 32, (err, actualBuf) => {
      if (err || actualBuf.length !== expectedBuf.length) return resolve(false);
      resolve(crypto.timingSafeEqual(actualBuf, expectedBuf));
    });
  });
}

function signToken(payload, ttlSeconds = 43200) {
  const now = Date.now();
  const data = Buffer.from(
    JSON.stringify({ ...payload, iat: now, exp: now + ttlSeconds * 1000 })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getAuthSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', getAuthSecret()).update(data).digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > Number(parsed.exp)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

module.exports = {
  hashPin,
  verifyPin,
  hashPinAsync,
  verifyPinAsync,
  signToken,
  verifyToken
};
