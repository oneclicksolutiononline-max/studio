# OneClick SaaS Platform — Phase 3 Security Review & Threat Model

**Branch**: `feature/phase3-company-admin-activation`  
**Base Commit**: `795615d` (`feature/phase2-3-remediation`)  
**Date**: 2026-11-28  
**Scope**: Phase 3 — Secure Company Admin Invitation Lifecycle, Account Activation, Identity Creation, Primary Admin Membership & Tenant Isolation Verification.

---

## 1. Security Scope & Threat Model

### 1.1 Protected Assets
1. **Initial Company Admin Credentials & Activation Secrets**: 256-bit CSPRNG invitation tokens (`tenant_invitations.token_hash`) and PBKDF2-HMAC-SHA256 user passwords (`platform_users.password_hash`).
2. **Tenant Authorization Boundaries**: Strict isolation between Global Platform Owners (`is_platform_owner = 1`), activated Company Admins (`tenant_memberships.role = 'company_admin'`), and other tenants.
3. **Seat & Licensing Quotas**: `seat_limits.used_users` vs `purchased_users` (`CHECK (used_users >= 0 AND used_users <= purchased_users)`).
4. **Immutable Security Audit Trail**: `audit_logs` tracking invitation creation, resend/supersession, revocation, validation attempts, activation completion, failures, lockouts, and rate limits.

### 1.2 Threat Actors & Attack Scenarios Considered
- **Unauthenticated Internet Attacker**:
  - Brute-forcing or enumerating `/api/v1/admin/invitations/validate` or `/api/v1/admin/activate`.
  - Replaying revoked, expired, superseded, or already-used activation links.
  - Extracting activation tokens via `Referer` headers or browser history leaks.
  - Triggering concurrent double-activation races (`Promise.all` on the same activation token).
- **Tampering Activation Client**:
  - Injecting `role: 'platform_owner'`, `tenantId: '<other_tenant>'`, `email`, `userId`, or `status` into `POST /api/v1/admin/activate`.
- **Compromised / Malicious Company Admin**:
  - Calling `/api/v1/owner/tenants/:tenantId/admin-*` routes (privilege escalation).
  - Sending `X-Tenant-ID` / `X-Tenant-Context` pointing to another tenant (cross-tenant IDOR).
- **Duplicate/Misconfigured Invitation Flow**:
  - Onboarding creating an active admin prematurely, or inviting a second primary admin after activation, or triggering partial database writes if an activation batch fails mid-flight.
  - Production API leaking development-only activation links (`devActivationPreview`).

---

## 2. Implemented Security Controls & Defenses

