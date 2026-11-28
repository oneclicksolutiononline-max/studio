// Public Admin Invitation Validation & Atomic Activation Routes (Phase 3)
// Zero trust in client-supplied tenantId, role, email, or hashes.
// Single-use 256-bit token consumption with full D1 batch atomicity & concurrency guards.
'use strict';

const { uuidv4, hashPassword, hashSha256 } = require('../lib/crypto');
const { queryOne, execute, batch } = require('../lib/db');
const { logAudit } = require('../lib/audit');
const { checkRateLimit } = require('../lib/rate_limit');
const { validateActivationToken, validateAdminPassword } = require('../lib/validation');

function jsonRes(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, extraHeaders)
  });
}

async function readStrictJsonBody(req, maxBytes = 8192) {
  const text = await req.text();
  if (!text || text.length > maxBytes) {
    return { ok: false, status: 400, error: 'INVALID_PAYLOAD_SIZE', message: 'Invalid or oversized request body.' };
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'VALIDATION_ERROR', message: 'Request body must be a JSON object.' };
    }
    return { ok: true, body: parsed };
  } catch (_) {
    return { ok: false, status: 400, error: 'INVALID_JSON', message: 'Malformed JSON payload.' };
  }
}

async function lookupInvitationWithTenant(db, tokenHash) {
  return await queryOne(
    db,
    `SELECT i.*, t.company_name, t.company_code, t.status AS tenant_status,
            t.onboarding_status, t.deleted_at AS tenant_deleted_at
     FROM tenant_invitations i
     JOIN tenants t ON i.tenant_id = t.id
     WHERE i.token_hash = ? AND i.invitation_type = 'initial_company_admin'`,
    [tokenHash]
  );
}

// POST /api/v1/admin/invitations/validate
async function handleValidateAdminInvitation(req, env) {
  const clientIp = req.headers.get('cf-connecting-ip') || '127.0.0.1';
  const userAgent = req.headers.get('user-agent') || 'unknown';

  const rl = await checkRateLimit(env.DB, `act_val_ip:${clientIp}`, {
    maxAttempts: 30,
    windowSeconds: 60,
    failOpenOnMissingTable: true
  });
  if (!rl.allowed) {
    await logAudit(env.DB, {
      action: 'RATE_LIMIT_EXCEEDED',
      entityType: 'tenant_invitations',
      entityId: clientIp,
      newValues: { endpoint: 'validate_admin_invitation' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, state: 'rate_limited', error: 'RATE_LIMIT_EXCEEDED', message: 'Too many validation requests. Please try again later.' }, 429, { 'Retry-After': String(rl.retryAfter) });
  }

  const parsed = await readStrictJsonBody(req, 4096);
  if (!parsed.ok) {
    return jsonRes({ ok: false, state: 'invalid', error: parsed.error, message: parsed.message }, parsed.status);
  }

  const keys = Object.keys(parsed.body);
  if (keys.some(k => k !== 'token')) {
    return jsonRes({ ok: false, state: 'invalid', error: 'VALIDATION_ERROR', message: 'Only token field is allowed.' }, 400);
  }

  const cleanToken = validateActivationToken(parsed.body.token);
  if (!cleanToken) {
    await logAudit(env.DB, {
      action: 'INVALID_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: 'malformed_token',
      newValues: { reason: 'INVALID_TOKEN_FORMAT' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, state: 'invalid', error: 'INVALID_TOKEN', message: 'Invalid or unrecognized activation link.' }, 400);
  }

  const tokenHash = await hashSha256(cleanToken);
  const inv = await lookupInvitationWithTenant(env.DB, tokenHash);
  if (!inv) {
    await logAudit(env.DB, {
      action: 'INVALID_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: tokenHash.slice(0, 16),
      newValues: { reason: 'TOKEN_NOT_FOUND' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, state: 'invalid', error: 'INVITATION_NOT_FOUND', message: 'Invalid or unrecognized activation link.' }, 404);
  }

  if (inv.tenant_deleted_at !== null || inv.tenant_status === 'suspended' || inv.tenant_status === 'cancelled' || inv.onboarding_status !== 'completed') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'INVALID_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'TENANT_INELIGIBLE' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, state: 'tenant_ineligible', error: 'TENANT_INELIGIBLE', message: 'This company account is not eligible for activation.' }, 409);
  }

  const primaryAdmin = await queryOne(
    env.DB,
    `SELECT id FROM tenant_memberships WHERE tenant_id = ? AND role = 'company_admin' AND is_primary_admin = 1 AND deleted_at IS NULL`,
    [inv.tenant_id]
  );

  if (inv.status === 'activated' || primaryAdmin) {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'REUSED_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { step: 'validate' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({
      ok: false,
      state: 'already_activated',
      companyName: inv.company_name,
      message: 'This Company Admin account has already been activated. You can sign in directly.'
    }, 200);
  }

  if (inv.status === 'revoked') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'REVOKED_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { step: 'validate' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({
      ok: false,
      state: 'revoked',
      companyName: inv.company_name,
      message: 'This invitation has been revoked by the Platform Owner.'
    }, 200);
  }

  if (inv.status === 'superseded') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'INVALID_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'INVITATION_SUPERSEDED', step: 'validate' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({
      ok: false,
      state: 'superseded',
      companyName: inv.company_name,
      message: 'This invitation link has been superseded by a newer invitation.'
    }, 200);
  }

  if (inv.status === 'expired' || Date.parse(inv.expires_at) <= Date.now()) {
    if (inv.status === 'pending') {
      await execute(env.DB, `UPDATE tenant_invitations SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'`, [inv.id]);
    }
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'EXPIRED_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { step: 'validate' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({
      ok: false,
      state: 'expired',
      companyName: inv.company_name,
      expiresAt: inv.expires_at,
      message: 'This activation link has expired. Contact your Platform Owner for a new invitation.'
    }, 200);
  }

  await logAudit(env.DB, {
    tenantId: inv.tenant_id,
    actorEmail: inv.email,
    action: 'INVITATION_VALIDATION_ATTEMPTED',
    entityType: 'tenant_invitations',
    entityId: inv.id,
    newValues: { result: 'valid' },
    ipAddress: clientIp,
    userAgent
  });

  return jsonRes({
    ok: true,
    state: 'valid',
    invitation: {
      companyName: inv.company_name,
      adminName: inv.full_name,
      email: inv.email,
      roleLabel: 'Company Admin',
      expiresAt: inv.expires_at
    }
  }, 200);
}

