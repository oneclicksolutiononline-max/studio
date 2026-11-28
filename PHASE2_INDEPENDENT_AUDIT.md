# OneClick SaaS Studio — Independent Phase 2 Audit Report

**Audit Date**: 2026-11-28  
**Target Branch**: `feature/phase2-company-onboarding` (`355f3ad`)  
**Base Branch Verified**: `feature/phase1-security-remediation` (`f5a73b2`)  
**Repository**: `https://github.com/oneclicksolutiononline-max/studio.git`  
**Audit Mode**: Strict Read-Only Code, Database, Atomicity, Pricing, Authorization & Live Runtime Verification (Zero application code modified during audit)

---

## 1. Executive Verdict

### **VERDICT: APPROVED WITH CONDITIONS** ⚠️

Phase 2 demonstrates strong architectural fundamentals: atomic `db.batch()` provisioning rolls back cleanly on downstream failures, integer minor-unit math avoids IEEE-754 floating-point drift, Phase 1.1 security controls (strict CORS, hardened JWT, RBAC, 8-step tenant isolation) remain intact across every new endpoint, and live `wrangler dev` + local D1 execution succeeded.

However, empirical audit probes uncovered **2 HIGH** and **4 MEDIUM** defects (negative pricing inputs accepted, `PUT` update drops `tenant_subscription_configurations` and resets omitted fields, missing DB-level GSTIN unique index, and idempotency key lacking payload hash comparison). **Phase 3 must not begin until a targeted Phase 2.1 remediation pass resolves P2-01 through P2-06.**

---

## 2. Branch & Commit Verification

| Check | Status | Actual Evidence |
|---|---|---|
| Current Branch & Commit | **PASS** ✅ | `feature/phase2-company-onboarding` @ `355f3ad`, clean working tree, synced with `origin/feature/phase2-company-onboarding`. |
| Ancestor Integrity | **PASS** ✅ | `git merge-base --is-ancestor feature/phase1-security-remediation feature/phase2-company-onboarding` exited `0` (includes Phase 1.1 commit `f5a73b2`). |
| `main` Branch Untouched | **PASS** ✅ | `main` remains untouched at `d8e865b` (Phase 0). |
| `rcl-hr-main` Untouched | **PASS** ✅ | `git status` in `rcl-hr-main` shows `On branch main, nothing to commit, working tree clean`. |
| Tracked File Hygiene | **PASS** ✅ | `git ls-files` confirms `.wrangler/`, `.dev.vars`, local DBs, and secrets are excluded. |

---

## 3. Security, Database, Atomicity & Logic Findings

### Findings Classification Summary

| ID | Severity | Area | Summary | Blocks Phase 3? |
|---|---|---|---|---|
| **P2-01** | **HIGH** | Pricing & Validation | Negative monetary rates/fees (`perEmployeeRate`, `monthlyBaseFee`, `additionalCharges`, etc.) are not rejected and reduce taxable totals. | **YES** |
| **P2-02** | **HIGH** | Company Update | `PUT /api/v1/owner/tenants/:tenantId` ignores `tenant_subscription_configurations` and `tenant_settings.currency`. | **YES** |
| **P2-03** | **MEDIUM** | UI & Update Data Safety | `PUT` resets omitted optional sections to defaults; UI "Edit Configuration" omits `products`, `modules`, `subscription`, and `documents`. | **YES** |
| **P2-04** | **MEDIUM** | Database Integrity | GSTIN uniqueness is enforced only in app code (`SELECT`), lacking a DB-level partial `UNIQUE` index on `tenants(gst_number)`. | **YES** |
| **P2-05** | **MEDIUM** | Idempotency | `idempotency_key` does not store/compare a request payload hash, silently returning an existing company for a mismatched payload; concurrent key race throws unhandled `500`. | **YES** |
| **P2-06** | **MEDIUM** | Quota & Limits | `PUT` reducing `purchasedEmployees` below `used_employees` hits unhandled `SQLITE_CONSTRAINT_CHECK` (`500`) instead of `409 Conflict`. | **YES** |
| **P2-07** | **LOW** | Pricing Engine | `toMinorUnits` lacks `Number.isSafeInteger` overflow upper bound; `monthlyBaseFee` vs multi-month billing cycle label clarity. | No |
| **P2-08** | **LOW** | UI / UX | Missing disabled/loading state on wizard confirmation (`btn_confirm_ok`) & draft buttons to guard rapid double-clicks. | No |
| **P2-09** | **INFO** | Migrations | Additive `ALTER TABLE` statements in `0002` rely on `wrangler d1 migrations` tracking rather than raw re-execution. | No |
| **P2-10** | **INFO** | Audit Logging | `PUT /api/v1/owner/tenants/:tenantId` records `new_values` in `audit_logs` without capturing `old_values` snapshot. | No |

