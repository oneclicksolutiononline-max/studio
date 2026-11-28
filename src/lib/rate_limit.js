// Persistent Cloudflare D1-Backed Rate Limiter (Phase 3.1 Hardened)
// - Atomic per-key fixed-window counters shared across Worker isolates.
// - Trusts ONLY Cloudflare edge-injected CF-Connecting-IP header.
// - Fails CLOSED outside development whenever rate-limit storage is unavailable.
// - Provides bounded, idempotent cleanup for expired counters.
'use strict';

const { execute, queryOne } = require('./db');

function getTrustedClientIp(req) {
  const cfIp = req && req.headers ? req.headers.get('cf-connecting-ip') : null;
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.trim().slice(0, 64);
  }
  return '127.0.0.1';
}

async function checkRateLimit(db, key, { maxAttempts = 10, windowSeconds = 60, env = null } = {}) {
  const isDev = Boolean(env && env.ENVIRONMENT === 'development');
  const nowSec = Math.floor(Date.now() / 1000);
  try {
    await execute(
      db,
      `INSERT INTO rate_limits (key, window_start, count, updated_at)
       VALUES (?, ?, 1, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN (? - window_start) >= ? THEN 1 ELSE count + 1 END,
         window_start = CASE WHEN (? - window_start) >= ? THEN ? ELSE window_start END,
         updated_at = CURRENT_TIMESTAMP`,
      [key, nowSec, nowSec, windowSeconds, nowSec, windowSeconds, nowSec]
    );
    const row = await queryOne(db, 'SELECT count, window_start FROM rate_limits WHERE key = ?', [key]);
    const count = row ? Number(row.count) : 1;
    const windowStart = row ? Number(row.window_start) : nowSec;
    const retryAfter = Math.max(1, windowSeconds - (nowSec - windowStart));
    return {
      allowed: count <= maxAttempts,
      unavailable: false,
      count,
      remaining: Math.max(0, maxAttempts - count),
      retryAfter
    };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (isDev && msg.includes('no such table: rate_limits')) {
      return {
        allowed: true,
        unavailable: false,
        count: 0,
        remaining: maxAttempts,
        retryAfter: windowSeconds,
        skipped: true
      };
    }
    return {
      allowed: false,
      unavailable: true,
      count: 0,
      remaining: 0,
      retryAfter: windowSeconds,
      error: 'SECURITY_INFRASTRUCTURE_UNAVAILABLE'
    };
  }
}

async function cleanupExpiredRateLimits(db, { maxAgeSeconds = 86400, limit = 500 } = {}) {
  const safeMaxAge = Math.max(600, Math.min(31536000, Math.floor(Number(maxAgeSeconds) || 86400)));
  const safeLimit = Math.max(1, Math.min(5000, Math.floor(Number(limit) || 500)));
  const cutoffSec = Math.floor(Date.now() / 1000) - safeMaxAge;

  const res = await execute(
    db,
    `DELETE FROM rate_limits
     WHERE key IN (
       SELECT key FROM rate_limits
       WHERE window_start < ?
       ORDER BY window_start ASC
       LIMIT ?
     )`,
    [cutoffSec, safeLimit]
  );

  return {
    deleted: Number(res && res.changes ? res.changes : 0),
    cutoffSec
  };
}

module.exports = {
  getTrustedClientIp,
  checkRateLimit,
  cleanupExpiredRateLimits
};
