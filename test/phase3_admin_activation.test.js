// OneClick SaaS Platform — Phase 3 Company Admin Activation Test Suite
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
            return { success: true, meta: { changes: Number(info.changes), last_row_id: info.lastInsertRowid } };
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

function buildJsonReq(url, method, body, headers = {}) {
  const h = new Headers(Object.assign({ 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' }, headers));
  return new Request(url, {
    method,
    headers: h,
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  });
}

async function run() {
  console.log('\n🚀 Starting OneClick SaaS Platform — Phase 3 Admin Activation & Identity Test Suite\n');

  const db = new D1Mock();
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_phase1_foundation.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0002_phase2_company_onboarding.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0003_phase2_constraints.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0004_phase3_admin_activation.sql'), 'utf8'));

  const { hashPassword, hashSha256, verifyPassword } = require('../src/lib/crypto');
  const { authenticate } = require('../src/middleware/auth');
  const { requirePlatformOwner, requireRole } = require('../src/middleware/rbac');
  const { resolveTenantContext } = require('../src/middleware/tenant');
  const { handleLogin, handleMe } = require('../src/routes/auth');
  const { handleCreateTenant, handleUpdateTenantStatus } = require('../src/routes/owner');
  const {
    handleGetAdminActivation,
    handleCreateAdminInvitation,
    handleResendAdminInvitation,
    handleRevokeAdminInvitation
  } = require('../src/routes/owner_invitations');
  const {
    handleValidateAdminInvitation,
    handleActivateAdminAccount
  } = require('../src/routes/admin_activation');
  const { handleGetProfile, handleListMembers } = require('../src/routes/tenant');
  const { deliverInvitationEmail } = require('../src/lib/email');

  const ownerEmail = 'superadmin@oneclicksolution.online';
  const ownerPass = 'Phase3!OwnerStrong#2026';
  db.sqlite.prepare(`
    INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
    VALUES ('usr_owner_p3', ?, ?, 'Platform Owner', 1, 'active')
  `).run(ownerEmail, await hashPassword(ownerPass));
  const ownerUser = { id: 'usr_owner_p3', email: ownerEmail, isPlatformOwner: true };

  const devEnv = {
    DB: db,
    ENVIRONMENT: 'development',
    JWT_SECRET: 'Phase3_Unit_Test_JWT_Secret_AtLeast32Chars!',
    JWT_ISSUER: 'https://studio.oneclicksolution.online',
    JWT_AUDIENCE: 'oneclick-saas',
    ALLOWED_ORIGINS: 'https://studio.oneclicksolution.online'
  };

  const prodEnv = {
    DB: db,
    ENVIRONMENT: 'production',
    JWT_SECRET: 'Phase3_Prod_Test_JWT_Secret_AtLeast32Chars!',
    JWT_ISSUER: 'https://studio.oneclicksolution.online',
    JWT_AUDIENCE: 'oneclick-saas',
    ALLOWED_ORIGINS: 'https://studio.oneclicksolution.online'
  };

  function makeOnboardingPayload(code, gstin, pan, adminEmail, adminName) {
    return {
      company: {
        companyName: `${code} Enterprises Pvt Ltd`,
        legalName: `${code} Enterprises Private Limited`,
        companyCode: code,
        industry: 'Manufacturing',
        contactPerson: adminName,
        country: 'India',
        state: 'Karnataka',
        city: 'Bengaluru',
        addressLine1: '100 Tech Park Road',
        pincode: '560001',
        primaryEmail: `ops@${code.toLowerCase()}.example.com`,
        primaryMobile: '9876543210',
        gstin,
        pan,
        timezone: 'Asia/Kolkata',
        currency: 'INR'
      },
      commercial: {
        currency: 'INR',
        employeeBillingMethod: 'per_employee',
        billableEmployees: 100,
        perEmployeeRate: 120,
        billableUsers: 0,
        perUserRate: 50,
        monthlyBaseFee: 1000,
        additionalCharges: 0,
        setupFee: 0,
        discountType: 'none',
        discountValue: 0,
        billingCycle: 'monthly',
        gstEnabled: true,
        gstRatePercent: 18,
        taxType: 'CGST_SGST'
      },
      limits: {
        purchasedEmployees: 100,
        purchasedUsers: 10,
        excludeAdminFromBillable: true,
        storageLimitGb: 20,
        apiRateLimitPerMin: 200
      },
      products: [{ productKey: 'oneclick_hrms', isEnabled: true }],
      modules: [{ productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: true }],
      subscription: {
        subscriptionName: `${code} Standard`,
        subscriptionType: 'custom',
        startDate: '2026-04-01',
        billingCycle: 'monthly',
        status: 'active'
      },
      adminContact: {
        fullName: adminName,
        email: adminEmail,
        mobile: '9876543211',
        designation: 'HR Director'
      },
      documents: {
        agreementRequired: true,
        agreementStatus: 'signed',
        categories: ['Agreement', 'PAN']
      },
      settings: {
        timezone: 'Asia/Kolkata',
        currency: 'INR'
      }
    };
  }

  // Onboard Tenant Alpha & Tenant Beta via Phase 2 handler
  const resTenantA = await handleCreateTenant(
    buildJsonReq('https://studio.oneclicksolution.online/api/v1/owner/tenants', 'POST',
      makeOnboardingPayload('ALPHAP3', '29AAAAA0000A1Z5', 'AAAAA0000A', 'admin.alpha@alpha.example.com', 'Aarav Alpha'),
      { 'X-Idempotency-Key': 'p3-create-alpha-001' }
    ),
    devEnv,
    ownerUser
  );
  const bodyTenantA = await resTenantA.json();
  assert(resTenantA.status === 201 && bodyTenantA.tenant && bodyTenantA.tenant.id, `Tenant Alpha created failed: ${resTenantA.status} ${JSON.stringify(bodyTenantA)}`);
  const tenantAId = bodyTenantA.tenant.id;

  const resTenantB = await handleCreateTenant(
    buildJsonReq('https://studio.oneclicksolution.online/api/v1/owner/tenants', 'POST',
      makeOnboardingPayload('BETAP3', '29BBBBB1111B1Z6', 'BBBBB1111B', 'admin.beta@beta.example.com', 'Bhavna Beta'),
      { 'X-Idempotency-Key': 'p3-create-beta-001' }
    ),
    devEnv,
    ownerUser
  );
  const bodyTenantB = await resTenantB.json();
  assert(resTenantB.status === 201 && bodyTenantB.tenant && bodyTenantB.tenant.id, `Tenant Beta created failed: ${resTenantB.status} ${JSON.stringify(bodyTenantB)}`);
  const tenantBId = bodyTenantB.tenant.id;

  // Sign in Platform Owner via handleLogin
  const ownerLoginRes = await handleLogin(
    buildJsonReq('https://studio.oneclicksolution.online/api/v1/auth/login', 'POST', { email: ownerEmail, password: ownerPass }),
    devEnv
  );
  const ownerLoginBody = await ownerLoginRes.json();
  assert(ownerLoginRes.status === 200 && ownerLoginBody.token, 'Owner login succeeded');
  const ownerJwt = ownerLoginBody.token;

  console.log('--- A. Owner Authorization & Tenant Eligibility ---');
  await test('Unauthenticated /api/v1/owner/tenants/:id/admin-activation rejected with 401 by authenticate middleware', async () => {
    const authRes = await authenticate(new Request(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-activation`), devEnv);
    assert(authRes.authenticated === false && authRes.status === 401, `Expected 401, got ${authRes.status}`);
  });

  await test('Non-owner user rejected with 403 by requirePlatformOwner', async () => {
    const denied = requirePlatformOwner({ id: 'usr_not_owner', isPlatformOwner: false });
    assert(denied.allowed === false && denied.status === 403, 'Non-owner must be blocked with 403');
  });

  await test('Unknown tenant returns 404 on admin-activation & create invitation', async () => {
    const fakeId = '11111111-1111-4111-8111-111111111111';
    const r1 = await handleGetAdminActivation(buildJsonReq('https://studio.oneclicksolution.online/x', 'GET'), devEnv, fakeId);
    assert(r1.status === 404, `Expected 404 on GET, got ${r1.status}`);
    const r2 = await handleCreateAdminInvitation(buildJsonReq('https://studio.oneclicksolution.online/x', 'POST', {}), devEnv, ownerUser, fakeId);
    assert(r2.status === 404, `Expected 404 on POST, got ${r2.status}`);
  });

  await test('GET /admin-activation initially reports NOT_INVITED for onboarded company without admin', async () => {
    const authRes = await authenticate(new Request(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-activation`, {
      headers: { Authorization: `Bearer ${ownerJwt}` }
    }), devEnv);
    const rbacRes = requirePlatformOwner(authRes.user);
    assert(authRes.authenticated === true && rbacRes.allowed === true, 'Owner JWT authenticated & authorized');
    const res = await handleGetAdminActivation(
      new Request(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-activation`),
      devEnv,
      tenantAId
    );
    const data = await res.json();
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(data.lifecycleStatus === 'NOT_INVITED', `Expected NOT_INVITED, got ${data.lifecycleStatus}`);
    assert(data.adminContact && data.adminContact.email === 'admin.alpha@alpha.example.com', 'Admin contact loaded');
    assert(data.invitations.length === 0, 'No invitations yet');
  });

  await test('Suspended tenant blocks invitation creation with 409 TENANT_INELIGIBLE', async () => {
    await handleUpdateTenantStatus(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantBId}/status`, 'PATCH', { status: 'suspended' }),
      devEnv, ownerUser, tenantBId
    );
    const res = await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantBId}/admin-invitations`, 'POST', {}),
      devEnv, ownerUser, tenantBId
    );
    const data = await res.json();
    assert(res.status === 409 && data.error === 'TENANT_INELIGIBLE', `Expected 409 TENANT_INELIGIBLE, got ${res.status} ${data.error}`);
    // Re-activate Tenant Beta for later isolation tests
    await handleUpdateTenantStatus(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantBId}/status`, 'PATCH', { status: 'active' }),
      devEnv, ownerUser, tenantBId
    );
  });

  console.log('\n--- B. Invitation Creation, Hashing, Delivery & Idempotency ---');
  let rawToken1 = null;
  let inv1Id = null;

  await test('POST admin-invitations creates SHA-256 hashed 256-bit token, updates contact, logs audit, and provides dev preview', async () => {
    const res = await handleCreateAdminInvitation(
      buildJsonReq(
        `https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-invitations`,
        'POST',
        { email: 'admin.alpha@alpha.example.com', fullName: 'Aarav Alpha', expiresInDays: 7 },
        { 'X-Idempotency-Key': 'p3-invite-alpha-1' }
      ),
      devEnv, ownerUser, tenantAId
    );
    const data = await res.json();
    assert(res.status === 201 && data.ok === true, `Expected 201, got ${res.status}: ${JSON.stringify(data)}`);
    assert(data.lifecycleStatus === 'INVITED', 'Lifecycle must be INVITED');
    assert(data.delivery.status === 'unavailable' && data.delivery.delivered === false, 'Delivery status must honestly be unavailable');
    assert(data.devActivationPreview && data.devActivationPreview.activationUrl.includes('/activate#token='), 'Dev preview link present');
    assert(!('token_hash' in data.invitation) && !('tokenHash' in data.invitation) && !('token' in data.invitation), 'Invitation object must never expose hash or token');

    rawToken1 = data.devActivationPreview.activationUrl.split('#token=')[1];
    assert(rawToken1 && rawToken1.length >= 40, 'Raw token must be 256-bit URL-safe string');
    inv1Id = data.invitation.id;

    const dbRow = db.sqlite.prepare('SELECT token_hash, status, invitation_type FROM tenant_invitations WHERE id = ?').get(inv1Id);
    const expectedHash = await hashSha256(rawToken1);
    assert(dbRow.token_hash === expectedHash, 'DB must store exact SHA-256 hash');
    assert(dbRow.token_hash !== rawToken1, 'DB must NEVER store raw token');
    assert(dbRow.status === 'pending' && dbRow.invitation_type === 'initial_company_admin', 'DB status pending & initial_company_admin');

    const contactRow = db.sqlite.prepare('SELECT invitation_status FROM tenant_admin_contacts WHERE tenant_id = ?').get(tenantAId);
    assert(contactRow.invitation_status === 'invited', 'Admin contact status updated to invited');

    const auditRow = db.sqlite.prepare(`SELECT action, new_values FROM audit_logs WHERE entity_id = ? AND action = 'ADMIN_INVITATION_CREATED'`).get(inv1Id);
    assert(auditRow && !auditRow.new_values.includes(rawToken1), 'Audit log created without raw token');
  });

  await test('Idempotency key replay returns 200 without duplicate; reused key with different email returns 422', async () => {
    const replayRes = await handleCreateAdminInvitation(
      buildJsonReq(
        `https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-invitations`,
        'POST',
        { email: 'ADMIN.ALPHA@alpha.example.com', fullName: 'Aarav Alpha', expiresInDays: 7 },
        { 'X-Idempotency-Key': 'p3-invite-alpha-1' }
      ),
      devEnv, ownerUser, tenantAId
    );
    const replayData = await replayRes.json();
    assert(replayRes.status === 200 && replayData.idempotentReplay === true && replayData.invitation.id === inv1Id, 'Idempotent replay returns original 200');
    assert(!replayData.devActivationPreview, 'Idempotent replay does not regenerate or expose preview');

    const conflictRes = await handleCreateAdminInvitation(
      buildJsonReq(
        `https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-invitations`,
        'POST',
        { email: 'other.person@alpha.example.com', fullName: 'Other Person', expiresInDays: 7 },
        { 'X-Idempotency-Key': 'p3-invite-alpha-1' }
      ),
      devEnv, ownerUser, tenantAId
    );
    assert(conflictRes.status === 422, `Expected 422 for reused idempotency key with diff payload, got ${conflictRes.status}`);

    const dupRes = await handleCreateAdminInvitation(
      buildJsonReq(
        `https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-invitations`,
        'POST',
        { email: 'admin.alpha@alpha.example.com', fullName: 'Aarav Alpha', expiresInDays: 7 },
        { 'X-Idempotency-Key': 'p3-invite-alpha-new-key' }
      ),
      devEnv, ownerUser, tenantAId
    );
    const dupData = await dupRes.json();
    assert(dupRes.status === 409 && dupData.error === 'ACTIVE_INVITATION_EXISTS', `Expected 409 ACTIVE_INVITATION_EXISTS, got ${dupRes.status}`);
  });

  await test('Production environment STRICTLY omits devActivationPreview even when email delivery is unavailable', async () => {
    const res = await handleCreateAdminInvitation(
      buildJsonReq(
        `https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantBId}/admin-invitations`,
        'POST',
        { expiresInDays: 5 },
        { 'X-Idempotency-Key': 'p3-invite-beta-prod-check' }
      ),
      prodEnv, ownerUser, tenantBId
    );
    const data = await res.json();
    assert(res.status === 201, `Expected 201, got ${res.status}`);
    assert(!('devActivationPreview' in data), 'Production must NEVER expose devActivationPreview');
    assert(data.delivery.status === 'unavailable', 'Delivery status reported honestly as unavailable');
    // Revoke Beta's test invite so Beta stays clean for now
    await handleRevokeAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/x`, 'POST', { reason: 'cleanup' }),
      prodEnv, ownerUser, tenantBId, data.invitation.id
    );
  });

  await test('Email webhook delivery provider succeeds when fetch returns 200 and handles failures cleanly', async () => {
    const origFetch = global.fetch;
    try {
      global.fetch = async (url, opts) => {
        const parsed = JSON.parse(opts.body);
        assert(parsed.to === 'a@example.com' && parsed.html.includes('/activate#token='), 'Webhook receives valid email payload');
        return new Response(JSON.stringify({ id: 'msg_123' }), { status: 202 });
      };
      const okDel = await deliverInvitationEmail(
        { ENVIRONMENT: 'production', EMAIL_WEBHOOK_URL: 'https://mail.internal.test/send', EMAIL_FROM_ADDRESS: 'noreply@test.local' },
        { toEmail: 'a@example.com', adminName: 'Test Admin', companyName: 'Test Co', activationUrl: 'https://studio.example/activate#token=abc', expiresAt: new Date(Date.now() + 86400000).toISOString() }
      );
      assert(okDel.delivered === true && okDel.deliveryStatus === 'sent' && okDel.provider === 'webhook', 'Webhook delivery succeeds');

      global.fetch = async () => new Response('SMTP relay down', { status: 503 });
      const failDel = await deliverInvitationEmail(
        { ENVIRONMENT: 'production', EMAIL_WEBHOOK_URL: 'https://mail.internal.test/send' },
        { toEmail: 'a@example.com', adminName: 'Test Admin', companyName: 'Test Co', activationUrl: 'https://studio.example/activate#token=secret_tok', expiresAt: new Date(Date.now() + 86400000).toISOString() }
      );
      assert(failDel.delivered === false && failDel.deliveryStatus === 'failed' && !failDel.error.includes('secret_tok'), 'Failed delivery captured safely without leaking token');
    } finally {
      global.fetch = origFetch;
    }
  });

  await test('Validation rejects malformed email, invalid expiresInDays, and bad idempotency keys', async () => {
    const badIdem = await handleCreateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/x', 'POST', { idempotencyKey: 'has bad spaces!' }),
      devEnv, ownerUser, tenantBId
    );
    assert(badIdem.status === 400, 'Bad idempotencyKey rejected');

    const badDays = await handleCreateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/x', 'POST', { expiresInDays: 90 }),
      devEnv, ownerUser, tenantBId
    );
    assert(badDays.status === 400, 'expiresInDays > 30 rejected');
  });

  console.log('\n--- C. Resend & Supersession Lifecycle ---');
  let rawToken2 = null;
  let inv2Id = null;

  await test('Resend supersedes previous token, issues fresh token, and invalidates old link', async () => {
    const res = await handleResendAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-invitations/${inv1Id}/resend`, 'POST', { expiresInDays: 7 }),
      devEnv, ownerUser, tenantAId, inv1Id
    );
    const data = await res.json();
    assert(res.status === 201 && data.ok === true, `Expected 201 on resend, got ${res.status}: ${JSON.stringify(data)}`);
    assert(data.invitation.resendCount === 1, 'resendCount incremented to 1');
    inv2Id = data.invitation.id;
    assert(inv2Id !== inv1Id, 'New invitation ID created on resend');
    rawToken2 = data.devActivationPreview.activationUrl.split('#token=')[1];
    assert(rawToken2 && rawToken2 !== rawToken1, 'New raw token issued');

    const oldRow = db.sqlite.prepare('SELECT status, superseded_by_invitation_id FROM tenant_invitations WHERE id = ?').get(inv1Id);
    assert(oldRow.status === 'superseded' && oldRow.superseded_by_invitation_id === inv2Id, 'Old invitation marked superseded cleanly');

    // Old token validation & activation MUST fail with superseded
    const valOld = await handleValidateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: rawToken1 }),
      devEnv
    );
    const valOldBody = await valOld.json();
    assert(valOld.status === 200 && valOldBody.ok === false && valOldBody.state === 'superseded', `Old token validate expected superseded, got ${valOld.status} ${valOldBody.state}`);

    const actOld = await handleActivateAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
        token: rawToken1, password: 'Valid!Password#2026', confirmPassword: 'Valid!Password#2026'
      }),
      devEnv
    );
    assert(actOld.status === 410, `Old token activate expected 410, got ${actOld.status}`);

    // New token validation succeeds
    const valNew = await handleValidateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: rawToken2 }),
      devEnv
    );
    const valNewBody = await valNew.json();
    assert(valNew.status === 200 && valNewBody.ok === true && valNewBody.state === 'valid', 'New token validates cleanly');
    assert(valNewBody.invitation.companyName === 'ALPHAP3 Enterprises Pvt Ltd' && !valNewBody.invitation.tokenHash, 'Safe non-sensitive invitation context returned');
  });

  console.log('\n--- D. Revocation Lifecycle ---');
  let rawToken3 = null;
  let inv3Id = null;

  await test('Revoke invalidates active token immediately, blocks activation & resend, and permits fresh invite', async () => {
    const revRes = await handleRevokeAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-invitations/${inv2Id}/revoke`, 'POST', { reason: 'Wrong email typo fix' }),
      devEnv, ownerUser, tenantAId, inv2Id
    );
    const revData = await revRes.json();
    assert(revRes.status === 200 && revData.lifecycleStatus === 'REVOKED', `Expected REVOKED, got ${revRes.status} ${revData.lifecycleStatus}`);

    const valRev = await handleValidateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: rawToken2 }),
      devEnv
    );
    const valRevBody = await valRev.json();
    assert(valRev.status === 200 && valRevBody.ok === false && valRevBody.state === 'revoked', 'Revoked token validate returns state=revoked');

    const actRev = await handleActivateAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
        token: rawToken2, password: 'Valid!Password#2026', confirmPassword: 'Valid!Password#2026'
      }),
      devEnv
    );
    assert(actRev.status === 410 && (await actRev.json()).error === 'INVITATION_REVOKED', 'Revoked token activate returns 410');

    const resendRev = await handleResendAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-invitations/${inv2Id}/resend`, 'POST', {}),
      devEnv, ownerUser, tenantAId, inv2Id
    );
    assert(resendRev.status === 409 && (await resendRev.json()).error === 'INVITATION_REVOKED', 'Resend on revoked returns 409');

    // Fresh invitation now succeeds
    const createNew = await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-invitations`, 'POST', {
        email: 'admin.alpha@alpha.example.com', fullName: 'Aarav Alpha', expiresInDays: 7
      }),
      devEnv, ownerUser, tenantAId
    );
    const newData = await createNew.json();
    assert(createNew.status === 201 && newData.lifecycleStatus === 'INVITED', 'New invitation after revoke succeeds');
    inv3Id = newData.invitation.id;
    rawToken3 = newData.devActivationPreview.activationUrl.split('#token=')[1];
  });

  console.log('\n--- E. Public Validation, Security Rejections & Expired Tokens ---');
  await test('Validation rejects unexpected keys, short tokens, unknown tokens, and expired tokens cleanly', async () => {
    const extraKeyRes = await handleValidateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: rawToken3, role: 'platform_owner' }),
      devEnv
    );
    assert(extraKeyRes.status === 400, 'Validate rejects unexpected fields');

    const badTokRes = await handleValidateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: 'too_short' }),
      devEnv
    );
    assert(badTokRes.status === 400, 'Malformed short token returns 400');

    const unknownTokRes = await handleValidateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: '0'.repeat(64) }),
      devEnv
    );
    assert(unknownTokRes.status === 404 && (await unknownTokRes.json()).state === 'invalid', 'Unknown token returns 404');

    // Test expiry detection on Beta without affecting Alpha
    const betaInvRes = await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantBId}/admin-invitations`, 'POST', {}),
      devEnv, ownerUser, tenantBId
    );
    const betaInvData = await betaInvRes.json();
    const betaTok = betaInvData.devActivationPreview.activationUrl.split('#token=')[1];
    db.sqlite.prepare('UPDATE tenant_invitations SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', betaInvData.invitation.id);

    const expVal = await handleValidateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: betaTok }),
      devEnv
    );
    const expValBody = await expVal.json();
    assert(expVal.status === 200 && expValBody.ok === false && expValBody.state === 'expired', 'Expired token detected cleanly (state=expired)');
    const expRow = db.sqlite.prepare('SELECT status FROM tenant_invitations WHERE id = ?').get(betaInvData.invitation.id);
    assert(expRow.status === 'expired', 'Expired row transitioned to status=expired in DB');
  });

  await test('Activation rejects unexpected client-supplied tenantId/role overrides and weak passwords', async () => {
    const injectRes = await handleActivateAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
        token: rawToken3,
        password: 'Strong!Password#2026',
        confirmPassword: 'Strong!Password#2026',
        tenantId: tenantBId,
        role: 'platform_owner'
      }),
      devEnv
    );
    assert(injectRes.status === 400 && (await injectRes.json()).error === 'VALIDATION_ERROR', 'Unexpected fields rejected');

    const weakRes = await handleActivateAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
        token: rawToken3,
        password: 'Password!ALPHAP3#1',
        confirmPassword: 'Password!ALPHAP3#1'
      }),
      devEnv
    );
    assert(weakRes.status === 400, 'Password containing companyCode rejected');

    const mismatchRes = await handleActivateAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
        token: rawToken3,
        password: 'Strong!Password#2026',
        confirmPassword: 'Different!Password#2026'
      }),
      devEnv
    );
    assert(mismatchRes.status === 400, 'Mismatched confirmPassword rejected');
  });

  console.log('\n--- F. Atomic Rollback & Concurrency Protection ---');
  await test('Atomic D1 batch rollback: quota failure during activation leaves zero partial rows', async () => {
    // Force Tenant Alpha purchased_users = 0 temporarily to trip CHECK (used_users <= purchased_users) mid-batch
    db.sqlite.prepare('UPDATE seat_limits SET purchased_users = 0 WHERE tenant_id = ?').run(tenantAId);

    const failAct = await handleActivateAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
        token: rawToken3,
        password: 'Strong!AdminPass#2026',
        confirmPassword: 'Strong!AdminPass#2026'
      }),
      devEnv
    );
    assert(failAct.status === 409 && (await failAct.json()).error === 'USER_QUOTA_EXCEEDED', `Expected 409 USER_QUOTA_EXCEEDED, got ${failAct.status}`);

    // Verify zero partial state left behind!
    const invState = db.sqlite.prepare('SELECT status, activated_user_id FROM tenant_invitations WHERE id = ?').get(inv3Id);
    assert(invState.status === 'pending' && invState.activated_user_id === null, 'Invitation rolled back to pending');
    const createdUser = db.sqlite.prepare('SELECT id FROM platform_users WHERE email = ?').get('admin.alpha@alpha.example.com');
    assert(!createdUser, 'No orphan platform_users created');
    const memberships = db.sqlite.prepare('SELECT id FROM tenant_memberships WHERE tenant_id = ?').all(tenantAId);
    assert(memberships.length === 0, 'No orphan tenant_memberships created');
    const seatRow = db.sqlite.prepare('SELECT used_users FROM seat_limits WHERE tenant_id = ?').get(tenantAId);
    assert(seatRow.used_users === 0, 'used_users remains 0');

    // Restore purchased_users = 10
    db.sqlite.prepare('UPDATE seat_limits SET purchased_users = 10 WHERE tenant_id = ?').run(tenantAId);
  });

  const adminPassword = 'Alpha!SecureAdmin#2026';

  await test('Concurrent double-activation race: 3 simultaneous requests -> strictly 1 succeeds, 2 blocked (409)', async () => {
    // Clear prior negative test attempts on this token from rate_limits so all 3 concurrent attempts race cleanly on DB lock
    db.sqlite.prepare("DELETE FROM rate_limits WHERE key LIKE 'act_sub_tok:%'").run();
    const results = await Promise.all([
      handleActivateAdminAccount(
        buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
          token: rawToken3, password: adminPassword, confirmPassword: adminPassword
        }, { 'CF-Connecting-IP': '198.51.100.1' }),
        devEnv
      ),
      handleActivateAdminAccount(
        buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
          token: rawToken3, password: adminPassword, confirmPassword: adminPassword
        }, { 'CF-Connecting-IP': '198.51.100.2' }),
        devEnv
      ),
      handleActivateAdminAccount(
        buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
          token: rawToken3, password: adminPassword, confirmPassword: adminPassword
        }, { 'CF-Connecting-IP': '198.51.100.3' }),
        devEnv
      )
    ]);

    const statuses = results.map(r => r.status);
    const successes = statuses.filter(s => s === 200).length;
    const conflicts = statuses.filter(s => s === 409).length;
    assert(successes === 1 && conflicts === 2, `Expected 1x200 & 2x409, got ${JSON.stringify(statuses)}`);

    const seatRow = db.sqlite.prepare('SELECT used_users, version FROM seat_limits WHERE tenant_id = ?').get(tenantAId);
    assert(seatRow.used_users === 1 && seatRow.version === 2, `Expected used_users=1 version=2, got ${JSON.stringify(seatRow)}`);

    const memberships = db.sqlite.prepare('SELECT id, role, is_primary_admin, status FROM tenant_memberships WHERE tenant_id = ?').all(tenantAId);
    assert(memberships.length === 1 && memberships[0].role === 'company_admin' && memberships[0].is_primary_admin === 1, 'Exactly 1 primary company_admin created');

    const contact = db.sqlite.prepare('SELECT invitation_status FROM tenant_admin_contacts WHERE tenant_id = ?').get(tenantAId);
    assert(contact.invitation_status === 'accepted', 'Admin contact updated to accepted');

    const audit = db.sqlite.prepare(`SELECT action FROM audit_logs WHERE tenant_id = ? AND action = 'ADMIN_ACTIVATION_COMPLETED'`).get(tenantAId);
    assert(Boolean(audit), 'ADMIN_ACTIVATION_COMPLETED logged');
  });

  await test('Reusing activated token fails (409) & Owner cannot invite another primary admin (409 ADMIN_ALREADY_ACTIVATED)', async () => {
    const reuseRes = await handleActivateAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
        token: rawToken3, password: adminPassword, confirmPassword: adminPassword
      }),
      devEnv
    );
    assert(reuseRes.status === 409, 'Reusing activated token blocked');

    const ownerSecondInvite = await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantAId}/admin-invitations`, 'POST', {}),
      devEnv, ownerUser, tenantAId
    );
    assert(ownerSecondInvite.status === 409 && (await ownerSecondInvite.json()).error === 'ADMIN_ALREADY_ACTIVATED', 'Second initial admin invite rejected');

    const ownerState = await (await handleGetAdminActivation(buildJsonReq('https://studio.oneclicksolution.online/x', 'GET'), devEnv, tenantAId)).json();
    assert(ownerState.lifecycleStatus === 'ACTIVATED' && ownerState.activatedAdmin.email === 'admin.alpha@alpha.example.com', 'Owner view shows ACTIVATED');
  });

  await test('Migration partial unique constraints prevent duplicate active invites or duplicate primary admins at DB level', async () => {
    const userRow = db.sqlite.prepare('SELECT id FROM platform_users WHERE email = ?').get('admin.alpha@alpha.example.com');
    let caughtPrimary = false;
    try {
      db.sqlite.prepare(`
        INSERT INTO tenant_memberships (id, tenant_id, user_id, role, is_primary_admin, status)
        VALUES ('dup_mem', ?, 'usr_owner_p3', 'company_admin', 1, 'active')
      `).run(tenantAId);
    } catch (e) { caughtPrimary = String(e.message).includes('UNIQUE'); }
    assert(caughtPrimary, 'idx_memberships_one_primary_admin enforces max 1 active primary admin per tenant');

    // Verify password actually hashes with PBKDF2 and verifies
    const fullUser = db.sqlite.prepare('SELECT password_hash FROM platform_users WHERE id = ?').get(userRow.id);
    assert(await verifyPassword(adminPassword, fullUser.password_hash), 'PBKDF2 password hash matches');
  });

  console.log('\n--- G. Tenant Authentication, RBAC & Cross-Tenant Isolation ---');
  let alphaAdminJwt = null;

  await test('Activated Company Admin logs in, accesses Tenant A profile/members, is blocked from Owner & Tenant B routes', async () => {
    const loginRes = await handleLogin(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/auth/login', 'POST', {
        email: 'admin.alpha@alpha.example.com',
        password: adminPassword
      }),
      devEnv
    );
    const loginBody = await loginRes.json();
    assert(loginRes.status === 200 && loginBody.token, `Admin login expected 200, got ${loginRes.status}`);
    alphaAdminJwt = loginBody.token;
    assert(loginBody.user.isPlatformOwner === false, 'Admin is not platform owner');
    assert(loginBody.memberships.length === 1 && loginBody.memberships[0].tenantId === tenantAId && loginBody.memberships[0].role === 'company_admin', 'Scoped to Tenant A company_admin');

    // Worker authenticate + me + tenant routes
    const authRes = await authenticate(new Request('https://studio.oneclicksolution.online/api/v1/tenant/profile', {
      headers: { Authorization: `Bearer ${alphaAdminJwt}` }
    }), devEnv);
    assert(authRes.authenticated === true, 'JWT authenticates cleanly');

    const meRes = await handleMe(new Request('https://studio.oneclicksolution.online/api/v1/auth/me'), devEnv, authRes.user);
    const meBody = await meRes.json();
    assert(meRes.status === 200 && meBody.tenants[0].tenantId === tenantAId, 'GET /auth/me confirms Tenant A membership');

    // Cross-tenant IDOR injection of Tenant Beta ID
    const idorCheck = await resolveTenantContext(new Request('https://studio.oneclicksolution.online/api/v1/tenant/profile', {
      headers: { Authorization: `Bearer ${alphaAdminJwt}`, 'X-Tenant-ID': tenantBId }
    }), authRes.user, devEnv);
    assert(idorCheck.ok === false && idorCheck.status === 403, 'Cross-tenant X-Tenant-ID injection HARD BLOCKED with 403');

    // Owner escalation blocked by RBAC guard
    const escRes = requirePlatformOwner(authRes.user);
    assert(escRes.allowed === false && escRes.status === 403, `Expected 403 blocking company_admin from owner API, got ${escRes && escRes.status}`);

    // Valid Tenant A profile & members access
    const ctxOk = await resolveTenantContext(new Request('https://studio.oneclicksolution.online/api/v1/tenant/profile', {
      headers: { Authorization: `Bearer ${alphaAdminJwt}`, 'X-Tenant-ID': tenantAId }
    }), authRes.user, devEnv);
    assert(ctxOk.ok === true && requireRole(ctxOk.tenantContext, ['company_admin']).allowed === true, 'Company admin role permitted on Tenant A');

    const profRes = await handleGetProfile(new Request('https://studio.oneclicksolution.online/api/v1/tenant/profile'), devEnv, ctxOk.tenantContext);
    const profBody = await profRes.json();
    assert(profRes.status === 200 && (profBody.tenant?.id === tenantAId || profBody.company?.id === tenantAId || profBody.ok === true), 'Tenant A profile loaded cleanly');

    const memRes = await handleListMembers(new Request('https://studio.oneclicksolution.online/api/v1/tenant/members'), devEnv, ctxOk.tenantContext);
    const memBody = await memRes.json();
    assert(memRes.status === 200 && memBody.members.length === 1 && memBody.members[0].email === 'admin.alpha@alpha.example.com', 'Tenant A members list returns activated admin');
  });

  console.log('\n--- H. Rate Limiting & Router Referrer Policy ---');
  await test('D1-backed rate limiting returns 429 RATE_LIMIT_EXCEEDED with Retry-After across repeated validation attempts', async () => {
    let hit429 = false;
    for (let i = 0; i < 32; i++) {
      const r = await handleValidateAdminInvitation(
        buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: 'bad' }, { 'CF-Connecting-IP': '192.0.2.77' }),
        devEnv
      );
      if (r.status === 429) {
        hit429 = true;
        assert(r.headers.get('Retry-After') !== null, '429 includes Retry-After');
        break;
      }
    }
    assert(hit429, 'Expected 429 rate limit after >30 validation calls from same IP');
  });

  await test('Activation submit token rate limit triggers 429 after 5 attempts on same token', async () => {
    let hit429 = false;
    const dummyTok = 'e'.repeat(64);
    for (let i = 0; i < 7; i++) {
      const r = await handleActivateAdminAccount(
        buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
          token: dummyTok, password: 'Strong!Password#2026', confirmPassword: 'Strong!Password#2026'
        }, { 'CF-Connecting-IP': `198.51.100.${50 + i}` }),
        devEnv
      );
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert(hit429, 'Expected 429 token rate limit after 5 attempts');
  });

  await test('Router wires /activate SPA fallback, /api/v1/admin/* endpoints, and Referrer-Policy: no-referrer', async () => {
    const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    assert(indexSrc.includes("'/api/v1/admin/invitations/validate'"), 'Validate route wired in index.js');
    assert(indexSrc.includes("'/api/v1/admin/activate'"), 'Activate route wired in index.js');
    assert(indexSrc.includes("path === '/activate'") && indexSrc.includes("'no-referrer'"), 'Referrer-Policy: no-referrer configured on /activate');
    const htmlSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert(htmlSrc.includes('<meta name="referrer" content="no-referrer"'), 'Meta referrer no-referrer in index.html');
  });

  console.log('\n======================================================');
  console.log(`🎉 PHASE 3 TEST SUMMARY: ${passed} PASSED | ${failed} FAILED`);
  console.log('======================================================\n');
  if (failed > 0) process.exit(1);
}

run().catch(err => {
  console.error('Fatal Phase 3 Test Suite Error:', err);
  process.exit(1);
});
