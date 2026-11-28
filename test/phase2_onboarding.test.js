// OneClick SaaS Platform — Phase 2 Company Onboarding & Provisioning Test Suite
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
      sql,
      params: [],
      bind(...params) {
        return {
          sql,
          params,
          async all() { return { results: sqlite.prepare(sql).all(...params) }; },
          async first() {
            const rows = sqlite.prepare(sql).all(...params);
            return rows.length > 0 ? rows[0] : null;
          },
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
  exec(rawSql) { this.sqlite.exec(rawSql); }
}

let passed = 0;
let failed = 0;
function assert(cond, msg) { if (!cond) throw new Error(`Assertion Failed: ${msg}`); }
async function test(name, fn) {
  try { await fn(); console.log(`  ✅ PASS: ${name}`); passed++; }
  catch (e) { console.error(`  ❌ FAIL: ${name}\n     ${e.message}`); failed++; }
}

async function run() {
  console.log('\n🚀 Starting OneClick SaaS Platform — Phase 2 Company Onboarding Test Suite\n');

  const db = new D1Mock();
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_phase1_foundation.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0002_phase2_company_onboarding.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0003_phase2_constraints.sql'), 'utf8'));

  const env = {
    DB: db,
    ENVIRONMENT: 'development',
    JWT_SECRET: 'test-phase2-secret-2026',
    JWT_ISSUER: 'https://studio.oneclicksolution.online',
    JWT_AUDIENCE: 'oneclick-saas'
  };

  const { hashPassword } = require('../src/lib/crypto');
  const { toMinorUnits, calculateEstimatedBilling } = require('../src/lib/pricing');
  const { validateOnboardingPayload } = require('../src/lib/validation');
  const {
    handleGetOnboardingConfig,
    handleCreateTenant,
    handleListTenants,
    handleGetTenantById,
    handleUpdateTenant
  } = require('../src/routes/owner');

  // Seed Owner
  db.sqlite.prepare(`
    INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
    VALUES ('usr_owner', 'superadmin@oneclicksolution.online', ?, 'Platform Owner', 1, 'active')
  `).run(await hashPassword('Owner@2026!'));
  const ownerUser = { id: 'usr_owner', email: 'superadmin@oneclicksolution.online', isPlatformOwner: true };

  // 1. Integer Minor Unit Financial Tests
  console.log('--- 1. Integer Minor-Unit Billing Engine Tests ---');
  await test('toMinorUnits eliminates floating-point inaccuracy (19.99 -> 1999)', async () => {
    assert(toMinorUnits('19.99') === 1999, '19.99 must convert to exact integer 1999');
    assert(toMinorUnits(100) === 10000, '100 must convert to 10000 paise');
    assert(toMinorUnits('0.10') === 10, '0.10 must convert to 10 paise');
  });

  await test('Transparent commercial calculation: 50 emp x ₹100 + 18% GST = ₹5,900.00', async () => {
    const calc = calculateEstimatedBilling({
      currency: 'INR',
      employeeBillingMethod: 'per_employee',
      billableEmployees: 50,
      perEmployeeRateMajor: 100,
      billableLoginUsers: 0,
      perUserRateMajor: 0,
      monthlyBaseFeeMajor: 0,
      additionalChargesMajor: 0,
      setupFeeMajor: 0,
      discountType: 'none',
      discountValueInput: 0,
      gstEnabled: true,
      gstRatePercent: 18,
      taxType: 'CGST_SGST'
    });
    assert(calc.employeeChargesMinor === 500000, 'Employee charges must be 500000 paise');
    assert(calc.taxableAmountMinor === 500000, 'Taxable amount must be 500000 paise');
    assert(calc.gstAmountMinor === 90000, 'GST 18% must be 90000 paise');
    assert(calc.cgstMinor === 45000 && calc.sgstMinor === 45000, 'CGST/SGST split 45000/45000');
    assert(calc.totalRecurringMinor === 590000, 'Total recurring must be 590000 paise');
  });

  await test('Percentage discount & base fee calculation in minor units', async () => {
    const calc = calculateEstimatedBilling({
      currency: 'INR',
      employeeBillingMethod: 'per_employee',
      billableEmployees: 100,
      perEmployeeRateMajor: 80,
      monthlyBaseFeeMajor: 1000,
      discountType: 'percentage',
      discountValueInput: 10, // 10%
      gstEnabled: true,
      gstRatePercent: 18,
      taxType: 'IGST'
    });
    // 100*80 + 1000 = 9000 -> -10% (900) = 8100 -> +18% IGST (1458) = 9558
    assert(calc.subtotalMinor === 900000, 'Subtotal 900000');
    assert(calc.discountMinor === 90000, 'Discount 90000');
    assert(calc.taxableAmountMinor === 810000, 'Taxable 810000');
    assert(calc.igstMinor === 145800, 'IGST 145800');
    assert(calc.totalRecurringMinor === 955800, 'Total 955800');
  });

  // 2. Validation & Normalization Tests
  console.log('\n--- 2. Server-Side Validation & Normalization Tests ---');
  await test('Rejects invalid GSTIN, PAN, PIN, mobile, and password fields', async () => {
    const res = validateOnboardingPayload({
      company: {
        companyName: 'Test Co', companyCode: 'bad code!',
        gstNumber: 'INVALID_GST', panNumber: '12345',
        contactPerson: 'User', primaryEmail: 'not-email',
        primaryMobile: '12345', city: 'Pune', state: 'Maharashtra', pincode: '000000'
      },
      adminContact: { password: 'shouldNotBeAllowed', fullName: 'Admin', email: 'a@b.com', mobile: '9876543210' }
    });
    assert(res.valid === false, 'Payload must fail validation');
    assert(res.errors.companyCode, 'Must flag invalid companyCode');
    assert(res.errors.gstNumber, 'Must flag invalid gstNumber');
    assert(res.errors.panNumber, 'Must flag invalid panNumber');
    assert(res.errors.primaryEmail, 'Must flag invalid email');
    assert(res.errors.primaryMobile, 'Must flag invalid Indian mobile');
    assert(res.errors.pincode, 'Must flag invalid PIN');
    assert(res.errors.adminPassword, 'Must reject password field in Phase 2');
  });

  await test('Normalizes uppercase codes/GSTIN/PAN, lowercase emails, and strips +91', async () => {
    const res = validateOnboardingPayload({
      company: {
        companyName: '  Rachana Construction Ltd ', companyCode: ' rcl ',
        gstNumber: '27aabcu9603r1zm', panNumber: 'aabcu9603r',
        contactPerson: 'Sujit Mule', primaryEmail: '  SUJIT@RCL.COM ',
        primaryMobile: '+91 98765-43210', city: 'Pune', state: 'Maharashtra', pincode: '411001'
      },
      adminContact: { fullName: 'Sujit Mule', email: 'ADMIN@RCL.COM', mobile: '9876543210' }
    });
    assert(res.valid === true, `Validation must pass: ${JSON.stringify(res.errors)}`);
    assert(res.normalized.company.companyCode === 'RCL', 'Code normalized to RCL');
    assert(res.normalized.company.gstNumber === '27AABCU9603R1ZM', 'GSTIN uppercased');
    assert(res.normalized.company.primaryEmail === 'sujit@rcl.com', 'Email lowercased');
    assert(res.normalized.company.primaryMobile === '9876543210', '+91 stripped');
  });

  // 3. Atomic Creation, Idempotency & Duplicate Protection Tests
  console.log('\n--- 3. Atomic Creation, Idempotency & Duplicate Protection Tests ---');
  let createdTenantId = '';
  const validWizardPayload = {
    idempotencyKey: 'idem-key-rcl-001',
    company: {
      companyName: 'Rachana Construction Limited', legalName: 'Rachana Construction Limited',
      companyCode: 'RCL', companyType: 'Private Limited (Pvt Ltd)', industry: 'Construction & Infrastructure',
      gstNumber: '27AABCU9603R1ZM', panNumber: 'AABCU9603R',
      registeredAddress: '100 MG Road', city: 'Pune', state: 'Maharashtra', pincode: '411001', country: 'India',
      contactPerson: 'Sujit Mule', contactDesignation: 'Managing Director',
      primaryEmail: 'sujit@rcl.com', primaryMobile: '9876543210'
    },
    commercial: {
      currency: 'INR', billableEmployees: 100, perEmployeeRate: 80,
      billableUsers: 20, perUserRate: 0, monthlyBaseFee: 0, gstEnabled: true, gstRatePercent: 18, taxType: 'CGST_SGST'
    },
    limits: { purchasedEmployees: 100, purchasedUsers: 25, billableEmployees: 100, billableUsers: 20, maxAdmins: 3 },
    products: [{ productKey: 'oneclick_hrms', isEnabled: true }],
    modules: [
      { productKey: 'oneclick_hrms', moduleKey: 'employee_management', isEnabled: true },
      { productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: true }
    ],
    subscription: { subscriptionName: 'RCL Enterprise', subscriptionType: 'custom', status: 'active' },
    adminContact: { fullName: 'Sujit Mule', email: 'admin@rcl.com', mobile: '9876543210', designation: 'MD' },
    documents: { agreementRequired: true, agreementStatus: 'signed', categories: ['GST Certificate', 'PAN', 'Agreement'] }
  };

  await test('GET /api/v1/owner/onboarding/config returns dynamic catalog', async () => {
    const res = await handleGetOnboardingConfig();
    assert(res.status === 200, 'Config status must be 200');
    const data = await res.json();
    assert(data.ok && Array.isArray(data.config.products) && data.config.products.length >= 5, 'Must return products');
  });

  await test('POST /api/v1/owner/tenants atomically provisions all onboarding tables', async () => {
    const req = new Request('http://localhost/api/v1/owner/tenants', {
      method: 'POST', body: JSON.stringify(validWizardPayload), headers: { 'Content-Type': 'application/json' }
    });
    const res = await handleCreateTenant(req, env, ownerUser);
    assert(res.status === 201, `Expected 201, got ${res.status}`);
    const data = await res.json();
    createdTenantId = data.tenant.id;
    assert(data.tenant.adminInvitationStatus === 'pending_phase_3', 'Admin invite must be pending_phase_3');
    assert(data.tenant.estimatedBilling.totalRecurringMinor === 944000, '100*80=8000 + 18% GST = 9440.00 (944000 paise)');

    // Verify no admin platform_user password/account was prematurely created
    const prematureAdmin = db.sqlite.prepare("SELECT id FROM platform_users WHERE email = 'admin@rcl.com'").get();
    assert(!prematureAdmin, 'Must NOT activate or create permanent password account in Phase 2');
  });

  await test('Idempotency key replay returns existing tenant without creating duplicates', async () => {
    const req = new Request('http://localhost/api/v1/owner/tenants', {
      method: 'POST', body: JSON.stringify(validWizardPayload), headers: { 'Content-Type': 'application/json' }
    });
    const res = await handleCreateTenant(req, env, ownerUser);
    assert(res.status === 200, 'Replay must return 200');
    const data = await res.json();
    assert(data.idempotentReplay === true && data.tenant.id === createdTenantId, 'Must replay exact same tenant ID');
  });

  await test('Blocks duplicate company code and duplicate GSTIN', async () => {
    const dupCodePayload = JSON.parse(JSON.stringify(validWizardPayload));
    dupCodePayload.idempotencyKey = 'idem-dup-1';
    dupCodePayload.company.companyName = 'Another Company';
    dupCodePayload.company.gstNumber = '27BBBBU9603R1ZM';

    const r1 = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(dupCodePayload) }), env, ownerUser);
    assert(r1.status === 409 && (await r1.json()).error === 'DUPLICATE_COMPANY_CODE', 'Must block duplicate company code');

    const dupGstPayload = JSON.parse(JSON.stringify(validWizardPayload));
    dupGstPayload.idempotencyKey = 'idem-dup-2';
    dupGstPayload.company.companyCode = 'RCL2';
    dupGstPayload.company.companyName = 'Another Company 2';
    const r2 = await handleCreateTenant(new Request('http://localhost', { method: 'POST', body: JSON.stringify(dupGstPayload) }), env, ownerUser);
    assert(r2.status === 409 && (await r2.json()).error === 'DUPLICATE_GSTIN', 'Must block duplicate GSTIN');
  });

  // 4. Retrieval, Search & Update Tests
  console.log('\n--- 4. Tenant Search, 360 Details & Update Tests ---');
  await test('GET /api/v1/owner/tenants/:tenantId returns complete onboarding record', async () => {
    const res = await handleGetTenantById(new Request('http://localhost'), env, createdTenantId);
    assert(res.status === 200, 'Status must be 200');
    const data = await res.json();
    assert(data.tenant.company_code === 'RCL', 'Tenant code RCL');
    assert(data.commercial.estimated_total_recurring_minor === 944000, 'Commercial minor units match');
    assert(data.adminContact.invitation_status === 'pending_phase_3', 'Admin contact pending Phase 3');
    assert(data.modules.length === 2, '2 modules stored');
  });

  await test('PUT /api/v1/owner/tenants/:tenantId updates commercials & modules atomically', async () => {
    const updatedPayload = JSON.parse(JSON.stringify(validWizardPayload));
    updatedPayload.commercial.perEmployeeRate = 90; // Updated rate
    updatedPayload.modules.push({ productKey: 'oneclick_hrms', moduleKey: 'attendance', isEnabled: true });

    const res = await handleUpdateTenant(new Request('http://localhost', {
      method: 'PUT', body: JSON.stringify(updatedPayload)
    }), env, ownerUser, createdTenantId);
    assert(res.status === 200, 'Update must succeed');
    const data = await res.json();
    assert(data.estimatedBilling.totalRecurringMinor === 1062000, '100*90=9000 + 18% = 10620.00 (1062000 paise)');

    const details = await (await handleGetTenantById(new Request('http://localhost'), env, createdTenantId)).json();
    assert(details.modules.length === 3, '3 modules after update');
  });

  console.log('\n======================================================');
  console.log(`🎉 PHASE 2 TEST SUMMARY: ${passed} PASSED | ${failed} FAILED`);
  console.log('======================================================\n');
  if (failed > 0) process.exit(1);
}

run().catch(e => { console.error(e); process.exit(1); });
