# OneClick SaaS Studio — Phase 2.3 Security & Validation Remediation Report

**Date**: 2026-11-28  
**Branch**: `feature/phase2-3-remediation` (branched from `feature/phase2-2-remediation` @ `e946a74`)  
**Repository**: `https://github.com/oneclicksolutiononline-max/studio.git`  

---

## 🏛️ Final Status

**Phase 2.3 Security & Validation Remediation Completed** — all actionable audit findings (`A2-01` through `A2-07`) fixed, migration tracking root cause verified cleanly on a disposable D1 instance, **93/93 automated tests** passing, and live local Cloudflare Worker + D1 runtime probes verified.

> **Phase 3 remains blocked until the Phase 2.3 independent audit is completed and approved.**

---

## 1. Summary Table of Findings

| Finding | Severity | Status | Exact Files Modified |
|---|---|---|---|
| **A2-01** | HIGH | **FIXED & VERIFIED** | `src/lib/jwt.js`, `src/middleware/auth.js`, `src/routes/auth.js` |
| **A2-02** | MEDIUM | **FIXED & VERIFIED** | `src/lib/validation.js`, `src/routes/owner.js` |
| **A2-03** | MEDIUM | **FIXED & VERIFIED** | `src/lib/cors.js` |
| **A2-04** | MEDIUM | **FIXED & VERIFIED** | `src/lib/validation.js`, `src/routes/owner.js` |
| **A2-05** | LOW | **FIXED & VERIFIED** | `src/lib/pricing.js`, `src/lib/validation.js` |
| **A2-06** | LOW | **FIXED & VERIFIED** | `scripts/seed_dev.js` |
| **A2-07** | LOW | **FIXED & VERIFIED** | `src/routes/owner.js` |
| **Migration Tracking** | INFO | **INVESTIGATED & VERIFIED** | None modified (`0001`–`0003` verified clean via disposable D1) |

---

## 2. Detailed Remediation Breakdown

### `A2-01` (HIGH) — JWT Secret Fail-Closed Production Security
- **Files Modified**: `src/lib/jwt.js`, `src/middleware/auth.js`, `src/routes/auth.js`
- **Root Cause**: `authenticate()` (`src/middleware/auth.js:33`) and `handleLogin()` (`src/routes/auth.js:107`) fell back unconditionally to `'dev-secret-oneclick-saas-platform-2026-key'` even when `env.ENVIRONMENT !== 'development'`.
- **Fix**: Added `resolveJwtSecret(env)` and `JwtConfigError` in `src/lib/jwt.js`. Uses Worker `env.ENVIRONMENT` exclusively (ignoring client headers):
  - Outside `env.ENVIRONMENT === 'development'`, missing `env.JWT_SECRET` OR configuring the known `DEV_FALLBACK_JWT_SECRET` throws `JwtConfigError`.
  - Both `handleLogin()` (before any session insert or token generation) and `authenticate()` fail closed with HTTP `500 AUTH_CONFIGURATION_ERROR` without logging or returning secrets.
- **Tests**: 4 dedicated tests in `test/phase2_3_remediation.test.js` covering prod+missing secret (with `X-Environment: development` spoof attempt), prod+default secret rejection, prod+valid secret, dev fallback, wrong secret, and zero session creation.
- **Runtime Evidence (`wrangler dev`)**: `ENVIRONMENT:production` (port `8794`) returned `500` on both login and owner routes; `ENVIRONMENT:production` + `JWT_SECRET` (port `8795`) succeeded `200`/`200`.
- **Remaining Limitations**: None for Worker env binding; operators must ensure `JWT_SECRET` is configured via Wrangler Secrets prior to production deployment.

### `A2-02` (MEDIUM) — Validate Database Enum Values Before Writes
- **Files Modified**: `src/lib/validation.js`, `src/routes/owner.js`
- **Root Cause**: DB `CHECK`-constrained enums (`taxType`, `employeeBillingMethod`, `subscriptionType`, `agreementStatus`, plus `discountType`, `billingCycle`, `additionalSeatPolicy`) bypassed strict type/case/allowlist validation on `POST`/`PUT`, triggering uncaught `SQLITE_CONSTRAINT_CHECK` `500` crashes in `handleCreateTenant()`.
- **Fix**: Added `validateEnum()` in `src/lib/validation.js` enforcing string types, exact case-sensitive allowlists (`CGST_SGST|IGST|EXEMPT`, `per_employee|tiered|fixed_included`, `standard|custom|enterprise`, `not_required|pending|signed|verified`, etc.) when present on both `POST` and `PUT`, plus `SQLITE_CONSTRAINT_CHECK` defense-in-depth catch in `src/routes/owner.js`.
- **Tests**: Tested every enum (`taxType`, `employeeBillingMethod`, `subscriptionType`, `agreementStatus`) with valid values, invalid strings, `""`, `"   "`, `null`, numbers, objects, arrays, and mixed-case variants on both `POST` and `PUT`, asserting `400 VALIDATION_ERROR` and unchanged D1 row counts.
- **Runtime Evidence**: Live `POST` & `PUT` enum probes on `wrangler dev --port 8796` all returned `400 VALIDATION_ERROR` (0 `500` responses).
- **Remaining Limitations**: None.

