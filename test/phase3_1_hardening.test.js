// OneClick SaaS Platform — Phase 3.1 Final Hardening & Audit Remediation Test Suite
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { DatabaseSync } = require('node:sqlite');

class D1Mock {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
    this._batchQueue = Promise.resolve();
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
    // Serialize batches per D1 connection (mirrors D1 single-writer serialization while allowing async reads before batch() to race)
    const runBatch = async () => {
      this.sqlite.exec('BEGIN IMMEDIATE;');
      try {
        const results = [];
        for (const stmt of statements) results.push(await stmt.run());
        this.sqlite.exec('COMMIT;');
        return results;
      } catch (err) {
        try { this.sqlite.exec('ROLLBACK;'); } catch (_) {}
        throw err;
      }
    };
    const next = this._batchQueue.then(runBatch, runBatch);
    this._batchQueue = next.catch(() => {});
    return next;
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
  const h = new Headers(Object.assign({ 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.20' }, headers));
  return new Request(url, {
    method,
    headers: h,
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  });
}

async function run() {
  console.log('\n🚀 Starting OneClick SaaS Platform — Phase 3.1 Final Hardening & Audit Remediation Test Suite\n');

  const db = new D1Mock();
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_phase1_foundation.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0002_phase2_company_onboarding.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0003_phase2_constraints.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0004_phase3_admin_activation.sql'), 'utf8'));

  const { hashPassword, verifyPassword, uuidv4 } = require('../src/lib/crypto');
  const { authenticate } = require('../src/middleware/auth');
  const { handleLogin } = require('../src/routes/auth');
  const { handleCreateTenant } = require('../src/routes/owner');
  const {
    handleCreateAdminInvitation,
    handleResendAdminInvitation,
    handleRevokeAdminInvitation,
    handleGetAdminActivation
  } = require('../src/routes/owner_invitations');
  const {
    handleValidateAdminInvitation,
    handleActivateAdminAccount,
    handleLinkExistingAdminAccount
  } = require('../src/routes/admin_activation');
  const { checkRateLimit, cleanupExpiredRateLimits, getTrustedClientIp } = require('../src/lib/rate_limit');
  const { deliverInvitationEmail, validateWebhookUrl } = require('../src/lib/email');

  const ownerEmail = 'superadmin@oneclicksolution.online';
  const ownerPass = 'Phase31!OwnerStrong#2026';
  db.sqlite.prepare(`
    INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
    VALUES ('usr_owner_31', ?, ?, 'Platform Owner', 1, 'active')
  `).run(ownerEmail, await hashPassword(ownerPass));
  const ownerUser = { id: 'usr_owner_31', email: ownerEmail, isPlatformOwner: true };

  const devEnv = {
    DB: db,
    ENVIRONMENT: 'development',
    JWT_SECRET: 'Phase31_Dev_JWT_Secret_AtLeast32Chars!!',
    JWT_ISSUER: 'https://studio.oneclicksolution.online',
    JWT_AUDIENCE: 'oneclick-saas',
    ALLOWED_ORIGINS: 'https://studio.oneclicksolution.online'
  };

  const prodEnv = {
    DB: db,
    ENVIRONMENT: 'production',
    JWT_SECRET: 'Phase31_Prod_JWT_Secret_AtLeast32Chars!',
    JWT_ISSUER: 'https://studio.oneclicksolution.online',
    JWT_AUDIENCE: 'oneclick-saas',
    ALLOWED_ORIGINS: 'https://studio.oneclicksolution.online'
  };

  function makePayload(code, gstin, pan, adminEmail, adminName) {
    return {
      company: {
        companyName: `${code} Enterprises`,
        companyCode: code,
        contactPerson: adminName,
        country: 'India', state: 'Maharashtra', city: 'Pune', pincode: '411001',
        primaryEmail: `ops@${code.toLowerCase()}.example.com`,
        primaryMobile: '9876543210',
        gstin, pan
      },
      commercial: {
        currency: 'INR', employeeBillingMethod: 'per_employee',
        billableEmployees: 50, perEmployeeRate: 100,
        billableUsers: 0, perUserRate: 50,
        monthlyBaseFee: 500, additionalCharges: 0, setupFee: 0,
        discountType: 'none', discountValue: 0,
        billingCycle: 'monthly', gstEnabled: true, gstRatePercent: 18, taxType: 'CGST_SGST'
      },
      limits: { purchasedEmployees: 50, purchasedUsers: 5 },
      products: [{ productKey: 'oneclick_hrms', isEnabled: true }],
      modules: [{ productKey: 'oneclick_hrms', moduleKey: 'payroll', isEnabled: true }],
      subscription: { subscriptionName: `${code} Std`, subscriptionType: 'custom', startDate: '2026-04-01', billingCycle: 'monthly', status: 'active' },
      adminContact: { fullName: adminName, email: adminEmail, mobile: '9876543211', designation: 'Company Admin' },
      documents: { agreementRequired: true, agreementStatus: 'signed', categories: ['Agreement'] }
    };
  }

  // Create Tenant X (where existing ordinary user is an employee) and Tenant Y (where user gets invited as admin)
  const txRes = await handleCreateTenant(
    buildJsonReq('https://studio.oneclicksolution.online/api/v1/owner/tenants', 'POST',
      makePayload('TENANTX31', '27XXXXX0001X1Z5', 'XXXXX0001X', 'other@tenantx.example.com', 'Other Admin'),
      { 'X-Idempotency-Key': 'p31-tx-1' }
    ), devEnv, ownerUser
  );
  const tyRes = await handleCreateTenant(
    buildJsonReq('https://studio.oneclicksolution.online/api/v1/owner/tenants', 'POST',
      makePayload('TENANTY31', '27YYYYY0001Y1Z5', 'YYYYY0001Y', 'existing.emp@shared.example.com', 'Existing Employee'),
      { 'X-Idempotency-Key': 'p31-ty-1' }
    ), devEnv, ownerUser
  );
  const tzRes = await handleCreateTenant(
    buildJsonReq('https://studio.oneclicksolution.online/api/v1/owner/tenants', 'POST',
      makePayload('TENANTZ31', '27ZZZZZ0001Z1Z5', 'ZZZZZ0001Z', 'fresh.admin@tenantz.example.com', 'Fresh Admin'),
      { 'X-Idempotency-Key': 'p31-tz-1' }
    ), devEnv, ownerUser
  );
  const tenantXId = (await txRes.json()).tenant.id;
  const tenantYId = (await tyRes.json()).tenant.id;
  const tenantZId = (await tzRes.json()).tenant.id;
  assert(tenantXId && tenantYId && tenantZId, 'Test tenants X, Y, Z provisioned');

  // Seed existing ordinary user in Tenant X with role 'employee' and known password + active session
  const existingEmail = 'existing.emp@shared.example.com';
  const existingPass = 'ExistingUser!Secret#2026';
  const existingUserId = uuidv4();
  const existingHash = await hashPassword(existingPass);
  db.sqlite.prepare(`
    INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
    VALUES (?, ?, ?, 'Existing Employee', 0, 'active')
  `).run(existingUserId, existingEmail, existingHash);
  db.sqlite.prepare(`
    INSERT INTO tenant_memberships (id, tenant_id, user_id, role, is_primary_admin, status)
    VALUES (?, ?, ?, 'employee', 0, 'active')
  `).run(uuidv4(), tenantXId, existingUserId);

  const loginExisting = await handleLogin(
    buildJsonReq('https://studio.oneclicksolution.online/api/v1/auth/login', 'POST', { email: existingEmail, password: existingPass }),
    devEnv
  );
  const existingLoginBody = await loginExisting.json();
  assert(loginExisting.status === 200 && existingLoginBody.token, 'Existing employee logged in before invite');
  const existingSessionJwt = existingLoginBody.token;

  // =========================================================================
  // 1. P3-AUD-01: Existing Account / Password Preservation / Safe Linking
  // =========================================================================
  console.log('--- 1. P3-AUD-01: Existing Account Protection & Safe Linking ---');

  await test('Inviting Platform Owner email is blocked upfront (409 ACCOUNT_CONFLICT)', async () => {
    const res = await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantZId}/admin-invitations`, 'POST', {
        email: ownerEmail, fullName: 'Platform Owner', expiresInDays: 7
      }),
      devEnv, ownerUser, tenantZId
    );
    const data = await res.json();
    assert(res.status === 409 && data.error === 'ACCOUNT_CONFLICT', `Expected 409 ACCOUNT_CONFLICT, got ${res.status}`);
  });

  await test('Brand-new email activates cleanly via POST /api/v1/admin/activate', async () => {
    const invRes = await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantZId}/admin-invitations`, 'POST', {
        email: 'fresh.admin@tenantz.example.com', fullName: 'Fresh Admin', expiresInDays: 7
      }),
      devEnv, ownerUser, tenantZId
    );
    const invData = await invRes.json();
    const rawTok = invData.devActivationPreview.activationUrl.split('#token=')[1];

    const valRes = await handleValidateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: rawTok }),
      devEnv
    );
    const valBody = await valRes.json();
    assert(valRes.status === 200 && valBody.invitation.existingAccount === false, 'New account reports existingAccount=false');

    const actRes = await handleActivateAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
        token: rawTok, password: 'Fresh!StrongPass#2026', confirmPassword: 'Fresh!StrongPass#2026'
      }),
      devEnv
    );
    assert(actRes.status === 200, `Fresh activation failed: ${actRes.status}`);
  });

  let linkTokenY = null;
  let linkInvYId = null;

  await test('POST /activate NEVER resets existing user password or invalidates sessions (409 EXISTING_ACCOUNT_LINK_REQUIRED)', async () => {
    const invRes = await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantYId}/admin-invitations`, 'POST', {
        email: existingEmail, fullName: 'Existing Employee', expiresInDays: 7
      }),
      devEnv, ownerUser, tenantYId
    );
    const invData = await invRes.json();
    assert(invRes.status === 201, 'Invitation for existing ordinary user created');
    linkInvYId = invData.invitation.id;
    linkTokenY = invData.devActivationPreview.activationUrl.split('#token=')[1];

    const valRes = await handleValidateAdminInvitation(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', 'POST', { token: linkTokenY }),
      devEnv
    );
    const valBody = await valRes.json();
    assert(valRes.status === 200 && valBody.invitation.existingAccount === true, 'Validate indicates existingAccount=true');

    // Attacker or user attempting to set a new password via /activate MUST FAIL 409!
    const hijackTry = await handleActivateAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/activate', 'POST', {
        token: linkTokenY, password: 'Attacker!ResetPass#999', confirmPassword: 'Attacker!ResetPass#999'
      }),
      devEnv
    );
    const hijackBody = await hijackTry.json();
    assert(hijackTry.status === 409 && hijackBody.error === 'EXISTING_ACCOUNT_LINK_REQUIRED', `Expected 409 EXISTING_ACCOUNT_LINK_REQUIRED, got ${hijackTry.status}`);

    // Verify existing password hash, session, and Tenant X role untouched!
    const dbUser = db.sqlite.prepare('SELECT password_hash FROM platform_users WHERE id = ?').get(existingUserId);
    assert(dbUser.password_hash === existingHash && await verifyPassword(existingPass, dbUser.password_hash), 'Existing password strictly preserved');
    const sessAuth = await authenticate(new Request('https://studio.oneclicksolution.online/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${existingSessionJwt}` }
    }), devEnv);
    assert(sessAuth.authenticated === true, 'Existing user session NOT invalidated');
    const memX = db.sqlite.prepare('SELECT role FROM tenant_memberships WHERE tenant_id = ? AND user_id = ?').get(tenantXId, existingUserId);
    assert(memX.role === 'employee', 'Existing Tenant X employee role preserved');
  });

  await test('/link rejects wrong password, unexpected fields, missing auth, and mismatched user JWT', async () => {
    const extraRes = await handleLinkExistingAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/link', 'POST', {
        token: linkTokenY, currentPassword: existingPass, role: 'platform_owner'
      }),
      devEnv
    );
    assert(extraRes.status === 400, 'Unexpected fields rejected on /link');

    const noAuthRes = await handleLinkExistingAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/link', 'POST', { token: linkTokenY }),
      devEnv
    );
    assert(noAuthRes.status === 401, 'Missing auth/password rejected on /link');

    const wrongPwdRes = await handleLinkExistingAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/link', 'POST', {
        token: linkTokenY, currentPassword: 'Wrong!Password#123'
      }),
      devEnv
    );
    assert(wrongPwdRes.status === 401, 'Wrong currentPassword rejected 401 on /link');

    // Another user's JWT (e.g. Platform Owner JWT or Tenant Z admin JWT) trying to link someone else's invitation MUST FAIL 403!
    const ownerJwt = (await (await handleLogin(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/auth/login', 'POST', { email: ownerEmail, password: ownerPass }),
      devEnv
    )).json()).token;
    const mismatchJwtRes = await handleLinkExistingAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/link', 'POST', { token: linkTokenY }, {
        Authorization: `Bearer ${ownerJwt}`
      }),
      devEnv
    );
    assert(mismatchJwtRes.status === 403 && (await mismatchJwtRes.json()).error === 'ACCOUNT_MISMATCH', `Expected 403 ACCOUNT_MISMATCH, got ${mismatchJwtRes.status}`);
  });

  await test('Existing user with same-tenant membership cannot escalate role via invitation /link (409 MEMBERSHIP_ALREADY_EXISTS)', async () => {
    // Temporarily invite existingEmail to Tenant X (where they are ALREADY 'employee') cleanly via DB/adminContact?
    // Verify via Tenant Y link AFTER checking existing membership on a separate tenant TX2:
    const tx2Res = await handleCreateTenant(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/owner/tenants', 'POST',
        makePayload('TXELEV31', '27EEEE0001E1Z5', 'EEEEE0001E', existingEmail, 'Existing Employee'),
        { 'X-Idempotency-Key': 'p31-tx-elev' }
      ), devEnv, ownerUser
    );
    const tx2Id = (await tx2Res.json()).tenant.id;
    // Give existingUserId an 'employee' row in tx2Id
    db.sqlite.prepare(`
      INSERT INTO tenant_memberships (id, tenant_id, user_id, role, is_primary_admin, status)
      VALUES (?, ?, ?, 'employee', 0, 'active')
    `).run(uuidv4(), tx2Id, existingUserId);

    const invTx2 = await (await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tx2Id}/admin-invitations`, 'POST', {
        email: existingEmail, fullName: 'Existing Employee', expiresInDays: 7
      }),
      devEnv, ownerUser, tx2Id
    )).json();
    const tokTx2 = invTx2.devActivationPreview.activationUrl.split('#token=')[1];

    const elevAttempt = await handleLinkExistingAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/link', 'POST', {
        token: tokTx2, currentPassword: existingPass
      }),
      devEnv
    );
    assert(elevAttempt.status === 409 && (await elevAttempt.json()).error === 'MEMBERSHIP_ALREADY_EXISTS', 'Same-tenant existing employee role escalation rejected 409');
    const roleRow = db.sqlite.prepare('SELECT role FROM tenant_memberships WHERE tenant_id = ? AND user_id = ?').get(tx2Id, existingUserId);
    assert(roleRow.role === 'employee', 'Existing employee role strictly untouched');
  });

  await test('Concurrent verified linking (3 parallel /link calls) -> strictly 1 succeeds, preserves password & Tenant X role', async () => {
    db.sqlite.prepare("DELETE FROM rate_limits WHERE key LIKE 'act_link_%'").run();
    const results = await Promise.all([0, 1, 2].map(i =>
      handleLinkExistingAdminAccount(
        buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/link', 'POST', {
          token: linkTokenY, currentPassword: existingPass
        }, { 'CF-Connecting-IP': `198.51.100.${90 + i}` }),
        devEnv
      )
    ));
    const statuses = results.map(r => r.status);
    assert(statuses.filter(s => s === 200).length === 1 && statuses.filter(s => s === 409).length === 2,
      `Expected 1x200 & 2x409 on concurrent /link, got ${JSON.stringify(statuses)}`);

    // Password & existing Tenant X employee role untouched; Tenant Y company_admin added
    const dbUser = db.sqlite.prepare('SELECT password_hash FROM platform_users WHERE id = ?').get(existingUserId);
    assert(dbUser.password_hash === existingHash, 'Password hash strictly unchanged after /link');
    const memX = db.sqlite.prepare('SELECT role, is_primary_admin FROM tenant_memberships WHERE tenant_id = ? AND user_id = ?').get(tenantXId, existingUserId);
    const memY = db.sqlite.prepare('SELECT role, is_primary_admin FROM tenant_memberships WHERE tenant_id = ? AND user_id = ?').get(tenantYId, existingUserId);
    assert(memX.role === 'employee' && memX.is_primary_admin === 0, 'Tenant X role unchanged');
    assert(memY.role === 'company_admin' && memY.is_primary_admin === 1, 'Tenant Y linked as company_admin');
    const seatY = db.sqlite.prepare('SELECT used_users FROM seat_limits WHERE tenant_id = ?').get(tenantYId);
    assert(seatY.used_users === 1, 'Tenant Y seat_limits.used_users incremented once');
  });

  await test('Suspended existing user cannot link via /link (403 ACCOUNT_SUSPENDED)', async () => {
    const suspT = await (await handleCreateTenant(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/owner/tenants', 'POST',
        makePayload('SUSPT31', '27SSSS0001S1Z5', 'SSSSS0001S', 'susp.user@shared.example.com', 'Susp User'),
        { 'X-Idempotency-Key': 'p31-tsusp' }
      ), devEnv, ownerUser
    )).json();
    const suspTid = suspT.tenant.id;
    const suspUid = uuidv4();
    const suspPass = 'SuspUser!Strong#2026';
    db.sqlite.prepare(`
      INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
      VALUES (?, 'susp.user@shared.example.com', ?, 'Susp User', 0, 'suspended')
    `).run(suspUid, await hashPassword(suspPass));

    const invS = await (await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${suspTid}/admin-invitations`, 'POST', {}),
      devEnv, ownerUser, suspTid
    )).json();
    const tokS = invS.devActivationPreview.activationUrl.split('#token=')[1];

    const linkSusp = await handleLinkExistingAdminAccount(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/admin/invitations/link', 'POST', {
        token: tokS, currentPassword: suspPass
      }),
      devEnv
    );
    assert(linkSusp.status === 403 && (await linkSusp.json()).error === 'ACCOUNT_SUSPENDED', 'Suspended account rejected 403');
  });

  // =========================================================================
  // 2. P3-AUD-02: Expired Invitation Revoke Logic & Lifecycle Consistency
  // =========================================================================
  console.log('\n--- 2. P3-AUD-02: Stale Pending Expiry & Revoke Guards ---');

  await test('Revoke rejects stale pending invitation whose expires_at <= now, materializing expired cleanly', async () => {
    const tExp = await (await handleCreateTenant(
      buildJsonReq('https://studio.oneclicksolution.online/api/v1/owner/tenants', 'POST',
        makePayload('EXPREV31', '27XXXX9999X1Z5', 'XXXXX9999X', 'exp.rev@example.com', 'Exp Admin'),
        { 'X-Idempotency-Key': 'p31-exprev' }
      ), devEnv, ownerUser
    )).json();
    const expTid = tExp.tenant.id;

    const inv = await (await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${expTid}/admin-invitations`, 'POST', {}),
      devEnv, ownerUser, expTid
    )).json();
    const expInvId = inv.invitation.id;

    // Backdate expires_at WITHOUT calling validate/activate so DB raw status stays 'pending'
    db.sqlite.prepare('UPDATE tenant_invitations SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', expInvId);

    const badIdemRev = await handleRevokeAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/x`, 'POST', { idempotencyKey: 'bad key!' }),
      devEnv, ownerUser, expTid, expInvId
    );
    assert(badIdemRev.status === 400, 'Invalid idempotency key on revoke rejected 400');

    const revRes = await handleRevokeAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/x`, 'POST', { reason: 'Late revoke' }),
      devEnv, ownerUser, expTid, expInvId
    );
    const revBody = await revRes.json();
    assert(revRes.status === 409 && revBody.error === 'INVITATION_EXPIRED', `Expected 409 INVITATION_EXPIRED, got ${revRes.status} ${revBody.error}`);

    const row = db.sqlite.prepare('SELECT status FROM tenant_invitations WHERE id = ?').get(expInvId);
    assert(row.status === 'expired', `Stale pending invitation must transition to expired, got ${row.status}`);
    const audit = db.sqlite.prepare(`SELECT action FROM audit_logs WHERE entity_id = ? AND action = 'ADMIN_INVITATION_EXPIRED'`).get(expInvId);
    assert(Boolean(audit), 'ADMIN_INVITATION_EXPIRED audit logged cleanly');
  });

  await test('Concurrent revoke race & repeated revoke return consistent 409 and never alter activated invitations', async () => {
    // Test on activated Tenant Z invitation
    const stateZ = await (await handleGetAdminActivation(buildJsonReq('https://x', 'GET'), devEnv, tenantZId)).json();
    const actInvId = stateZ.latestInvitation.id;
    const revAct = await handleRevokeAdminInvitation(
      buildJsonReq('https://x', 'POST', {}), devEnv, ownerUser, tenantZId, actInvId
    );
    assert(revAct.status === 409 && (await revAct.json()).error === 'ADMIN_ALREADY_ACTIVATED', 'Activated invitation cannot be revoked');

    // Concurrent revoke on a fresh active invitation
    const invFresh = await (await handleCreateAdminInvitation(
      buildJsonReq(`https://studio.oneclicksolution.online/api/v1/owner/tenants/${tenantXId}/admin-invitations`, 'POST', {}),
      devEnv, ownerUser, tenantXId
    )).json();
    const race = await Promise.all([
      handleRevokeAdminInvitation(buildJsonReq('https://x', 'POST', { reason: 'r1' }), devEnv, ownerUser, tenantXId, invFresh.invitation.id),
      handleRevokeAdminInvitation(buildJsonReq('https://x', 'POST', { reason: 'r2' }), devEnv, ownerUser, tenantXId, invFresh.invitation.id)
    ]);
    const st = race.map(r => r.status).sort();
    assert(st[0] === 200 && st[1] === 409, `Concurrent revoke expected [200,409], got ${JSON.stringify(st)}`);

    const repeatRev = await handleRevokeAdminInvitation(
      buildJsonReq('https://x', 'POST', {}), devEnv, ownerUser, tenantXId, invFresh.invitation.id
    );
    assert(repeatRev.status === 409 && (await repeatRev.json()).error === 'INVITATION_ALREADY_REVOKED', 'Repeat revoke returns 409 consistently');
  });

  // =========================================================================
  // 3. P3-AUD-03 & P3-AUD-03B: Fail-Closed Prod Rate Limit, Anti-Spoofing & Cleanup
  // =========================================================================
  console.log('\n--- 3. P3-AUD-03 & P3-AUD-03B: Fail-Closed Rate Limiting & Cleanup ---');

  await test('Production fails CLOSED (503) when rate_limits table is missing; development skips cleanly', async () => {
    const noRlDb = new D1Mock();
    noRlDb.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_phase1_foundation.sql'), 'utf8'));
    noRlDb.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0002_phase2_company_onboarding.sql'), 'utf8'));
    noRlDb.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0003_phase2_constraints.sql'), 'utf8'));
    // Intentionally omit 0004 (missing rate_limits table!)

    const prodMissingRl = Object.assign({}, prodEnv, { DB: noRlDb });
    const devMissingRl = Object.assign({}, devEnv, { DB: noRlDb });

    const devRl = await checkRateLimit(noRlDb, 'k1', { env: devMissingRl });
    assert(devRl.allowed === true && devRl.skipped === true, 'Dev allows missing rate_limits fixture cleanly');

    const prodRl = await checkRateLimit(noRlDb, 'k1', { env: prodMissingRl });
    assert(prodRl.allowed === false && prodRl.unavailable === true, 'Prod checkRateLimit MUST fail closed');

    // Endpoints fail closed with 503 SECURITY_INFRASTRUCTURE_UNAVAILABLE
    const rLogin = await handleLogin(buildJsonReq('https://x/api/v1/auth/login', 'POST', { email: ownerEmail, password: ownerPass }), prodMissingRl);
    const rVal = await handleValidateAdminInvitation(buildJsonReq('https://x/api/v1/admin/invitations/validate', 'POST', { token: '0'.repeat(64) }), prodMissingRl);
    const rAct = await handleActivateAdminAccount(buildJsonReq('https://x/api/v1/admin/activate', 'POST', { token: '0'.repeat(64), password: 'x', confirmPassword: 'x' }), prodMissingRl);
    const rLink = await handleLinkExistingAdminAccount(buildJsonReq('https://x/api/v1/admin/invitations/link', 'POST', { token: '0'.repeat(64), currentPassword: 'x' }), prodMissingRl);
    const rInv = await handleCreateAdminInvitation(buildJsonReq('https://x', 'POST', {}), prodMissingRl, ownerUser, tenantXId);

    assert([rLogin, rVal, rAct, rLink, rInv].every(r => r.status === 503), 'All protected endpoints fail closed 503 when rate_limits table missing in prod');
  });

  await test('getTrustedClientIp ignores spoofed X-Forwarded-For / Forwarded / X-Real-IP headers', async () => {
    const spoofedReq = new Request('https://studio.oneclicksolution.online/api/v1/admin/invitations/validate', {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': '198.51.100.222',
        'X-Forwarded-For': '1.2.3.4',
        'X-Real-IP': '5.6.7.8',
        'Forwarded': 'for=9.10.11.12'
      }
    });
    assert(getTrustedClientIp(spoofedReq) === '198.51.100.222', 'Only CF-Connecting-IP is trusted');
    const noCfReq = new Request('https://studio.oneclicksolution.online/x', {
      headers: { 'X-Forwarded-For': '1.2.3.4' }
    });
    assert(getTrustedClientIp(noCfReq) === '127.0.0.1', 'Never falls back to X-Forwarded-For');
  });

  await test('cleanupExpiredRateLimits deletes ONLY stale rows bounded by limit while preserving active counters', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    db.sqlite.prepare('DELETE FROM rate_limits').run();
    db.sqlite.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 5)').run('stale_1', nowSec - 100000);
    db.sqlite.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 5)').run('stale_2', nowSec - 95000);
    db.sqlite.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 5)').run('stale_3', nowSec - 90000);
    db.sqlite.prepare('INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 3)').run('active_1', nowSec - 30);

    const res1 = await cleanupExpiredRateLimits(db, { maxAgeSeconds: 86400, limit: 2 });
    assert(res1.deleted === 2, `First bounded pass expected 2 deletions, got ${res1.deleted}`);
    const activeStillHere = db.sqlite.prepare("SELECT count FROM rate_limits WHERE key = 'active_1'").get();
    assert(activeStillHere && activeStillHere.count === 3, 'Active rate limit counter strictly preserved');

    const res2 = await cleanupExpiredRateLimits(db, { maxAgeSeconds: 86400, limit: 2 });
    assert(res2.deleted === 1, `Second bounded pass cleans remaining 1 stale row, got ${res2.deleted}`);
    const res3 = await cleanupExpiredRateLimits(db, { maxAgeSeconds: 86400, limit: 2 });
    assert(res3.deleted === 0, 'Idempotent cleanup deletes 0 on subsequent run');
  });

  // =========================================================================
  // 4. P3-AUD-05: Email Webhook HTTPS Enforcement, Timeout & Error Sanitization
  // =========================================================================
  console.log('\n--- 4. P3-AUD-05: Email Webhook Security, HTTPS & Timeout ---');

  await test('validateWebhookUrl enforces HTTPS outside development and rejects unsafe schemes', async () => {
    assert(validateWebhookUrl('http://relay.example.com/send', false).valid === false, 'HTTP rejected in prod');
    assert(validateWebhookUrl('javascript:alert(1)', false).valid === false, 'javascript: rejected');
    assert(validateWebhookUrl('ftp://relay.example.com/send', true).valid === false, 'ftp: rejected even in dev');
    assert(validateWebhookUrl('http://127.0.0.1:9000/send', true).valid === true, 'http://127.0.0.1 allowed in dev');
    assert(validateWebhookUrl('https://relay.example.com/send', false).valid === true, 'HTTPS allowed in prod');
  });

  await test('deliverInvitationEmail enforces timeout cleanly and sanitizes credentials/token errors', async () => {
    const origFetch = global.fetch;
    try {
      // 1. Insecure HTTP webhook fails safely in production without even calling fetch
      let fetchCalled = false;
      global.fetch = async () => { fetchCalled = true; return new Response('ok', { status: 200 }); };
      const httpProd = await deliverInvitationEmail(
        { ENVIRONMENT: 'production', EMAIL_WEBHOOK_URL: 'http://insecure.example.com/hook' },
        { toEmail: 'a@b.com', adminName: 'A', companyName: 'Co', activationUrl: 'https://x/activate#token=SECRETTOK', expiresAt: new Date().toISOString() }
      );
      assert(!fetchCalled && httpProd.deliveryStatus === 'failed' && !httpProd.error.includes('SECRETTOK'), 'HTTP webhook blocked before fetch in prod');

      // 2. Empty/invalid EMAIL_API_KEY fails safely
      const badKey = await deliverInvitationEmail(
        { ENVIRONMENT: 'production', EMAIL_WEBHOOK_URL: 'https://relay.example.com/hook', EMAIL_API_KEY: '   ' },
        { toEmail: 'a@b.com', adminName: 'A', companyName: 'Co', activationUrl: 'https://x/activate#token=SECRETTOK', expiresAt: new Date().toISOString() }
      );
      assert(!fetchCalled && badKey.deliveryStatus === 'failed', 'Blank EMAIL_API_KEY rejected safely');

      // 3. HTTP 401/403 hides upstream response body/credentials
      global.fetch = async () => new Response('Bearer APIKEY_LEAK SECRETTOK invalid', { status: 401 });
      const err401 = await deliverInvitationEmail(
        { ENVIRONMENT: 'production', EMAIL_WEBHOOK_URL: 'https://relay.example.com/hook', EMAIL_API_KEY: 'valid_api_key_xyz' },
        { toEmail: 'a@b.com', adminName: 'A', companyName: 'Co', activationUrl: 'https://x/activate#token=SECRETTOK', expiresAt: new Date().toISOString() }
      );
      assert(err401.deliveryStatus === 'failed' && !err401.error.includes('APIKEY_LEAK') && !err401.error.includes('SECRETTOK'),
        'Provider 401 returns sanitized error without leaking body/keys/token');

      // 4. Slow request aborted cleanly via AbortController timeout
      global.fetch = (_url, opts) => new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          const e = new Error('Aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
      const timedOut = await deliverInvitationEmail(
        { ENVIRONMENT: 'production', EMAIL_WEBHOOK_URL: 'https://slow-relay.example.com/hook', EMAIL_WEBHOOK_TIMEOUT_MS: 250 },
        { toEmail: 'a@b.com', adminName: 'A', companyName: 'Co', activationUrl: 'https://x/activate#token=SECRETTOK', expiresAt: new Date().toISOString() }
      );
      assert(timedOut.delivered === false && timedOut.deliveryStatus === 'failed' && timedOut.error.includes('timed out'),
        `Expected timeout error, got ${JSON.stringify(timedOut)}`);
    } finally {
      global.fetch = origFetch;
    }
  });

  // =========================================================================
  // 5. P3-AUD-04 & UI Security: Real public/app.js DOM Behavior Tests
  // =========================================================================
  console.log('\n--- 5. P3-AUD-04 & Existing-Account Linking Frontend Behavior Tests ---');

  await test('Resend & Revoke UI buttons prevent duplicate clicks and restore label + disabled state on error', async () => {
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const elems = {};
    const mkEl = (id, initText = '') => ({
      id, textContent: initText, innerHTML: '', value: '', disabled: false, style: {},
      classList: { add() {}, remove() {}, toggle() {} },
      dataset: {},
      querySelectorAll: () => []
    });
    const ensureEl = id => {
      if (!elems[id]) elems[id] = mkEl(id);
      return elems[id];
    };

    let fetchCalls = 0;
    let rejectPendingFetch = null;
    const context = {
      document: {
        getElementById: id => ensureEl(id),
        querySelectorAll: () => []
      },
      location: { pathname: '/', hash: '' },
      history: { replaceState: () => {} },
      localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = v; }, removeItem(k) { delete this._m[k]; } },
      navigator: {},
      crypto: globalThis.crypto,
      setTimeout,
      fetch: async () => {
        fetchCalls++;
        return new Promise((_res, rej) => { rejectPendingFetch = rej; });
      },
      console
    };
    context.window = context;
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(appSrc + '\n;this.__state = state;', context);

    // Prepare Owner activation tab with INVITED state
    context.__state.token = 'owner_tok';
    context.__state.detailTenant = { tenant: { id: 't_ui_1', company_name: 'UI Corp', company_code: 'UIC', status: 'active' } };
    context.__state.detailActivation = {
      lifecycleStatus: 'INVITED',
      activeInvitation: { id: 'inv_ui_1', email: 'adm@uic.com', createdAt: '2026-01-01', expiresAt: '2026-02-01', deliveryStatus: 'unavailable', deliveryProvider: 'none', resendCount: 0 },
      invitations: []
    };

    ensureEl('btn_inv_resend').textContent = 'Resend Invitation';
    ensureEl('btn_inv_revoke').textContent = 'Revoke Invitation';
    ensureEl('inp_revoke_reason');
    context.renderOwnerAdminActivationTab(ensureEl('det_body'));

    // Trigger duplicate rapid clicks on Resend while fetch rejects
    const pClick1 = elems['btn_inv_resend'].onclick();
    const pClick2 = elems['btn_inv_resend'].onclick();
    assert(elems['btn_inv_resend'].disabled === true && elems['btn_inv_resend'].textContent === 'Resending...', 'Button enters loading state');
    assert(fetchCalls === 1, `Duplicate click guard must prevent 2nd fetch, got ${fetchCalls}`);
    rejectPendingFetch(new Error('Network fail'));
    await Promise.all([pClick1, pClick2]);

    assert(elems['btn_inv_resend'].disabled === false, 'Resend button disabled restored after error');
    assert(elems['btn_inv_resend'].textContent === 'Resend Invitation', `Resend button text restored cleanly, got '${elems['btn_inv_resend'].textContent}'`);

    // Trigger Revoke failure and verify restoration + revoke reason untouched
    elems['inp_revoke_reason'].value = 'Keep my typed reason';
    fetchCalls = 0;
    const pRev = elems['btn_inv_revoke'].onclick();
    assert(elems['btn_inv_revoke'].disabled === true && elems['btn_inv_revoke'].textContent === 'Revoking...', 'Revoke enters loading state');
    rejectPendingFetch(new Error('Server error'));
    await pRev;

    assert(elems['btn_inv_revoke'].disabled === false, 'Revoke disabled restored after error');
    assert(elems['btn_inv_revoke'].textContent === 'Revoke Invitation', `Revoke text restored cleanly, got '${elems['btn_inv_revoke'].textContent}'`);
    assert(elems['inp_revoke_reason'].value === 'Keep my typed reason', 'Typed revoke reason preserved on error');
  });

  await test('Frontend /activate#token=... scrubs URL fragment, renders link-existing form when existingAccount=true, and calls /link', async () => {
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const elems = {};
    const ensureEl = id => {
      if (!elems[id]) elems[id] = { id, textContent: '', innerHTML: '', value: '', disabled: false, style: {}, classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, querySelectorAll: () => [] };
      return elems[id];
    };

    const calls = [];
    let replacedUrl = null;
    const validTok = 'a'.repeat(64);
    const context = {
      document: { getElementById: id => ensureEl(id), querySelectorAll: () => [] },
      location: { pathname: '/activate', hash: `#token=${validTok}` },
      history: { replaceState: (_s, _t, u) => { replacedUrl = u; } },
      localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = v; }, removeItem(k) { delete this._m[k]; } },
      navigator: {}, crypto: globalThis.crypto, setTimeout, console,
      fetch: async (url, opts) => {
        calls.push({ url, body: opts && opts.body ? JSON.parse(opts.body) : null });
        if (url === '/api/v1/admin/invitations/validate') {
          return {
            ok: true, status: 200,
            json: async () => ({
              ok: true, state: 'valid',
              invitation: { companyName: 'Linked Co', adminName: 'Link Admin', email: 'existing@co.com', roleLabel: 'Company Admin', existingAccount: true }
            })
          };
        }
        return {
          ok: true, status: 200,
          json: async () => ({
            ok: true,
            account: { email: 'existing@co.com', companyName: 'Linked Co', role: 'company_admin', linkedExistingAccount: true }
          })
        };
      }
    };
    context.window = context;
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(appSrc + '\n;this.__state = state;', context);
    await context.init();

    assert(replacedUrl === '/activate', `Fragment scrubbed cleanly via replaceState, got ${replacedUrl}`);
    assert(elems['act_container'].innerHTML.includes('form_link_existing_admin'), 'Renders Link Existing Account form (not overwrite password form)');
    assert(!elems['act_container'].innerHTML.includes('form_activate_admin'), 'Does not offer silent password reset UI');

    ensureEl('act_current_password').value = existingPass;
    await elems['form_link_existing_admin'].onsubmit({ preventDefault() {} });
    assert(calls.some(c => c.url === '/api/v1/admin/invitations/link' && c.body.token === validTok && c.body.currentPassword === existingPass),
      'Submits to verified /api/v1/admin/invitations/link endpoint');
    assert(context.__state.act.token === '' && context.__state.act.phase === 'success', 'Clears token from memory on link success');
  });

  console.log('\n======================================================');
  console.log(`🎉 PHASE 3.1 TEST SUMMARY: ${passed} PASSED | ${failed} FAILED`);
  console.log('======================================================\n');
  if (failed > 0) process.exit(1);
}

run().catch(err => {
  console.error('Fatal Phase 3.1 Test Suite Error:', err);
  process.exit(1);
});
