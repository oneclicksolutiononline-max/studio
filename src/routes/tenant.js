// Tenant-Scoped Routes (/api/v1/tenant/*)
// Every operation is strictly parameterized by req.tenantContext.tenantId
'use strict';

const { uuidv4, hashPassword } = require('../lib/crypto');
const { query, queryOne, execute } = require('../lib/db');
const { reserveEmployeeSeat, releaseEmployeeSeat, getQuotaStatus } = require('../lib/quota');
const { logAudit } = require('../lib/audit');

async function handleGetProfile(req, env, tenantContext) {
  const tenantId = tenantContext.tenantId;

  const tenant = await queryOne(
    env.DB,
    `SELECT t.id, t.company_name, t.legal_name, t.company_code, t.gst_number, t.pan_number,
            t.industry, t.website, t.contact_person, t.contact_email, t.status, t.created_at,
            ts.timezone, ts.date_format, ts.currency
     FROM tenants t
     LEFT JOIN tenant_settings ts ON t.id = ts.tenant_id
     WHERE t.id = ? AND t.deleted_at IS NULL`,
    [tenantId]
  );

  const quota = await getQuotaStatus(env.DB, tenantId);

  return new Response(JSON.stringify({
    ok: true,
    tenant,
    quota: quota || {
      purchased_employees: 0,
      used_employees: 0,
      purchased_users: 0,
      used_users: 0
    },
    userRole: tenantContext.role,
    isPrimaryAdmin: tenantContext.isPrimaryAdmin
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function handleUpdateSettings(req, env, tenantContext, user) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const { timezone, dateFormat, currency } = body;
  const tenantId = tenantContext.tenantId;

  await execute(
    env.DB,
    `UPDATE tenant_settings
     SET timezone = COALESCE(?, timezone),
         date_format = COALESCE(?, date_format),
         currency = COALESCE(?, currency),
         updated_at = CURRENT_TIMESTAMP
     WHERE tenant_id = ?`,
    [timezone, dateFormat, currency, tenantId]
  );

  await logAudit(env.DB, {
    tenantId,
    actorId: user.id,
    actorEmail: user.email,
    action: 'TENANT_SETTINGS_UPDATED',
    entityType: 'tenant_settings',
    entityId: tenantId,
    newValues: { timezone, dateFormat, currency }
  });

  return new Response(JSON.stringify({ ok: true, message: 'Tenant settings updated successfully.' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function handleListMembers(req, env, tenantContext) {
  const tenantId = tenantContext.tenantId;

  const members = await query(
    env.DB,
    `SELECT tm.id as membership_id, tm.role, tm.is_primary_admin, tm.status, tm.title, tm.department, tm.created_at,
            u.id as user_id, u.email, u.full_name
     FROM tenant_memberships tm
     JOIN platform_users u ON tm.user_id = u.id
     WHERE tm.tenant_id = ? AND tm.deleted_at IS NULL AND u.deleted_at IS NULL
     ORDER BY tm.created_at ASC`,
    [tenantId]
  );

  return new Response(JSON.stringify({ ok: true, count: members.length, members }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

// Atomically reserves employee quota and adds member
async function handleAddMember(req, env, tenantContext, user) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const { email, fullName, role = 'employee', title = null, department = null } = body;
  if (!email || !fullName) {
    return new Response(JSON.stringify({ error: 'MISSING_FIELDS', message: 'Email and fullName are required.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const tenantId = tenantContext.tenantId;
  const cleanEmail = email.trim().toLowerCase();

  // 1. ATOMIC QUOTA RESERVATION STEP
  // Checks and reserves seat in a single atomic SQL statement
  const quotaReservation = await reserveEmployeeSeat(env.DB, tenantId);
  if (!quotaReservation.ok) {
    return new Response(JSON.stringify({
      error: 'QUOTA_EXCEEDED',
      message: quotaReservation.message,
      purchased: quotaReservation.purchased,
      used: quotaReservation.used
    }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  try {
    // 2. Resolve or Create User
    let targetUser = await queryOne(
      env.DB,
      'SELECT id, email FROM platform_users WHERE email = ? AND deleted_at IS NULL',
      [cleanEmail]
    );

    if (!targetUser) {
      const newUserId = uuidv4();
      const defaultPasswordHash = await hashPassword('Member@OneClick2026!');
      await execute(
        env.DB,
        `INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [newUserId, cleanEmail, defaultPasswordHash, fullName]
      );
      targetUser = { id: newUserId, email: cleanEmail };
    }

    // Check if membership already exists
    const existingMembership = await queryOne(
      env.DB,
      'SELECT id, deleted_at FROM tenant_memberships WHERE tenant_id = ? AND user_id = ?',
      [tenantId, targetUser.id]
    );

    const membershipId = existingMembership ? existingMembership.id : uuidv4();

    if (existingMembership) {
      if (existingMembership.deleted_at === null) {
        // Rollback reserved seat before returning conflict
        await releaseEmployeeSeat(env.DB, tenantId);
        return new Response(JSON.stringify({ error: 'ALREADY_MEMBER', message: 'User is already an active member of this company.' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      // Reactivate soft-deleted membership
      await execute(
        env.DB,
        `UPDATE tenant_memberships
         SET role = ?, title = ?, department = ?, status = 'active', deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [role, title, department, membershipId]
      );
    } else {
      // Insert new membership
      await execute(
        env.DB,
        `INSERT INTO tenant_memberships (
          id, tenant_id, user_id, role, is_primary_admin, permissions, status, title, department, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 0, '[]', 'active', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [membershipId, tenantId, targetUser.id, role, title, department]
      );
    }

    // 3. Log Audit
    await logAudit(env.DB, {
      tenantId,
      actorId: user.id,
      actorEmail: user.email,
      action: 'MEMBER_ADDED',
      entityType: 'tenant_memberships',
      entityId: membershipId,
      newValues: { userId: targetUser.id, email: cleanEmail, role, title, department }
    });

    const updatedQuota = await getQuotaStatus(env.DB, tenantId);

    return new Response(JSON.stringify({
      ok: true,
      message: 'Member added successfully. Quota incremented atomically.',
      member: {
        membershipId,
        userId: targetUser.id,
        email: cleanEmail,
        fullName,
        role
      },
      quota: updatedQuota
    }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' }
    });

  } catch (err) {
    // COMPENSATING ROLLBACK: release seat if any unexpected error occurred
    await releaseEmployeeSeat(env.DB, tenantId);
    throw err;
  }
}

// Removes a member and atomically releases quota
async function handleRemoveMember(req, env, tenantContext, user, membershipId) {
  const tenantId = tenantContext.tenantId;

  const membership = await queryOne(
    env.DB,
    'SELECT id, user_id, is_primary_admin, deleted_at FROM tenant_memberships WHERE id = ? AND tenant_id = ?',
    [membershipId, tenantId]
  );

  if (!membership || membership.deleted_at !== null) {
    return new Response(JSON.stringify({ error: 'NOT_FOUND', message: 'Member not found.' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  if (membership.is_primary_admin === 1) {
    return new Response(JSON.stringify({ error: 'CANNOT_REMOVE_PRIMARY_ADMIN', message: 'The primary company admin cannot be removed.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // Soft-delete membership
  await execute(
    env.DB,
    'UPDATE tenant_memberships SET status = "suspended", deleted_at = CURRENT_TIMESTAMP WHERE id = ?',
    [membershipId]
  );

  // Revoke active sessions for this user in this tenant
  await execute(
    env.DB,
    'UPDATE user_sessions SET is_revoked = 1 WHERE user_id = ? AND tenant_id = ?',
    [membership.user_id, tenantId]
  );

  // Atomically decrement quota
  await releaseEmployeeSeat(env.DB, tenantId);

  // Audit Log
  await logAudit(env.DB, {
    tenantId,
    actorId: user.id,
    actorEmail: user.email,
    action: 'MEMBER_REMOVED',
    entityType: 'tenant_memberships',
    entityId: membershipId
  });

  const updatedQuota = await getQuotaStatus(env.DB, tenantId);

  return new Response(JSON.stringify({
    ok: true,
    message: 'Member removed and quota released atomically.',
    quota: updatedQuota
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

module.exports = {
  handleGetProfile,
  handleUpdateSettings,
  handleListMembers,
  handleAddMember,
  handleRemoveMember
};