| Threat / Attack Surface | Implemented Defense | Code & Migration References |
| :--- | :--- | :--- |
| **Token Brute-Force & Guessing** | 256-bit CSPRNG (`crypto.getRandomValues`, 32 bytes -> 64 hex chars via `randomToken(32)`). Strict format regex `^[a-f0-9]{64}$` before DB lookup. | `src/lib/crypto.js`, `src/lib/validation.js` (`validateActivationToken`) |
| **Token Storage Exposure** | Only SHA-256 hex digest (`hashSha256`) stored in `tenant_invitations.token_hash` (`UNIQUE`). Raw tokens are never persisted, never returned by `formatSafeInvitation()`, and omitted from audit logs and webhook error strings. | `src/routes/owner_invitations.js`, `src/routes/admin_activation.js`, `src/lib/email.js` |
| **URL / Referer Token Leakage** | Links delivered via URL fragment (`/activate#token=<raw>`) rather than query strings. `wrangler.json` (`assets.run_worker_first`) routes `/activate` directly through `worker.fetch` (serving `env.ASSETS.fetch('/')` without `/index.html` 307 redirects). Both HTTP `Referrer-Policy: no-referrer` header and `<meta name="referrer" content="no-referrer">` are set, and frontend immediately scrubs URL history via `history.replaceState(null, '', '/activate')`. | `wrangler.json`, `src/index.js` (`applySecurityHeaders`), `public/index.html`, `public/app.js` (`extractActivationTokenFromLocation`) |
| **Token Replay, Resend & Revocation** | Single-use `status` transitions (`pending` -> `activated` \| `revoked` \| `expired` \| `superseded`). Resend atomically supersedes prior `pending` row; Revoke blocks future resend/validate/activate. Expiry checked both server-side and in SQL (`datetime(expires_at) > datetime(?)`). | `src/routes/owner_invitations.js`, `src/routes/admin_activation.js` |
| **Concurrent Double-Activation Race** | Single atomic D1 `batch()` creates/updates `platform_users` first (satisfying `activated_user_id` FK under `PRAGMA foreign_keys = ON`), conditionally updates `tenant_invitations` (`WHERE id = ? AND tenant_id = ? AND status = 'pending' AND datetime(expires_at) > datetime(?) AND EXISTS (...eligible tenant...)`), inserts `tenant_memberships` resolving `user_id` via `COALESCE((SELECT activated_user_id FROM tenant_invitations WHERE id = ? AND tenant_id = ? AND status = 'activated' AND activated_user_id = ?), NULL)` on `NOT NULL` column, plus DB partial unique index `idx_memberships_one_primary_admin`. Loser batches abort and roll back completely (`409 INVITATION_ALREADY_USED`). | `migrations/0004_phase3_admin_activation.sql`, `src/routes/admin_activation.js` (`handleActivateAdminAccount`) |
| **Privilege / Parameter Tampering** | Owner APIs enforce `authenticate` + `requirePlatformOwner`. Public `/api/v1/admin/activate` strictly allows only `{ token, password, confirmPassword }`, deriving `tenantId`, `email`, and `role = 'company_admin'` solely from the hashed token record, and blocks Platform Owner emails (`409 ACCOUNT_CONFLICT`). | `src/index.js`, `src/routes/admin_activation.js`, `src/lib/validation.js` |
| **Password Quality & Hashing** | Server-side enforcement (`validateAdminPassword`): 12–128 chars, upper/lower/digit/special required, no leading/trailing spaces, rejects common phrases (`password`, `oneclick`, etc.) and inclusion of email local-part or `companyCode`. Hashed with WebCrypto PBKDF2-HMAC-SHA256 (`100,000` iterations, 16-byte random salt). | `src/lib/validation.js`, `src/lib/crypto.js` |
| **Dev Link Preview Leakage** | `devActivationPreview` is included ONLY when `env.ENVIRONMENT === 'development' && !delivery.delivered`. Omitted on idempotent replays and completely omitted whenever `ENVIRONMENT !== 'development'` (non-spoofable Worker binding). | `src/routes/owner_invitations.js` |
| **Rate Limiting & Lockout** | D1-backed `rate_limits` counters (`checkRateLimit`) enforced across public validate (`30/60s` per IP), public activate (`10/300s` per IP, `5/300s` per token prefix), owner invitation/resend/revoke actions, and `/api/v1/auth/login` (`25/60s` per IP) alongside existing 5-failure account lockout (`locked_until`). | `migrations/0004_phase3_admin_activation.sql`, `src/lib/rate_limit.js`, `src/routes/auth.js`, `src/routes/admin_activation.js`, `src/routes/owner_invitations.js` |
| **Cross-Tenant Isolation & RBAC** | Activated Company Admin resolves tenant context solely from verified `tenant_memberships` (`resolveTenantContext`), returns `403` on cross-tenant `X-Tenant-ID` injection, and is blocked (`403`) from all `/api/v1/owner/*` routes by `requirePlatformOwner`. | `src/middleware/tenant.js`, `src/middleware/rbac.js`, `src/index.js` |

---

## 3. Defects Found & Remediated During Verification

