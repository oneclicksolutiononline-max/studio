# OneClick SaaS Platform — Phase 2.2 Independent Security & Billing Audit

**Audit Date**: 2026-11-28  
**Target Branch**: `feature/phase2-2-remediation` (`e946a741ac1ef9e8278750b21584c767e5ab32a1`)  
**Base Branch**: `feature/phase2-1-remediation` (`2fca4f2c89f51e23278750b21584c767e5ab32a1`)  
**Repository**: `c:\Users\aghug\Desktop\oneclick ai\oneclick-saas-platform` (`https://github.com/oneclicksolutiononline-max/studio.git`)  
**Audit Scope**: Strict read-only code, database migration, automated suite, security boundary, and live local `wrangler dev` + D1 adversarial audit. Zero application code modified, zero commits or pushes performed.

---

## Executive Verdict

**APPROVED WITH CONDITIONS**

All five targeted Phase 2.2 remediations (`R2-01` through `R2-05`) are implemented and independently verified across **78 passing automated tests** (`22 + 11 + 22 + 23`), repository-wide secret/legacy scans, live `wrangler dev` HTTP runtime probes, and real local Cloudflare D1 queries. No legacy auto-admin bypass or hardcoded user password remains reachable.

However, strict adversarial testing beyond the developer test suite identified **1 HIGH**, **3 MEDIUM**, **2 LOW**, and **1 INFO** findings—notably a missing fail-closed `ENVIRONMENT === 'production'` guard on the hardcoded `JWT_SECRET` dev fallback (`A2-01`), unhandled HTTP `500` Worker crashes caused by unvalidated database `CHECK` enum fields on `POST /api/v1/owner/tenants` (`A2-02`), and missing `PUT` / `X-Idempotency-Key` entries in CORS preflight headers (`A2-03`)—plus **4 unresolved commercial billing decisions** that must be signed off before Phase 4 billing/invoicing.

---

## 1. Branch, Git Integrity & Scope Verification

| Check | Status | Observed Evidence |
|---|---|---|
| Current Branch | **VERIFIED** | `feature/phase2-2-remediation` |
| Exact HEAD Commit | **VERIFIED** | `e946a741ac1ef9e8278750b21584c767e5ab32a1` |
| Ancestry from Phase 2.1 | **VERIFIED** | `git merge-base feature/phase2-2-remediation feature/phase2-1-remediation` = `2fca4f2c89f51e23278750b21584c767e5ab32a1` |
| `main` Branch Untouched | **VERIFIED** | `main` remains at `d8e865b7b213172f97ea1e2fc9c788a725f97166` |
| `rcl-hr-main` Repository | **VERIFIED** | Clean working tree (`git status -s` empty, HEAD `dedb51f`) |
| Production Deployments / Phase 3 | **VERIFIED** | Zero deployments, zero migrations added (`0001`–`0003` untouched), zero Phase 3 invitation/invoice/payment routes added |
| Diff (`2fca4f2..e946a74`) | **VERIFIED** | 14 scoped files changed (`+733 / -166`): `CHANGELOG.md`, `IMPLEMENTATION_PROGRESS.md`, `PHASE2_2_REMEDIATION_REPORT.md`, `package.json`, `public/app.js`, `scripts/seed_dev.js`, `src/lib/crypto.js`, `src/lib/pricing.js`, `src/lib/validation.js`, `src/routes/owner.js`, `src/routes/tenant.js`, `test/phase2_1_remediation.test.js`, `test/phase2_2_remediation.test.js`, `test/run_all_tests.js` |

---

## 2. R2-01 to R2-05 Independent Verification Matrix

