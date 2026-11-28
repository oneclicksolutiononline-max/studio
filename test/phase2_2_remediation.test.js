// OneClick SaaS Platform — Phase 2.2 Security & Billing Remediation Test Suite
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

class D1Mock {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
  }
  prepare(sql) {
    const sqlite = this.sqlite;
    return {
      sql, params: [],
      bind(...params) {
        return {
          sql, params,
          async all() { return { results: sqlite.prepare(sql).all(...params) }; },
          async first() { const r = sqlite.prepare(sql).all(...params); return r.length ? r[0] : null; },
          async run() {
            const info = sqlite.prepare(sql).run(...params);
            return { success: true, meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
          }
        };
      }
    };
  }
  async batch(statements) {
    this.sqlite.exec('BEGIN IMMEDIATE;');
    try {
      const results = [];
      for (const stmt of statements) results.push(await stmt.run());
      this.sqlite.exec('COMMIT;');
      return results;
    } catch (err) {
      this.sqlite.exec('ROLLBACK;');
      throw err;
    }
  }
  exec(raw) { this.sqlite.exec(raw); }
}

let passed = 0;
let failed = 0;
function assert(cond, msg) { if (!cond) throw new Error(`Assertion Failed: ${msg}`); }
async function test(name, fn) {
  try { await fn(); console.log(`  ✅ PASS: ${name}`); passed++; }
  catch (e) { console.error(`  ❌ FAIL: ${name}\n     ${e.message}`); failed++; }
}

function collectFiles(dir) {
  let out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out = out.concat(collectFiles(full));
    else out.push(full);
  }
  return out;
}

