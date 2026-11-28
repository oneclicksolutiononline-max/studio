# Changelog — OneClick SaaS Platform

All notable changes to the OneClick SaaS Platform (`oneclick-saas-platform` / `studio`) are documented in this file.

---

## [Phase 3.1 Final Hardening & Audit Remediation] — 2026-11-28

### Security & Fixes
- **P3-AUD-01 (Existing Account Protection & Verified Linking)**: Blocked silent password resets on `POST /api/v1/admin/activate` (`409 EXISTING_ACCOUNT_LINK_REQUIRED`) and blocked Platform Owner invites upfront (`409 ACCOUNT_CONFLICT`). Added explicit `POST /api/v1/admin/invitations/link` (`handleLinkExistingAdminAccount`) requiring existing-password or matching non-owner session verification, preserving `password_hash`, `user_sessions`, and cross-tenant roles while blocking same-tenant role elevation (`409 MEMBERSHIP_ALREADY_EXISTS`).
- **P3-AUD-02 (Expiry Enforcement on Revoke)**: Updated `handleRevokeAdminInvitation` in `src/routes/owner_invitations.js` to verify `Date.parse(inv.expires_at) <= Date.now()`, materialize stale `pending` rows cleanly as `expired` (`ADMIN_INVITATION_EXPIRED`), reject with `409 INVITATION_EXPIRED`, guard revoke updates with `datetime(expires_at) > datetime(?)`, and harden resend/payload bounds.
- **P3-AUD-03 & P3-AUD-03B (Fail-Closed Rate Limits & Bounded Cleanup)**: Consolidated `getTrustedClientIp()` (`CF-Connecting-IP` only), configured `checkRateLimit` in `src/lib/rate_limit.js` to fail closed (`503 SECURITY_INFRASTRUCTURE_UNAVAILABLE`) outside `development` when `rate_limits` is missing, added `cleanupExpiredRateLimits()`, and wired Cloudflare Cron cleanup (`"0 */6 * * *"` in `wrangler.json` -> `scheduled()` in `src/index.js`).
- **P3-AUD-04 (UI Error State & Linking Flow)**: Restored original button labels and disabled states on errors in `public/app.js`, prevented duplicate clicks with `state.invActionInFlight`, preserved revoke input reason on errors, added `/activate` verified linking form (`#form_link_existing_admin`), and added mobile rules in `public/styles.css`.
- **P3-AUD-05 & P3-AUD-06 (Webhook HTTPS/Timeout & Canonical Docs)**: Added `validateWebhookUrl()` requiring HTTPS outside development, `AbortController` timeout (`EMAIL_WEBHOOK_TIMEOUT_MS`), blank API key validation, sanitized error responses in `src/lib/email.js`, and standardized `EMAIL_WEBHOOK_URL`/`EMAIL_API_KEY`/`EMAIL_PROVIDER` across reports.
- **Tests & Verification**: Added 16 Phase 3.1 hardening & UI DOM tests in `test/phase3_1_hardening.test.js` (`131/131` total passing tests), live `wrangler dev` dev/prod/missing-table probes, disposable D1 migration & cleanup checks, and `wrangler deploy --dry-run`.

---

## [Phase 3 Company Admin Activation, Identity, Membership & Tenant Access] — 2026-11-28