| ID | Target Remediation | Independent Verdict | Key Verification Evidence |
|---|---|---|---|
| **R2-01** | Legacy auto-admin removal & password hygiene | **VERIFIED** | Full non-markdown `git ls-files` scan found zero occurrences of `handleLegacyFixtureTenantCreate`, `Admin@OneClick2026!`, `Member@OneClick2026!`, `Owner@OneClick2026!` in runtime source (`src/`, `scripts/`, `public/`, `migrations/`). Live `POST /api/v1/owner/tenants` rejected flat object, `[]`, `"hello"`, and `null` with `400 INVALID_ONBOARDING_PAYLOAD`. Direct local D1 query confirmed `tenant_memberships` count = `0` across all 12 audit-created tenants. `src/routes/tenant.js:140` uses `hashPassword(randomToken(32))`; `scripts/seed_dev.js:9` uses `process.env.OWNER_PASSWORD \|\| randomToken(16)`. |
| **R2-02** | Idempotency key type & format validation | **VERIFIED** | `src/routes/owner.js:117-138` validates `x-idempotency-key` or `body.idempotencyKey` before any DB query against `typeof === 'string'` and `/^[A-Za-z0-9_-]{1,128}$/`. Live HTTP probes rejected `""`, `"   "`, `129` chars, `$`, emoji, `/`, `{}`, `[]`, `12345`, `true`, `null` with `400 INVALID_IDEMPOTENCY_KEY`; `128` chars -> `201`. Missing key creates tenant safely (`request_hash: null`). 3 concurrent identical HTTP calls produced `201:new, 200:replay, 200:replay`; 2 concurrent conflicting calls produced `201:ok, 422:IDEMPOTENCY_KEY_REUSED`. |
| **R2-03** | Commercial & subscription billing cycle sync | **VERIFIED** | `src/lib/validation.js:211-220` rejects explicit `commercial.billingCycle !== subscription.billingCycle` with `400 VALIDATION_ERROR` and syncs both tables atomically inside `handleUpdateTenant` across all 5 cycles (`monthly`, `quarterly`, `half_yearly`, `yearly`, `custom`), recalculating `renewalDate` and `estimated_*` totals while preserving omitted fields. |
| **R2-04** | Canonical payload hashing | **VERIFIED** | `canonicalJson()` (`src/lib/crypto.js:113-130`) sorts object keys recursively, omitting `undefined` keys and normalizing missing/null into `null` consistently on scalar strings (`gstNumber: undefined` vs `gstNumber: null` replayed `200`, spoofed `requestHash` ignored, extra unknown top-level keys stripped). *Minor deduplication & date-trimming gaps noted in `A2-04` below.* |
| **R2-05** | Custom billing cycle model & UI | **VERIFIED** | Integer bounds `MIN_CUSTOM_CYCLE_DAYS = 1` to `MAX_CUSTOM_CYCLE_DAYS = 1095`, 30-day integer proration (`Math.round((monthlyMinor * customCycleDays) / 30)`), `computeRenewalDate`, and `monthlyEquivalentMinor` verified analytically and live (`45d`: `177000` cycle vs `118000` monthly equiv; `1095d` on `2024-02-29`: `430700` total, renewal `2027-02-28`). UI (`public/app.js`) `computePreviewBilling` matches backend arithmetic and separates Cycle Total vs Monthly Equivalent. *Commercial ambiguities require business sign-off before Phase 4.* |

---

## 3. Audit Findings

### Finding `A2-01` — HIGH
- **Title**: Hardcoded `JWT_SECRET` Fallback Lacks Fail-Closed Guard in Production
- **Severity**: **HIGH**
- **File & Line**:
  - `src/middleware/auth.js:33` (`const secret = env.JWT_SECRET || 'dev-secret-oneclick-saas-platform-2026-key';`)
  - `src/routes/auth.js:107` (`const secret = env.JWT_SECRET || 'dev-secret-oneclick-saas-platform-2026-key';`)
- **Description**: Both JWT signing and verification fall back unconditionally to the hardcoded repository literal `'dev-secret-oneclick-saas-platform-2026-key'` even when `env.ENVIRONMENT === 'production'`.
- **Exploit / Failure Scenario**: If deployed to Cloudflare Workers without setting the `JWT_SECRET` Worker Secret, an attacker knowing the public repository fallback can forge valid HS256 JWTs with `isOwner: true` for any known/leaked `user_sessions.id` (`sid`) and `platform_users.id` (`sub`).
- **Impact**: Weakens cryptographic token authentication in production deployments to a publicly known key.
- **Evidence**: Observed verbatim at `src/middleware/auth.js:33` and `src/routes/auth.js:107`; neither function checks `env.ENVIRONMENT` or throws `500`/`503` when `env.JWT_SECRET` is undefined in non-development environments.
- **Required Remediation**: Fail closed (`throw` / reject auth with `500 CONFIGURATION_ERROR`) whenever `env.ENVIRONMENT !== 'development'` and `!env.JWT_SECRET`. Keep the fallback strictly scoped to `env.ENVIRONMENT === 'development'`.