---

### Detailed Evidence for Findings

#### P2-01 (HIGH): Negative Pricing Inputs Accepted
- **Files**: `src/lib/validation.js` (lines 135–190), `src/lib/pricing.js` (lines 38–42)
- **Empirical Evidence (Audit Probe 4)**: Passing `perEmployeeRateMajor: -500`, `billableEmployees: 10`, `monthlyBaseFeeMajor: 10000` returned `employeeChargesMinor: -500000`, silently reducing `taxableAmountMinor` to `500000` (`₹5,000` instead of `₹10,000`) and persisting negative rates into `tenant_commercial_configurations`.
- **Recommended Fix**: Explicitly reject `< 0` for all monetary rates/fees/discounts and validate `0 <= gstRatePercent <= 100` in both `validation.js` and `pricing.js`.

#### P2-02 (HIGH): `PUT /api/v1/owner/tenants/:tenantId` Drops Subscription & Settings Updates
- **File**: `src/routes/owner.js` (lines 428–500)
- **Empirical Evidence (Audit Probe 5)**: Executing `PUT` with `{ subscription: { subscriptionName: "NEW SUB NAME", status: "trial" } }` returned `200 OK`, yet querying DB showed `subscription_name: "Audit Sub" | status: "active"` unchanged because `tenant_subscription_configurations` and `tenant_settings` were omitted from the `statements` batch in `handleUpdateTenant`.
- **Recommended Fix**: Include `UPDATE tenant_subscription_configurations ...` (and sync `tenants.status` when subscription status updates) and `UPDATE tenant_settings SET currency = ?` inside `handleUpdateTenant`'s atomic batch.

#### P2-03 (MEDIUM): Silent Reset of Omitted Fields in `PUT` and UI Edit Flow
- **Files**: `src/routes/owner.js` (lines 404–499), `public/app.js` (lines 421–455)
- **What is wrong**: Clicking **Edit Configuration** in `public/app.js` populates `company`, `limits`, `commercial`, and `adminContact`, but omits `products`, `modules`, `subscription`, and `documents` — causing `state.wiz` defaults (`agreementStatus: 'pending'`, default HRMS modules only) to overwrite saved data upon saving. Similarly, direct `PUT` calls omitting optional sections reset those columns to schema defaults.
- **Recommended Fix**: Populate all 8 wizard sections (`products`, `modules`, `subscription`, `documents`, plus all `commercial` fields) when entering Edit mode in `public/app.js`, and preserve existing DB values in `handleUpdateTenant` if optional sections are omitted.

#### P2-04 (MEDIUM): App-Only GSTIN Duplicate Protection
- **File**: `migrations/0002_phase2_company_onboarding.sql`
- **Empirical Evidence (Audit Probe 3)**: `DB-level UNIQUE constraint blocked duplicate GSTIN: false`. Without a database index, two concurrent requests using different `company_code` values and the same `gst_number` can pass pre-check `SELECT`s simultaneously and create duplicate GSTIN rows.
- **Recommended Fix**: Add `CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_gst_unique ON tenants(gst_number) WHERE gst_number IS NOT NULL AND deleted_at IS NULL;` in a new migration `0003`, and catch `SQLITE_CONSTRAINT_UNIQUE` cleanly in `owner.js` as `409 Conflict`.

#### P2-05 (MEDIUM): Idempotency Payload Mismatch & Concurrent Race Unhandled
- **Files**: `src/routes/owner.js` (lines 119–135), `migrations/0002_phase2_company_onboarding.sql`
- **Empirical Evidence (Audit Probe 2)**: Replaying `idempotencyKey: "audit-idem-001"` with a completely different company (`DIFF` / `Completely Different Company`) returned `200 OK` (`idempotentReplay: true`) with `AUD1`. Additionally, concurrent identical `idempotencyKey` requests bypassing pre-check hit `UNIQUE constraint failed` inside `batch()` and return `500` instead of replaying or returning `409`.
- **Recommended Fix**: Store SHA-256 `request_hash` in `tenant_onboarding_records`; reject mismatched payload replays with `422 IDEMPOTENCY_PAYLOAD_MISMATCH`; catch unique `idempotency_key` constraint race and return existing record or `409`.

