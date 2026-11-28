// Persistent Cloudflare D1-Backed Rate Limiter (Phase 3)
// Provides atomic per-key fixed-window counters shared across Worker isolates.
// Note: D1 SQLite writes serialize globally per database; for multi-region ultra-high-volume
// edge DDoS defense, pair with Cloudflare Edge Rate Limiting rules in production.
'use strict';

const { execute, queryOne } = require('./db');

async function checkRateLimit(db, key, { maxAttempts = 10, windowSeconds = 60, failOpenOnMissingTable = false } = {}) {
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
      count,
      remaining: Math.max(0, maxAttempts - count),
      retryAfter
    };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (failOpenOnMissingTable && msg.includes('no such table: rate_limits')) {
      return { allowed: true, count: 0, remaining: maxAttempts, retryAfter: windowSeconds, skipped: true };
    }
    throw err;
  }
}

module.exports = {
  checkRateLimit
};
