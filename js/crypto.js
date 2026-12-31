// Web Crypto security module: PBKDF2-SHA256 password hashing (310k iterations, unique salt),
// constant-time comparison, and AES-GCM-256 encryption for per-profile GitHub tokens.
// Zero plaintext passwords are stored anywhere in this file or repository.

const PBKDF2_ITERATIONS = 310000;

// Initial salted PBKDF2-SHA256 hashes (8-char strong random passwords).
// Users can change their password inside the app; updated hashes sync to private backup repo.
export const INITIAL_PASSWORD_RECORDS = {
  hsm: {
    salt: 'aEURLAeRl3lWJRrn+lQZiA==',
    hash: 'HMXfyrlZwKIlJNUnb19P3qYuSxUaxtk1WH0H6XVeJfA=',
    iter: PBKDF2_ITERATIONS,
    updatedAt: 1
  },
  tetwel: {
    salt: 'eUR4o31G9EVWNkLqgO+vLg==',
    hash: '8sTyc1aTC3Eq7cMzshxC+xv8bQF1/KigpN3jwLX3/xI=',
    iter: PBKDF2_ITERATIONS,
    updatedAt: 1
  }
};

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function ensureSubtle() {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error('Браузер заблокировал WebCrypto. Откройте сайт по HTTPS в Chrome или Safari: https://hasami-alt.github.io/vn-studio/');
  }
  return globalThis.crypto.subtle;
}

async function deriveBits(password, saltBytes, iter = PBKDF2_ITERATIONS) {
  const subtle = ensureSubtle();
  const keyMaterial = await subtle.importKey(
    'raw',
    new TextEncoder().encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: iter, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

async function deriveAesKey(password, saltBytes, iter = PBKDF2_ITERATIONS) {
  const subtle = ensureSubtle();
  const keyMaterial = await subtle.importKey(
    'raw',
    new TextEncoder().encode(String(password)),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations: iter, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function createPasswordRecord(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await deriveBits(password, salt, PBKDF2_ITERATIONS);
  return {
    salt: bytesToBase64(salt),
    hash: bytesToBase64(hash),
    iter: PBKDF2_ITERATIONS,
    updatedAt: Date.now()
  };
}

export async function verifyPasswordRecord(password, record) {
  if (!record || !record.salt || !record.hash) return false;
  const salt = base64ToBytes(record.salt);
  const expected = base64ToBytes(record.hash);
  const actual = await deriveBits(password, salt, record.iter || PBKDF2_ITERATIONS);
  return constantTimeEqual(actual, expected);
}

export async function encryptSecret(plaintext, password) {
  if (!plaintext) return null;
  const subtle = ensureSubtle();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(password, salt, PBKDF2_ITERATIONS);
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(String(plaintext))
  );
  return {
    v: 1,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(ct)),
    iter: PBKDF2_ITERATIONS
  };
}

export async function decryptSecret(encObj, password) {
  if (!encObj || !encObj.ct || !encObj.iv || !encObj.salt) return '';
  const subtle = ensureSubtle();
  const salt = base64ToBytes(encObj.salt);
  const iv = base64ToBytes(encObj.iv);
  const ct = base64ToBytes(encObj.ct);
  const key = await deriveAesKey(password, salt, encObj.iter || PBKDF2_ITERATIONS);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return new TextDecoder().decode(pt);
}

export function isStrongPassword(pw) {
  const s = String(pw || '');
  return s.length >= 8 && /[A-Z]/.test(s) && /[a-z]/.test(s) && /\d/.test(s);
}
