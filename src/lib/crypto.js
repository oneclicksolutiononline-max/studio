// WebCrypto-based Secure Cryptography Engine
// PBKDF2-HMAC-SHA256 with 100,000 iterations & random 16-byte salt
'use strict';

const crypto = globalThis.crypto;

// Helper to convert ArrayBuffer to hex string
function bufToHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// Helper to convert hex string to Uint8Array
function hexToBuf(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

// Timing-safe buffer comparison
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

// Secure PBKDF2 Password Hashing
async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const iterations = 100000;
  
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  
  const derivedKey = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt,
      iterations: iterations,
      hash: 'SHA-256'
    },
    keyMaterial,
    256 // 32 bytes
  );

  return `pbkdf2$${iterations}$${bufToHex(salt)}$${bufToHex(derivedKey)}`;
}

// Secure PBKDF2 Password Verification
async function verifyPassword(password, storedHash) {
  try {
    const parts = storedHash.split('$');
    if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
    
    const iterations = parseInt(parts[1], 10);
    const salt = hexToBuf(parts[2]);
    const expectedHash = hexToBuf(parts[3]);
    
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    
    const derivedKey = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: salt,
        iterations: iterations,
        hash: 'SHA-256'
      },
      keyMaterial,
      256
    );

    return timingSafeEqual(new Uint8Array(derivedKey), expectedHash);
  } catch (err) {
    return false;
  }
}

// Generate High-Entropy Random Hex Token
function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bufToHex(bytes);
}

// SHA-256 Hash of string data (for fingerprints and tokens)
async function hashSha256(data) {
  const enc = new TextEncoder();
  const hashBuffer = await crypto.subtle.digest('SHA-256', enc.encode(String(data)));
  return bufToHex(hashBuffer);
}

// Deterministic canonical JSON serializer (sorts object keys recursively)
function canonicalizeValue(val) {
  if (val === null || val === undefined) return null;
  if (typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    return val.map(canonicalizeValue);
  }
  const sorted = {};
  for (const key of Object.keys(val).sort()) {
    if (val[key] !== undefined) {
      sorted[key] = canonicalizeValue(val[key]);
    }
  }
  return sorted;
}

function canonicalJson(val) {
  return JSON.stringify(canonicalizeValue(val));
}

// Generate UUIDv4
function uuidv4() {
  return crypto.randomUUID();
}

module.exports = {
  hashPassword,
  verifyPassword,
  randomToken,
  hashSha256,
  canonicalJson,
  uuidv4,
  timingSafeEqual
};