async function run() {
  console.log('\n🚀 Starting OneClick SaaS Platform — Phase 2.2 Security & Billing Test Suite\n');

  const db = new D1Mock();
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_phase1_foundation.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0002_phase2_company_onboarding.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0003_phase2_constraints.sql'), 'utf8'));

  const env = { DB: db, ENVIRONMENT: 'development' };
  const { hashPassword, canonicalJson } = require('../src/lib/crypto');
  const { calculateEstimatedBilling, computeRenewalDate } = require('../src/lib/pricing');
  const { handleCreateTenant, handleUpdateTenant, handleGetTenantById } = require('../src/routes/owner');

  db.sqlite.prepare(`
    INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
    VALUES ('usr_owner', 'superadmin@oneclicksolution.online', ?, 'Platform Owner', 1, 'active')
  `).run(await hashPassword('TestSuiteOwner#2026'));
  const owner = { id: 'usr_owner', email: 'superadmin@oneclicksolution.online', isPlatformOwner: true };

  const validPayload = (overrides = {}) => ({
    idempotencyKey: overrides.idempotencyKey || 'idem-' + Math.random().toString(36).slice(2),
    company: Object.assign({
      companyName: 'Canon Systems Pvt Ltd',
      companyCode: 'CAN1',
      gstNumber: '27AABCU9603R1ZM',
      panNumber: 'AABCU9603R',
      contactPerson: 'Director',
      primaryEmail: 'dir@can1.com',
      primaryMobile: '9876543210',
      city: 'Pune', state: 'Maharashtra', pincode: '411001', country: 'India'
    }, overrides.company || {}),
    commercial: Object.assign({
      currency: 'INR', billableEmployees: 10, perEmployeeRate: 100,
      billableUsers: 0, perUserRate: 0, monthlyBaseFee: 500, additionalCharges: 0, setupFee: 0,
      discountType: 'none', discountValue: 0, billingCycle: 'monthly', gstEnabled: true, gstRatePercent: 18, taxType: 'CGST_SGST'
    }, overrides.commercial || {}),
    limits: Object.assign({ purchasedEmployees: 10, purchasedUsers: 5 }, overrides.limits || {}),
    products: overrides.products || [{ productKey: 'oneclick_hrms', isEnabled: true }],
    modules: overrides.modules || [{ productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: true }],
    subscription: Object.assign({ subscriptionName: 'CAN1 Plan', status: 'active' }, overrides.subscription || {}),
    adminContact: Object.assign({ fullName: 'Director', email: 'admin@can1.com', mobile: '9876543210' }, overrides.adminContact || {}),
    documents: Object.assign({ agreementRequired: true, agreementStatus: 'signed', categories: ['GST Certificate', 'PAN'] }, overrides.documents || {})
  });

  // =========================================================================
  // R2-01: LEGACY AUTO-ADMIN REMOVAL & ZERO HARDCODED PASSWORDS
  // =========================================================================
  console.log('--- R2-01: Legacy Auto-Admin Removal & Password Hygiene ---');
  await test('Legacy flat payload is rejected with 400 INVALID_ONBOARDING_PAYLOAD and creates zero rows', async () => {
    const res = await handleCreateTenant(new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({
        companyName: 'Legacy Bypass Co', companyCode: 'LEG1',
        contactPerson: 'Bypass User', contactEmail: 'legacy@bypass.com'
      })
    }), env, owner);
    const data = await res.json();
    assert(res.status === 400 && data.error === 'INVALID_ONBOARDING_PAYLOAD', `Expected 400 INVALID_ONBOARDING_PAYLOAD, got ${res.status} ${data.error}`);
    assert(!db.sqlite.prepare("SELECT id FROM tenants WHERE company_code = 'LEG1'").get(), 'No tenant created');
    assert(!db.sqlite.prepare("SELECT id FROM platform_users WHERE email = 'legacy@bypass.com'").get(), 'No admin created');
  });

  await test('Array or primitive body rejected safely with 400 INVALID_ONBOARDING_PAYLOAD', async () => {
    const res = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: '[]' }), env, owner);
    assert(res.status === 400 && (await res.json()).error === 'INVALID_ONBOARDING_PAYLOAD', 'Array body rejected');
  });

  await test('Zero hardcoded passwords or legacy handler references remain in src/, scripts/, public/', async () => {
    const files = [
      ...collectFiles(path.join(__dirname, '..', 'src')),
      ...collectFiles(path.join(__dirname, '..', 'scripts')),
      ...collectFiles(path.join(__dirname, '..', 'public'))
    ];
    const forbidden = ['handleLegacyFixtureTenantCreate', 'Admin@OneClick2026!', 'Member@OneClick2026!', 'Owner@OneClick2026!'];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const needle of forbidden) {
        assert(!content.includes(needle), `Forbidden string '${needle}' found in ${file}`);
      }
    }
  });

  await test('Valid Phase 2 onboarding creates pending_phase_3 contact with ZERO active admin account', async () => {
    const p = validPayload({ idempotencyKey: 'idem-can1-init' });
    const res = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(p) }), env, owner);
    assert(res.status === 201, 'Valid onboarding succeeds');
    const adminUser = db.sqlite.prepare("SELECT id FROM platform_users WHERE email = 'admin@can1.com'").get();
    assert(!adminUser, 'Active Company Admin account must NOT be created in Phase 2');
  });

  // =========================================================================
  // R2-02: IDEMPOTENCY KEY TYPE & FORMAT VALIDATION
  // =========================================================================
  console.log('\n--- R2-02: Idempotency Key Type & Format Validation ---');
  const invalidKeys = [{ bad: 1 }, ['arr'], 12345, true, null, '', '   ', 'has space', 'bad$char', 'a'.repeat(129)];
  for (const badKey of invalidKeys) {
    await test(`Rejects invalid idempotencyKey (${JSON.stringify(badKey).slice(0, 24)}) with 400 INVALID_IDEMPOTENCY_KEY`, async () => {
      const p = validPayload({ company: { companyCode: 'KTEST', companyName: 'K Test Co' } });
      p.idempotencyKey = badKey;
      const res = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(p) }), env, owner);
      const data = await res.json();
      assert(res.status === 400 && data.error === 'INVALID_IDEMPOTENCY_KEY', `Expected 400 INVALID_IDEMPOTENCY_KEY, got ${res.status} ${data.error}`);
    });
  }

  // =========================================================================
  // R2-04: CANONICAL IDEMPOTENCY PAYLOAD HASHING
  // =========================================================================
  console.log('\n--- R2-04: Canonical Idempotency Payload Hashing ---');
  await test('canonicalJson sorts nested object keys deterministically', async () => {
    assert(canonicalJson({ b: 2, a: { y: 1, x: 0 } }) === canonicalJson({ a: { x: 0, y: 1 }, b: 2 }), 'Canonical JSON must match regardless of key order');
  });

  await test('Reordered object keys, reordered product/module arrays & equivalent normalized strings replay cleanly (200)', async () => {
    const p1 = validPayload({
      idempotencyKey: 'idem-canon-test-1',
      company: { companyName: '  Canon Hash Corp  ', companyCode: 'cn10', gstNumber: '27bbbbu9603r1zm', primaryMobile: '+91 98765-43210' },
      products: [{ productKey: 'oneclick_erp', isEnabled: false }, { productKey: 'oneclick_hrms', isEnabled: true }],
      modules: [{ productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: true }, { productKey: 'oneclick_hrms', moduleKey: 'attendance', isEnabled: true }],
      documents: { agreementRequired: true, agreementStatus: 'signed', categories: ['PAN', 'GST Certificate'] }
    });
    const r1 = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(p1) }), env, owner);
    assert(r1.status === 201, 'Initial create succeeds');
    const createdId = (await r1.json()).tenant.id;

    // Replay with reordered keys inside objects, reversed array order, uppercase GSTIN, raw mobile, AND spoofed client requestHash
    const p2 = {
      requestHash: 'spoofed-client-hash-ignored',
      idempotencyKey: 'idem-canon-test-1',
      company: {
        country: 'India', pincode: '411001', state: 'Maharashtra', city: 'Pune',
        primaryMobile: '9876543210', primaryEmail: 'DIR@CAN1.COM', contactPerson: 'Director',
        panNumber: 'aabcu9603r', gstNumber: ' 27BBBBU9603R1ZM ', companyCode: 'CN10', companyName: 'Canon Hash Corp'
      },
      commercial: p1.commercial,
      limits: p1.limits,
      products: [{ isEnabled: true, productKey: 'oneclick_hrms' }, { isEnabled: false, productKey: 'oneclick_erp' }],
      modules: [{ isEnabled: true, moduleKey: 'attendance', productKey: 'oneclick_hrms' }, { isEnabled: true, moduleKey: 'payroll', productKey: 'oneclick_hrms' }],
      subscription: p1.subscription,
      adminContact: p1.adminContact,
      documents: { categories: ['GST Certificate', 'PAN'], agreementStatus: 'signed', agreementRequired: true }
    };
    const r2 = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(p2) }), env, owner);
    const d2 = await r2.json();
    assert(r2.status === 200 && d2.idempotentReplay === true && d2.tenant.id === createdId, `Expected replay 200, got ${r2.status} ${JSON.stringify(d2)}`);
  });

  await test('Same key with genuinely different payload returns 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const pDiff = validPayload({ idempotencyKey: 'idem-canon-test-1', company: { companyName: 'Genuine Change', companyCode: 'CN10', gstNumber: '27BBBBU9603R1ZM' } });
    const res = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pDiff) }), env, owner);
    assert(res.status === 422 && (await res.json()).error === 'IDEMPOTENCY_KEY_REUSED', 'Must reject genuinely different payload');
  });

  // =========================================================================
  // R2-03 & R2-05: BILLING CYCLE SYNC & CUSTOM CYCLE PRORATION
  // =========================================================================
  console.log('\n--- R2-03 & R2-05: Billing Cycle Synchronization & Custom Cycle Logic ---');
  const can1Row = db.sqlite.prepare("SELECT id FROM tenants WHERE company_code = 'CAN1'").get();
  const can1Id = can1Row.id;

  await test('Rejects explicit conflicting billingCycles between commercial and subscription', async () => {
    const res = await handleUpdateTenant(new Request('http://localhost', {
      method: 'PUT', body: JSON.stringify({ commercial: { billingCycle: 'yearly' }, subscription: { billingCycle: 'monthly' } })
    }), env, owner, can1Id);
    assert(res.status === 400 && (await res.json()).errors.billingCycle, 'Conflicting cycles must be rejected');
  });

  await test('Partial PUT with commercial.billingCycle updates BOTH commercial and subscription atomically', async () => {
    const res = await handleUpdateTenant(new Request('http://localhost', {
      method: 'PUT', body: JSON.stringify({ commercial: { billingCycle: 'quarterly' } })
    }), env, owner, can1Id);
    assert(res.status === 200, 'Partial PUT quarterly must succeed');
    const det = await (await handleGetTenantById(new Request('http://localhost'), env, can1Id)).json();
    assert(det.commercial.billing_cycle === 'quarterly' && det.subscription.billing_cycle === 'quarterly', 'Both cycles must match quarterly');
    // Monthly = (10*100 + 500) = 1500. Quarterly (3x) = 4500 + 18% GST (810) = 5310.00 (531000 paise)
    assert(det.commercial.estimated_total_recurring_minor === 531000, `Quarterly total must be 531000, got ${det.commercial.estimated_total_recurring_minor}`);
  });

  await test('Partial PUT with subscription.billingCycle syncs commercial & recalculates yearly/half_yearly', async () => {
    for (const [cycle, mult, expectedTotal] of [['half_yearly', 6, 1062000], ['yearly', 12, 2124000], ['monthly', 1, 177000]]) {
      const res = await handleUpdateTenant(new Request('http://localhost', {
        method: 'PUT', body: JSON.stringify({ subscription: { billingCycle: cycle } })
      }), env, owner, can1Id);
      assert(res.status === 200, `Update to ${cycle} must succeed`);
      const det = await (await handleGetTenantById(new Request('http://localhost'), env, can1Id)).json();
      assert(det.commercial.billing_cycle === cycle && det.subscription.billing_cycle === cycle, `Both must be ${cycle}`);
      assert(det.commercial.estimated_total_recurring_minor === expectedTotal, `${cycle} expected ${expectedTotal}, got ${det.commercial.estimated_total_recurring_minor}`);
    }
  });

  await test('Custom billing cycle proration: 45-day (1.5x) vs 90-day (3.0x) & monthly equivalent', async () => {
    // Monthly rate = 1500 INR (10*100 + 500)
    const c45 = calculateEstimatedBilling({
      billableEmployees: 10, perEmployeeRateMajor: 100, monthlyBaseFeeMajor: 500,
      billingCycle: 'custom', customCycleDays: 45, gstEnabled: true, gstRatePercent: 18, taxType: 'CGST_SGST'
    });
    // 45d = 1.5x * 1500 = 2250 -> +18% GST (405) = 2655.00 (265500 paise), Monthly Eq = 177000 paise
    assert(c45.totalRecurringMinor === 265500, `45d total expected 265500, got ${c45.totalRecurringMinor}`);
    assert(c45.monthlyEquivalentMinor === 177000, `45d monthly equiv expected 177000, got ${c45.monthlyEquivalentMinor}`);

    const c90 = calculateEstimatedBilling({
      billableEmployees: 10, perEmployeeRateMajor: 100, monthlyBaseFeeMajor: 500,
      billingCycle: 'custom', customCycleDays: 90, gstEnabled: true, gstRatePercent: 18, taxType: 'CGST_SGST'
    });
    assert(c90.totalRecurringMinor === 531000, `90d total expected 531000 (3x), got ${c90.totalRecurringMinor}`);
  });

  await test('Custom cycle validation rejects invalid durations & computes renewal date accurately', async () => {
    for (const badDays of [null, 0, -5, 1096, 45.5]) {
      const res = await handleCreateTenant(new Request('http://localhost', {
        method: 'POST',
        body: JSON.stringify(validPayload({
          company: { companyCode: 'CD99', companyName: 'Bad Custom Days', gstNumber: '27MMMMU9603R1ZM' },
          commercial: { billingCycle: 'custom', customCycleDays: badDays }
        }))
      }), env, owner);
      assert(res.status === 400 && (await res.json()).errors.customCycleDays, `Invalid customCycleDays ${badDays} must fail`);
    }

    assert(computeRenewalDate('2026-01-01', 'custom', 45) === '2026-02-15', '2026-01-01 + 45d = 2026-02-15');
    assert(computeRenewalDate('2026-01-01', 'custom', 90) === '2026-04-01', '2026-01-01 + 90d = 2026-04-01');
  });

  await test('Persists 45-day custom cycle in D1 & UI exposes customCycleDays and separate monthly equivalent', async () => {
    const res = await handleUpdateTenant(new Request('http://localhost', {
      method: 'PUT',
      body: JSON.stringify({ commercial: { billingCycle: 'custom', customCycleDays: 45, subscriptionStartDate: '2026-03-01' } })
    }), env, owner, can1Id);
    assert(res.status === 200, '45-day custom update must succeed');
    const det = await (await handleGetTenantById(new Request('http://localhost'), env, can1Id)).json();
    assert(det.commercial.custom_cycle_days === 45 && det.commercial.estimated_total_recurring_minor === 265500, 'Custom 45d persisted accurately');
    assert(det.subscription.renewal_date === '2026-04-15', `Expected 2026-03-01 + 45d = 2026-04-15, got ${det.subscription.renewal_date}`);

    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert(appJs.includes('w_cm_cdays') && appJs.includes('pv_monthly_eq'), 'UI must expose custom duration input and separate monthly equivalent');
  });

  console.log('\n======================================================');
  console.log(`🎉 PHASE 2.2 TEST SUMMARY: ${passed} PASSED | ${failed} FAILED`);
  console.log('======================================================\n');
  if (failed > 0) process.exit(1);
}

run().catch(e => { console.error(e); process.exit(1); });
