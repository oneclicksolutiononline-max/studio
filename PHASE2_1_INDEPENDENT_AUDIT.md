# OneClick SaaS Studio — Independent Phase 2.1 Remediation Audit

**Audit Date**: 2026-11-28  
**Target Branch**: `feature/phase2-1-remediation` (`c09cdbb`)  
**Audited Ancestors**: `feature/phase2-company-onboarding` (`422bcf6`, `355f3ad`), `feature/phase1-security-remediation` (`f5a73b2`)  
**Repository**: `https://github.com/oneclicksolutiononline-max/studio.git`  
**Audit Mode**: Strict Read-Only Code, Adversarial Runtime, Migration & Concurrency Audit (Zero application files modified)

---

## 1. Executive Summary & Final Verdict

### **FINAL VERDICT: APPROVED WITH CONDITIONS** ⚠️

All 9 original Phase 2 audit defects targeted in Phase 2.1 (`P2-01`..`P2-08`, `P2-10`) were verified fixed, and all 55 automated baseline tests (`22 + 11 + 22`) pass alongside live local D1 (`0001`–`0003`) and `wrangler dev` verification.

However, adversarial testing beyond the reported test suite uncovered **1 HIGH**, **3 MEDIUM**, and **1 LOW** remaining defect — most critically **`R2-01` (HIGH)**: an unguarded legacy flat-payload path on `POST /api/v1/owner/tenants` that bypasses Phase 2 onboarding and auto-activates a `company_admin` user with a hardcoded fallback password (`Admin@OneClick2026!`).

**Phase 3 (Company Admin Invitation & Activation) must not activate until `R2-01`, `R2-02`, and `R2-03` are patched.**

---

## 2. Branch & Commit Verification

| Verification Check | Result | Exact Evidence |
|---|---|---|
| Current Branch & HEAD | **VERIFIED** ✅ | `feature/phase2-1-remediation` @ `c09cdbb`, working tree clean, synced with `origin`. |
| Phase 2 Audit Ancestor | **VERIFIED** ✅ | `git merge-base --is-ancestor 422bcf6 feature/phase2-1-remediation` -> exit `0`. |
| Phase 1.1 Security Ancestor | **VERIFIED** ✅ | `git merge-base --is-ancestor f5a73b2 feature/phase2-1-remediation` -> exit `0`. |
| `main` Branch Untouched | **VERIFIED** ✅ | `main` remains strictly at `d8e865b`. |
| `rcl-hr-main` Untouched | **VERIFIED** ✅ | `git status` in `rcl-hr-main`: `On branch main, nothing to commit, working tree clean`. |
| Tracked Secrets Check | **VERIFIED** ✅ | Zero `.dev.vars`, `.wrangler/`, tokens, or live DB artifacts tracked. |

---

## 3. Re-Audit of Original Phase 2 Findings

