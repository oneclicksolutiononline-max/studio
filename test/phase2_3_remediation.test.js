// OneClick SaaS Platform — Phase 2.3 Security & Validation Remediation Test Suite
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
  console.log('\n🚀 Starting OneClick SaaS Platform — Phase 2.3 Security & Validation Test Suite\n');

  const db = new D1Mock();
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_phase1_foundation.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0002_phase2_company_onboarding.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0003_phase2_constraints.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0004_phase3_admin_activation.sql'), 'utf8'));

  const { hashPassword } = require('../src/lib/crypto');
  const { signJwt, resolveJwtSecret, DEV_FALLBACK_JWT_SECRET } = require('../src/lib/jwt');
  const { authenticate } = require('../src/middleware/auth');
  const { handleLogin } = require('../src/routes/auth');
  const { handlePreflight } = require('../src/lib/cors');
  const { computeRenewalDate } = require('../src/lib/pricing');
  const { handleCreateTenant, handleUpdateTenant, handleUpdateTenantStatus, handleGetTenantById } = require('../src/routes/owner');
  const { generateDevSeedSql } = require('../scripts/seed_dev');

  const ownerEmail = 'superadmin@oneclicksolution.online';
  const ownerPass = 'Phase23!TestOwnerSecret';
  db.sqlite.prepare(`
    INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
    VALUES ('usr_owner', ?, ?, 'Platform Owner', 1, 'active')
  `).run(ownerEmail, await hashPassword(ownerPass));
  const owner = { id: 'usr_owner', email: ownerEmail, isPlatformOwner: true };

  const devEnv = {
    DB: db,
    ENVIRONMENT: 'development',
    JWT_SECRET: 'test-dev-secret-phase23',
    JWT_ISSUER: 'https://studio.oneclicksolution.online',
    JWT_AUDIENCE: 'oneclick-saas',
    ALLOWED_ORIGINS: 'https://studio.oneclicksolution.online'
  };

  const makePayload = (overrides = {}) => {
    const uniq = Math.random().toString(36).slice(2, 7).toUpperCase();
    return {
      idempotencyKey: Object.prototype.hasOwnProperty.call(overrides, 'idempotencyKey') ? overrides.idempotencyKey : `idem_p23_${uniq}`,
      company: Object.assign({
        companyName: `Phase23 Co ${uniq}`,
        companyCode: `P23${uniq}`,
        contactPerson: 'Director',
        primaryEmail: `dir_${uniq.toLowerCase()}@example.com`,
        primaryMobile: '9876543210',
        city: 'Pune', state: 'Maharashtra', pincode: '411001', country: 'India'
      }, overrides.company || {}),
      commercial: Object.assign({
        currency: 'INR', employeeBillingMethod: 'per_employee',
        billableEmployees: 10, perEmployeeRate: 100,
        billableUsers: 0, perUserRate: 0, monthlyBaseFee: 0, additionalCharges: 0, setupFee: 0,
        discountType: 'none', discountValue: 0, billingCycle: 'monthly', gstEnabled: true, gstRatePercent: 18, taxType: 'CGST_SGST'
      }, overrides.commercial || {}),
      limits: Object.assign({ purchasedEmployees: 10, purchasedUsers: 5 }, overrides.limits || {}),
      products: overrides.products !== undefined ? overrides.products : [{ productKey: 'oneclick_hrms', isEnabled: true }],
      modules: overrides.modules !== undefined ? overrides.modules : [{ productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: true }],
      subscription: Object.assign({ subscriptionName: 'P23 Plan', subscriptionType: 'custom', billingCycle: 'monthly', status: 'active' }, overrides.subscription || {}),
      adminContact: Object.assign({ fullName: 'Director', email: `adm_${uniq.toLowerCase()}@example.com`, mobile: '9876543210' }, overrides.adminContact || {}),
      documents: Object.assign({ agreementRequired: true, agreementStatus: 'signed', categories: ['Agreement', 'PAN'] }, overrides.documents || {})
    };
  };

  // =========================================================================
  // A2-01: JWT SECRET FAIL-CLOSED PRODUCTION SECURITY
  // =========================================================================
  console.log('--- A2-01: JWT Secret Fail-Closed Production Security ---');
  await test('Production + missing JWT_SECRET fails closed on login and authenticate without creating session', async () => {
    const prodNoSecret = { DB: db, ENVIRONMENT: 'production', JWT_ISSUER: devEnv.JWT_ISSUER, JWT_AUDIENCE: devEnv.JWT_AUDIENCE };
    const beforeSess = db.sqlite.prepare('SELECT COUNT(*) AS c FROM user_sessions').get().c;
    const loginRes = await handleLogin(new Request('https://studio.oneclicksolution.online/api/v1/auth/login', {
      method: 'POST',
      headers: { 'X-Environment': 'development' }, // Attempt header spoof
      body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    }), prodNoSecret);
    const loginBody = await loginRes.json();
    assert(loginRes.status === 500 && loginBody.error === 'AUTH_CONFIGURATION_ERROR', `Expected 500 AUTH_CONFIGURATION_ERROR, got ${loginRes.status}`);
    const afterSess = db.sqlite.prepare('SELECT COUNT(*) AS c FROM user_sessions').get().c;
    assert(beforeSess === afterSess, 'No session created when secret missing');

    const forged = await signJwt({ sub: 'usr_owner', sid: 'fake_sid', isOwner: true }, DEV_FALLBACK_JWT_SECRET, 300);
    const authRes = await authenticate(new Request('https://studio.oneclicksolution.online/api/v1/owner/tenants', {
      headers: { Authorization: `Bearer ${forged}`, 'X-Environment': 'development' }
    }), prodNoSecret);
    assert(!authRes.authenticated && authRes.status === 500 && authRes.error === 'AUTH_CONFIGURATION_ERROR', 'authenticate must fail closed when production secret missing');
  });

  await test('Production + attempted default-secret literal is rejected fail-closed', async () => {
    const prodDefaultSecret = { DB: db, ENVIRONMENT: 'production', JWT_SECRET: DEV_FALLBACK_JWT_SECRET, JWT_ISSUER: devEnv.JWT_ISSUER, JWT_AUDIENCE: devEnv.JWT_AUDIENCE };
    let threw = false;
    try { resolveJwtSecret(prodDefaultSecret); } catch (_) { threw = true; }
    assert(threw, 'resolveJwtSecret must reject dev fallback in production');

    const loginRes = await handleLogin(new Request('https://studio.oneclicksolution.online/api/v1/auth/login', {
      method: 'POST', body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    }), prodDefaultSecret);
    assert(loginRes.status === 500 && (await loginRes.json()).error === 'AUTH_CONFIGURATION_ERROR', 'Login must refuse default secret in production');
  });

  await test('Production + strong JWT_SECRET works and rejects dev-fallback or wrong-secret JWTs without leaking secret', async () => {
    const strongSecret = 'prod-super-strong-32byte-hmac-key-2026!';
    const prodEnv = { DB: db, ENVIRONMENT: 'production', JWT_SECRET: strongSecret, JWT_ISSUER: devEnv.JWT_ISSUER, JWT_AUDIENCE: devEnv.JWT_AUDIENCE };
    const loginRes = await handleLogin(new Request('https://studio.oneclicksolution.online/api/v1/auth/login', {
      method: 'POST', body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    }), prodEnv);
    const loginText = await loginRes.text();
    assert(loginRes.status === 200 && !loginText.includes(strongSecret), 'Login succeeds without exposing secret');
    const token = JSON.parse(loginText).token;

    const okAuth = await authenticate(new Request('https://studio.oneclicksolution.online/api/v1/owner/tenants', {
      headers: { Authorization: `Bearer ${token}` }
    }), prodEnv);
    assert(okAuth.authenticated && okAuth.user.isPlatformOwner, 'Valid production JWT authenticates');

    const forgedFallback = await signJwt({ sub: 'usr_owner', sid: 'any' }, DEV_FALLBACK_JWT_SECRET, 300);
    const badAuth1 = await authenticate(new Request('https://x', { headers: { Authorization: `Bearer ${forgedFallback}` } }), prodEnv);
    assert(!badAuth1.authenticated && badAuth1.status === 401, 'Fallback-signed JWT rejected in production');

    const wrongSigned = await signJwt({ sub: 'usr_owner', sid: 'any' }, 'wrong-secret', 300);
    const badAuth2 = await authenticate(new Request('https://x', { headers: { Authorization: `Bearer ${wrongSigned}` } }), prodEnv);
    assert(!badAuth2.authenticated && badAuth2.status === 401, 'Wrong-secret JWT rejected');
  });

  await test('Development supports missing fallback or configured secret cleanly', async () => {
    const devFallbackEnv = { DB: db, ENVIRONMENT: 'development', JWT_ISSUER: devEnv.JWT_ISSUER, JWT_AUDIENCE: devEnv.JWT_AUDIENCE };
    const r1 = await handleLogin(new Request('http://localhost/api/v1/auth/login', {
      method: 'POST', body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    }), devFallbackEnv);
    assert(r1.status === 200, 'Dev missing secret uses fallback');
    const tok1 = (await r1.json()).token;
    assert((await authenticate(new Request('http://localhost', { headers: { Authorization: `Bearer ${tok1}` } }), devFallbackEnv)).authenticated, 'Dev fallback verifies');

    const r2 = await handleLogin(new Request('http://localhost/api/v1/auth/login', {
      method: 'POST', body: JSON.stringify({ email: ownerEmail, password: ownerPass })
    }), devEnv);
    assert(r2.status === 200, 'Dev configured secret succeeds');
  });

  // =========================================================================
  // A2-02: DATABASE ENUM VALIDATION ON CREATE & UPDATE
  // =========================================================================
  console.log('\n--- A2-02: Enum Validation Before DB Writes ---');
  const baseTenantRes = await handleCreateTenant(new Request('http://localhost', {
    method: 'POST', body: JSON.stringify(makePayload({ company: { companyCode: 'BASE23' } }))
  }), devEnv, owner);
  assert(baseTenantRes.status === 201, 'Baseline tenant created');
  const baseId = (await baseTenantRes.json()).tenant.id;

  const enumSpecs = [
    ['commercial', 'taxType', 'TaxType', 'IGST', 'VAT_INVALID', 'Cgst_Sgst'],
    ['commercial', 'employeeBillingMethod', 'EmployeeBillingMethod', 'tiered', 'per_head', 'Per_Employee'],
    ['subscription', 'subscriptionType', 'SubscriptionType', 'enterprise', 'gold_plan', 'Custom'],
    ['documents', 'agreementStatus', 'AgreementStatus', 'verified', 'archived_bad', 'Signed']
  ];

  for (const [section, field, label, validVal, badStr, mixedCase] of enumSpecs) {
    await test(`Enum ${section}.${field}: valid accepts; invalid/empty/null/number/object/array/mixed-case reject with 400 on POST & PUT`, async () => {
      // Valid on POST
      const pValid = makePayload({ [section]: { [field]: validVal } });
      const rOk = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pValid) }), devEnv, owner);
      assert(rOk.status === 201, `${field} valid '${validVal}' should succeed, got ${rOk.status}`);

      const badInputs = [badStr, '', '   ', null, 123, { a: 1 }, ['x'], mixedCase];
      for (const bad of badInputs) {
        const beforeCnt = db.sqlite.prepare('SELECT COUNT(*) AS c FROM tenants').get().c;
        const pBad = makePayload({ [section]: { [field]: bad } });
        const rPostBad = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pBad) }), devEnv, owner);
        assert(rPostBad.status === 400 && (await rPostBad.json()).error === 'VALIDATION_ERROR', `POST ${field}=${JSON.stringify(bad)} must return 400 VALIDATION_ERROR, got ${rPostBad.status}`);
        assert(db.sqlite.prepare('SELECT COUNT(*) AS c FROM tenants').get().c === beforeCnt, `D1 unchanged after invalid POST ${field}`);

        const rPutBad = await handleUpdateTenant(new Request('http://localhost', {
          method: 'PUT', body: JSON.stringify({ [section]: { [field]: bad } })
        }), devEnv, owner, baseId);
        assert(rPutBad.status === 400 && (await rPutBad.json()).error === 'VALIDATION_ERROR', `PUT ${field}=${JSON.stringify(bad)} must return 400 VALIDATION_ERROR, got ${rPutBad.status}`);
      }
    });
  }

  // =========================================================================
  // A2-03: CORS PREFLIGHT CONFIGURATION
  // =========================================================================
  console.log('\n--- A2-03: CORS Preflight Methods & Headers ---');
  await test('Preflight allows approved origin with PUT & X-Idempotency-Key and denies unapproved origins', async () => {
    const okPreflight = handlePreflight(new Request('https://studio.oneclicksolution.online/api/v1/owner/tenants/123', {
      method: 'OPTIONS',
      headers: { Origin: 'https://studio.oneclicksolution.online', 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'Content-Type, Authorization, X-Idempotency-Key' }
    }), devEnv);
    assert(okPreflight.status === 204, 'Approved origin preflight returns 204');
    const methods = okPreflight.headers.get('Access-Control-Allow-Methods') || '';
    const hdrs = okPreflight.headers.get('Access-Control-Allow-Headers') || '';
    assert(methods.includes('PUT') && methods.includes('GET') && methods.includes('POST') && methods.includes('PATCH') && methods.includes('DELETE'), `Methods must include PUT: ${methods}`);
    assert(hdrs.includes('X-Idempotency-Key') && hdrs.includes('Authorization') && hdrs.includes('Content-Type'), `Headers must include X-Idempotency-Key: ${hdrs}`);

    const badPreflight = handlePreflight(new Request('https://studio.oneclicksolution.online/api/v1/owner/tenants', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil-cors.example.com' }
    }), devEnv);
    assert(badPreflight.status === 403 && badPreflight.headers.get('Access-Control-Allow-Origin') === null, 'Disallowed origin preflight rejected with 403');
  });

  // =========================================================================
  // A2-04: PAYLOAD NORMALIZATION & HEADER/BODY IDEMPOTENCY CONFLICT
  // =========================================================================
  console.log('\n--- A2-04: Duplicates, Optional Dates & Header/Body Idempotency ---');
  await test('Duplicate products and duplicate modules reject cleanly with 400 VALIDATION_ERROR', async () => {
    const pDupP = makePayload({ products: [{ productKey: 'oneclick_hrms', isEnabled: true }, { productKey: 'oneclick_hrms', isEnabled: false }] });
    const rP = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pDupP) }), devEnv, owner);
    assert(rP.status === 400 && (await rP.json()).error === 'VALIDATION_ERROR', `Expected 400 for dup product, got ${rP.status}`);

    const pDupM = makePayload({ modules: [{ productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: true }, { productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: false }] });
    const rM = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pDupM) }), devEnv, owner);
    assert(rM.status === 400 && (await rM.json()).error === 'VALIDATION_ERROR', `Expected 400 for dup module, got ${rM.status}`);
  });

  await test('Optional dates: spaces trimmed identically for hash, empty/null treated uniformly, invalid dates rejected', async () => {
    const kOpt = 'idem_opt_date_23';
    const pOpt1 = makePayload({ idempotencyKey: kOpt, documents: { agreementDate: ' 2026-01-15 ', contractEndDate: '' } });
    const r1 = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pOpt1) }), devEnv, owner);
    assert(r1.status === 201, 'Trimmed optional date accepted');
    const tId = (await r1.json()).tenant.id;
    const det = await (await handleGetTenantById(new Request('http://localhost'), devEnv, tId)).json();
    assert(det.onboarding.agreement_date === '2026-01-15' && det.onboarding.contract_end_date === null, 'Dates trimmed & empty normalized to null');

    const pOpt2 = makePayload({ idempotencyKey: kOpt, company: pOpt1.company, adminContact: pOpt1.adminContact, documents: { agreementDate: '2026-01-15', contractEndDate: '   ' } });
    const r2 = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pOpt2) }), devEnv, owner);
    assert(r2.status === 200 && (await r2.json()).idempotentReplay === true, 'Equivalent trimmed/empty optional dates replay identically');

    for (const badOpt of ['2026-02-30', 'not-a-date', 12345]) {
      const pBadOpt = makePayload({ documents: { agreementDate: badOpt } });
      const rBad = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pBadOpt) }), devEnv, owner);
      assert(rBad.status === 400 && (await rBad.json()).error === 'VALIDATION_ERROR', `Invalid optional date ${badOpt} rejected`);
    }
  });

  await test('Header/body idempotency key: header-only, body-only, matching, conflicting (400), diff payload (422)', async () => {
    // Conflicting header and body -> 400 INVALID_IDEMPOTENCY_KEY
    const rConf = await handleCreateTenant(new Request('http://localhost', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': 'hdr_key_1' },
      body: JSON.stringify(makePayload({ idempotencyKey: 'body_key_2' }))
    }), devEnv, owner);
    assert(rConf.status === 400 && (await rConf.json()).error === 'INVALID_IDEMPOTENCY_KEY', 'Conflicting header & body key must reject 400');

    // Header only -> 201, matching header+body -> 200 replay, diff payload -> 422
    const pHdrOnly = makePayload();
    delete pHdrOnly.idempotencyKey;
    const rHdrCreate = await handleCreateTenant(new Request('http://localhost', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': 'only_hdr_key_23' },
      body: JSON.stringify(pHdrOnly)
    }), devEnv, owner);
    assert(rHdrCreate.status === 201, 'Header-only key creates tenant');
    const tid = (await rHdrCreate.json()).tenant.id;

    const pMatch = JSON.parse(JSON.stringify(pHdrOnly));
    pMatch.idempotencyKey = ' only_hdr_key_23 ';
    const rMatchReplay = await handleCreateTenant(new Request('http://localhost', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': 'only_hdr_key_23' },
      body: JSON.stringify(pMatch)
    }), devEnv, owner);
    const dReplay = await rMatchReplay.json();
    assert(rMatchReplay.status === 200 && dReplay.idempotentReplay === true && dReplay.tenant.id === tid, 'Matching header+body key replays cleanly');

    const pDiff = JSON.parse(JSON.stringify(pHdrOnly));
    pDiff.company.companyName = 'Modified Name Conflict';
    const rDiff = await handleCreateTenant(new Request('http://localhost', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': 'only_hdr_key_23' },
      body: JSON.stringify(pDiff)
    }), devEnv, owner);
    assert(rDiff.status === 422 && (await rDiff.json()).error === 'IDEMPOTENCY_KEY_REUSED', 'Diff payload returns 422');
  });

  // =========================================================================
  // A2-05: SUBSCRIPTION START DATE CALENDAR VALIDATION
  // =========================================================================
  console.log('\n--- A2-05: Strict YYYY-MM-DD & Calendar Date Validation ---');
  await test('Accepts valid leap-year date (2024-02-29) and rejects impossible/malformed subscriptionStartDate', async () => {
    const pLeap = makePayload({ commercial: { subscriptionStartDate: ' 2024-02-29 ', billingCycle: 'custom', customCycleDays: 1 }, subscription: { billingCycle: 'custom' } });
    const rLeap = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(pLeap) }), devEnv, owner);
    assert(rLeap.status === 201, 'Leap date 2024-02-29 must succeed');
    const det = await (await handleGetTenantById(new Request('http://localhost'), devEnv, (await rLeap.json()).tenant.id)).json();
    assert(det.commercial.subscription_start_date === '2024-02-29' && det.commercial.renewal_date === '2024-03-01', 'Leap calculation 2024-02-29 + 1d = 2024-03-01');

    for (const badStart of ['2026-02-30', '2025-02-29', '2026-13-01', '2026-00-10', '01-01-2026', 'not-a-date', '', null, 20260101]) {
      const rBad = await handleCreateTenant(new Request('http://localhost', {
        method: 'POST', body: JSON.stringify(makePayload({ commercial: { subscriptionStartDate: badStart } }))
      }), devEnv, owner);
      assert(rBad.status === 400 && (await rBad.json()).error === 'VALIDATION_ERROR', `Bad startDate ${JSON.stringify(badStart)} must return 400`);
    }

    let renThrew = false;
    try { computeRenewalDate('2026-02-30', 'monthly'); } catch (_) { renThrew = true; }
    assert(renThrew, 'computeRenewalDate must throw instead of silently using Date.now()');
  });

  // =========================================================================
  // A2-06: SEED SCRIPT PRODUCTION GUARD
  // =========================================================================
  console.log('\n--- A2-06: Dev Seed Script Production Safety ---');
  await test('seed_dev refuses production, unconfirmed dev, or missing password, and never prints secrets', async () => {
    for (const envCase of [
      { ENVIRONMENT: 'production', DEV_SEED_CONFIRM: 'true', OWNER_PASSWORD: 'StrongPassword123!' },
      { NODE_ENV: 'production', ENVIRONMENT: 'development', DEV_SEED_CONFIRM: 'true', OWNER_PASSWORD: 'StrongPassword123!' },
      { ENVIRONMENT: 'development', OWNER_PASSWORD: 'StrongPassword123!' }, // Missing DEV_SEED_CONFIRM
      { ENVIRONMENT: 'development', DEV_SEED_CONFIRM: 'true' }, // Missing password
      { ENVIRONMENT: 'development', DEV_SEED_CONFIRM: 'true', OWNER_PASSWORD: 'short' }
    ]) {
      let rejected = false;
      try { await generateDevSeedSql(envCase, []); } catch (_) { rejected = true; }
      assert(rejected, `Expected rejection for ${JSON.stringify(Object.keys(envCase))}`);
    }

    const strongDevPass = 'DevOnly!Secure99SeedPass';
    const out = await generateDevSeedSql({ ENVIRONMENT: 'development', DEV_SEED_CONFIRM: 'true', OWNER_PASSWORD: strongDevPass }, []);
    assert(out.sql.includes('INSERT INTO platform_users') && !out.sql.includes(strongDevPass), 'Dev SQL generated with PBKDF2 hash and never exposes plaintext password');
  });

  // =========================================================================
  // A2-07: SOFT-DELETED TENANT STATUS UPDATE GUARD
  // =========================================================================
  console.log('\n--- A2-07: Soft-Deleted Tenant Status Update Guard ---');
  await test('Rejects status update on soft-deleted tenant (404) while active tenant updates succeed', async () => {
    const rAct = await handleUpdateTenantStatus(new Request('http://localhost', {
      method: 'PATCH', body: JSON.stringify({ status: 'suspended', reason: 'Billing check' })
    }), devEnv, owner, baseId);
    assert(rAct.status === 200 && (await rAct.json()).status === 'suspended', 'Active tenant status update works');

    db.sqlite.prepare("UPDATE tenants SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?").run(baseId);
    const auditsBefore = db.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE tenant_id = ?').get(baseId).c;

    const rDel = await handleUpdateTenantStatus(new Request('http://localhost', {
      method: 'PATCH', body: JSON.stringify({ status: 'active' })
    }), devEnv, owner, baseId);
    assert(rDel.status === 404 && (await rDel.json()).error === 'NOT_FOUND', 'Soft-deleted tenant must return 404 NOT_FOUND');

    const row = db.sqlite.prepare('SELECT status, deleted_at FROM tenants WHERE id = ?').get(baseId);
    assert(row.status === 'suspended' && row.deleted_at !== null, 'Soft-deleted tenant status cannot be altered');
    assert(db.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE tenant_id = ?').get(baseId).c === auditsBefore, 'No audit log added for rejected status change');
  });

  console.log('\n======================================================');
  console.log(`🎉 PHASE 2.3 TEST SUMMARY: ${passed} PASSED | ${failed} FAILED`);
  console.log('======================================================\n');
  if (failed > 0) process.exit(1);
}

run().catch(e => { console.error(e); process.exit(1); });
