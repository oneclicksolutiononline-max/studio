# OneClick SaaS Studio — Phase 2.2 Security & Billing Remediation Report

**Date**: 2026-11-28  
**Branch**: `feature/phase2-2-remediation` (branched from `feature/phase2-1-remediation` @ `2fca4f2`)  
**Repository**: `https://github.com/oneclicksolutiononline-max/studio.git`  

---

## 🏛️ Final Verdict

### **PHASE 2.2 REMEDIATION COMPLETE — READY FOR INDEPENDENT AUDIT** ✅

All findings identified in the Phase 2.1 Independent Audit (`R2-01` through `R2-05`) have been remediated, verified against **78 automated unit & integration tests (22 Phase 1.1 + 11 Phase 2 + 22 Phase 2.1 + 23 Phase 2.2)** with zero failures, and validated live against **local Cloudflare D1** and **local Cloudflare Worker runtime (`wrangler dev`)**.

---

## 1. Branch & Scope Compliance

- **Base Ancestry**: Branched `feature/phase2-2-remediation` directly from `feature/phase2-1-remediation` (`2fca4f2`).
- **Migrations Untouched**: Existing migrations (`0001_phase1_foundation.sql`, `0002_phase2_company_onboarding.sql`, `0003_phase2_constraints.sql`) were not altered.
- **Strict Exclusions Maintained**:
  - Zero Phase 3 functionality implemented (no admin invitations, no activation flows, no invoices or payment collection).
  - Zero production deployments or merges to `main`.
  - Existing HRMS repository (`rcl-hr-main`) and HRMS databases completely untouched (`git status -s` clean).

---

## 2. Remediations by Finding

| Finding | Issue Remediated | Implementation Summary | Files Modified |
|---|---|---|---|
| **R2-01 (Critical Security)** | Legacy flat-payload onboarding bypass & hardcoded credentials | Completely removed `handleLegacyFixtureTenantCreate` and the `hashPassword` import from `src/routes/owner.js`. Non-object, array, or flat payloads lacking structured `company` now fail immediately with `400 INVALID_ONBOARDING_PAYLOAD`. Phase 2 onboarding stores only `tenant_admin_contacts` (`invitation_status = 'pending_phase_3'`) and creates zero `platform_users` or `tenant_memberships`. Removed hardcoded passwords from `src/routes/tenant.js` (uses `randomToken(32)`) and `scripts/seed_dev.js` (requires `OWNER_PASSWORD` or generates `randomToken(16)`). Updated `test/run_all_tests.js` fixtures to use structured Phase 2 onboarding + test-local fixture seeding. | `src/routes/owner.js`, `src/routes/tenant.js`, `scripts/seed_dev.js`, `test/run_all_tests.js` |
| **R2-02** | Non-string / malformed `idempotencyKey` handling | Validated `x-idempotency-key` header and `body.idempotencyKey` BEFORE any DB call in `handleCreateTenant`. Rejects objects, arrays, numbers, booleans, `null`, empty/whitespace strings, special characters, and lengths > 128 (`^[A-Za-z0-9_-]{1,128}$`) with `400 INVALID_IDEMPOTENCY_KEY`. | `src/routes/owner.js` |
| **R2-03** | `billingCycle` drift between commercial and subscription configs | Enforced cycle synchronization in `validateOnboardingPayload`. Explicit mismatch when both `commercial.billingCycle` and `subscription.billingCycle` are supplied rejects with `400 VALIDATION_ERROR`. Partial `PUT` with either field synchronizes both `tenant_commercial_configurations.billing_cycle` and `tenant_subscription_configurations.billing_cycle` atomically and recalculates estimated billing & `renewalDate`. Omitted fields preserve existing DB values. | `src/lib/validation.js` |
| **R2-04** | Non-canonical `request_hash` ordering sensitivity | Added recursive `canonicalJson(val)` in `src/lib/crypto.js` sorting object keys lexicographically; normalized & sorted `products`, `modules`, and `documents.categories` arrays in `validateOnboardingPayload`; switched `requestHash` in `handleCreateTenant` to `hashSha256(canonicalJson({ isDraft, normalized }))`. Equivalent payloads with reordered JSON keys or array items replay safely with `200 OK` (`idempotentReplay: true`). | `src/lib/crypto.js`, `src/lib/validation.js`, `src/routes/owner.js` |
| **R2-05** | Underdefined `custom` billing cycle math & UI representation | Defined explicit integer custom cycle bounds (`MIN_CUSTOM_CYCLE_DAYS = 1`, `MAX_CUSTOM_CYCLE_DAYS = 1095`), 30-day standard month proration (`Math.round((monthlyMinor * customCycleDays) / 30)`), `computeRenewalDate`, and `monthlyEquivalentMinor` normalization in `src/lib/pricing.js`. Added `customCycleDays` validation in `src/lib/validation.js` and `safeMajor` wrapper to prevent uncaught `toMinorUnits` throws on invalid inputs. Added `w_cm_cdays` UI input and separate Cycle Total vs Monthly Equivalent (30d) display in `public/app.js`. | `src/lib/pricing.js`, `src/lib/validation.js`, `public/app.js` |

---

## 3. Billing Cycle Commercial Rules Reference (`src/lib/pricing.js`)