| Finding | Re-Audit Status | Verification Evidence |
|---|---|---|
| **P2-01** (Negative Pricing) | **FIXED** ✅ | `validation.js` & `pricing.js` reject `< 0` on all rates, base fee, setup fee, additional charges, fixed/percentage discounts, and tax outside `0..100`. Verified across 6 negative tests + live `wrangler dev` (`400 VALIDATION_ERROR`). |
| **P2-02** (Sub & Settings PUT) | **FIXED** ✅ | `handleUpdateTenant` updates `tenant_subscription_configurations` and `tenant_settings.currency` atomically in `db.batch()`, verified directly in DB and live `wrangler dev`. *(See `R2-03` below for billing cycle sync edge case).* |
| **P2-03** (Edit Preservation) | **FIXED** ✅ | `btn_det_edit` in `public/app.js` hydrates all 8 sections (`company`, `commercial`, `limits`, `subscription`, `products`, `modules`, `adminContact`, `documents`); partial `PUT` preserves omitted fields. |
| **P2-04** (DB GSTIN Unique) | **FIXED** ✅ | `idx_tenants_gst_unique ON tenants(UPPER(TRIM(gst_number))) WHERE gst_number IS NOT NULL AND TRIM(gst_number) != '' AND deleted_at IS NULL` verified in local D1 & adversarial probes: allows multiple `NULL`s, multiple `''`, reuse after soft-delete, and blocks padded/lowercase duplicates. |
| **P2-05** (Idempotency Hash) | **FIXED (With Edge Gaps)** ⚠️ | Server hashes normalized payload with SHA-256 (`request_hash`); returns `200` on exact replay, `422 IDEMPOTENCY_KEY_REUSED` on mismatch, and handles concurrent collision inside `batch()`. *(See `R2-02` & `R2-04` below).* |
| **P2-06** (Limit Reduction) | **FIXED** ✅ | Reducing `purchasedEmployees` or `purchasedUsers` below active `used_*` returns `409 LIMIT_BELOW_CURRENT_USAGE` with zero partial updates. |
| **P2-07** (Numeric Safety) | **FIXED** ✅ | Rejects inputs exceeding `MAX_SAFE_MINOR_INPUT` (`10_000_000_000_00`) and validates `Number.isSafeInteger` on all intermediate products. |
| **P2-08** (Double Submission) | **FIXED** ✅ | `state.isSubmitting` lock + `disabled` states on `btn_wiz_submit`, `btn_wiz_draft`, `btn_confirm_ok` verified in `public/app.js`. |
| **P2-10** (Audit Old/New) | **FIXED** ✅ | `TENANT_UPDATED` logs atomic `old_values` and `new_values` JSON snapshots inside the `PUT` batch without secrets/passwords. |

---

## 4. New Findings Discovered in Adversarial Audit

| ID | Severity | File & Line | Description & Actual Evidence | Blocks Phase 3? |
|---|---|---|---|---|
| **R2-01** | **HIGH** | `src/routes/owner.js:110`, `608` | **Legacy Flat-Payload Auto-Admin Backdoor:** Posting `{ companyName, companyCode, contactPerson, contactEmail }` without `company: {}` triggers `handleLegacyFixtureTenantCreate`. Adversarial Probe 1 confirmed it returns `201 Created`, skips Phase 2 validation/onboarding/idempotency, and **auto-creates an active `company_admin` user with hardcoded password `'Admin@OneClick2026!'`**. | **YES** |
| **R2-02** | **MEDIUM** | `src/routes/owner.js:113` | **Malformed Non-String Idempotency Key Crash:** Sending `{ idempotencyKey: { bad: 1 } }` in JSON triggers `Unknown named parameter 'bad'` in SQLite `bind()` (Adversarial Probe 3), throwing an unhandled `500` error instead of `400 INVALID_IDEMPOTENCY_KEY`. | **YES** |
| **R2-03** | **MEDIUM** | `src/lib/validation.js:296` | **Partial PUT Billing Cycle Desync:** Sending `{ commercial: { billingCycle: 'yearly' } }` on `PUT` updates `tenant_commercial_configurations.billing_cycle` to `'yearly'`, while `tenant_subscription_configurations.billing_cycle` stays `'monthly'` (Adversarial Probe 4). | **YES** |
| **R2-04** | **LOW** | `src/lib/validation.js:318`, `src/routes/owner.js:125` | **Non-Canonical `products`/`modules` Key Ordering in Idempotency Hash:** Adversarial Probe 2 confirmed `{ isEnabled: true, productKey: 'oneclick_hrms' }` produces a different SHA-256 hash than `{ productKey: 'oneclick_hrms', isEnabled: true }`, returning false `422 IDEMPOTENCY_KEY_REUSED`. | No (Recommend fixing with R2-02) |
| **R2-05** | **MEDIUM** | `src/lib/pricing.js:15`, `public/app.js:326` | **Custom Billing Cycle Commercial Ambiguity:** `CYCLE_MULTIPLIERS.custom = 1` ignores `customCycleDays` (`45` days vs `90` days; Adversarial Probe 5), `customCycleDays` has no validation (`>= 1` when `custom`) and no UI input field, and UI labels `"Monthly Base Fee"` / `"Estimated Recurring Total"` without separating cycle total vs monthly equivalent. | Clarify before Phase 4 Billing |

---

## 5. Financial Calculation & Billing Cycle Audit