---

### Finding `A2-02` — MEDIUM
- **Title**: Unvalidated Database `CHECK`-Constrained Enum Fields Trigger Unhandled `500` Worker Crashes on `POST`
- **Severity**: **MEDIUM**
- **File & Line**:
  - `src/lib/validation.js:279, 307, 351, 373`
  - `src/routes/owner.js:384-408`
  - `migrations/0002_phase2_company_onboarding.sql:29, 51, 69, 137`
- **Description**: `validateOnboardingPayload()` validates `subscription.status`, `commercial.discountType`, and `commercial.billingCycle`, but fails to validate four other DB `CHECK`-constrained enums: `commercial.taxType` (`CGST_SGST|IGST|EXEMPT`), `commercial.employeeBillingMethod` (`per_employee|tiered|fixed_included`), `subscription.subscriptionType` (`standard|custom|enterprise`), and `documents.agreementStatus` (`not_required|pending|signed|verified`). On `POST /api/v1/owner/tenants`, `catch (err)` only inspects `UNIQUE constraint failed` (`owner.js:388`), rethrowing `SQLITE_CONSTRAINT_CHECK` into `index.js:233` (`500 INTERNAL_SERVER_ERROR`).
- **Exploit / Failure Scenario**: Any client sending `commercial.taxType: "VAT_INVALID"` or `documents.agreementStatus: "bogus_status"` crashes the Worker transaction instead of receiving `400 VALIDATION_ERROR`.
- **Impact**: Unhandled 500 responses and noisy stack traces in Worker logs; bad API validation contract.
- **Evidence**: Observed live on `wrangler dev --port 8797`:
  - `badTaxType` -> HTTP `500 INTERNAL_SERVER_ERROR` (`D1_ERROR: CHECK constraint failed: tax_type IN ('CGST_SGST', 'IGST', 'EXEMPT')`)
  - `badAgreeStatus` -> HTTP `500 INTERNAL_SERVER_ERROR` (`D1_ERROR: CHECK constraint failed: agreement_status IN ('not_required', 'pending', 'signed', 'verified')`)
- **Required Remediation**: Validate `taxType`, `employeeBillingMethod`, `subscriptionType`, and `agreementStatus` allowlists inside `validateOnboardingPayload()` and add a `SQLITE_CONSTRAINT_CHECK` catch guard on `handleCreateTenant` matching `handleUpdateTenant`.

---

### Finding `A2-03` — MEDIUM
- **Title**: CORS Preflight Omits `PUT` Method and `X-Idempotency-Key` Header
- **Severity**: **MEDIUM**
- **File & Line**: `src/lib/cors.js:51-54`
- **Description**: `handlePreflight()` responds with `Access-Control-Allow-Methods: GET, POST, PATCH, DELETE, OPTIONS` and `Access-Control-Allow-Headers: Content-Type, Authorization, X-Tenant-Context, X-Tenant-Id`. Both `PUT` (required by `PUT /api/v1/owner/tenants/:tenantId`) and `X-Idempotency-Key` (sent by `public/app.js:600` on `POST /api/v1/owner/tenants`) are absent.
- **Exploit / Failure Scenario**: Any browser client hosted on an approved separate origin in `ALLOWED_ORIGINS` attempting to edit a company (`PUT`) or create a company with `X-Idempotency-Key` fails browser CORS preflight checks.
- **Impact**: Breaks cross-origin browser onboarding and update requests despite `public/app.js` using both.
- **Evidence**: Observed live `OPTIONS /api/v1/owner/tenants/123` on `wrangler dev --port 8797`: `204`, `allowMethods= GET, POST, PATCH, DELETE, OPTIONS`, `allowHeaders= Content-Type, Authorization, X-Tenant-Context, X-Tenant-Id`.
- **Required Remediation**: Include `PUT` in `Access-Control-Allow-Methods` and `X-Idempotency-Key` in `Access-Control-Allow-Headers`.

