const crypto = require('crypto');

let ephemeralFallbackKey = null;
let cachedEnvConfig = null;
let cachedEnvKey = null;

function getEncryptionKey() {
  const configured = (process.env.ENCRYPTION_KEY || '').trim();
  if (configured) {
    const salt = process.env.ENCRYPTION_SALT || 'wongo_wallet_kdf';
    const cacheTag = `${configured}::${salt}`;
    if (cachedEnvKey && cachedEnvConfig === cacheTag) {
      return cachedEnvKey;
    }
    cachedEnvConfig = cacheTag;
    cachedEnvKey = /^[0-9a-fA-F]{64}$/.test(configured)
      ? Buffer.from(configured, 'hex')
      : crypto.scryptSync(configured, salt, 32);
    return cachedEnvKey;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('ENCRYPTION_KEY must be set in production .env');
  }
  if (!ephemeralFallbackKey) {
    ephemeralFallbackKey = crypto.randomBytes(32);
  }
  return ephemeralFallbackKey;
}

function encryptField(plainText) {
  if (plainText === null || plainText === undefined) return '';
  const value = String(plainText);
  if (!value || value.startsWith('enc:v1:')) return value;

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptField(storedValue) {
  if (storedValue === null || storedValue === undefined) return '';
  const value = String(storedValue);
  if (!value.startsWith('enc:v1:')) return value;

  const parts = value.split(':');
  if (parts.length !== 5) return '';
  const [, , ivHex, tagHex, cipherHex] = parts;
  try {
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(cipherHex, 'hex')),
      decipher.final()
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '[encrypted]';
  }
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
  encryptField,
  decryptField,
  timingSafeEqualStr
};
