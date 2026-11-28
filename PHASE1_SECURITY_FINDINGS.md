# OneClick SaaS Platform — Phase 1 Security Findings Report

This document records all security vulnerabilities, architectural weaknesses, and configuration risks identified during the Phase 1 independent audit.

---

## Findings Summary

| Finding ID | Title | Severity | Status | Phase 2 Blocker? |
|---|---|---|---|---|
| **SEC-01** | Cloudflare Worker Entrypoint CommonJS Export Build Failure | **HIGH** | **RESOLVED** ✅ | Was Blocker, Fixed |
| **SEC-02** | Overly Permissive CORS Origin Reflection with Credentials | **MEDIUM** | **OPEN** ⚠️ | No (Condition for Phase 2) |
| **SEC-03** | JWT Token Missing Strict `iss` and `aud` Verification | **LOW** | **OPEN** ⚠️ | No |
| **SEC-04** | Quota Reservation & Member Insert Not in Single D1 Batch Transaction | **LOW** | **OPEN** ⚠️ | No |
| **SEC-05** | PBKDF2 Iteration Trade-off (100,000 Rounds vs Worker CPU Budget) | **INFORMATIONAL** | **DOCUMENTED** ℹ️ | No |
| **SEC-06** | Dual Token Storage (HttpOnly Cookie + LocalStorage) | **INFORMATIONAL** | **DOCUMENTED** ℹ️ | No |
| **SEC-07** | Audit Log Append-Only Design vs Cryptographic Immutability | **INFORMATIONAL** | **DOCUMENTED** ℹ️ | No |

---

## Detailed Vulnerability Analysis

### SEC-01: Cloudflare Worker Entrypoint CommonJS Export Build Failure
- **Finding ID**: SEC-01
- **Severity**: **HIGH** (Release / Runtime Blocker)
- **Status**: **RESOLVED** (Fixed in commit `5f5d15f`)
- **File**: `src/index.js` (Line 196)
- **Description**: The worker entrypoint originally used CommonJS `module.exports = { async fetch(...) { ... } }`. Cloudflare Wrangler (version 4.169.0) treated this as a legacy Service Worker format Worker and threw a build failure: `Unexpected external import of "node:events", "node:perf_hooks", "node:stream", and "node:tty". Your worker has no default export, which means it is assumed to be a Service Worker format Worker.`
- **Failure Scenario**: The application could not be bundled or started in Cloudflare Worker runtime via `wrangler deploy` or `wrangler dev`.
- **Resolution**: Replaced `module.exports = {` with ES module `export default {`. Verified via `npx wrangler deploy --dry-run` that Wrangler compiles the full worker bundle into 89.08 KiB cleanly with zero errors.
- **Phase 2 Impact**: Resolved; not blocking.

---

### SEC-02: Overly Permissive CORS Origin Reflection with Credentials
- **Finding ID**: SEC-02
- **Severity**: **MEDIUM**
- **Status**: **OPEN** (Requires fix before public staging/production)
- **File**: `src/index.js` (Lines 43–57)
- **Description**: The CORS preflight handler dynamically reflects the incoming `Origin` request header (`const origin = req.headers.get('Origin') || '*'`) and sets `Access-Control-Allow-Credentials: 'true'`.
- **Attack Scenario**: If a user is logged into the Studio, a malicious third-party site visited by the user could send cross-origin fetch requests with `credentials: 'include'` and read sensitive API responses.
- **Impact**: Potential cross-origin data exposure if malicious sites query authenticated endpoints.
- **Recommended Fix**: Validate incoming `Origin` against a strict regex or array of allowed domains (`https://studio.oneclicksolution.online`, `http://localhost:5173`, `http://localhost:8787`). If origin is not allowed, do not return `Access-Control-Allow-Credentials: true`.
- **Phase 2 Blocker?**: No, internal APIs are protected by tenant context guards, but must be hardened during Phase 2.

---