// POST /api/v1/admin/activate
async function handleActivateAdminAccount(req, env) {
  const clientIp = req.headers.get('cf-connecting-ip') || '127.0.0.1';
  const userAgent = req.headers.get('user-agent') || 'unknown';

  const rlIp = await checkRateLimit(env.DB, `act_sub_ip:${clientIp}`, {
    maxAttempts: 10,
    windowSeconds: 300,
    failOpenOnMissingTable: true
  });
  if (!rlIp.allowed) {
    await logAudit(env.DB, {
      action: 'RATE_LIMIT_EXCEEDED',
      entityType: 'tenant_invitations',
      entityId: clientIp,
      newValues: { endpoint: 'activate_admin_ip' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'RATE_LIMIT_EXCEEDED', message: 'Too many activation attempts. Please try again later.' }, 429, { 'Retry-After': String(rlIp.retryAfter) });
  }

  const parsed = await readStrictJsonBody(req, 8192);
  if (!parsed.ok) {
    return jsonRes({ ok: false, error: parsed.error, message: parsed.message }, parsed.status);
  }

  const body = parsed.body;
  const allowedKeys = new Set(['token', 'password', 'confirmPassword']);
  const unexpected = Object.keys(body).filter(k => !allowedKeys.has(k));
  if (unexpected.length > 0) {
    await logAudit(env.DB, {
      action: 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: 'unexpected_fields',
      newValues: { reason: 'UNEXPECTED_FIELDS_REJECTED', fields: unexpected },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({
      ok: false,
      error: 'VALIDATION_ERROR',
      message: `Unexpected fields cannot be supplied during activation: ${unexpected.join(', ')}`
    }, 400);
  }

  const cleanToken = validateActivationToken(body.token);
  if (!cleanToken) {
    await logAudit(env.DB, {
      action: 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: 'malformed_token',
      newValues: { reason: 'INVALID_TOKEN_FORMAT' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'INVALID_TOKEN', message: 'Invalid activation token.' }, 400);
  }

  const tokenHash = await hashSha256(cleanToken);
  const rlTok = await checkRateLimit(env.DB, `act_sub_tok:${tokenHash.slice(0, 16)}`, {
    maxAttempts: 5,
    windowSeconds: 300,
    failOpenOnMissingTable: true
  });
  if (!rlTok.allowed) {
    await logAudit(env.DB, {
      action: 'RATE_LIMIT_EXCEEDED',
      entityType: 'tenant_invitations',
      entityId: tokenHash.slice(0, 16),
      newValues: { endpoint: 'activate_admin_token' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'RATE_LIMIT_EXCEEDED', message: 'Too many activation attempts for this token.' }, 429, { 'Retry-After': String(rlTok.retryAfter) });
  }

  const inv = await lookupInvitationWithTenant(env.DB, tokenHash);
  if (!inv) {
    await logAudit(env.DB, {
      action: 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: tokenHash.slice(0, 16),
      newValues: { reason: 'TOKEN_NOT_FOUND' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'INVITATION_NOT_FOUND', message: 'Invalid or unrecognized activation link.' }, 404);
  }

  if (inv.tenant_deleted_at !== null || inv.tenant_status === 'suspended' || inv.tenant_status === 'cancelled' || inv.onboarding_status !== 'completed') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'TENANT_INELIGIBLE' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'TENANT_INELIGIBLE', message: 'Company account is not eligible for activation.' }, 409);
  }

  const existingPrimaryAdmin = await queryOne(
    env.DB,
    `SELECT id FROM tenant_memberships WHERE tenant_id = ? AND role = 'company_admin' AND is_primary_admin = 1 AND deleted_at IS NULL`,
    [inv.tenant_id]
  );

  if (inv.status === 'activated' || existingPrimaryAdmin) {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'REUSED_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { step: 'activate' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'INVITATION_ALREADY_USED', message: 'This invitation or company admin has already been activated.' }, 409);
  }

  if (inv.status === 'revoked') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'REVOKED_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { step: 'activate' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'INVITATION_REVOKED', message: 'This invitation has been revoked.' }, 410);
  }

  if (inv.status === 'superseded') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'INVITATION_SUPERSEDED' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'INVITATION_SUPERSEDED', message: 'This invitation has been superseded by a newer link.' }, 410);
  }

  if (inv.status === 'expired' || Date.parse(inv.expires_at) <= Date.now()) {
    if (inv.status === 'pending') {
      await execute(env.DB, `UPDATE tenant_invitations SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'`, [inv.id]);
    }
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'EXPIRED_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { step: 'activate' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'INVITATION_EXPIRED', message: 'This invitation has expired.' }, 410);
  }

  // Validate password quality strictly server-side
  const pwdCheck = validateAdminPassword(body.password, body.confirmPassword, {
    email: inv.email,
    companyCode: inv.company_code
  });
  if (!pwdCheck.valid) {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'PASSWORD_POLICY_FAILED' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'VALIDATION_ERROR', message: 'Password does not meet security requirements.', errors: pwdCheck.errors }, 400);
  }

  // Check if user record already exists (e.g., platform owner collision or deactivated user)
  const existingUser = await queryOne(
    env.DB,
    'SELECT id, email, is_platform_owner, status FROM platform_users WHERE email = ? AND deleted_at IS NULL',
    [inv.email.toLowerCase()]
  );
  if (existingUser && existingUser.is_platform_owner === 1) {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'PLATFORM_OWNER_ACCOUNT_CONFLICT' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'ACCOUNT_CONFLICT', message: 'Cannot use a Platform Owner email for Company Admin activation.' }, 409);
  }

  const userId = existingUser ? existingUser.id : uuidv4();
  const membershipId = uuidv4();
  const passwordHash = await hashPassword(body.password);

  // Build Single Atomic D1 Batch Transaction
  // Statement 1 creates/updates platform_users first so activated_user_id FK is satisfied with PRAGMA foreign_keys = ON.
  // Statement 2 conditionally transitions pending -> activated ONLY if unexpired & tenant eligible.
  // Statement 3 enforces Statement 2 succeeded by resolving user_id via subquery on status='activated' + NOT NULL column,
  // while idx_memberships_one_primary_admin prevents concurrent duplicate primary admins.
  const statements = [];

  if (existingUser) {
    statements.push({
      sql: `UPDATE platform_users
            SET password_hash = ?, full_name = COALESCE(NULLIF(?, ''), full_name), status = 'active',
                failed_login_attempts = 0, locked_until = NULL, email_verified_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND is_platform_owner = 0 AND deleted_at IS NULL`,
      params: [passwordHash, inv.full_name || '', userId]
    });
  } else {
    statements.push({
      sql: `INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status, email_verified_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, 0, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      params: [userId, inv.email.toLowerCase(), passwordHash, inv.full_name || 'Company Admin']
    });
  }

  statements.push({
    sql: `UPDATE tenant_invitations
          SET status = 'activated', accepted_at = CURRENT_TIMESTAMP, activated_user_id = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND tenant_id = ? AND status = 'pending' AND datetime(expires_at) > datetime(?)
            AND EXISTS (
              SELECT 1 FROM tenants t
              WHERE t.id = tenant_invitations.tenant_id
                AND t.deleted_at IS NULL
                AND t.status NOT IN ('suspended', 'cancelled')
                AND t.onboarding_status = 'completed'
            )`,
    params: [userId, inv.id, inv.tenant_id, new Date().toISOString()]
  });

  statements.push(
    {
      sql: `INSERT INTO tenant_memberships (
              id, tenant_id, user_id, role, is_primary_admin, permissions, status, title, created_at, updated_at
            ) VALUES (
              ?,
              ?,
              COALESCE((SELECT activated_user_id FROM tenant_invitations WHERE id = ? AND tenant_id = ? AND status = 'activated' AND activated_user_id = ?), NULL),
              'company_admin', 1, '[]', 'active', 'Company Admin', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            )`,
      params: [membershipId, inv.tenant_id, inv.id, inv.tenant_id, userId]
    },
    {
      sql: `UPDATE seat_limits
            SET used_users = used_users + 1, version = version + 1, updated_at = CURRENT_TIMESTAMP
            WHERE tenant_id = ?`,
      params: [inv.tenant_id]
    },
    {
      sql: `UPDATE tenant_admin_contacts
            SET invitation_status = 'accepted', updated_at = CURRENT_TIMESTAMP
            WHERE tenant_id = ?`,
      params: [inv.tenant_id]
    },
    {
      sql: `INSERT INTO audit_logs (
              id, tenant_id, actor_id, actor_email, action, entity_type, entity_id, new_values, ip_address, user_agent, created_at
            ) VALUES (?, ?, ?, ?, 'ADMIN_ACTIVATION_COMPLETED', 'tenant_memberships', ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      params: [
        uuidv4(), inv.tenant_id, userId, inv.email.toLowerCase(), membershipId,
        JSON.stringify({ invitationId: inv.id, role: 'company_admin', isPrimaryAdmin: true }),
        clientIp, userAgent
      ]
    }
  );

  try {
    await batch(env.DB, statements);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes('CHECK constraint failed') || msg.includes('SQLITE_CONSTRAINT_CHECK')) {
      await logAudit(env.DB, {
        tenantId: inv.tenant_id,
        actorEmail: inv.email,
        action: 'ACTIVATION_FAILED',
        entityType: 'seat_limits',
        entityId: inv.tenant_id,
        newValues: { reason: 'USER_QUOTA_EXCEEDED' },
        ipAddress: clientIp,
        userAgent
      });
      return jsonRes({ ok: false, error: 'USER_QUOTA_EXCEEDED', message: 'Purchased user limit reached. Contact Platform Owner.' }, 409);
    }
    if (msg.includes('NOT NULL constraint failed') || msg.includes('UNIQUE constraint failed') || msg.includes('SQLITE_CONSTRAINT')) {
      await logAudit(env.DB, {
        tenantId: inv.tenant_id,
        actorEmail: inv.email,
        action: 'CONCURRENT_ACTIVATION_REJECTED',
        entityType: 'tenant_invitations',
        entityId: inv.id,
        newValues: { reason: 'CONCURRENT_OR_STATE_CONFLICT' },
        ipAddress: clientIp,
        userAgent
      });
      return jsonRes({ ok: false, error: 'INVITATION_ALREADY_USED', message: 'Invitation is no longer active or has already been consumed.' }, 409);
    }
    throw err;
  }

  return jsonRes({
    ok: true,
    message: 'Company Admin account activated successfully. You may now sign in.',
    account: {
      email: inv.email.toLowerCase(),
      companyName: inv.company_name,
      role: 'company_admin'
    }
  }, 200);
}

module.exports = {
  handleValidateAdminInvitation,
  handleActivateAdminAccount
};
