// WebCrypto-based HMAC-SHA256 JWT Engine (SEC-03 Hardened)
// Strict algorithm allowlist, issuer, audience, expiry, nbf, and required claims validation
'use strict';

const crypto = globalThis.crypto;
const ALLOWED_ALGORITHMS = ['HS256'];
const DEV_FALLBACK_JWT_SECRET = 'dev-secret-oneclick-saas-platform-2026-key';

class JwtConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'JwtConfigError';
  }
}

function resolveJwtSecret(env) {
  const isDev = Boolean(env && env.ENVIRONMENT === 'development');
  const configured = env && typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';

  if (configured) {
    if (!isDev && configured === DEV_FALLBACK_JWT_SECRET) {
      throw new JwtConfigError('Development fallback JWT secret is forbidden outside development.');
    }
    return configured;
  }

  if (isDev) {
    return DEV_FALLBACK_JWT_SECRET;
  }

  throw new JwtConfigError('JWT_SECRET must be configured in non-development environments.');
}

function base64UrlEncode(str) {
  const bytes = typeof str === 'string' ? new TextEncoder().encode(str) : new Uint8Array(str);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlDecode(str) {
  if (!str || typeof str !== 'string') throw new Error('Invalid base64url string');
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

async function signJwt(payload, secret, expiresInSeconds = 900, options = {}) {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = {
    iss: options.issuer || 'https://studio.oneclicksolution.online',
    aud: options.audience || 'oneclick-saas',
    ...payload,
    iat: now,
    nbf: now,
    exp: now + expiresInSeconds
  };

  const header = {
    alg: 'HS256',
    typ: 'JWT'
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const dataToSign = `${encodedHeader}.${encodedPayload}`;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(dataToSign));
  const encodedSignature = base64UrlEncode(signature);

  return `${dataToSign}.${encodedSignature}`;
}

async function verifyJwt(token, secret, options = {}) {
  try {
    if (!token || typeof token !== 'string' || !secret) return null;

    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;

    const [encodedHeader, encodedPayload, encodedSignature] = parts;

    // 1. Validate Header & Algorithm Allowlist BEFORE trusting anything
    const header = JSON.parse(base64UrlDecode(encodedHeader));
    if (!header || typeof header !== 'object') return null;
    if (!ALLOWED_ALGORITHMS.includes(header.alg)) return null;
    if (header.typ && header.typ !== 'JWT') return null;

    const dataToSign = `${encodedHeader}.${encodedPayload}`;

    // 2. Cryptographic Signature Verification (Fixed HS256 / HMAC-SHA256)
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );

    let base64Sig = encodedSignature.replace(/-/g, '+').replace(/_/g, '/');
    while (base64Sig.length % 4) {
      base64Sig += '=';
    }
    const binarySig = atob(base64Sig);
    const signatureBytes = new Uint8Array(binarySig.length);
    for (let i = 0; i < binarySig.length; i++) {
      signatureBytes[i] = binarySig.charCodeAt(i);
    }

    const isValid = await crypto.subtle.verify('HMAC', key, signatureBytes, enc.encode(dataToSign));
    if (!isValid) return null;

    // 3. Parse Payload & Validate Standard Claims
    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    if (!payload || typeof payload !== 'object') return null;

    const now = Math.floor(Date.now() / 1000);

    // Expiry is mandatory
    if (typeof payload.exp !== 'number' || payload.exp <= now) return null;

    // Not-before check
    if (payload.nbf !== undefined) {
      if (typeof payload.nbf !== 'number' || payload.nbf > now) return null;
    }

    // Issuer validation
    const expectedIssuer = options.issuer || 'https://studio.oneclicksolution.online';
    if (payload.iss !== expectedIssuer) return null;

    // Audience validation
    const expectedAudience = options.audience || 'oneclick-saas';
    if (payload.aud !== expectedAudience) return null;

    // Required Identity & Session Claims
    const requiredClaims = options.requiredClaims || ['sub', 'sid'];
    for (const claim of requiredClaims) {
      if (!payload[claim] || typeof payload[claim] !== 'string' || payload[claim].trim() === '') {
        return null;
      }
    }

    return payload;
  } catch (err) {
    return null;
  }
}

module.exports = {
  signJwt,
  verifyJwt,
  resolveJwtSecret,
  JwtConfigError,
  DEV_FALLBACK_JWT_SECRET,
  base64UrlEncode,
  base64UrlDecode,
  ALLOWED_ALGORITHMS
};