---

### Finding `A2-04` — MEDIUM
- **Title**: `R2-04` Canonicalization / Validation Gaps: Un-deduplicated `products`/`modules` & Un-trimmed Date Strings
- **Severity**: **MEDIUM**
- **File & Line**:
  - `src/lib/validation.js:308-310, 316-340, 394-395`
  - `src/routes/owner.js:122-138, 209`
- **Description**:
  1. `documents.categories` deduplicates entries via `Set` (`validation.js:303`), whereas `normProducts` (`319-326`) and `normModules` (`331-340`) sort without deduplicating. Duplicate `productKey` entries pass validation, produce different canonical hashes, and collide inside `db.batch()` on `UNIQUE(tenant_id, product_key)`, returning a misleading `409 DUPLICATE_RECORD` ("A duplicate company record already exists").
  2. Date fields (`agreementDate`, `contractStartDate`, `contractEndDate`, `trialStartDate`, `trialEndDate`) are copied via `pick(...) || null` without `normalizeStr()` trimming (`308-310`, `394-395`), causing whitespace differences or non-string objects to affect hashing or fail later in D1.
  3. Top-level `allowDuplicateName` (`owner.js:209`) and `x-idempotency-key` header vs `body.idempotencyKey` conflicts are ignored silently (`hasHeaderKey` overrides malformed `body.idempotencyKey` without warning).
- **Evidence**: Live probe `dupProducts` (`[{ productKey: 'hrms', isEnabled: true }, { productKey: 'hrms', isEnabled: false }]`) returned `409 DUPLICATE_RECORD`; `validHdr+badBody` (`x-idempotency-key: valid_hdr_key_1` with `body.idempotencyKey: 'bad space in body'`) returned `201` silently ignoring body key.
- **Required Remediation**: Deduplicate `normProducts` (`productKey`) and `normModules` (`productKey:moduleKey`) or reject duplicates as `400 VALIDATION_ERROR`; wrap optional date fields in `normalizeStr()`; optionally reject when both header and body supply conflicting idempotency keys.

---

### Finding `A2-05` — LOW
- **Title**: Missing ISO Date Validation on `subscriptionStartDate` / `renewalDate` (Silent Fallback to `Date.now()`)
- **Severity**: **LOW**
- **File & Line**: `src/lib/pricing.js:79-89`, `src/lib/validation.js:262-277`
- **Description**: `computeRenewalDate(startDateStr, ...)` falls back silently to `Date.now()` when `Date.parse(startDateStr)` is `NaN`, while `validateOnboardingPayload()` accepts and persists the invalid string `'not-a-date'` directly into `subscription_start_date` and `start_date`.
- **Evidence**: Live probe `BDT1` with `subscriptionStartDate: 'not-a-date'` and `customCycleDays: 45` returned `201 Created`, storing `subscription_start_date = 'not-a-date'` alongside computed `renewal_date = '2027-01-12'`.
- **Required Remediation**: Enforce strict `YYYY-MM-DD` calendar date validation in `validation.js` for all start, billing, renewal, trial, and contract date inputs.

---

### Finding `A2-06` — LOW
- **Title**: `scripts/seed_dev.js` Lacks Production Environment Guard & `handleUpdateTenantStatus` Omits `deleted_at IS NULL`
- **Severity**: **LOW**
- **File & Line**: `scripts/seed_dev.js:1-29`, `src/routes/owner.js:668`
- **Description**:
  1. `scripts/seed_dev.js` outputs SQL using `process.env.OWNER_PASSWORD || randomToken(16)` (cryptographically random if unset, non-hardcoded) and does not execute against any DB directly, but lacks an explicit `if (process.env.ENVIRONMENT === 'production')` guard to prevent accidental production SQL generation.
  2. `handleUpdateTenantStatus` (`src/routes/owner.js:668`) queries `WHERE id = ?` without `AND deleted_at IS NULL` and updates `tenants.status` without updating `tenant_subscription_configurations.status`.
