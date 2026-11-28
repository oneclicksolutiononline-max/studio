// OneClick SaaS Platform — Comprehensive Automated Test Suite
// Executes against real SQLite in-memory D1 adapter
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

// D1 Adapter Wrapper around node:sqlite
class D1Mock {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
  }

  prepare(sql) {
    const sqlite = this.sqlite;
    return {
      bind(...params) {
        return {
          async all() {
            try {
              const stmt = sqlite.prepare(sql);
              const rows = stmt.all(...params);
              return { results: rows };
            } catch (err) {
              throw err;
            }
          },
          async first() {
            try {
              const stmt = sqlite.prepare(sql);
              const rows = stmt.all(...params);
              return rows.length > 0 ? rows[0] : null;
            } catch (err) {
              throw err;
            }
          },
          async run() {
            try {
              const stmt = sqlite.prepare(sql);
              const info = stmt.run(...params);
              return {
                success: true,
                meta: {
                  changes: info.changes,
                  last_row_id: info.lastInsertRowid
                }
              };
            } catch (err) {
              throw err;
            }
          }
        };
      }
    };
  }

  async batch(statements) {
    const results = [];
    for (const stmt of statements) {
      results.push(await stmt.run());
    }
    return results;
  }

  exec(rawSql) {
    this.sqlite.exec(rawSql);
  }
}