### Added & Hardened
- **Database Migration (`migrations/0004_phase3_admin_activation.sql`)**: Extended `tenant_invitations` with additive lifecycle/delivery/idempotency/audit columns (`invitation_type`, `status`, `delivery_status`, `resend_count`, `superseded_at`, `superseded_by_invitation_id`, `revoked_*`, `activated_user_id`, `idempotency_key`, `request_hash`), added DB partial unique constraints `idx_invites_one_active_initial`, `idx_memberships_one_primary_admin`, `idx_invites_idem_key`, and created D1-backed `rate_limits` table.
- **Owner Invitation Lifecycle APIs (`src/routes/owner_invitations.js`)**: Implemented `GET /api/v1/owner/tenants/:tenantId/admin-activation`, `POST .../admin-invitations` (strict idempotency key + SHA-256 `request_hash`), `POST .../resend` (atomically supersedes prior active token), and `POST .../revoke`, guarded by `authenticate` + `requirePlatformOwner`.
- **Public Token Validation & Atomic Activation APIs (`src/routes/admin_activation.js`)**: Implemented `POST /api/v1/admin/invitations/validate` and `POST /api/v1/admin/activate` using 256-bit CSPRNG SHA-256 hashed single-use tokens, strict input allowlists (`token`, `password`, `confirmPassword`), strong password checks (`validateAdminPassword`), and atomic D1 `batch()` execution (`platform_users` -> conditional `tenant_invitations` -> `COALESCE` NULL-guarded `tenant_memberships` -> `seat_limits.used_users` -> `tenant_admin_contacts` -> `audit_logs`).
- **Rate Limiting & Email Delivery (`src/lib/rate_limit.js`, `src/lib/email.js`, `src/routes/auth.js`)**: Added atomic D1 counters (`checkRateLimit`) across invitation, validation, activation, and login endpoints; added `deliverInvitationEmail()` returning `'unavailable'` when unconfigured (dev link preview strictly restricted to `ENVIRONMENT === 'development'`).
- **Routing & Fragment Security (`wrangler.json`, `src/index.js`, `public/index.html`, `public/app.js`, `public/styles.css`)**: Added `assets.run_worker_first` + direct `env.ASSETS.fetch('/')` for `/activate` (eliminating `/index.html` 307 redirect) with `Referrer-Policy: no-referrer`, immediate `history.replaceState` URL hash scrubbing, Owner `Admin Activation` tab UI, and complete multi-state `/activate` page with password strength meter.
- **Verification & Documentation**: Added 22 tests in `test/phase3_admin_activation.test.js` (`115/115` total passing tests), verified disposable `0001..0004` migrations, `npx wrangler deploy --dry-run`, live `wrangler dev` + D1 E2E probes in both `development` and `production` modes, and wrote `PHASE3_IMPLEMENTATION_PLAN.md`, `PHASE3_IMPLEMENTATION_REPORT.md`, and `PHASE3_SECURITY_REVIEW.md`.

---

## [Phase 2.3 Security & Validation Remediation] — 2026-11-28

### Security & Fixes
- **A2-01 (Fail-Closed JWT Secret)**: Added shared `resolveJwtSecret()` in `src/lib/jwt.js` used by both `src/middleware/auth.js` and `src/routes/auth.js`; fails closed (`500 AUTH_CONFIGURATION_ERROR`) whenever `ENVIRONMENT !== 'development'` and `JWT_SECRET` is missing or equals the dev fallback.
- **A2-02 (Pre-DB Enum Validation)**: Validated `taxType`, `employeeBillingMethod`, `subscriptionType`, `agreementStatus`, `discountType`, `billingCycle`, `subscriptionStatus`, and `additionalSeatPolicy` strictly in `src/lib/validation.js` before any DB write, plus added `SQLITE_CONSTRAINT_CHECK` handling in `handleCreateTenant()` (`src/routes/owner.js`).
- **A2-03 (CORS Preflight)**: Added `PUT` to `Access-Control-Allow-Methods` and `X-Idempotency-Key` to `Access-Control-Allow-Headers` in `src/lib/cors.js`.
- **A2-04 & A2-05 (Normalization, Conflicts & Dates)**: Rejected duplicate `products`/`modules` as `400 VALIDATION_ERROR`; rejected conflicting `X-Idempotency-Key` header vs `body.idempotencyKey` with `400 INVALID_IDEMPOTENCY_KEY`; implemented `parseStrictIsoDate()` and `validateOptionalDate()` trimming optional dates and rejecting impossible/malformed calendar dates (such as `2026-02-30` or `2025-02-29`).
- **A2-06 (`seed_dev.js` Production Guard)**: Refused production/unconfirmed execution and missing `OWNER_PASSWORD` without fallback generation or secret output.
- **A2-07 (Soft-Deleted Tenant Status Guard)**: Added `AND deleted_at IS NULL` in `handleUpdateTenantStatus()` (`404 NOT_FOUND`).
- **Tests**: Added 15 tests in `test/phase2_3_remediation.test.js` (`93/93` total passing) + live `wrangler dev`, local D1, disposable migration apply, and `seed_dev` CLI verification.

---

## [Phase 2.2 Security & Billing Remediation] — 2026-11-28

### Security & Fixes
- **R2-01 (Legacy Bypass & Credential Removal)**: Removed `handleLegacyFixtureTenantCreate` and `hashPassword` import from `src/routes/owner.js` (legacy/flat payloads now fail with `400 INVALID_ONBOARDING_PAYLOAD`, zero auto-created `company_admin` accounts). Removed hardcoded credentials from `src/routes/tenant.js` and `scripts/seed_dev.js`; updated `test/run_all_tests.js` to structured Phase 2 payloads.
- **R2-02 (Idempotency Key Validation)**: Enforced pre-DB string & regex validation (`^[A-Za-z0-9_-]{1,128}$`) on `x-idempotency-key` and `body.idempotencyKey`, rejecting malformed/non-string values with `400 INVALID_IDEMPOTENCY_KEY`.
- **R2-03 (Billing Cycle Synchronization)**: Validated consistency between `commercial.billingCycle` and `subscription.billingCycle` in `src/lib/validation.js` and synchronized updates atomically across both tables on partial `PUT`.
- **R2-04 (Canonical Payload Hashing)**: Added `canonicalJson()` in `src/lib/crypto.js` and deterministic sorting of `products`, `modules`, and `documents.categories` prior to SHA-256 `request_hash` generation.
- **R2-05 (Explicit Custom Cycle Billing)**: Added validated integer `customCycleDays` (`1..1095`), 30-day standard month integer proration, `computeRenewalDate()`, `monthlyEquivalentMinor` in `src/lib/pricing.js`, safe validation fallback (`safeMajor`) in `src/lib/validation.js`, and UI controls/display in `public/app.js`.
- **Tests**: Added 23 tests in `test/phase2_2_remediation.test.js`; updated `package.json` `"test"` script (78/78 passing) + live `wrangler dev` & D1 verified.