- **Integer Minor Units**: Verified `toMinorUnits` parses decimal strings deterministically without floating-point arithmetic, enforcing `MAX_SAFE_MINOR_INPUT` and `Number.isSafeInteger` on all multiplications and tax calculations.
- **Rounding Rules**: Consistent half-up rounding (`Math.round(prod / 10000)`) for percentage discounts and GST; 50/50 remainder-preserving integer split (`cgst = floor(gst/2)`, `sgst = gst - cgst`).
- **Billing Cycle Multiplier Analysis**:
  - `monthly: 1`, `quarterly: 3`, `half_yearly: 6`, `yearly: 12` accurately scale monthly per-employee, per-user, and monthly base fees.
  - `custom: 1` treats monthly rates as a flat 1x per-custom-cycle fee regardless of `customCycleDays`, and `customCycleDays` is unvalidated/missing in UI (`R2-05`).

---

## 6. Atomicity & Database Migration Verification

- **Migrations `0001`, `0002`, `0003`**: Sequential, strictly additive (zero dropped tables, zero removed columns, zero data deletion).
- **Local Cloudflare D1 Index Check (`wrangler d1 execute --local`)**: Verified `idx_tenants_gst_unique` exists with exact expression `ON tenants(UPPER(TRIM(gst_number))) WHERE gst_number IS NOT NULL AND TRIM(gst_number) != '' AND deleted_at IS NULL`.
- **Atomicity / Rollback**:
  - Both `POST` provisioning failure (`ROLL9`, FK violation at downstream table) and `PUT` update failure (downstream batch failure) rolled back 100% of earlier mutations with zero partial rows and zero misleading audit logs (confirmed in Phase 2.1 Tests 21 & 22).

---

## 7. Independently Verified Test Results & Runtime Evidence

| Verification Layer | Execution Method | Result |
|---|---|---|
| **Phase 1.1 Security & Concurrency** | `node test/run_all_tests.js` (Simulated Transactional SQLite D1) | **22 PASSED | 0 FAILED** ✅ |
| **Phase 2 Onboarding Suite** | `node test/phase2_onboarding.test.js` (Simulated Transactional SQLite D1) | **11 PASSED | 0 FAILED** ✅ |
| **Phase 2.1 Remediation Suite** | `node test/phase2_1_remediation.test.js` (Simulated Transactional SQLite D1) | **22 PASSED | 0 FAILED** ✅ |
| **Adversarial Audit Probes** | Read-only probe against `0001`–`0003` SQLite + pricing + handlers | Exposed **R2-01..R2-05** ⚠️ |
| **Real Local Cloudflare D1** | `npx wrangler d1 execute oneclick-saas-db --local` | Applied `0001`, `0002`, `0003` cleanly; verified indexes ✅ |
| **Wrangler Bundle Dry-Run** | `npx wrangler deploy --dry-run` | `160.52 KiB` ES module bundle + 3 static assets, 0 errors ✅ |
| **Real Worker HTTP (`wrangler dev`)** | Previously verified on identical code before docs commit (`c09cdbb`) | Health `200`, Neg Rate `400`, Replay `200`, Mismatch `422`, Dup GST `409`, PUT `200` ✅ |

---

## 8. Required Fixes Before Phase 3

Before approving Phase 3 Admin Invitation & Activation:
1. **Fix `R2-01` (HIGH)**: Move or gate the legacy fixture helper strictly behind explicit unit-test-only invocation (never callable over HTTP on `POST /api/v1/owner/tenants` in Worker runtime), eliminating the unvalidated flat-body path and hardcoded `'Admin@OneClick2026!'` fallback password.
2. **Fix `R2-02` (MEDIUM)**: Validate `typeof idempotencyKey === 'string'` with bounded length (`1..128` chars), returning `400 INVALID_IDEMPOTENCY_KEY` for non-string/oversized keys.
3. **Fix `R2-03` (MEDIUM)**: Sync `subscription.billingCycle` with `commercial.billingCycle` when `commercial.billingCycle` changes and `subscription.billingCycle` is omitted on partial `PUT`.
4. **Fix `R2-04` & `R2-05` (Recommended)**: Canonicalize `products`/`modules` key order before hashing (`R2-04`) and validate/expose `customCycleDays` in UI & validation (`R2-05`).