#### P2-06 (MEDIUM): Unhandled `500` When Lowering Limits Below Current Usage
- **File**: `src/routes/owner.js` (lines 447–457)
- **What is wrong**: Lowering `purchasedEmployees` below active `used_employees` triggers `seat_limits` `CHECK` constraint inside `batch()`, throwing an unhandled `500 INTERNAL_SERVER_ERROR`.
- **Recommended Fix**: Validate `purchasedEmployees >= current.used_employees` and `purchasedUsers >= current.used_users` and catch `CHECK constraint failed` as `409 LIMIT_BELOW_CURRENT_USAGE`.

---

## 4. Atomicity, Pricing, Authorization & UI Verification Summary

### Atomic Provisioning (`POST /api/v1/owner/tenants`)
- **Verified**: Inspecting `owner.js` lines 214–372 confirms all 10 table writes (`tenants`, `tenant_settings`, `seat_limits`, `tenant_commercial_configurations`, `tenant_subscription_configurations`, `tenant_admin_contacts`, `tenant_onboarding_records`, `tenant_product_access`, `tenant_module_access`, `audit_logs`) are bundled in a single `batch(env.DB, statements)`.
- **Failure Injection Evidence (Audit Probe 1)**: Injecting an invalid `created_by` foreign key forced statement `tenant_onboarding_records` to fail mid-batch. Result: `Downstream FK failure threw: true | Remaining tenants: 0 | Remaining commercial rows: 0`. Rollback is genuinely atomic.

### Pricing Engine Authoritativeness
- **Verified**: Server calls `calculateEstimatedBilling(commercial)` directly (`owner.js:197` & `owner.js:426`) and ignores any client-submitted totals. Phase 2 creates zero rows in invoice/payment tables (none exist in schema yet).

### Authorization & Edge Runtime Verification
- **Live `wrangler dev` Runtime Probes**:
  - Unauthenticated `[GET /config, POST /tenants, GET /tenants/:id, PUT /tenants/:id]`: `[401, 401, 401, 401]` ✅
  - Evil CORS Origin (`https://attacker.example.com`) on `GET /config`: `403 CORS_ORIGIN_DENIED` ✅
  - Malformed JSON on `POST /tenants`: `400 INVALID_JSON` ✅
  - Non-existent tenant ID on `PUT /tenants/nonexistent-id`: `404` ✅
- **Phase 1.1 Security Regression (`test/run_all_tests.js`)**: `22 PASSED | 0 FAILED` (simulated transactional `node:sqlite` D1 adapter) ✅
- **Phase 2 Onboarding Suite (`test/phase2_onboarding.test.js`)**: `11 PASSED | 0 FAILED` (simulated transactional `node:sqlite` D1 adapter) ✅
- **Local Cloudflare D1 Migrations (`0001` & `0002`)**: Previously executed on `.wrangler\state\v3\d1` (`22` + `27` SQL commands) and tested live via `wrangler dev` ✅

---

## 5. Proposed Remediation Scope (Phase 2.1 — Pending Your Approval)

Before starting Phase 3, approve a focused **Phase 2.1 Remediation** on branch `feature/phase2-company-onboarding` (or a remediation sub-branch) covering:
1. Add `migrations/0003_phase2_constraints.sql` with partial `UNIQUE` index on `tenants(gst_number)` and `request_hash` column on `tenant_onboarding_records`.
2. Reject negative monetary inputs / out-of-range GST rates (`P2-01`) and `MAX_SAFE_INTEGER` bounds (`P2-07`) in `validation.js` & `pricing.js`.
3. Fix `handleUpdateTenant` (`owner.js`) to update `tenant_subscription_configurations` & `tenant_settings`, guard `purchased < used` limits cleanly (`409`), and log `old_values` in `audit_logs` (`P2-02`, `P2-06`, `P2-10`).
4. Fix `public/app.js` Edit flow (`btn_det_edit`) to hydrate `products`, `modules`, `subscription`, and `documents`, plus disable submit/draft buttons during requests (`P2-03`, `P2-08`).
5. Enforce idempotency `request_hash` matching (`422`) and handle concurrent constraint collisions cleanly (`P2-05`).
6. Add automated tests covering all 6 remediated edge cases and re-verify against live `wrangler dev` + local D1.