- **Fixed Cycles**:
  - `monthly`: 1x multiplier, 30 days default renewal window
  - `quarterly`: 3x multiplier, 90 days default renewal window
  - `half_yearly`: 6x multiplier, 180 days default renewal window
  - `yearly`: 12x multiplier, 365 days default renewal window
- **Custom Cycle (`custom`)**:
  - Requires integer `customCycleDays` in range `[1, 1095]`.
  - Recurring charges (`employeeCharges`, `userCharges`, `monthlyBaseFee`) are prorated relative to a 30-day standard month in integer minor units: `Math.round((monthlyMinor * customCycleDays) / 30)`.
  - One-time `additionalCharges` and `setupFee` are NOT multiplied by cycle length.
  - `monthlyEquivalentMinor` is normalized to 30 days: `Math.round((totalRecurringMinor * 30) / effectiveCycleDays)`.

---

## 4. Test Fixture Adaptation Transparency

- **`test/run_all_tests.js`**: Migrated test tenant bootstrap from the deleted legacy flat fixture path to structured Phase 2 payloads (`POST /api/v1/owner/tenants`) followed by local test-DB fixture inserts (`usr_alpha_admin` / `usr_beta_admin` and test employee credentials scoped strictly to the ephemeral SQLite test harness).
- **`test/phase2_1_remediation.test.js` (Test 8)**: Previously `Test 8` used `makePayload({ subscription: { ..., billingCycle: 'yearly' } })`, where `makePayload` defaults `commercial.billingCycle` to `'monthly'`. Under `R2-03`, mismatched `commercial.billingCycle` and `subscription.billingCycle` intentionally fails validation. Updated Test 8's fixture to supply matching `commercial: { billingCycle: 'yearly' }` with zero relaxed assertions; all 22 tests in the suite run and pass without skips.

---

## 5. Verification Evidence

### A. Automated Test Suites (`npm test`) — **78 PASSED | 0 FAILED**
1. **`test/run_all_tests.js` (Phase 1.1 Security & Concurrency)**: **22 PASSED | 0 FAILED**
2. **`test/phase2_onboarding.test.js` (Phase 2 Onboarding)**: **11 PASSED | 0 FAILED**
3. **`test/phase2_1_remediation.test.js` (Phase 2.1 Remediation)**: **22 PASSED | 0 FAILED**
4. **`test/phase2_2_remediation.test.js` (Phase 2.2 Remediation — New)**: **23 PASSED | 0 FAILED**
   - Covered `R2-01` (legacy payload `400`, zero auto-created admins, repo password scan), `R2-02` (10 invalid key types/formats), `R2-04` (`canonicalJson`, reordered replay `200`, mismatch `422`), `R2-03` (conflict `400`, partial `PUT` sync both directions), and `R2-05` (45d vs 90d proration, renewal date accuracy, D1 persistence, UI controls).

### B. Repository Security Hygiene Scan
- Scanned all files under `src/`, `scripts/`, `public/`, and `migrations/` for `handleLegacyFixtureTenantCreate`, `Admin@OneClick2026!`, `Member@OneClick2026!`, and `Owner@OneClick2026!`: **ZERO MATCHES FOUND**.

### C. Live Local Worker (`npx wrangler dev --port 8798`) & Local D1 Verification
Executed end-to-end HTTP requests against local Worker runtime backed by local Cloudflare D1 (ephemeral probe rows deleted cleanly afterward):
- `GET /api/v1/health` -> `200 OK` (`{"ok":true,"status":"healthy","service":"oneclick-saas-api"}`)
- `R2-01`: `POST /api/v1/owner/tenants` (legacy flat body) -> `400 Bad Request` (`INVALID_ONBOARDING_PAYLOAD`)
- `R2-02`: `POST /api/v1/owner/tenants` (object/array/number/empty/spaced `idempotencyKey`) -> `400 Bad Request` (`INVALID_IDEMPOTENCY_KEY`)
- `R2-05`: `POST /api/v1/owner/tenants` (`billingCycle: "custom"`, `customCycleDays: 45`) -> `201 Created` (`totalRecurringMinor: 177000`, `monthlyEquivalentMinor: 118000`)
- `R2-04`: `POST /api/v1/owner/tenants` (same `idempotencyKey` with reversed key/array ordering & case differences) -> `200 OK` (`idempotentReplay: true`)
- `R2-03`:
  - `PUT /api/v1/owner/tenants/:id` (`commercial.billingCycle: "yearly"` + conflicting `subscription.billingCycle: "monthly"`) -> `400 Bad Request`
  - `PUT /api/v1/owner/tenants/:id` (`commercial.billingCycle: "yearly"` only) -> `200 OK`
  - Direct local D1 query confirmed `tenant_commercial_configurations.billing_cycle = 'yearly'`, `custom_cycle_days = NULL`, `estimated_total_recurring_minor = 1416000`, `tenant_subscription_configurations.billing_cycle = 'yearly'`, `length(request_hash) = 64`, `tenant_memberships` count = `0`.

### D. Worker Bundle Dry-Run (`npx wrangler deploy --dry-run`)
- Output: `Total Upload: 163.85 KiB / gzip: 31.65 KiB`, 3 static asset files in `public/`, all bindings resolved cleanly, **0 errors**.

### E. Untouched Repositories Check
- `git -C "c:\Users\aghug\Desktop\oneclick ai\rcl-hr-main" status -s` -> Clean (zero modified or untracked files).