### `A2-03` (MEDIUM) — CORS Preflight Configuration
- **Files Modified**: `src/lib/cors.js`
- **Root Cause**: `handlePreflight()` omitted `PUT` from `Access-Control-Allow-Methods` and `X-Idempotency-Key` from `Access-Control-Allow-Headers`.
- **Fix**: Updated `Access-Control-Allow-Methods` to `'GET, POST, PUT, PATCH, DELETE, OPTIONS'` and `Access-Control-Allow-Headers` to `'Content-Type, Authorization, X-Tenant-Context, X-Tenant-Id, X-Idempotency-Key'`, preserving strict `isOriginAllowed()` checks and `Vary: Origin`.
- **Tests**: Unit preflight checks for allowed origin, disallowed origin (`403`), `PUT` method, `X-Idempotency-Key`, and `Authorization`.
- **Runtime Evidence**: Live `OPTIONS /api/v1/owner/tenants/:id` returned `204` with `PUT` & `X-Idempotency-Key` headers; disallowed origin returned `403`; actual `PUT` from approved origin returned `200`.
- **Remaining Limitations**: None.

### `A2-04` (MEDIUM) — Payload Normalization & Idempotency Consistency
- **Files Modified**: `src/lib/validation.js`, `src/routes/owner.js`
- **Root Cause**: Duplicate `products`/`modules` collided inside `db.batch()` returning `409 DUPLICATE_RECORD`; optional dates weren't trimmed/validated consistently; conflicting `X-Idempotency-Key` header vs `body.idempotencyKey` silently favored header.
- **Fix**:
  - Rejected duplicate `productKey` (`products`) and `(productKey, moduleKey)` (`modules`) in `validateOnboardingPayload()` with `400 VALIDATION_ERROR` (and validated array types).
  - Added `validateOptionalDate()` trimming whitespace (`' 2026-01-15 '` -> `'2026-01-15'`), normalizing empty/whitespace/`null` to `null`, and validating calendar dates cleanly.
  - Updated `handleCreateTenant()` to validate both `x-idempotency-key` and `body.idempotencyKey` when both are provided and reject mismatches with `400 INVALID_IDEMPOTENCY_KEY`.
- **Tests & Runtime Evidence**: Covered duplicate products/modules (`400`), reordered arrays (`200` replay), optional date spaces/empty/invalid, header-only, body-only, matching, conflicting (`400`), and different-payload (`422`) probes in both `phase2_3_remediation.test.js` and live `wrangler dev`.
- **Remaining Limitations**: Note `allowDuplicateName` flag on `POST` remains an explicit collision bypass boolean rather than a domain column stored in `normalized`.

### `A2-05` (LOW) — Strict Subscription Start Date Validation
- **Files Modified**: `src/lib/pricing.js`, `src/lib/validation.js`
- **Root Cause**: `computeRenewalDate()` fell back to `Date.now()` on invalid start dates and `validation.js` stored invalid date strings.
- **Fix**: Implemented `parseStrictIsoDate()` requiring trimmed `YYYY-MM-DD` and real UTC calendar validity (accounting for leap years & month lengths). Rejects `'2026-02-30'`, `'2025-02-29'`, `'2026-13-01'`, `'2026-00-10'`, `'not-a-date'`, etc. with `400 VALIDATION_ERROR`; `computeRenewalDate()` throws explicitly on invalid dates. Also validates `billingStartDate` and explicit `renewalDate` consistency across `commercial` and `subscription`.
- **Tests & Runtime Evidence**: Verified `' 2024-02-29 '` leap date -> `201` (`renewal_date: '2024-03-01'`) and invalid dates -> `400` in unit tests and live `wrangler dev`.
- **Remaining Limitations**: None.