---

## [Phase 2.1 Security & Data Integrity Remediation] — 2026-11-28

### Fixed & Hardened
- **P2-01 & P2-07 (Pricing & Numeric Safety)**: Rejected negative rates/fees/discounts and out-of-range tax/discount percentages (`0..100`) in `src/lib/validation.js` and `src/lib/pricing.js`; added `Number.isSafeInteger` overflow checks, `MAX_SAFE_MINOR_INPUT`, and explicit `CYCLE_MULTIPLIERS`.
- **P2-02 & P2-03 (Atomic PUT Updates & Edit Hydration)**: Fixed `handleUpdateTenant` in `src/routes/owner.js` to persist `tenant_subscription_configurations` and `tenant_settings.currency` atomically, preserve omitted fields via `existing` merge in `validation.js`, and hydrated all 8 sections (`products`, `modules`, `subscription`, `documents`, `commercial`, `limits`, `adminContact`, `company`) in `public/app.js` Edit flow.
- **P2-04 (DB-Level GSTIN Uniqueness)**: Created `migrations/0003_phase2_constraints.sql` adding partial unique index `idx_tenants_gst_unique ON tenants(UPPER(TRIM(gst_number)))`.
- **P2-05 (Idempotency Request Hash & Race Handling)**: Stored SHA-256 `request_hash` in `tenant_onboarding_records`; mismatched payload replays return `422 IDEMPOTENCY_KEY_REUSED`; concurrent constraint collisions replay the winner cleanly.
- **P2-06 (Limit Reduction Guard)**: Lowering `purchasedEmployees`/`purchasedUsers` below active usage returns `409 LIMIT_BELOW_CURRENT_USAGE` cleanly without mutating any data.
- **P2-08 (UI Double-Submit Lock)**: Added `state.isSubmitting` lock and disabled/loading states on submission buttons in `public/app.js`.
- **P2-10 (Audit Old Values)**: Recorded non-sensitive `old_values` and `new_values` snapshots on `TENANT_UPDATED`.
- **Tests**: Added 22 dedicated tests in `test/phase2_1_remediation.test.js` (55/55 total passing tests) + live `wrangler dev` & local D1 verification.

---

## [Phase 2 Company Onboarding] — 2026-11-28

### Added
- **Database Migration (`migrations/0002_phase2_company_onboarding.sql`)**:
  - Extended `tenants` and `seat_limits` safely with additive columns.
  - Added `tenant_commercial_configurations`, `tenant_subscription_configurations`, `tenant_product_access`, `tenant_module_access`, `tenant_admin_contacts`, and `tenant_onboarding_records`.
- **Integer Minor-Unit Billing Engine (`src/lib/pricing.js`)**: Zero floating-point calculation using integer paise/cents and basis points (`bps`).
- **Validation & Normalization Engine (`src/lib/validation.js`)**: GSTIN, PAN, CIN, Indian Mobile, PIN code, email, company code format enforcement and rejection of password fields during Phase 2 onboarding.
- **Dynamic Onboarding Catalog (`src/lib/onboarding_config.js`)**: Product/module definitions, currencies, billing cycles, document categories.
- **Backend Endpoints (`src/routes/owner.js`, `src/index.js`)**:
  - `GET /api/v1/owner/onboarding/config`
  - `POST /api/v1/owner/tenants` (Atomic D1 `batch()` provisioning + idempotency key + duplicate protection)
  - `GET /api/v1/owner/tenants` (Search & status filtering)
  - `GET /api/v1/owner/tenants/:tenantId` (360-degree view)
  - `PUT /api/v1/owner/tenants/:tenantId` (Atomic updates)
