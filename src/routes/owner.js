// Platform Owner Routes (/api/v1/owner/*)
// Strictly guarded by requirePlatformOwner
'use strict';

const { uuidv4, hashPassword } = require('../lib/crypto');
const { query, queryOne, execute } = require('../lib/db');
const { logAudit } = require('../lib/audit');

async function handleListTenants(req, env) {
  const tenants = await query(
    env.DB,
    `SELECT t.id, t.company_name, t.legal_name, t.company_code, t.contact_person,
            t.contact_email, t.status, t.created_at,
            sl.purchased_employees, sl.used_employees,
            sl.purchased_users, sl.used_users
     FROM tenants t
     LEFT JOIN seat_limits sl ON t.id = sl.tenant_id
     WHERE t.deleted_at IS NULL
     ORDER BY t.created_at DESC`
  );

  return new Response(JSON.stringify({ ok: true, count: tenants.length, tenants }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function handleCreateTenant(req, env, user) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const {
    companyName,
    legalName = null,
    companyCode,
    contactPerson,
    contactEmail,
    contactPhone = '',
    gstNumber = null,
    panNumber = null,
    purchasedEmployees = 50,
    purchasedUsers = 10,
    adminPassword = null
  } = body;

  if (!companyName || !companyCode || !contactPerson || !contactEmail) {
    return new Response(JSON.stringify({
      error: 'MISSING_FIELDS',
      message: 'companyName, companyCode, contactPerson, and contactEmail are required.'
    }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const cleanCode = companyCode.trim().toUpperCase();
  const cleanEmail = contactEmail.trim().toLowerCase();

  // Check unique company code
  const existingCode = await queryOne(
    env.DB,
    'SELECT id FROM tenants WHERE company_code = ? AND deleted_at IS NULL',
    [cleanCode]
  );
  if (existingCode) {
    return new Response(JSON.stringify({ error: 'CODE_EXISTS', message: `Company code '${cleanCode}' is already taken.` }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const tenantId = uuidv4();

  // 1. Insert Tenant Record
  await execute(
    env.DB,
    `INSERT INTO tenants (
      id, company_name, legal_name, company_code, gst_number, pan_number,
      contact_person, contact_email, contact_phone, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [tenantId, companyName, legalName, cleanCode, gstNumber, panNumber, contactPerson, cleanEmail, contactPhone]
  );

  // 2. Insert Default Tenant Settings
  await execute(
    env.DB,
    `INSERT INTO tenant_settings (tenant_id, timezone, currency, updated_at)
     VALUES (?, 'Asia/Kolkata', 'INR', CURRENT_TIMESTAMP)`,
    [tenantId]
  );

  // 3. Initialize Seat Limits
  await execute(
    env.DB,
    `INSERT INTO seat_limits (
      tenant_id, purchased_employees, used_employees, purchased_users, used_users,
      exclude_admin_from_billable, version, updated_at
    ) VALUES (?, ?, 0, ?, 1, 1, 1, CURRENT_TIMESTAMP)`,
    [tenantId, Number(purchasedEmployees) || 50, Number(purchasedUsers) || 10]
  );

  // 4. Create or Resolve Company Admin User
  let adminUser = await queryOne(
    env.DB,
    'SELECT id, email FROM platform_users WHERE email = ? AND deleted_at IS NULL',
    [cleanEmail]
  );

  if (!adminUser) {
    const adminId = uuidv4();
    const defaultPassword = adminPassword || 'Admin@OneClick2026!';
    const passwordHash = await hashPassword(defaultPassword);

    await execute(
      env.DB,
      `INSERT INTO platform_users (
        id, email, password_hash, full_name, is_platform_owner, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 0, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [adminId, cleanEmail, passwordHash, contactPerson]
    );

    adminUser = { id: adminId, email: cleanEmail };
  }

  // 5. Create Primary Admin Membership
  const membershipId = uuidv4();
  await execute(
    env.DB,
    `INSERT INTO tenant_memberships (
      id, tenant_id, user_id, role, is_primary_admin, permissions, status, created_at, updated_at
    ) VALUES (?, ?, ?, 'company_admin', 1, '["*"]', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [membershipId, tenantId, adminUser.id]
  );

  // 6. Log Audit Event
  await logAudit(env.DB, {
    tenantId,
    actorId: user.id,
    actorEmail: user.email,
    action: 'TENANT_CREATED',
    entityType: 'tenants',
    entityId: tenantId,
    newValues: { companyName, companyCode: cleanCode, purchasedEmployees, purchasedUsers, adminEmail: cleanEmail },
    ipAddress: req.headers.get('cf-connecting-ip') || '127.0.0.1'
  });

  return new Response(JSON.stringify({
    ok: true,
    message: 'Tenant and primary admin created successfully.',
    tenant: {
      id: tenantId,
      companyName,
      companyCode: cleanCode,
      contactEmail: cleanEmail,
      purchasedEmployees: Number(purchasedEmployees) || 50,
      purchasedUsers: Number(purchasedUsers) || 10,
      adminUserId: adminUser.id
    }
  }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function handleUpdateTenantStatus(req, env, user, tenantId) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const { status, reason = null } = body;
  const allowedStatuses = ['trial', 'active', 'pending_payment', 'overdue', 'grace_period', 'suspended', 'cancelled'];

  if (!status || !allowedStatuses.includes(status)) {
    return new Response(JSON.stringify({
      error: 'INVALID_STATUS',
      message: `Status must be one of: ${allowedStatuses.join(', ')}`
    }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const tenant = await queryOne(env.DB, 'SELECT id, status FROM tenants WHERE id = ?', [tenantId]);
  if (!tenant) {
    return new Response(JSON.stringify({ error: 'NOT_FOUND', message: 'Tenant not found.' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const oldStatus = tenant.status;
  await execute(
    env.DB,
    `UPDATE tenants
     SET status = ?, suspension_reason = ?, suspended_at = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [status, reason, status === 'suspended' ? new Date().toISOString() : null, tenantId]
  );

  // Audit Log
  await logAudit(env.DB, {
    tenantId,
    actorId: user.id,
    actorEmail: user.email,
    action: 'TENANT_STATUS_UPDATED',
    entityType: 'tenants',
    entityId: tenantId,
    oldValues: { status: oldStatus },
    newValues: { status, reason }
  });

  return new Response(JSON.stringify({
    ok: true,
    message: `Tenant status changed from '${oldStatus}' to '${status}'.`,
    tenantId,
    status
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function handleListAuditLogs(req, env) {
  const logs = await query(
    env.DB,
    'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100'
  );

  return new Response(JSON.stringify({ ok: true, count: logs.length, logs }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

module.exports = {
  handleListTenants,
  handleCreateTenant,
  handleUpdateTenantStatus,
  handleListAuditLogs
};