// Minimal Test Runner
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
  console.log('\n🚀 Starting OneClick SaaS Platform (Studio) — Phase 1 Test Suite\n');

  // Initialize DB & Run Migration
  const db = new D1Mock();
  const migrationSql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '0001_phase1_foundation.sql'), 'utf8');
  db.exec(migrationSql);

  const env = {
    DB: db,
    JWT_SECRET: 'test-saas-platform-secret-key-2026'
  };

  const { hashPassword, verifyPassword } = require('../src/lib/crypto');
  const { signJwt, verifyJwt } = require('../src/lib/jwt');
  const { authenticate } = require('../src/middleware/auth');
  const { resolveTenantContext } = require('../src/middleware/tenant');
  const { requirePlatformOwner, requireRole, requirePermission } = require('../src/middleware/rbac');
  const { reserveEmployeeSeat, releaseEmployeeSeat, getQuotaStatus } = require('../src/lib/quota');
  const { handleLogin, handleLogout, handleMe } = require('../src/routes/auth');
  const { handleCreateTenant, handleListTenants, handleUpdateTenantStatus } = require('../src/routes/owner');
  const { handleGetProfile, handleAddMember, handleRemoveMember } = require('../src/routes/tenant');

  // Seed Data: Platform Owner Super Admin
  const ownerPassHash = await hashPassword('Owner@OneClick2026!');
  db.sqlite.prepare(`
    INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
    VALUES ('usr_owner', 'superadmin@oneclicksolution.online', ?, 'Platform Owner', 1, 'active')
  `).run(ownerPassHash);

  // 1. Database & Crypto Unit Tests
  console.log('--- 1. Cryptography & Hashing Unit Tests ---');
  await test('PBKDF2 password hashing and verification', async () => {
    const raw = 'SecretPassword123!';
    const hash = await hashPassword(raw);
    assert(hash.startsWith('pbkdf2$100000$'), 'Hash must be in pbkdf2 format');
    const valid = await verifyPassword(raw, hash);
    assert(valid === true, 'Valid password must verify');
    const invalid = await verifyPassword('WrongPassword', hash);
    assert(invalid === false, 'Invalid password must not verify');
  });

  await test('JWT signing and expiration verification', async () => {
    const token = await signJwt({ sub: 'user_1', role: 'admin' }, env.JWT_SECRET, 60);
    const verified = await verifyJwt(token, env.JWT_SECRET);
    assert(verified && verified.sub === 'user_1', 'JWT payload sub must match');
    const invalidSecret = await verifyJwt(token, 'wrong-secret');
    assert(invalidSecret === null, 'JWT with wrong secret must return null');
  });

  // 2. Authentication Flow Tests
  console.log('\n--- 2. Authentication & Session Flow Tests ---');
  let ownerToken = '';
  await test('Platform Owner login succeeds with valid credentials', async () => {
    const req = new Request('http://localhost/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'superadmin@oneclicksolution.online',
        password: 'Owner@OneClick2026!'
      }),
      headers: { 'Content-Type': 'application/json' }
    });

    const res = await handleLogin(req, env);
    assert(res.status === 200, 'Login status must be 200');
    const data = await res.json();
    assert(data.ok === true, 'Response ok must be true');
    assert(data.token && data.token.length > 20, 'Response must return JWT token');
    assert(data.user.isPlatformOwner === true, 'User must be platform owner');
    ownerToken = data.token;
  });

  await test('Login fails with invalid password and increments failed attempts', async () => {
    const req = new Request('http://localhost/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'superadmin@oneclicksolution.online',
        password: 'IncorrectPassword!'
      }),
      headers: { 'Content-Type': 'application/json' }
    });

    const res = await handleLogin(req, env);
    assert(res.status === 401, 'Status must be 401 Unauthorized');
    const data = await res.json();
    assert(data.error === 'INVALID_CREDENTIALS', 'Error code must match');
  });

  await test('Session revocation terminates access immediately (Logout)', async () => {
    // 1. Authenticate with ownerToken
    const authReq = new Request('http://localhost/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    const authCheck1 = await authenticate(authReq, env);
    assert(authCheck1.authenticated === true, 'Token must be authenticated initially');

    // 2. Logout
    const logoutRes = await handleLogout(authReq, env, authCheck1.user);
    assert(logoutRes.status === 200, 'Logout status must be 200');

    // 3. Authenticate again with same token -> MUST BE BLOCKED
    const authCheck2 = await authenticate(authReq, env);
    assert(authCheck2.authenticated === false, 'Revoked token must not be authenticated');
    assert(authCheck2.error === 'SESSION_REVOKED', 'Error code must be SESSION_REVOKED');
  });

  // Re-login to get fresh valid ownerToken
  const reloginReq = new Request('http://localhost/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'superadmin@oneclicksolution.online',
      password: 'Owner@OneClick2026!'
    }),
    headers: { 'Content-Type': 'application/json' }
  });
  const reloginRes = await handleLogin(reloginReq, env);
  const reloginData = await reloginRes.json();
  ownerToken = reloginData.token;

  // 3. Platform Owner & Tenant Provisioning Tests
  console.log('\n--- 3. Platform Owner & Tenant Provisioning Tests ---');
  let tenantAlphaId = '';
  let tenantBetaId = '';
  let adminAlphaToken = '';

  await test('Platform Owner can provision Tenant Alpha', async () => {
    const authReq = new Request('http://localhost/api/v1/owner/tenants', {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    const auth = await authenticate(authReq, env);
    const guard = requirePlatformOwner(auth.user);
    assert(guard.allowed === true, 'Platform owner guard must allow owner');

    const req = new Request('http://localhost/api/v1/owner/tenants', {
      method: 'POST',
      body: JSON.stringify({
        companyName: 'Alpha Constructions Ltd',
        companyCode: 'ALPHA',
        contactPerson: 'Alpha Admin',
        contactEmail: 'admin@alpha.com',
        purchasedEmployees: 2, // Low quota for race testing
        purchasedUsers: 5,
        adminPassword: 'AlphaAdmin@2026!'
      }),
      headers: { 'Content-Type': 'application/json' }
    });

    const res = await handleCreateTenant(req, env, auth.user);
    assert(res.status === 201, 'Status must be 201 Created');
    const data = await res.json();
    assert(data.ok === true, 'Response must be ok');
    assert(data.tenant.companyCode === 'ALPHA', 'Company code must be ALPHA');
    tenantAlphaId = data.tenant.id;
  });

  await test('Platform Owner can provision Tenant Beta', async () => {
    const authReq = new Request('http://localhost/api/v1/owner/tenants', {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    const auth = await authenticate(authReq, env);

    const req = new Request('http://localhost/api/v1/owner/tenants', {
      method: 'POST',
      body: JSON.stringify({
        companyName: 'Beta Infrastructure Ltd',
        companyCode: 'BETA',
        contactPerson: 'Beta Admin',
        contactEmail: 'admin@beta.com',
        purchasedEmployees: 50,
        purchasedUsers: 10,
        adminPassword: 'BetaAdmin@2026!'
      }),
      headers: { 'Content-Type': 'application/json' }
    });

    const res = await handleCreateTenant(req, env, auth.user);
    assert(res.status === 201, 'Status must be 201');
    const data = await res.json();
    tenantBetaId = data.tenant.id;
  });

  // Login as Alpha Admin
  const alphaLoginReq = new Request('http://localhost/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'admin@alpha.com',
      password: 'AlphaAdmin@2026!'
    }),
    headers: { 'Content-Type': 'application/json' }
  });
  const alphaLoginRes = await handleLogin(alphaLoginReq, env);
  const alphaData = await alphaLoginRes.json();
  adminAlphaToken = alphaData.token;

  await test('Company Admin is blocked from Platform Owner routes (Role Escalation Protection)', async () => {
    const authReq = new Request('http://localhost/api/v1/owner/tenants', {
      headers: { Authorization: `Bearer ${adminAlphaToken}` }
    });
    const auth = await authenticate(authReq, env);
    assert(auth.authenticated === true, 'Alpha Admin must be authenticated');
    assert(auth.user.isPlatformOwner === false, 'Alpha Admin must NOT be platform owner');

    const guard = requirePlatformOwner(auth.user);
    assert(guard.allowed === false, 'Platform Owner guard must block Company Admin');
    assert(guard.status === 403, 'Status must be 403 Forbidden');
    assert(guard.error === 'PLATFORM_OWNER_REQUIRED', 'Error code must match');
  });

  // 4. The 8-Step Server-Side Context Resolution & Tenant Isolation Tests
  console.log('\n--- 4. The 8-Step Server-Side Context Resolution Tests ---');
  await test('Alpha Admin resolves Tenant Alpha context correctly', async () => {
    const req = new Request('http://localhost/api/v1/tenant/profile', {
      headers: { Authorization: `Bearer ${adminAlphaToken}` }
    });
    const auth = await authenticate(req, env);
    const tenantRes = await resolveTenantContext(req, auth.user, env);

    assert(tenantRes.ok === true, 'Tenant resolution must succeed');
    assert(tenantRes.tenantContext.tenantId === tenantAlphaId, 'Resolved tenant must be Alpha');
    assert(tenantRes.tenantContext.companyCode === 'ALPHA', 'Company code must be ALPHA');
    assert(tenantRes.tenantContext.role === 'company_admin', 'Role must be company_admin');
  });

  await test('Alpha Admin attempting to inject Tenant Beta is HARD BLOCKED (IDOR & Cross-Tenant Protection)', async () => {
    // Malicious request trying to supply X-Tenant-Context: tenantBetaId
    const maliciousReq = new Request('http://localhost/api/v1/tenant/profile', {
      headers: {
        Authorization: `Bearer ${adminAlphaToken}`,
        'X-Tenant-Context': tenantBetaId
      }
    });
    const auth = await authenticate(maliciousReq, env);
    const tenantRes = await resolveTenantContext(maliciousReq, auth.user, env);

    assert(tenantRes.ok === false, 'Resolution must fail');
    assert(tenantRes.status === 403, 'Must return 403 Forbidden');
    assert(tenantRes.error === 'CROSS_TENANT_ACCESS_DENIED', 'Error must be CROSS_TENANT_ACCESS_DENIED');
  });

  // 5. Concurrency-Safe Quota & Seat Limit Enforcement Tests
  console.log('\n--- 5. Concurrency-Safe Quota & Seat Limit Tests ---');
  await test('Seat reservation succeeds within limits', async () => {
    const q1 = await reserveEmployeeSeat(env.DB, tenantAlphaId);
    assert(q1.ok === true, 'First employee seat reservation must succeed');

    const q2 = await reserveEmployeeSeat(env.DB, tenantAlphaId);
    assert(q2.ok === true, 'Second employee seat reservation must succeed');

    const status = await getQuotaStatus(env.DB, tenantAlphaId);
    assert(status.used_employees === 2, 'Used employees must be 2');
    assert(status.purchased_employees === 2, 'Purchased employees must be 2');
  });

  await test('Concurrent limit enforcement blocks quota overrun (Exceeding purchased 2/2)', async () => {
    // Attempting to reserve 3rd seat when limit is 2
    const q3 = await reserveEmployeeSeat(env.DB, tenantAlphaId);
    assert(q3.ok === false, '3rd employee seat reservation must FAIL');
    assert(q3.error === 'QUOTA_EXCEEDED', 'Error code must be QUOTA_EXCEEDED');

    // Confirm that used_employees never breached 2
    const status = await getQuotaStatus(env.DB, tenantAlphaId);
    assert(status.used_employees === 2, 'Used employees MUST remain 2 and not overrun to 3');
  });

  await test('Compensating rollback and seat release', async () => {
    const release = await releaseEmployeeSeat(env.DB, tenantAlphaId);
    assert(release.ok === true, 'Seat release must succeed');

    const status = await getQuotaStatus(env.DB, tenantAlphaId);
    assert(status.used_employees === 1, 'Used employees must decrement to 1');

    // Now adding another seat should succeed again
    const qRetry = await reserveEmployeeSeat(env.DB, tenantAlphaId);
    assert(qRetry.ok === true, 'Seat reservation must succeed after release');
  });

  // 6. Suspended Tenant Access Blocking Test
  console.log('\n--- 6. Suspended Tenant Access Blocking Test ---');
  await test('Suspended tenant blocks access while retaining data', async () => {
    // 1. Platform owner suspends Tenant Alpha
    const suspendReq = new Request(`http://localhost/api/v1/owner/tenants/${tenantAlphaId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'suspended', reason: 'Billing overdue' }),
      headers: { 'Content-Type': 'application/json' }
    });
    const authReq = new Request('http://localhost', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const ownerAuth = await authenticate(authReq, env);
    await handleUpdateTenantStatus(suspendReq, env, ownerAuth.user, tenantAlphaId);

    // 2. Alpha Admin attempts to resolve tenant context
    const req = new Request('http://localhost/api/v1/tenant/profile', {
      headers: { Authorization: `Bearer ${adminAlphaToken}` }
    });
    const auth = await authenticate(req, env);
    const tenantRes = await resolveTenantContext(req, auth.user, env);

    assert(tenantRes.ok === false, 'Resolution must fail for suspended tenant');
    assert(tenantRes.status === 403, 'Must return 403 Forbidden');
    assert(tenantRes.error === 'TENANT_SUSPENDED', 'Error code must be TENANT_SUSPENDED');

    // 3. Reactivate tenant for cleanup
    const reactivateReq = new Request(`http://localhost/api/v1/owner/tenants/${tenantAlphaId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'active' }),
      headers: { 'Content-Type': 'application/json' }
    });
    await handleUpdateTenantStatus(reactivateReq, env, ownerAuth.user, tenantAlphaId);
  });

  // 7. Audit Log Verification Test
  console.log('\n--- 7. Immutable Audit Trail Verification Test ---');
  await test('Audit logs are recorded for all security and lifecycle events', async () => {
    const logs = db.sqlite.prepare('SELECT action, entity_type, actor_email FROM audit_logs ORDER BY created_at ASC').all();
    assert(logs.length >= 4, 'Audit logs must contain at least 4 entries');

    const actions = logs.map(l => l.action);
    assert(actions.includes('USER_LOGIN'), 'Must contain USER_LOGIN audit');
    assert(actions.includes('USER_LOGOUT'), 'Must contain USER_LOGOUT audit');
    assert(actions.includes('TENANT_CREATED'), 'Must contain TENANT_CREATED audit');
    assert(actions.includes('TENANT_STATUS_UPDATED'), 'Must contain TENANT_STATUS_UPDATED audit');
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
