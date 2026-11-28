# OneClick SaaS Platform — Phase 1 Security Findings Report

This document records all security vulnerabilities, architectural weaknesses, and configuration risks identified during the Phase 1 independent audit and their resolution status after Phase 1.1 remediation.

---

## Findings Summary

| Finding ID | Title | Severity | Status | Phase 2 Blocker? |
|---|---|---|---|---|
| **SEC-01** | Cloudflare Worker Entrypoint CommonJS Export Build Failure | **HIGH** | **RESOLVED** ✅ | Fixed (`5f5d15f`) |
| **SEC-02** | Overly Permissive CORS Origin Reflection with Credentials | **MEDIUM** | **RESOLVED** ✅ | Fixed (`src/lib/cors.js`) |
| **SEC-03** | JWT Token Missing Strict `iss`, `aud`, `alg`, and Claims Verification | **LOW** | **RESOLVED** ✅ | Fixed (`src/lib/jwt.js`) |
| **SEC-04** | Quota Reservation & Member Insert Not in Single D1 Batch Transaction | **LOW** | **RESOLVED** ✅ | Fixed (`src/lib/quota.js` + `CHECK` constraints) |
| **SEC-05** | PBKDF2 Iteration Trade-off (100,000 Rounds vs Worker CPU Budget) | **INFORMATIONAL** | **DOCUMENTED** ℹ️ | No |
| **SEC-06** | Dual Token Storage (HttpOnly Cookie + LocalStorage) | **INFORMATIONAL** | **DOCUMENTED** ℹ️ | No |
| **SEC-07** | Audit Log Append-Only Design vs Cryptographic Immutability | **INFORMATIONAL** | **DOCUMENTED** ℹ️ | No |

---

## Detailed Vulnerability & Remediation Analysis

### SEC-01: Cloudflare Worker Entrypoint CommonJS Export Build Failure
- **Severity**: **HIGH**
- **Status**: **RESOLVED** ✅ (Commit `5f5d15f`)
- **File**: `src/index.js`
- **Resolution**: Switched entrypoint to ES module `export default { async fetch(req, env, ctx) { ... } }`. Verified with `npx wrangler deploy --dry-run` and live `wrangler dev`.

---

### SEC-02: Overly Permissive CORS Origin Reflection with Credentials
- **Severity**: **MEDIUM**
- **Status**: **RESOLVED** ✅ (Phase 1.1)
- **Files**: `src/lib/cors.js`, `src/index.js`, `wrangler.json`
- **Resolution**: Implemented strict configurable CORS allowlist in `src/lib/cors.js`:
  - Production origins configured explicitly via `env.ALLOWED_ORIGINS` (`https://studio.oneclicksolution.online`).
  - Localhost (`http://localhost:*`, `http://127.0.0.1:*`) allowed **only** when `env.ENVIRONMENT === 'development'`.
  - No wildcard `*` ever returned when `Access-Control-Allow-Credentials: true` is set.
  - Unapproved origins on `OPTIONS` preflight or `/api/*` requests are rejected with `403 CORS_ORIGIN_DENIED`.
  - Always sets `Vary: Origin`.
- **Verification**: Verified via unit tests (4/4 CORS tests passed) and live `wrangler dev` HTTP `OPTIONS` requests (approved origin -> 204, unapproved origin -> 403).

---

### SEC-03: JWT Token Missing Strict `iss`, `aud`, `alg`, and Claims Verification
- **Severity**: **LOW**
- **Status**: **RESOLVED** ✅ (Phase 1.1)
- **Files**: `src/lib/jwt.js`, `src/routes/auth.js`, `src/middleware/auth.js`
- **Resolution**: Hardened `verifyJwt` to enforce:
  - Explicit algorithm allowlist (`ALLOWED_ALGORITHMS = ['HS256']`); rejects `alg: 'none'`, `RS256`, or any unapproved header algorithm.
  - Mandatory `exp` check (`payload.exp > now`) and `nbf` check (`payload.nbf <= now`).
  - Strict `iss` and `aud` validation against `env.JWT_ISSUER` and `env.JWT_AUDIENCE`.
  - Required claims validation (`sub` and `sid` must be non-empty strings).
- **Verification**: Verified via 8 dedicated JWT security tests (valid token, wrong issuer, wrong audience, expired token, invalid signature, `alg: none` / `RS256`, missing `sub`/`sid`, malformed tokens). All 8/8 passed.

---

### SEC-04: Quota Reservation & Member Insert Not in Single D1 Batch Transaction
- **Severity**: **LOW**
- **Status**: **RESOLVED** ✅ (Phase 1.1)
- **Files**: `migrations/0001_phase1_foundation.sql`, `src/lib/quota.js`, `src/routes/tenant.js`
- **Resolution**:
  - Added database-level `CHECK (used_employees >= 0 AND used_employees <= purchased_employees)` and `CHECK (used_users >= 0 AND used_users <= purchased_users)` constraints to `seat_limits`.
  - Implemented `executeWithEmployeeQuota(db, tenantId, dependentStatements)` using `db.batch([...])` so quota reservation, new user creation, and membership insertion execute inside a single atomic SQLite/D1 transaction.
  - Updated `handleRemoveMember` to bundle soft-delete, session revocation, and seat release inside a single atomic `db.batch([...])`.
- **Verification**: Verified via transactional `D1Mock.batch` (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`), confirming downstream FK violations roll back the quota increment and concurrent requests at the final seat allow exactly 1 success and 1 `409 QUOTA_EXCEEDED`.

---

### SEC-05: PBKDF2 Iteration Trade-off (100,000 Rounds vs Worker CPU Budget)
- **Severity**: **INFORMATIONAL**
- **Status**: **DOCUMENTED** ℹ️
- **File**: `src/lib/crypto.js`
- **Analysis**: 100,000 PBKDF2-HMAC-SHA256 iterations fit within Cloudflare Workers' 50ms free/standard CPU limit (~18ms). Configurable iteration policy recommended for Paid/Enterprise Workers.

---

### SEC-06: Dual Token Storage (HttpOnly Cookie + LocalStorage)
- **Severity**: **INFORMATIONAL**
- **Status**: **DOCUMENTED** ℹ️
- **File**: `public/index.html`
- **Analysis**: Production SPA should rely strictly on `HttpOnly; SameSite=Lax; Secure` cookies.

---

### SEC-07: Audit Log Append-Only Design vs Cryptographic Immutability
- **Severity**: **INFORMATIONAL**
- **Status**: **DOCUMENTED** ℹ️
- **File**: `src/lib/audit.js`
- **Analysis**: Append-only by schema and API design (no update/delete APIs); not cryptographically hash-chained.