Two real defects were caught during verification and resolved prior to completion:
1. **Duplicate `clientIp` Declaration in `src/routes/auth.js` (`SyntaxError`)**: Adding login rate limiting introduced a second `const clientIp` declaration at line 94; removed the duplicate and standardized on trusted `cf-connecting-ip`.
2. **D1 Batch FK Ordering in `src/routes/admin_activation.js`**: With `PRAGMA foreign_keys = ON`, updating `tenant_invitations.activated_user_id` before inserting `platform_users` caused `FOREIGN KEY constraint failed` inside `db.batch()`. Reordered `platform_users` insert/update as Statement 1 before `UPDATE tenant_invitations`; confirmed atomic rollback still rolls back Statement 1 whenever downstream constraints (`seat_limits` `CHECK` or `tenant_memberships` `UNIQUE`/`NOT NULL`) fail.
3. **Static Asset `/index.html` 307 Redirect Dropping `/activate` Policy**: Live `wrangler dev` verification showed Cloudflare Workers Assets returned a `307` redirect from `/index.html` -> `/` when invoked via `env.ASSETS.fetch('/index.html')` without `run_worker_first`. Configured `wrangler.json` `assets.run_worker_first: ["/", "/activate", "/api/*"]` and fetched `new URL('/', req.url)` directly so `GET /activate` serves HTTP `200` with `Referrer-Policy: no-referrer` and zero redirect.

---

## 4. Security Verification Evidence

- **Automated Security & Functional Tests (`npm test`)**: **115 PASSED | 0 FAILED** across all 6 test suites (`22` Phase 1.1 + `11` Phase 2 + `22` Phase 2.1 + `23` Phase 2.2 + `15` Phase 2.3 + `22` Phase 3).
- **Live `wrangler dev` + Local D1 E2E Probe**: Verified live `/activate` (`200`, non-redirected, `Referrer-Policy: no-referrer`), idempotency (`200` replay, `422` conflict), resend supersession (`410` old token), revocation (`410`), 3-way simultaneous activation concurrency race (`1 x 200`, `2 x 409`), activated Company Admin `/api/v1/tenant/profile` (`200`), cross-tenant `X-Tenant-ID` block (`403`), owner escalation block (`403`), live D1 rows (`token_hash` len 64, `used_users = 1`, `version = 2`, `audit_count = 43`, `rl_count = 8`), `429` rate limits, and `ENVIRONMENT=production` live omission of `devActivationPreview`.
- **Static Secret & Hygiene Scan**: Confirmed zero hardcoded credentials, zero raw token logging, clean `git status` in `rcl-hr-main` (`dedb51f`), and untouched `main` branch (`d8e865b`).

---

## 5. Remaining Risks & Production Deployment Prerequisites

| ID | Severity | Description & Mitigation / Operational Action |
| :--- | :--- | :--- |
| **P3-OPS-01** | **Low (Operational Config)** | Email delivery uses the `src/lib/email.js` webhook adapter (`EMAIL_WEBHOOK_URL` requiring `https://` outside dev + optional `EMAIL_API_KEY`, `EMAIL_PROVIDER`, `EMAIL_WEBHOOK_TIMEOUT_MS`). Until configured in Cloudflare production bindings, invitation emails are honestly reported as `unavailable` (no fake send claims; `devActivationPreview` omitted in production). Configure an authenticated transactional email relay webhook before production invitations. |
| **P3-INFO-01** | **Informational** | `rate_limits` relies on single-database Cloudflare D1 counters. D1 is strongly consistent at the primary DB layer, though under high multi-region edge burst traffic Cloudflare WAF/Rate Limiting rules at the zone edge provide additional volumetric DDoS protection prior to Worker invocation. |
| **P3-OPS-02** | **Low (Operational Hygiene)** | Periodic cleanup of expired rows in `rate_limits` and historical `user_sessions` / expired `tenant_invitations` should be scheduled once Phase 7 Cron automation is implemented. |
