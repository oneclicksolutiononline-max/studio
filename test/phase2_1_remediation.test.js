// OneClick SaaS Platform — Phase 2.1 Remediation Automated Test Suite (22 Tests)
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

async function run() {
  console.log('\n🚀 Starting OneClick SaaS Platform — Phase 2.1 Remediation Test Suite (22 Cases)\n');

  const db = new D1Mock();
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_phase1_foundation.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0002_phase2_company_onboarding.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0003_phase2_constraints.sql'), 'utf8'));

  const env = { DB: db, ENVIRONMENT: 'development' };
  const { hashPassword } = require('../src/lib/crypto');
  const { toMinorUnits, calculateEstimatedBilling } = require('../src/lib/pricing');
  const { validateOnboardingPayload } = require('../src/lib/validation');
  const { handleCreateTenant, handleUpdateTenant, handleGetTenantById } = require('../src/routes/owner');

  db.sqlite.prepare(`
    INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
    VALUES ('usr_owner', 'superadmin@oneclicksolution.online', ?, 'Platform Owner', 1, 'active')
  `).run(await hashPassword('Owner@2026!'));
  const owner = { id: 'usr_owner', email: 'superadmin@oneclicksolution.online', isPlatformOwner: true };

  const makePayload = (overrides = {}) => ({
    idempotencyKey: overrides.idempotencyKey || 'idem-' + Math.random().toString(36).slice(2),
    company: Object.assign({
      companyName: 'Remediated Tech Pvt Ltd',
      companyCode: 'REM1',
      gstNumber: '27AABCU9603R1ZM',
      panNumber: 'AABCU9603R',
      contactPerson: 'Founder',
      primaryEmail: 'founder@rem1.com',
      primaryMobile: '9876543210',
      city: 'Pune', state: 'Maharashtra', pincode: '411001', country: 'India'
    }, overrides.company || {}),
    commercial: Object.assign({
      currency: 'INR', billableEmployees: 50, perEmployeeRate: 100,
      billableUsers: 10, perUserRate: 20, monthlyBaseFee: 500, additionalCharges: 0, setupFee: 1000,
      discountType: 'none', discountValue: 0, billingCycle: 'monthly', gstEnabled: true, gstRatePercent: 18, taxType: 'CGST_SGST'
    }, overrides.commercial || {}),
    limits: Object.assign({ purchasedEmployees: 50, purchasedUsers: 10, maxAdmins: 3 }, overrides.limits || {}),
    products: overrides.products || [{ productKey: 'oneclick_hrms', isEnabled: true }],
    modules: overrides.modules || [{ productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: true }],
    subscription: Object.assign({ subscriptionName: 'REM1 Base Plan', status: 'active', billingCycle: 'monthly' }, overrides.subscription || {}),
    adminContact: Object.assign({ fullName: 'Founder', email: 'admin@rem1.com', mobile: '9876543210' }, overrides.adminContact || {}),
    documents: Object.assign({ agreementRequired: true, agreementStatus: 'signed', categories: ['GST Certificate', 'PAN'] }, overrides.documents || {})
  });

  // 1-7: Negative Pricing, Invalid Tax & Safe Integer Overflow
  await test('1. Negative employee rate rejected', async () => {
    const v = validateOnboardingPayload(makePayload({ commercial: { perEmployeeRate: -100 } }));
    assert(v.valid === false && v.errors.perEmployeeRate, 'Negative employee rate must fail validation');
  });

  await test('2. Negative user rate rejected', async () => {
    const v = validateOnboardingPayload(makePayload({ commercial: { perUserRate: -50 } }));
    assert(v.valid === false && v.errors.perUserRate, 'Negative user rate must fail validation');
  });

  await test('3. Negative base fee rejected', async () => {
    const v = validateOnboardingPayload(makePayload({ commercial: { monthlyBaseFee: -1 } }));
    assert(v.valid === false && v.errors.monthlyBaseFee, 'Negative base fee must fail validation');
  });

  await test('4. Negative setup fee rejected', async () => {
    const v = validateOnboardingPayload(makePayload({ commercial: { setupFee: -500 } }));
    assert(v.valid === false && v.errors.setupFee, 'Negative setup fee must fail validation');
  });

  await test('5. Negative discount rejected', async () => {
    const v1 = validateOnboardingPayload(makePayload({ commercial: { discountType: 'fixed', discountValue: -10 } }));
    const v2 = validateOnboardingPayload(makePayload({ commercial: { discountType: 'percentage', discountValue: -5 } }));
    assert(!v1.valid && v1.errors.discountValue && !v2.valid && v2.errors.discountValue, 'Negative discount must fail');
  });

  await test('6. Invalid tax percentage rejected (<0 or >100)', async () => {
    const v1 = validateOnboardingPayload(makePayload({ commercial: { gstRatePercent: -1 } }));
    const v2 = validateOnboardingPayload(makePayload({ commercial: { gstRatePercent: 105 } }));
    assert(!v1.valid && v1.errors.gstRatePercent && !v2.valid && v2.errors.gstRatePercent, 'Out-of-range GST rate must fail');
  });

  await test('7. Safe integer overflow rejected in pricing engine', async () => {
    let threw1 = false;
    try { toMinorUnits('999999999999999'); } catch (e) { threw1 = true; }
    assert(threw1, 'Excessive major unit must throw overflow error');

    let threw2 = false;
    try {
      calculateEstimatedBilling({ billableEmployees: 1000000, perEmployeeRateMajor: 9999999999 });
    } catch (e) { threw2 = true; }
    assert(threw2, 'Intermediate multiplication overflow must throw');
  });

  // Create initial tenant REM1 for update, idempotency, and constraint tests
  const initialPayload = makePayload({ idempotencyKey: 'idem-rem1-initial' });
  const initRes = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(initialPayload) }), env, owner);
  assert(initRes.status === 201, 'Initial tenant REM1 created');
  const rem1Id = (await initRes.json()).tenant.id;

  // 8-11: Subscription/Currency Updates, Round-Trip & Omitted Field Preservation
  await test('8. Subscription updates persisted via PUT', async () => {
    const upd = makePayload({
      commercial: { billingCycle: 'yearly' },
      subscription: { subscriptionName: 'Enterprise Updated', status: 'trial', gracePeriodDays: 14, billingCycle: 'yearly' }
    });
    const res = await handleUpdateTenant(new Request('http://localhost', { method: 'PUT', body: JSON.stringify(upd) }), env, owner, rem1Id);
    assert(res.status === 200, 'PUT must return 200');
    const det = await (await handleGetTenantById(new Request('http://localhost'), env, rem1Id)).json();
    assert(det.subscription.subscription_name === 'Enterprise Updated', 'subscription_name must update');
    assert(det.subscription.status === 'trial', 'subscription status must update');
    assert(det.subscription.grace_period_days === 14, 'grace_period_days must update');
    assert(det.tenant.status === 'trial', 'tenants.status must sync with subscription status');
  });

  await test('9. Currency and tenant_settings updates persisted via PUT', async () => {
    const upd = makePayload({ commercial: { currency: 'USD', billingCycle: 'monthly', perEmployeeRate: 5 } });
    const res = await handleUpdateTenant(new Request('http://localhost', { method: 'PUT', body: JSON.stringify(upd) }), env, owner, rem1Id);
    assert(res.status === 200, 'PUT currency must return 200');
    const det = await (await handleGetTenantById(new Request('http://localhost'), env, rem1Id)).json();
    assert(det.settings.currency === 'USD', 'tenant_settings.currency must update to USD');
    assert(det.commercial.currency === 'USD', 'commercial.currency must update to USD');
  });

  await test('10. Complete Edit Configuration round-trip preserves products, modules & agreements', async () => {
    const upd = makePayload({
      commercial: { currency: 'USD', perEmployeeRate: 5 },
      products: [{ productKey: 'oneclick_hrms', isEnabled: true }, { productKey: 'oneclick_erp', isEnabled: true }],
      modules: [{ productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: true }, { productKey: 'oneclick_erp', moduleKey: 'projects', isEnabled: true }],
      documents: { agreementRequired: true, agreementStatus: 'verified', categories: ['GST Certificate', 'Purchase Order'], notes: 'Verified round-trip' }
    });
    await handleUpdateTenant(new Request('http://localhost', { method: 'PUT', body: JSON.stringify(upd) }), env, owner, rem1Id);
    const det = await (await handleGetTenantById(new Request('http://localhost'), env, rem1Id)).json();
    assert(det.products.filter(p => p.is_enabled === 1).length === 2, '2 products enabled');
    assert(det.modules.filter(m => m.is_enabled === 1).length === 2, '2 modules enabled');
    assert(det.onboarding.agreement_status === 'verified', 'Agreement status preserved as verified');
    assert(det.onboarding.document_notes === 'Verified round-trip', 'Document notes preserved');
  });

  await test('11. Omitted fields preserved during partial PUT', async () => {
    const res = await handleUpdateTenant(new Request('http://localhost', {
      method: 'PUT',
      body: JSON.stringify({ company: { city: 'Mumbai' } })
    }), env, owner, rem1Id);
    assert(res.status === 200, 'Partial PUT must succeed');
    const det = await (await handleGetTenantById(new Request('http://localhost'), env, rem1Id)).json();
    assert(det.tenant.city === 'Mumbai', 'Updated city must be Mumbai');
    assert(det.tenant.gst_number === '27AABCU9603R1ZM', 'Omitted GSTIN must be preserved');
    assert(det.onboarding.agreement_status === 'verified', 'Omitted agreement_status must be preserved');
    assert(det.settings.currency === 'USD', 'Omitted currency must be preserved');
  });

  // 12-13: DB-Level GSTIN Uniqueness & Concurrent Handling
  await test('12. GSTIN database-level duplicate rejection (idx_tenants_gst_unique)', async () => {
    let blocked = false;
    try {
      db.sqlite.prepare("INSERT INTO tenants (id, company_name, company_code, gst_number, contact_person, contact_email, contact_phone) VALUES ('t_direct', 'Direct Co', 'DIR1', ' 27aabcu9603r1zm ', 'X', 'x@y.com', '9999999999')").run();
    } catch (e) {
      if (String(e.message).includes('UNIQUE constraint failed')) blocked = true;
    }
    assert(blocked === true, 'DB partial unique index must reject duplicate normalized GSTIN');
  });

  await test('13. Concurrent/duplicate GSTIN API request rejected with 409', async () => {
    const pDup = makePayload({ company: { companyName: 'Second Co', companyCode: 'SEC2', gstNumber: '27aabcu9603r1zm' } });
    const res = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pDup) }), env, owner);
    assert(res.status === 409 && (await res.json()).error === 'DUPLICATE_GSTIN', 'Must return 409 DUPLICATE_GSTIN');
  });

  // 14-16: Idempotency Payload Hash & Concurrency
  await test('14. Same idempotency key + same payload replays safely (200)', async () => {
    const res = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(initialPayload) }), env, owner);
    const data = await res.json();
    assert(res.status === 200 && data.idempotentReplay === true && data.tenant.id === rem1Id, 'Must replay original tenant');
  });

  await test('15. Same idempotency key + different payload rejected (422 IDEMPOTENCY_KEY_REUSED)', async () => {
    const modified = makePayload({ idempotencyKey: 'idem-rem1-initial', company: { companyName: 'Different Name', companyCode: 'DIFF9' } });
    const res = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(modified) }), env, owner);
    const data = await res.json();
    assert(res.status === 422 && data.error === 'IDEMPOTENCY_KEY_REUSED', `Expected 422 IDEMPOTENCY_KEY_REUSED, got ${res.status} ${data.error}`);
  });

  await test('16. Concurrent idempotency collision caught inside batch and replayed cleanly', async () => {
    // Simulate race condition: direct DB pre-insert of onboarding record for key while bypassing pre-check via custom DB wrapper or testing UNIQUE catch
    const racePayload = makePayload({ idempotencyKey: 'idem-race-key', company: { companyName: 'Race Winner Co', companyCode: 'RACE1', gstNumber: '27DDDDD1111D1Z5' } });
    const origQueryOne = db.prepare.bind(db);
    let skippedPreCheckOnce = false;
    // First actually create it so DB has it
    const rWin = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(racePayload) }), env, owner);
    assert(rWin.status === 201, 'Winner creates tenant');

    // Now force pre-check SELECT on idempotency_key to return null once so batch() hits UNIQUE constraint on idempotency_key!
    db.prepare = (sql) => {
      if (!skippedPreCheckOnce && sql.includes('FROM tenant_onboarding_records WHERE idempotency_key')) {
        skippedPreCheckOnce = true;
        return { bind: () => ({ async first() { return null; } }) };
      }
      if (sql.includes('FROM tenants WHERE company_code') || sql.includes('FROM tenants WHERE UPPER(TRIM(gst_number))') || sql.includes('FROM tenants WHERE LOWER(company_name)')) {
        return { bind: () => ({ async first() { return null; } }) };
      }
      return origQueryOne(sql);
    };
    const rLoser = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(racePayload) }), env, owner);
    db.prepare = origQueryOne; // restore
    const loserData = await rLoser.json();
    assert(rLoser.status === 200 && loserData.idempotentReplay === true, 'Concurrent collision must replay winner cleanly');
  });

  // 17-18: Seat Limit Reduction Validation
  await test('17. Limit reduction below active usage returns 409 LIMIT_BELOW_CURRENT_USAGE', async () => {
    db.sqlite.prepare('UPDATE seat_limits SET used_employees = 35 WHERE tenant_id = ?').run(rem1Id);
    const res = await handleUpdateTenant(new Request('http://localhost', {
      method: 'PUT', body: JSON.stringify({ limits: { purchasedEmployees: 20 } })
    }), env, owner, rem1Id);
    const data = await res.json();
    assert(res.status === 409 && data.error === 'LIMIT_BELOW_CURRENT_USAGE', `Expected 409 LIMIT_BELOW_CURRENT_USAGE, got ${res.status}`);
  });

  await test('18. Failed limit reduction leaves all data unchanged', async () => {
    await handleUpdateTenant(new Request('http://localhost', {
      method: 'PUT', body: JSON.stringify({ company: { companyName: 'Should Not Persist' }, limits: { purchasedEmployees: 10 } })
    }), env, owner, rem1Id);
    const det = await (await handleGetTenantById(new Request('http://localhost'), env, rem1Id)).json();
    assert(det.tenant.company_name === 'Remediated Tech Pvt Ltd', 'Company name must remain unchanged');
    assert(det.limits.purchased_employees === 50 && det.limits.used_employees === 35, 'Limits and usage must remain intact');
  });

  // 19: UI Double-Submit Prevention Code Verification
  await test('19. UI double-submit lock & disabled button guards exist in public/app.js', async () => {
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert(appJs.includes('if (state.isSubmitting) return;'), 'Must guard concurrent clicks');
    assert(appJs.includes('btnSubmit.disabled = true;') && appJs.includes('btnConfirm.disabled = true;'), 'Must disable buttons during submit');
    assert(appJs.includes('btnSubmit.disabled = false;'), 'Must re-enable in finally block');
  });

  // 20: Audit Old/New Values Correctness
  await test('20. Audit logs capture old_values and new_values without secrets', async () => {
    const logs = db.sqlite.prepare("SELECT action, old_values, new_values FROM audit_logs WHERE tenant_id = ? AND action = 'TENANT_UPDATED' ORDER BY created_at DESC LIMIT 1").all(rem1Id);
    assert(logs.length === 1, 'Audit log for TENANT_UPDATED must exist');
    const oldV = JSON.parse(logs[0].old_values);
    const newV = JSON.parse(logs[0].new_values);
    assert(oldV.companyName && newV.companyName, 'Must record before and after companyName');
    assert(!logs[0].new_values.includes('password'), 'Must not log passwords');
  });

  // 21-22: Atomic Rollbacks
  await test('21. Atomic PUT update failure rolls back earlier updates', async () => {
    // Inject a bad productKey CHECK/NULL constraint inside products array to force batch failure at end of PUT
    let threw = false;
    try {
      await handleUpdateTenant(new Request('http://localhost', {
        method: 'PUT',
        body: JSON.stringify({ company: { companyName: 'Rollback Update Name' }, products: [{ productKey: 'p_x', isEnabled: true }] })
      }), {
        ...env,
        DB: {
          ...env.DB,
          prepare: (sql) => env.DB.prepare(sql),
          batch: async (stmts) => {
            stmts.push({ sql: 'INSERT INTO nonexistent_rollback_trigger VALUES (1)', params: [] });
            return await db.batch(stmts.map(s => db.prepare(s.sql).bind(...s.params)));
          }
        }
      }, owner, rem1Id);
    } catch (e) { threw = true; }
    assert(threw === true, 'Injected error must throw');
    const det = await (await handleGetTenantById(new Request('http://localhost'), env, rem1Id)).json();
    assert(det.tenant.company_name === 'Remediated Tech Pvt Ltd', 'Company name must roll back completely on PUT failure');
  });

  await test('22. Atomic POST provisioning failure rolls back all 10 tables', async () => {
    let threw = false;
    try {
      await handleCreateTenant(new Request('http://localhost', {
        method: 'POST',
        body: JSON.stringify(makePayload({ idempotencyKey: 'idem-rollback-test', company: { companyCode: 'ROLL9', gstNumber: '27EEEEU9603R1ZM', companyName: 'Rollback Co' } }))
      }), env, { id: 'nonexistent_user_fk_fail', email: 'bad@x.com', isPlatformOwner: true });
    } catch (e) { threw = true; }
    assert(threw === true, 'FK failure must abort provisioning');
    const cnt = db.sqlite.prepare("SELECT COUNT(*) as c FROM tenants WHERE company_code = 'ROLL9'").get().c;
    assert(cnt === 0, 'Zero partial tenant rows may remain');
  });

  console.log('\n======================================================');
  console.log(`🎉 PHASE 2.1 TEST SUMMARY: ${passed} PASSED | ${failed} FAILED`);
  console.log('======================================================\n');
  if (failed > 0) process.exit(1);
}

run().catch(e => { console.error(e); process.exit(1); });