- **Required Remediation**: Add production-env refusal to `scripts/seed_dev.js` and add `AND deleted_at IS NULL` in `handleUpdateTenantStatus`.

---

### Finding `A2-07` — INFO
- **Title**: Local `.wrangler\state\v3\d1` Migrations Table Desync & Minor Auth/UI Polish Items
- **Severity**: **INFO**
- **File & Line**: `.wrangler\state\v3\d1`, `public/app.js:5, 258, 663`
- **Description**:
  - `npx wrangler d1 migrations list oneclick-saas-db --local` lists `0001`, `0002`, and `0003` as unapplied in `d1_migrations` even though all tables, columns (`custom_cycle_days`, `request_hash`), and `idx_tenants_gst_unique` exist in local SQLite (applied previously via `d1 execute` instead of `d1 migrations apply`).
  - `public/app.js:5` stores `saas_token` in `localStorage` for `Authorization: Bearer` headers alongside the `HttpOnly` cookie, and Step 2 UI omits a `setupFee` input while displaying `/custom` without day count in Companies List (`app.js:258`). Also `rate limiting` relies only on per-account 5-attempt lockout in `auth.js:72` (no per-IP throttling yet).

---

## 4. Database, Security & Authorization Audit Summary

- **Migrations (`0001`–`0003`)**: Additive only, foreign keys enabled, partial unique index `idx_tenants_gst_unique` verified directly in local D1: multiple `""` GSTINs allowed (`GSTN1: 201`), multiple `NULL` GSTINs allowed (`GSTN2: 201`), case-normalized duplicate `27aabcu9603r1zm` vs `27AABCU9603R1ZM` rejected cleanly (`GSTD2: 409 DUPLICATE_GSTIN`), soft-deleted reuse & limit reduction below active usage (`409 LIMIT_BELOW_CURRENT_USAGE`) verified in tests.
- **SQL Injection / XSS**: All D1 queries use bound parameters via `src/lib/db.js`. All HTML template interpolations in `public/app.js` wrap untrusted strings in `esc()` (except static numbers/config keys) alongside strict CSP headers in `src/index.js:35-38`.
- **Authorization & Isolation Live Checks (`wrangler dev`)**:
  - Unauthenticated `/api/v1/owner/tenants` -> `401`
  - Tenant `company_admin` calling `GET` or `POST` `/api/v1/owner/tenants` -> `403 PLATFORM_OWNER_REQUIRED`
  - Tenant user injecting foreign `X-Tenant-Context` -> `403 CROSS_TENANT_ACCESS_DENIED`
  - Disapproved `Origin: https://evil.example.com` -> `403 CORS_ORIGIN_DENIED`
  - Logged-out token reuse -> `401 SESSION_REVOKED`

---

## 5. Business Decisions Required (Commercial / Billing Semantics)

Before Phase 4 (Invoices & Payment Collection) — and if Phase 3 displays commercial/renewal terms in Company Admin workspaces — product owners must explicitly approve the following business rules:

1. **Custom (`365` days) vs Yearly (`12x` monthly) Discrepancy**: Under `src/lib/pricing.js:15-28, 91-101`, `yearly` charges `12x` monthly rate (`₹4,248.00` for ₹100/mo + 18% GST) for a `365`-day renewal window (`CYCLE_DEFAULT_DAYS.yearly = 365`), whereas `custom` with `365` days prorates against a `30`-day month (`365 / 30 = 12.1667x`, charging `₹4,307.00`). Confirm whether 30-day banking month proration is intentional for all custom cycles or whether `365`/`366` days should map to `12x`.
2. **Calendar Anniversary vs Fixed Day Offsets (`computeRenewalDate`)**: Currently `computeRenewalDate` adds `30/90/180/365` UTC days via `86400000` ms (`pricing.js:79-89`). Thus `'2026-01-31' + 'monthly'` = `'2026-03-02'` (skips February), `'2024-01-01' + 'yearly'` (leap year) = `'2024-12-31'`, and `'2024-02-29' + 'yearly'` = `'2025-02-28'`. Confirm whether Phase 4 invoicing renewals use fixed 30/90/180/365-day offsets or calendar-month anniversaries.
3. **`additionalCharges` Inclusion in Recurring & Monthly Equivalent**: `additionalCharges` is NOT multiplied by cycle length (`pricing.js:147`), yet IS included in `subtotalMinor`, pre-tax discount, `totalRecurringMinor`, and `monthlyEquivalentMinor` (while `setupFee` is excluded). Confirm whether `additionalCharges` represents a recurring cycle surcharge or a one-time onboarding fee that should be excluded from `monthlyEquivalentMinor` (like `setupFee`).
4. **Confirmed Authoritative Invoice Semantics**: Confirm in writing that Phase 4 invoices will bill `totalRecurringMinor` (full cycle charge after discount and GST), apply discounts pre-tax, use custom cycle days for renewal scheduling, and treat `monthlyEquivalentMinor` strictly as a read-only comparison metric never used for invoicing.