### `A2-06` (LOW) — Development Seed Script Production Safety
- **Files Modified**: `scripts/seed_dev.js`
- **Root Cause**: Lacked production refusal check, explicit dev confirmation gate, mandatory `OWNER_PASSWORD` enforcement, and generated a random fallback password printing it to stdout.
- **Fix**: Added `generateDevSeedSql(envMap, argv)` requiring non-production env (`NODE_ENV`, `ENVIRONMENT`, `CF_PAGES_BRANCH`, `--prod` checked), explicit `ENVIRONMENT=development` + `DEV_SEED_CONFIRM=true` (or `--confirm-dev`), and `OWNER_PASSWORD` >= 12 chars without ever printing passwords/secrets.
- **Tests & Runtime Evidence**: Unit tests + live CLI checks verified exit code `1` for prod mode (`NODE_ENV=production` / `ENVIRONMENT=production`), unconfirmed dev, and missing password; exit code `0` for confirmed dev with zero plaintext password in stdout.
- **Remaining Limitations**: Script intentionally generates SQL for operator execution rather than writing directly to remote D1.

### `A2-07` (LOW) — Soft-Deleted Tenant Status Update Guard
- **Files Modified**: `src/routes/owner.js`
- **Root Cause**: `handleUpdateTenantStatus` selected `WHERE id = ?` without filtering `deleted_at IS NULL`.
- **Fix**: Updated query to `SELECT id, status FROM tenants WHERE id = ? AND deleted_at IS NULL`, returning `404 NOT_FOUND` on soft-deleted tenants with zero DB/audit mutations.
- **Tests & Runtime Evidence**: Unit regression test + live `wrangler dev` + local D1 soft-delete confirmed active `PATCH` -> `200`, soft-deleted `PATCH` -> `404`.
- **Remaining Limitations**: Note `PATCH /status` continues to update `tenants.status` while `tenant_subscription_configurations.status` manages contractual subscription state independently (same behavior preserved cleanly).

### Migration Tracking Investigation (`INFO`)
- **Files Modified**: None (`0001_phase1_foundation.sql`, `0002_phase2_company_onboarding.sql`, `0003_phase2_constraints.sql` untouched).
- **Root Cause**: Querying `.wrangler\state\v3\d1` `d1_migrations` returned `results: []`, confirming that earlier local setup applied `0001`–`0003` SQL directly via `wrangler d1 execute --file` rather than `wrangler d1 migrations apply --local`, leaving Wrangler's tracking table empty despite all tables/indexes being present.
- **Resolution & Evidence**: Tested `npx wrangler d1 migrations apply oneclick-saas-db --local --persist-to <disposable_dir>` on a fresh disposable SQLite D1 store: `0001` (`23` queries), `0002` (`28` queries), and `0003` (`4` queries) applied sequentially with zero errors and registered `[1, 2, 3]` cleanly in `d1_migrations` (`wrangler d1 migrations list` -> `No migrations to apply!`). Production/remote environments must exclusively use `wrangler d1 migrations apply`.

---

## 3. Full Verification Summary

- **Automated Test Suites (`npm test`) — 93 PASSED | 0 FAILED** *(Simulated `node:sqlite` + production `src/`)*:
  - Phase 1.1 (`test/run_all_tests.js`): **22 PASSED | 0 FAILED**
  - Phase 2 (`test/phase2_onboarding.test.js`): **11 PASSED | 0 FAILED**
  - Phase 2.1 (`test/phase2_1_remediation.test.js`): **22 PASSED | 0 FAILED**
  - Phase 2.2 (`test/phase2_2_remediation.test.js`): **23 PASSED | 0 FAILED**
  - Phase 2.3 (`test/phase2_3_remediation.test.js`): **15 PASSED | 0 FAILED** *(New)*
- **Live Local Cloudflare Worker & Local D1 Probes (`wrangler dev`)**:
  - `ENVIRONMENT:production` (no `JWT_SECRET`, port `8794`) -> login `500`, owner API `500`
  - `ENVIRONMENT:production` (valid `JWT_SECRET`, port `8795`) -> login `200`, owner API `200`
  - `development` (port `8796`) -> enum failures `400`, CORS `OPTIONS` `204` (`PUT` + `X-Idempotency-Key`) / bad origin `403` / `PUT` `200`, duplicate product `400`, header/body idempotency conflict `400`, invalid calendar date `400`, leap date `2024-02-29` `201`, soft-deleted `PATCH /status` `404`
- **Wrangler Bundle Dry-Run (`npx wrangler deploy --dry-run`)**: `Total Upload: 172.80 KiB / gzip: 33.39 KiB`, 3 static assets, 0 errors.
- **Untouched Repositories**: `main` unchanged (`d8e865b`); `rcl-hr-main` clean (`dedb51f`).
