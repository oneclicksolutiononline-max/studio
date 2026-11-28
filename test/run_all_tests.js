// OneClick SaaS Platform — Phase 1.1 Hardened Security & Concurrency Test Suite
// Executes against real SQLite (node:sqlite) with transactional D1 batch() emulation
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

// Transactional D1 Adapter Wrapper around node:sqlite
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
          async all() {
            const stmt = sqlite.prepare(sql);
            const rows = stmt.all(...params);
            return { results: rows };
          },
          async first() {
            const stmt = sqlite.prepare(sql);
            const rows = stmt.all(...params);
            return rows.length > 0 ? rows[0] : null;
          },
          async run() {
            const stmt = sqlite.prepare(sql);
            const info = stmt.run(...params);
            return {
              success: true,
              meta: {
                changes: info.changes,
                last_row_id: info.lastInsertRowid
              }
            };
          }
        };
      }
    };
  }

  async batch(statements) {
    this.sqlite.exec('BEGIN IMMEDIATE;');
    try {
      const results = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      this.sqlite.exec('COMMIT;');
      return results;
    } catch (err) {
      this.sqlite.exec('ROLLBACK;');
      throw err;
    }
  }

  exec(rawSql) {
    this.sqlite.exec(rawSql);
  }
}

let testsPassed = 0;
let testsFailed = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion Failed: ${message}`);
  }
}

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✅ PASS: ${name}`);
    testsPassed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     ${err.message}`);
    testsFailed++;
  }
}

async function runTests() {
  console.log('\n🚀 Starting OneClick SaaS Platform — Phase 1.1 Security & Concurrency Test Suite\n');

  const db = new D1Mock();
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_phase1_foundation.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0002_phase2_company_onboarding.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrations', '0003_phase2_constraints.sql'), 'utf8'));

  const env = {
    DB: db,
    ENVIRONMENT: 'development',
    JWT_SECRET: 'test-saas-platform-secret-key-2026',
    JWT_ISSUER: 'https://studio.oneclicksolution.online',
    JWT_AUDIENCE: 'oneclick-saas',
    ALLOWED_ORIGINS: 'https://studio.oneclicksolution.online'
  };

  const { hashPassword, verifyPassword } = require('../src/lib/crypto');
  const { signJwt, verifyJwt, base64UrlEncode } = require('../src/lib/jwt');
  const { isOriginAllowed, handlePreflight, applyCorsHeaders } = require('../src/lib/cors');
  const { authenticate } = require('../src/middleware/auth');
  const { resolveTenantContext } = require('../src/middleware/tenant');
  const { requirePlatformOwner, requireRole } = require('../src/middleware/rbac');
  const { reserveEmployeeSeat, executeWithEmployeeQuota, releaseEmployeeSeat, getQuotaStatus } = require('../src/lib/quota');
  const { handleLogin, handleLogout } = require('../src/routes/auth');
  const { handleCreateTenant, handleUpdateTenantStatus } = require('../src/routes/owner');
  const { handleAddMember, handleRemoveMember } = require('../src/routes/tenant');

  // Seed Platform Owner
  const ownerPassHash = await hashPassword('Owner@OneClick2026!');
  db.sqlite.prepare(`
    INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
    VALUES ('usr_owner', 'superadmin@oneclicksolution.online', ?, 'Platform Owner', 1, 'active')
  `).run(ownerPassHash);

  // =========================================================================
  // 1. CORS SECURITY TESTS (SEC-02)
  // =========================================================================
  console.log('--- 1. CORS Security Tests (SEC-02) ---');
  await test('CORS allows explicitly configured production origin', async () => {
    const req = new Request('https://studio.oneclicksolution.online/api/v1/auth/me', {
      method: 'OPTIONS',
      headers: { Origin: 'https://studio.oneclicksolution.online' }
    });
    const res = handlePreflight(req, env);
    assert(res.status === 204, 'Preflight must return 204');
    assert(res.headers.get('Access-Control-Allow-Origin') === 'https://studio.oneclicksolution.online', 'Must echo approved origin');
    assert(res.headers.get('Access-Control-Allow-Credentials') === 'true', 'Credentials allowed for approved origin');
    assert(res.headers.get('Vary') === 'Origin', 'Vary: Origin must be set');
  });

  await test('CORS denies unapproved origin on OPTIONS preflight', async () => {
    const req = new Request('https://studio.oneclicksolution.online/api/v1/auth/me', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil-attacker.com' }
    });
    const res = handlePreflight(req, env);
    assert(res.status === 403, 'Unapproved origin preflight must return 403');
    assert(res.headers.get('Access-Control-Allow-Origin') === null, 'Must NOT set Access-Control-Allow-Origin');
    assert(res.headers.get('Access-Control-Allow-Credentials') === null, 'Must NOT allow credentials');
    assert(res.headers.get('Vary') === 'Origin', 'Vary: Origin must be set');
  });

  await test('CORS handles missing Origin header safely without wildcard', async () => {
    const req = new Request('https://studio.oneclicksolution.online/api/v1/health');
    const baseRes = new Response('ok', { status: 200 });
    const res = applyCorsHeaders(req, baseRes, env);
    assert(res.headers.get('Access-Control-Allow-Origin') === null, 'Must not set wildcard or origin when Origin missing');
    assert(res.headers.get('Vary') === 'Origin', 'Vary: Origin must be set');
  });

  await test('CORS allows localhost ONLY in development, denies in production', async () => {
    assert(isOriginAllowed('http://localhost:5173', { ...env, ENVIRONMENT: 'development' }) === true, 'Dev must allow localhost');
    assert(isOriginAllowed('http://localhost:5173', { ...env, ENVIRONMENT: 'production' }) === false, 'Prod must deny localhost');
    assert(isOriginAllowed('http://127.0.0.1:8787', { ...env, ENVIRONMENT: 'production' }) === false, 'Prod must deny 127.0.0.1');
  });

  // =========================================================================
  // 2. STRICT JWT VALIDATION TESTS (SEC-03)
  // =========================================================================
  console.log('\n--- 2. Strict JWT Validation Tests (SEC-03) ---');
  await test('JWT accepts valid token with matching issuer, audience, and claims', async () => {
    const token = await signJwt({ sub: 'usr_1', sid: 'sid_1' }, env.JWT_SECRET, 60, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE
    });
    const verified = await verifyJwt(token, env.JWT_SECRET, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE
    });
    assert(verified && verified.sub === 'usr_1' && verified.sid === 'sid_1', 'Valid JWT must verify');
  });

  await test('JWT rejects wrong issuer', async () => {
    const token = await signJwt({ sub: 'usr_1', sid: 'sid_1' }, env.JWT_SECRET, 60, {
      issuer: 'https://rogue-issuer.com',
      audience: env.JWT_AUDIENCE
    });
    const verified = await verifyJwt(token, env.JWT_SECRET, { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE });
    assert(verified === null, 'Wrong issuer must be rejected');
  });

  await test('JWT rejects wrong audience', async () => {
    const token = await signJwt({ sub: 'usr_1', sid: 'sid_1' }, env.JWT_SECRET, 60, {
      issuer: env.JWT_ISSUER,
      audience: 'wrong-audience'
    });
    const verified = await verifyJwt(token, env.JWT_SECRET, { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE });
    assert(verified === null, 'Wrong audience must be rejected');
  });

  await test('JWT rejects expired token', async () => {
    const token = await signJwt({ sub: 'usr_1', sid: 'sid_1' }, env.JWT_SECRET, -10, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE
    });
    const verified = await verifyJwt(token, env.JWT_SECRET, { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE });
    assert(verified === null, 'Expired token must be rejected');
  });

  await test('JWT rejects invalid signature', async () => {
    const token = await signJwt({ sub: 'usr_1', sid: 'sid_1' }, env.JWT_SECRET, 60);
    const verified = await verifyJwt(token, 'wrong-secret-key', { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE });
    assert(verified === null, 'Invalid signature must be rejected');
  });

  await test('JWT rejects unsupported algorithm (alg: none / RS256)', async () => {
    const fakeHeader = base64UrlEncode(JSON.stringify({ alg: 'none', typ: 'JWT' }));
    const fakePayload = base64UrlEncode(JSON.stringify({
      sub: 'usr_1', sid: 'sid_1', iss: env.JWT_ISSUER, aud: env.JWT_AUDIENCE,
      exp: Math.floor(Date.now() / 1000) + 600
    }));
    const unsignedToken = `${fakeHeader}.${fakePayload}.`;
    assert(await verifyJwt(unsignedToken, env.JWT_SECRET) === null, 'alg=none must be rejected');

    const rsHeader = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const rsToken = `${rsHeader}.${fakePayload}.fakesig`;
    assert(await verifyJwt(rsToken, env.JWT_SECRET) === null, 'alg=RS256 must be rejected');
  });

  await test('JWT rejects missing required claims (sub or sid)', async () => {
    const noSid = await signJwt({ sub: 'usr_1' }, env.JWT_SECRET, 60);
    assert(await verifyJwt(noSid, env.JWT_SECRET) === null, 'Missing sid must be rejected');

    const noSub = await signJwt({ sid: 'sid_1' }, env.JWT_SECRET, 60);
    assert(await verifyJwt(noSub, env.JWT_SECRET) === null, 'Missing sub must be rejected');
  });

  await test('JWT rejects malformed tokens', async () => {
    assert(await verifyJwt('not.a.valid.jwt.token', env.JWT_SECRET) === null, '4-part token rejected');
    assert(await verifyJwt('abc', env.JWT_SECRET) === null, '1-part token rejected');
    assert(await verifyJwt('', env.JWT_SECRET) === null, 'Empty token rejected');
  });

  // =========================================================================
  // 3. CRYPTO, AUTHENTICATION & SESSION REVOCATION TESTS
  // =========================================================================
  console.log('\n--- 3. Cryptography, Authentication & Session Revocation ---');
  await test('PBKDF2 password hashing and timing-safe verification', async () => {
    const hash = await hashPassword('SecretPass123!');
    assert(hash.startsWith('pbkdf2$100000$'), 'Must use PBKDF2 100k iterations');
    assert(await verifyPassword('SecretPass123!', hash) === true, 'Valid password verifies');
    assert(await verifyPassword('WrongPass', hash) === false, 'Wrong password fails');
  });

  let ownerToken = '';
  await test('Platform Owner login & immediate session revocation on logout', async () => {
    const loginReq = new Request('http://localhost/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'superadmin@oneclicksolution.online', password: 'Owner@OneClick2026!' }),
      headers: { 'Content-Type': 'application/json' }
    });
    const loginRes = await handleLogin(loginReq, env);
    assert(loginRes.status === 200, 'Login must succeed');
    const data = await loginRes.json();
    ownerToken = data.token;

    const authReq = new Request('http://localhost/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    const check1 = await authenticate(authReq, env);
    assert(check1.authenticated === true, 'Must authenticate before logout');

    await handleLogout(authReq, env, check1.user);
    const check2 = await authenticate(authReq, env);
    assert(check2.authenticated === false && check2.error === 'SESSION_REVOKED', 'Must reject after logout');
  });

  // Re-login owner for provisioning
  const reloginRes = await handleLogin(new Request('http://localhost/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'superadmin@oneclicksolution.online', password: 'Owner@OneClick2026!' }),
    headers: { 'Content-Type': 'application/json' }
  }), env);
  ownerToken = (await reloginRes.json()).token;
  const ownerAuth = await authenticate(new Request('http://localhost', { headers: { Authorization: `Bearer ${ownerToken}` } }), env);

  // =========================================================================
  // 4. TENANT ISOLATION, RBAC & CONTEXT RESOLUTION TESTS
  // =========================================================================
  console.log('\n--- 4. Tenant Isolation, RBAC & Context Resolution Tests ---');
  let tenantAlphaId = '';
  let tenantBetaId = '';

  const tAlphaRes = await handleCreateTenant(new Request('http://localhost/api/v1/owner/tenants', {
    method: 'POST',
    body: JSON.stringify({
      company: {
        companyName: 'Alpha Constructions', companyCode: 'ALPHA',
        contactPerson: 'Alpha Admin', primaryEmail: 'admin@alpha.com', primaryMobile: '9876543210',
        city: 'Pune', state: 'Maharashtra', pincode: '411001', country: 'India'
      },
      limits: { purchasedEmployees: 2, purchasedUsers: 5 },
      adminContact: { fullName: 'Alpha Admin', email: 'admin@alpha.com', mobile: '9876543210' }
    }),
    headers: { 'Content-Type': 'application/json' }
  }), env, ownerAuth.user);
  tenantAlphaId = (await tAlphaRes.json()).tenant.id;

  // Test fixture: seed authenticated Alpha Admin user & membership directly in SQLite (Phase 2 onboarding never auto-creates active admin passwords)
  const alphaAdminPassHash = await hashPassword('AlphaAdmin@2026!');
  db.sqlite.prepare("INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status) VALUES ('usr_alpha_admin', 'admin@alpha.com', ?, 'Alpha Admin', 0, 'active')").run(alphaAdminPassHash);
  db.sqlite.prepare("INSERT INTO tenant_memberships (id, tenant_id, user_id, role, is_primary_admin, permissions, status) VALUES ('mem_alpha_admin', ?, 'usr_alpha_admin', 'company_admin', 1, '[\"*\"]', 'active')").run(tenantAlphaId);

  const tBetaRes = await handleCreateTenant(new Request('http://localhost/api/v1/owner/tenants', {
    method: 'POST',
    body: JSON.stringify({
      company: {
        companyName: 'Beta Infra', companyCode: 'BETA',
        contactPerson: 'Beta Admin', primaryEmail: 'admin@beta.com', primaryMobile: '9876543211',
        city: 'Mumbai', state: 'Maharashtra', pincode: '400001', country: 'India'
      },
      limits: { purchasedEmployees: 50, purchasedUsers: 10 },
      adminContact: { fullName: 'Beta Admin', email: 'admin@beta.com', mobile: '9876543211' }
    }),
    headers: { 'Content-Type': 'application/json' }
  }), env, ownerAuth.user);
  tenantBetaId = (await tBetaRes.json()).tenant.id;

  const alphaLogin = await handleLogin(new Request('http://localhost/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@alpha.com', password: 'AlphaAdmin@2026!' }),
    headers: { 'Content-Type': 'application/json' }
  }), env);
  const adminAlphaToken = (await alphaLogin.json()).token;
  const alphaAuth = await authenticate(new Request('http://localhost', { headers: { Authorization: `Bearer ${adminAlphaToken}` } }), env);

  await test('Alpha Admin blocked from Platform Owner routes (Role Escalation)', async () => {
    const guard = requirePlatformOwner(alphaAuth.user);
    assert(guard.allowed === false && guard.status === 403, 'Company Admin must not access Owner routes');
  });

  await test('Alpha Admin injecting Tenant Beta ID is HARD BLOCKED (IDOR / Cross-Tenant)', async () => {
    const req = new Request('http://localhost/api/v1/tenant/profile', {
      headers: { Authorization: `Bearer ${adminAlphaToken}`, 'X-Tenant-Context': tenantBetaId }
    });
    const res = await resolveTenantContext(req, alphaAuth.user, env);
    assert(res.ok === false && res.status === 403 && res.error === 'CROSS_TENANT_ACCESS_DENIED', 'Cross-tenant access denied');
  });

  // =========================================================================
  // 5. ATOMIC QUOTA & CONCURRENCY TESTS (SEC-04)
  // =========================================================================
  console.log('\n--- 5. Atomic Quota & Batch Transaction Tests (SEC-04) ---');
  const alphaCtx = (await resolveTenantContext(new Request('http://localhost', { headers: { Authorization: `Bearer ${adminAlphaToken}` } }), alphaAuth.user, env)).tenantContext;

  await test('Atomic reservation + member creation succeeds within limit (1/2)', async () => {
    const res = await handleAddMember(new Request('http://localhost/api/v1/tenant/members', {
      method: 'POST',
      body: JSON.stringify({ email: 'emp1@alpha.com', fullName: 'Emp One', role: 'employee' }),
      headers: { 'Content-Type': 'application/json' }
    }), env, alphaCtx, alphaAuth.user);
    assert(res.status === 201, 'Member 1 must be created');
    const q = await getQuotaStatus(env.DB, tenantAlphaId);
    assert(q.used_employees === 1, 'Used employees must be 1');
  });

  await test('Duplicate member creation does not increment quota (remains 1/2)', async () => {
    const res = await handleAddMember(new Request('http://localhost/api/v1/tenant/members', {
      method: 'POST',
      body: JSON.stringify({ email: 'emp1@alpha.com', fullName: 'Emp One', role: 'employee' }),
      headers: { 'Content-Type': 'application/json' }
    }), env, alphaCtx, alphaAuth.user);
    assert(res.status === 409, 'Duplicate member must return 409');
    const q = await getQuotaStatus(env.DB, tenantAlphaId);
    assert(q.used_employees === 1, 'Used employees must remain 1');
  });

  await test('Downstream SQL failure inside D1 batch rolls back quota atomically', async () => {
    let threw = false;
    try {
      await executeWithEmployeeQuota(env.DB, tenantAlphaId, [
        {
          sql: 'INSERT INTO tenant_memberships (id, tenant_id, user_id, role) VALUES (?, ?, ?, ?)',
          params: ['m_fail', tenantAlphaId, 'non_existent_user_fk_violation', 'employee']
        }
      ]);
    } catch (e) {
      threw = true;
    }
    assert(threw === true, 'FK violation must throw inside batch');
    const q = await getQuotaStatus(env.DB, tenantAlphaId);
    assert(q.used_employees === 1, 'Quota must roll back to 1 after batch failure');
  });

  await test('Concurrent requests at final seat (1/2 -> max 2/2): exactly 1 succeeds, 1 rejected', async () => {
    const reqA = handleAddMember(new Request('http://localhost/api/v1/tenant/members', {
      method: 'POST',
      body: JSON.stringify({ email: 'emp2a@alpha.com', fullName: 'Emp Two A', role: 'employee' }),
      headers: { 'Content-Type': 'application/json' }
    }), env, alphaCtx, alphaAuth.user);

    const reqB = handleAddMember(new Request('http://localhost/api/v1/tenant/members', {
      method: 'POST',
      body: JSON.stringify({ email: 'emp2b@alpha.com', fullName: 'Emp Two B', role: 'employee' }),
      headers: { 'Content-Type': 'application/json' }
    }), env, alphaCtx, alphaAuth.user);

    const [resA, resB] = await Promise.all([reqA, reqB]);
    const statuses = [resA.status, resB.status].sort();
    assert(statuses[0] === 201 && statuses[1] === 409, `Expected [201, 409], got [${statuses}]`);

    const q = await getQuotaStatus(env.DB, tenantAlphaId);
    assert(q.used_employees === 2 && q.used_employees <= q.purchased_employees, 'Used employees must be exactly 2, never 3');
  });

  await test('Employee role blocked from Company Admin operations (RBAC)', async () => {
    const testEmpPassHash = await hashPassword('TestEmpPass#99');
    db.sqlite.prepare("UPDATE platform_users SET password_hash = ? WHERE email = 'emp1@alpha.com'").run(testEmpPassHash);

    const empLogin = await handleLogin(new Request('http://localhost/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'emp1@alpha.com', password: 'TestEmpPass#99' }),
      headers: { 'Content-Type': 'application/json' }
    }), env);
    const empToken = (await empLogin.json()).token;
    const empAuth = await authenticate(new Request('http://localhost', { headers: { Authorization: `Bearer ${empToken}` } }), env);
    const empCtx = (await resolveTenantContext(new Request('http://localhost'), empAuth.user, env)).tenantContext;

    const roleCheck = requireRole(empCtx, ['company_admin']);
    assert(roleCheck.allowed === false && roleCheck.status === 403, 'Employee must be blocked from company_admin actions');
  });

  await test('Revoked membership and suspended tenant access are blocked', async () => {
    // 1. Remove emp1@alpha.com
    const empRow = db.sqlite.prepare("SELECT tm.id FROM tenant_memberships tm JOIN platform_users u ON tm.user_id = u.id WHERE u.email = 'emp1@alpha.com'").get();
    const delRes = await handleRemoveMember(new Request(`http://localhost/api/v1/tenant/members/${empRow.id}`, { method: 'DELETE' }), env, alphaCtx, alphaAuth.user, empRow.id);
    assert(delRes.status === 200, 'Member removal must succeed');

    const q = await getQuotaStatus(env.DB, tenantAlphaId);
    assert(q.used_employees === 1, 'Seat must be released atomically to 1');

    // 2. Suspend Tenant Alpha
    await handleUpdateTenantStatus(new Request(`http://localhost/api/v1/owner/tenants/${tenantAlphaId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'suspended', reason: 'Overdue' }),
      headers: { 'Content-Type': 'application/json' }
    }), env, ownerAuth.user, tenantAlphaId);

    const suspRes = await resolveTenantContext(new Request('http://localhost'), alphaAuth.user, env);
    assert(suspRes.ok === false && suspRes.error === 'TENANT_SUSPENDED', 'Suspended tenant must be blocked');
  });

  console.log('\n======================================================');
  console.log(`🎉 TEST SUMMARY: ${testsPassed} PASSED | ${testsFailed} FAILED`);
  console.log('======================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Fatal Test Suite Error:', err);
  process.exit(1);
});