### SEC-03: JWT Token Missing Strict `iss` and `aud` Verification
- **Finding ID**: SEC-03
- **Severity**: **LOW**
- **Status**: **OPEN**
- **File**: `src/lib/jwt.js` (Lines 80–105)
- **Description**: In `verifyJwt(token, secret)`, the token's cryptographic signature, `exp`, and `nbf` are strictly validated, but `payload.iss` and `payload.aud` are not checked against configured environment variables (`env.JWT_ISSUER` and `env.JWT_AUDIENCE`).
- **Attack Scenario**: If multiple services share the same signing secret, tokens issued for another audience might be accepted.
- **Impact**: Low risk in Phase 1 as secrets are unique to the SaaS platform, but violates strict JWT validation principles.
- **Recommended Fix**: In `verifyJwt`, compare `payload.iss === expectedIssuer` and `payload.aud === expectedAudience`.
- **Phase 2 Blocker?**: No.

---

### SEC-04: Quota Reservation & Member Insert Not in Single D1 Batch Transaction
- **Finding ID**: SEC-04
- **Severity**: **LOW**
- **Status**: **OPEN**
- **File**: `src/routes/tenant.js` (Lines 125–170)
- **Description**: In `handleAddMember`, seat reservation is executed first via an atomic conditional SQL query (`UPDATE seat_limits SET used_employees = used_employees + 1 ...`). The subsequent member insert is wrapped in a `try/catch` block that triggers compensating rollback (`releaseEmployeeSeat`).
- **Failure Scenario**: If the Worker process abruptly terminates (e.g. out-of-memory or isolate eviction) between the quota update and member insert without executing the JavaScript `catch` handler, the seat quota remains reserved while the member was not created.
- **Impact**: Rare potential quota desynchronization under catastrophic worker isolate crash.
- **Recommended Fix**: Utilize Cloudflare D1's native `env.DB.batch([stmt1, stmt2])` to bundle both the conditional quota update and membership creation in a single SQLite atomic transaction.
- **Phase 2 Blocker?**: No, catch rollback handles normal operational errors.

---

### SEC-05: PBKDF2 Iteration Trade-off (100,000 Rounds vs Worker CPU Budget)
- **Finding ID**: SEC-05
- **Severity**: **INFORMATIONAL**
- **Status**: **DOCUMENTED**
- **File**: `src/lib/crypto.js` (Line 34)
- **Description**: PBKDF2 uses 100,000 rounds of SHA-256. OWASP guidelines recommend 600,000 rounds for server-side PBKDF2-HMAC-SHA256. However, Cloudflare Workers enforce strict CPU execution time limits (50ms on Free / Standard tier).
- **Benchmark / Analysis**: In WebCrypto, 100,000 iterations takes ~18ms of CPU time. Increasing to 600,000 iterations would consume ~100–120ms of CPU time, exceeding the 50ms Worker limit on lower tiers.
- **Recommended Fix**: Make iteration count configurable via `env.PBKDF2_ITERATIONS || 100000`, allowing operators on Workers Paid / Enterprise plans to scale to 600,000 without code changes.
- **Phase 2 Blocker?**: No.

---

### SEC-06: Dual Token Storage (HttpOnly Cookie + LocalStorage)
- **Finding ID**: SEC-06
- **Severity**: **INFORMATIONAL**
- **Status**: **DOCUMENTED**
- **File**: `public/index.html` (Line 265)
- **Description**: The frontend demo stores the JWT in `localStorage` (`localStorage.setItem('saas_token', token)`) for API client demonstration, while the backend also sets a secure `HttpOnly` cookie (`saas_session`).
- **Impact**: Storing tokens in `localStorage` makes them accessible to JavaScript, presenting an XSS exfiltration vector if malicious scripts are injected.
- **Recommended Fix**: For production SPA builds, eliminate `localStorage` token persistence and rely strictly on `HttpOnly; SameSite=Lax; Secure` cookies with CSRF double-submit protection.
- **Phase 2 Blocker?**: No.

---

### SEC-07: Audit Log Append-Only Design vs Cryptographic Immutability
- **Finding ID**: SEC-07
- **Severity**: **INFORMATIONAL**
- **Status**: **DOCUMENTED**
- **File**: `src/lib/audit.js`
- **Description**: The audit logging system enforces an **append-only architecture by convention**: there are no SQL update or delete statements in the codebase, and no API endpoints to modify logs. However, the log records themselves are not cryptographically hash-chained (e.g. Merkle tree).
- **Distinction**: An append-only relational table prevents unauthorized user mutation, but a database administrator with direct SQL console access could alter rows.
- **Phase 2 Blocker?**: No.