---

## 6. Independently Executed Test & Runtime Verification

| Layer | Type | Command / Scope | Observed Result |
|---|---|---|---|
| **Phase 1.1 Security & Concurrency** (`test/run_all_tests.js`) | Simulated (`node:sqlite` + real `src/`) | `npm test` | **22 PASSED \| 0 FAILED** |
| **Phase 2 Onboarding** (`test/phase2_onboarding.test.js`) | Simulated (`node:sqlite` + real `src/`) | `npm test` | **11 PASSED \| 0 FAILED** |
| **Phase 2.1 Remediation** (`test/phase2_1_remediation.test.js`) | Simulated (`node:sqlite` + real `src/`) | `npm test` | **22 PASSED \| 0 FAILED** *(Note: Test 8 fixture adapted to supply matching `commercial.billingCycle: 'yearly'` under R2-03)* |
| **Phase 2.2 Security & Billing** (`test/phase2_2_remediation.test.js`) | Simulated (`node:sqlite` + real `src/`) | `npm test` | **23 PASSED \| 0 FAILED** |
| **Total Automated Suite** | Unit + Handler Integration (Simulated D1) | `npm test` | **78 PASSED \| 0 FAILED** |
| **Worker Bundle Dry-Run** | Real Wrangler CLI | `npx wrangler deploy --dry-run` | `Total Upload: 163.85 KiB / gzip: 31.65 KiB`, 3 static assets, 0 errors |
| **Repo Security Scan** | Static Search (`git ls-files`) | Scanned non-MD tracked files | Zero legacy handlers or runtime hardcoded passwords |
| **Live Worker & Real Local D1 Probes** | Real Cloudflare Worker (`wrangler dev --port 8797`) + Miniflare D1 | 14 adversarial HTTP scenarios + concurrency + D1 inspection | `R2-01..R2-03` & concurrency verified live; exposed `A2-02` (`500` on invalid enums), `A2-03` (CORS preflight), `A2-04` (`dupProducts` `409`), `A2-05` (`badStartDate` `201`); disposable probe rows cleaned afterward |
| **Tests Not Performed** | Production / Remote Cloudflare | Remote `d1` / `wrangler deploy` | Intentionally excluded by strict audit rules |

---

## Final Phase Recommendation

**Phase 3 BLOCKED**

While `R2-01` through `R2-05` remediations are verified and the 78 automated tests pass, **Phase 3 must remain BLOCKED** under audit gating criteria until the remaining **HIGH** (`A2-01`) and **MEDIUM** (`A2-02`, `A2-03`, `A2-04`) findings are resolved:
1. Enforce fail-closed `JWT_SECRET` requirement outside `ENVIRONMENT === 'development'` (`A2-01` — HIGH).
2. Add missing `taxType`, `employeeBillingMethod`, `subscriptionType`, and `agreementStatus` enum validation + `SQLITE_CONSTRAINT_CHECK` handling on `POST` to eliminate `500` crashes (`A2-02` — MEDIUM).
3. Add `PUT` and `X-Idempotency-Key` to CORS preflight headers (`A2-03` — MEDIUM).
4. Deduplicate `products`/`modules` arrays and trim optional date fields (`A2-04` — MEDIUM).

Additionally, finalize the 4 **Business Decisions Required** (Section 5) prior to Phase 4 Commercial Engine & Invoicing implementation.