- **Premium SaaS Studio Frontend (`public/index.html`, `public/styles.css`, `public/app.js`)**: Sidebar navigation (`Customers -> Companies -> Add Company`), 8-Step Onboarding Wizard, Live Billing Breakdown, Live Limits Preview, Company Details 7-tab page, Edit flow, and XSS-safe rendering.
- **Automated Tests (`test/phase2_onboarding.test.js`)**: 11/11 passing unit & integration tests + live `wrangler dev` + local D1 verification.

---

## [Phase 1.1 Security Remediation] — 2026-11-28

### Security & Fixes
- **SEC-02 (CORS Allowlisting)**: Added `src/lib/cors.js` with strict origin allowlist (`ALLOWED_ORIGINS`), localhost permitted only when `ENVIRONMENT === 'development'`, `Vary: Origin` header enforcement, and `403 CORS_ORIGIN_DENIED` rejection for unapproved origins.
- **SEC-03 (Strict JWT Validation)**: Hardened `src/lib/jwt.js` to enforce `HS256` algorithm allowlist (rejecting `alg: none` / `RS256`), mandatory `exp`, `nbf`, `iss`, `aud`, and required `sub`/`sid` claims.
- **SEC-04 (Atomic Quota & Batch Transactions)**: Added `CHECK (used_employees >= 0 AND used_employees <= purchased_employees)` and `CHECK (used_users >= 0 AND used_users <= purchased_users)` in `migrations/0001_phase1_foundation.sql`. Implemented `executeWithEmployeeQuota` using `db.batch()` in `src/lib/quota.js` and updated `src/routes/tenant.js` so quota updates and membership mutations roll back atomically on failure.
- **Health & Runtime Verification**: Added `GET /api/v1/health` endpoint and verified live local execution via `wrangler dev` and `wrangler d1 execute --local`.
- **Expanded Test Suite**: Upgraded `test/run_all_tests.js` with transactional `D1Mock.batch` (`BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK`) and 22 passing security & concurrency tests.

---

## [Phase 1 Foundation] — 2026-11-28

### Added
- **Project Foundation**: Cloudflare Workers configuration (`wrangler.json`), Node.js `package.json`, and static assets setup.
- **Database Migrations (`migrations/0001_phase1_foundation.sql`)**: 9 foundational tables for Phase 1:
  - `platform_users`
  - `system_settings`
  - `tenants`
  - `tenant_settings`
  - `tenant_memberships`
  - `tenant_invitations`
  - `user_sessions`
  - `seat_limits`
  - `audit_logs`
- **WebCrypto Cryptographic Engine (`src/lib/crypto.js`)**: PBKDF2-HMAC-SHA256 password hashing (100,000 rounds, 16-byte random salt), timing-safe verification, high-entropy tokens, UUIDv4.
- **Stateless JWT Engine (`src/lib/jwt.js`)**: WebCrypto HMAC-SHA256 JWT signing and verification with 15-minute TTL.
- **D1 Database Query Helper (`src/lib/db.js`)**: Parameterized query wrappers eliminating SQL injection.
- **Real-Time Session Revocation Middleware (`src/middleware/auth.js`)**: Validates token against `user_sessions.is_revoked`, instantly revoking access on logout or account suspension.
- **The 8-Step Server-Side Tenant Context Resolution Engine (`src/middleware/tenant.js`)**: Derives tenant context strictly from verified `tenant_memberships`, blocking IDOR and cross-tenant access.
- **Role-Based Access Control (`src/middleware/rbac.js`)**: Guards for Platform Owner (`requirePlatformOwner`) and tenant roles/permissions.
- **Concurrency-Safe Atomic Quota Engine (`src/lib/quota.js`)**: Atomic conditional SQL increment preventing 99/100 limit overruns with compensating rollback.
- **Immutable Security Audit Logger (`src/lib/audit.js`)**: Non-repudiable audit trails for authentication, tenant onboarding, status changes, and member mutations.
- **API Endpoints**:
  - `POST /api/v1/auth/login`
  - `POST /api/v1/auth/logout`
  - `GET /api/v1/auth/me`
  - `GET /api/v1/owner/tenants`
  - `POST /api/v1/owner/tenants`
  - `PATCH /api/v1/owner/tenants/:id/status`
  - `GET /api/v1/owner/audit-logs`
  - `GET /api/v1/tenant/profile`
  - `PATCH /api/v1/tenant/settings`
  - `GET /api/v1/tenant/members`
  - `POST /api/v1/tenant/members`
  - `DELETE /api/v1/tenant/members/:id`
- **Frontend Foundation (`public/index.html`)**: Responsive SaaS Studio dashboard with Platform Owner view, Company Admin view, Live Quota progress bar, and Member management.
- **Automated Test Suite (`test/run_all_tests.js`)**: 15 passing unit and integration tests executing against an in-memory SQLite D1 adapter.
