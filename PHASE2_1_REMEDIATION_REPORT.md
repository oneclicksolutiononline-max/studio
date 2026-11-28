# OneClick SaaS Studio — Phase 2.1 Remediation Report

**Date**: 2026-11-28  
**Branch**: `feature/phase2-1-remediation` (branched from `feature/phase2-company-onboarding` @ `422bcf6`)  
**Repository**: `https://github.com/oneclicksolutiononline-max/studio.git`  

---

## 🏛️ Final Verdict

### **PHASE 2.1 REMEDIATION COMPLETE — READY FOR INDEPENDENT AUDIT** ✅

All findings identified in the Independent Phase 2 Audit (`P2-01` through `P2-08` and `P2-10`) have been remediated, verified against **55 automated unit & integration tests (22 Phase 1.1 + 11 Phase 2 + 22 Phase 2.1)**, and validated live against **local Cloudflare D1 (`0001` + `0002` + `0003`)** and **local Cloudflare Worker runtime (`wrangler dev`)**.

---

## 1. Pre-Migration Inspection & Migration Safety

- **Migrations Untouched**: `0001_phase1_foundation.sql` and `0002_phase2_company_onboarding.sql` were **not modified**.
- **Pre-Migration Duplicate Check**: Queried `.wrangler\state\v3\d1` before creating `0003_phase2_constraints.sql`:
  - `SELECT gst_number, COUNT(*) FROM tenants WHERE gst_number IS NOT NULL ... HAVING COUNT(*) > 1;` -> `results: []` (0 duplicates).
  - Existing records were neither deleted nor modified.
- **New Migration Applied (`migrations/0003_phase2_constraints.sql`)**:
  - Created expression-based partial unique index `idx_tenants_gst_unique ON tenants(UPPER(TRIM(gst_number))) WHERE gst_number IS NOT NULL AND TRIM(gst_number) != '' AND deleted_at IS NULL`.
  - Added `request_hash TEXT` column to `tenant_onboarding_records`.
  - Applied cleanly on local Cloudflare D1 (`3 commands executed successfully`).

---

## 2. Remediations by Audit Finding

| Finding | Fix Summary | Files Changed |
|---|---|---|
| **P2-01** | Rejected negative monetary inputs (`perEmployeeRate`, `perUserRate`, `monthlyBaseFee`, `additionalCharges`, `setupFee`, `discountValue`) and enforced `0..100` bounds on tax/percentage discounts. | `src/lib/validation.js`, `src/lib/pricing.js` |
| **P2-02** | Fixed `handleUpdateTenant` (`PUT`) to persist `tenant_subscription_configurations` (name, type, dates, cycle, trial, grace period, status), sync `tenants.status`, and update `tenant_settings.currency` atomically. | `src/routes/owner.js` |
| **P2-03** | Hydrated all 8 wizard sections (`products`, `modules`, `subscription`, `documents`, `commercial`, `limits`, `adminContact`, `company`) in Edit mode; updated `validateOnboardingPayload(..., { existing })` to preserve omitted fields on partial `PUT`. | `public/app.js`, `src/lib/validation.js` |
| **P2-04** | Enforced DB-level partial unique index `idx_tenants_gst_unique` + clean `409 DUPLICATE_GSTIN` constraint catch. | `migrations/0003_phase2_constraints.sql`, `src/routes/owner.js` |
| **P2-05** | Computed server-side SHA-256 `request_hash` over normalized payload; mismatched replays return `422 IDEMPOTENCY_KEY_REUSED`; concurrent constraint collisions replay the winner cleanly. | `src/routes/owner.js`, `migrations/0003_phase2_constraints.sql` |
| **P2-06** | Validated `purchasedEmployees >= used_employees` & `purchasedUsers >= used_users` before mutation, returning `409 LIMIT_BELOW_CURRENT_USAGE` without modifying any record. | `src/routes/owner.js` |
| **P2-07** | Added `MAX_SAFE_MINOR_INPUT` & `Number.isSafeInteger` overflow checks, explicit `CYCLE_MULTIPLIERS` (`monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12, custom: 1`), and consistent rounding rules. | `src/lib/pricing.js`, `public/app.js` |
| **P2-08** | Added `state.isSubmitting` lock and disabled/loading states on `btn_wiz_submit`, `btn_wiz_draft`, and `btn_confirm_ok` with `finally` cleanup. | `public/app.js` |
| **P2-10** | Recorded concise non-sensitive `old_values` and `new_values` snapshots on `TENANT_UPDATED` in `audit_logs`. | `src/routes/owner.js` |

---

## 3. Actual Verification & Test Results

### A. Simulated Transactional SQLite D1 Test Suites (`node test/...`)
1. **Phase 1.1 Security & Concurrency (`test/run_all_tests.js`)**: **22 PASSED | 0 FAILED**
2. **Phase 2 Onboarding (`test/phase2_onboarding.test.js`)**: **11 PASSED | 0 FAILED**
3. **Phase 2.1 Remediation (`test/phase2_1_remediation.test.js`)**: **22 PASSED | 0 FAILED** (all 22 requested edge-case, concurrency, rollback, round-trip, and validation tests verified).

### B. Real Local Cloudflare D1 Migration Execution (`wrangler d1 execute --local`)
- Applied `migrations/0003_phase2_constraints.sql`: **3 commands executed successfully**.

### C. Real Local Cloudflare Worker Runtime Probes (`npx wrangler dev --port 8790`)
- `POST /api/v1/owner/tenants` (negative rate `-50`): `400 VALIDATION_ERROR`
- `POST /api/v1/owner/tenants` (valid + `idempotencyKey` + GSTIN): `201 Created`
- `POST /api/v1/owner/tenants` (same key + same payload): `200 OK` (`idempotentReplay: true`)
- `POST /api/v1/owner/tenants` (same key + different payload): `422 IDEMPOTENCY_KEY_REUSED`
- `POST /api/v1/owner/tenants` (duplicate GSTIN with new key/code): `409 DUPLICATE_GSTIN`
- `PUT /api/v1/owner/tenants/:id` (subscription name/status + currency `USD` + omitted GSTIN): `200 OK` -> verified via `GET`: `subName: Updated Sub P2.1 | status: trial | currency: USD | gst kept: true`

### D. Wrangler Bundle Validation (`npx wrangler deploy --dry-run`)
- Total Upload: **160.52 KiB / gzip: 30.69 KiB** (clean ES module bundle + 3 static asset files, 0 errors).

---

## 4. Migration Risks & Remaining Limitations
- **Prerequisite for Remote/Production Deployment**: Before applying `0003_phase2_constraints.sql` to any existing database, operators must run the duplicate GSTIN query documented in the migration file; if duplicates exist, they must be resolved manually before creating `idx_tenants_gst_unique`.
- **Phase 3 Deferred**: Admin invitation email delivery, single-use invitation tokens, and permanent password setup remain intentionally deferred to Phase 3 (`invitation_status = 'pending_phase_3'`).
- **Stop Condition Respected**: No `main` merge, no production deployment, no Phase 3 development, and `rcl-hr-main` remains completely untouched.
