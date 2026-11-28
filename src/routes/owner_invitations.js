// Platform Owner Admin Invitation & Lifecycle Routes (Phase 3)
// Strictly guarded by authenticate + requirePlatformOwner.
// Raw activation tokens are CSPRNG (256-bit), never stored in DB, never logged,
// and never returned outside explicitly verified development environments.
'use strict';

const { uuidv4, randomToken, hashSha256, canonicalJson } = require('../lib/crypto');
const { query, queryOne, execute, batch } = require('../lib/db');
const { logAudit } = require('../lib/audit');
const { getAllowedOrigins } = require('../lib/cors');
const { checkRateLimit, getTrustedClientIp } = require('../lib/rate_limit');
const { deliverInvitationEmail } = require('../lib/email');
const {
  extractStrictIdempotencyKey,
  validateInvitationCreatePayload,
  normalizeStr
} = require('../lib/validation');

function jsonRes(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json' }, extraHeaders)
  });
}

async function enforceOwnerRateLimit(req, env, user, tenantId, key, { maxAttempts, windowSeconds, endpoint, entityId }) {
  const clientIp = getTrustedClientIp(req);
  const rl = await checkRateLimit(env.DB, key, { maxAttempts, windowSeconds, env });
  if (rl.unavailable) {
    return jsonRes({
      error: 'SECURITY_INFRASTRUCTURE_UNAVAILABLE',
      message: 'Rate-limiting infrastructure is temporarily unavailable.'
    }, 503);
  }
  if (!rl.allowed) {
    await logAudit(env.DB, {
      tenantId, actorId: user.id, actorEmail: user.email, action: 'RATE_LIMIT_EXCEEDED',
      entityType: 'tenant_invitations', entityId,
      newValues: { endpoint },
      ipAddress: clientIp
    });
    return jsonRes({
      error: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many requests. Please wait before retrying.'
    }, 429, { 'Retry-After': String(rl.retryAfter) });
  }
  return null;
}

function resolveAppOrigin(req, env) {
  const isDev = Boolean(env && env.ENVIRONMENT === 'development');
  if (isDev) {
    try {
      return new URL(req.url).origin;
    } catch (_) {
      return 'http://localhost:8787';
    }
  }
  const allowed = getAllowedOrigins(env);
  return allowed[0] || 'https://studio.oneclicksolution.online';
}

function formatSafeInvitation(row) {
  if (!row) return null;
  const isExpiredPending = row.status === 'pending' && Date.parse(row.expires_at) <= Date.now();
  return {
    id: row.id,
    tenantId: row.tenant_id,
    invitationType: row.invitation_type,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    status: isExpiredPending ? 'expired' : row.status,
    rawStatus: row.status,
    deliveryStatus: row.delivery_status,
    deliveryProvider: row.delivery_provider,
    deliveryError: row.delivery_error,
    resendCount: Number(row.resend_count || 0),
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    supersededAt: row.superseded_at,
    supersededByInvitationId: row.superseded_by_invitation_id,
    revokedAt: row.revoked_at,
    revokedBy: row.revoked_by,
    revokedReason: row.revoked_reason,
    activatedUserId: row.activated_user_id,
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function deriveLifecycle({ primaryAdmin, invitations }) {
  if (primaryAdmin) return 'ACTIVATED';
  const list = invitations || [];
  if (list.some(i => i.status === 'activated')) return 'ACTIVATED';
  if (list.length === 0) return 'NOT_INVITED';
  const latest = list[0];
  if (latest.status === 'pending') {
    return Date.parse(latest.expires_at) <= Date.now() ? 'EXPIRED' : 'INVITED';
  }
  if (latest.status === 'revoked') return 'REVOKED';
  if (latest.status === 'expired') return 'EXPIRED';
  if (latest.status === 'superseded') return 'SUPERSEDED';
  return 'NOT_INVITED';
}

async function loadActivationState(db, tenantId) {
  const tenant = await queryOne(
    db,
    `SELECT id, company_name, legal_name, company_code, status, onboarding_status, deleted_at, created_at
     FROM tenants WHERE id = ? AND deleted_at IS NULL`,
    [tenantId]
  );
  if (!tenant) return null;

  const [subscription, adminContact, primaryAdmin, invitations] = await Promise.all([
    queryOne(db, 'SELECT subscription_name, subscription_type, start_date, renewal_date, billing_cycle, status FROM tenant_subscription_configurations WHERE tenant_id = ?', [tenantId]),
    queryOne(db, 'SELECT id, full_name, email, mobile, designation, invitation_status, updated_at FROM tenant_admin_contacts WHERE tenant_id = ?', [tenantId]),
    queryOne(
      db,
      `SELECT tm.id AS membership_id, tm.role, tm.is_primary_admin, tm.status AS membership_status, tm.created_at AS activated_at,
              u.id AS user_id, u.email, u.full_name, u.status AS user_status
       FROM tenant_memberships tm
       JOIN platform_users u ON tm.user_id = u.id
       WHERE tm.tenant_id = ? AND tm.role = 'company_admin' AND tm.is_primary_admin = 1
         AND tm.deleted_at IS NULL AND u.deleted_at IS NULL
       LIMIT 1`,
      [tenantId]
    ),
    query(
      db,
      `SELECT id, tenant_id, invitation_type, email, full_name, role, status, delivery_status, delivery_provider,
              delivery_error, resend_count, expires_at, accepted_at, superseded_at, superseded_by_invitation_id,
              revoked_at, revoked_by, revoked_reason, activated_user_id, invited_by, created_at, updated_at
       FROM tenant_invitations
       WHERE tenant_id = ? AND invitation_type = 'initial_company_admin'
       ORDER BY created_at DESC, rowid DESC`,
      [tenantId]
    )
  ]);

  const lifecycleStatus = deriveLifecycle({ primaryAdmin, invitations });
  const latestRow = invitations[0] || null;
  const activeInvitation = latestRow && latestRow.status === 'pending' && Date.parse(latestRow.expires_at) > Date.now()
    ? formatSafeInvitation(latestRow)
    : null;

  return {
    tenant,
    subscription,
    adminContact,
    primaryAdmin,
    invitations: invitations.map(formatSafeInvitation),
    latestInvitation: formatSafeInvitation(latestRow),
    activeInvitation,
    lifecycleStatus
  };
}

function validateTenantEligibility(state) {
  if (state.tenant.status === 'suspended' || state.tenant.status === 'cancelled') {
    return {
      ok: false,
      status: 409,
      error: 'TENANT_INELIGIBLE',
      message: `Cannot manage admin invitations while company status is '${state.tenant.status}'.`
    };
  }
  if (state.tenant.onboarding_status !== 'completed') {
    return {
      ok: false,
      status: 409,
      error: 'ONBOARDING_INCOMPLETE',
      message: 'Company onboarding must be completed before inviting the initial Company Admin.'
    };
  }
  return { ok: true };
}

// GET /api/v1/owner/tenants/:tenantId/admin-activation
async function handleGetAdminActivation(req, env, tenantId) {
  const state = await loadActivationState(env.DB, tenantId);
  if (!state) {
    return jsonRes({ error: 'NOT_FOUND', message: 'Company tenant not found.' }, 404);
  }
  return jsonRes({
    ok: true,
    tenant: state.tenant,
    subscription: state.subscription,
    adminContact: state.adminContact,
    lifecycleStatus: state.lifecycleStatus,
    activeInvitation: state.activeInvitation,
    latestInvitation: state.latestInvitation,
    activatedAdmin: state.primaryAdmin,
    invitations: state.invitations
  }, 200);
}

// POST /api/v1/owner/tenants/:tenantId/admin-invitations
async function handleCreateAdminInvitation(req, env, user, tenantId) {
  const blocked = await enforceOwnerRateLimit(req, env, user, tenantId, `owner_inv:${user.id}:${tenantId}`, {
    maxAttempts: 20, windowSeconds: 60, endpoint: 'create_admin_invitation', entityId: tenantId
  });
  if (blocked) return blocked;

  let body = {};
  const rawBodyText = await req.text();
  if (rawBodyText && rawBodyText.length > 8192) {
    return jsonRes({ error: 'INVALID_PAYLOAD_SIZE', message: 'Request payload exceeds size limit.' }, 400);
  }
  if (rawBodyText && rawBodyText.trim().length > 0) {
    try {
      body = JSON.parse(rawBodyText);
    } catch (_) {
      return jsonRes({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }, 400);
    }
  }

  const idemRes = extractStrictIdempotencyKey(req, body);
  if (!idemRes.ok) {
    return jsonRes({ error: 'INVALID_IDEMPOTENCY_KEY', message: idemRes.error }, 400);
  }
  const idempotencyKey = idemRes.idempotencyKey;

  const state = await loadActivationState(env.DB, tenantId);
  if (!state) {
    return jsonRes({ error: 'NOT_FOUND', message: 'Company tenant not found.' }, 404);
  }

  const val = validateInvitationCreatePayload(body, state.adminContact);
  if (!val.valid) {
    return jsonRes({ error: 'VALIDATION_ERROR', message: 'Invalid invitation parameters.', errors: val.errors }, 400);
  }

  const requestHash = idempotencyKey
    ? await hashSha256(canonicalJson({ action: 'create_admin_invitation', tenantId, normalized: val.normalized }))
    : null;

  if (idempotencyKey) {
    const existingIdem = await queryOne(
      env.DB,
      `SELECT id, tenant_id, invitation_type, email, full_name, role, status, delivery_status, delivery_provider,
              delivery_error, resend_count, expires_at, accepted_at, superseded_at, superseded_by_invitation_id,
              revoked_at, revoked_by, revoked_reason, activated_user_id, invited_by, created_at, updated_at, request_hash
       FROM tenant_invitations WHERE idempotency_key = ?`,
      [idempotencyKey]
    );
    if (existingIdem) {
      if (existingIdem.tenant_id !== tenantId || (existingIdem.request_hash && existingIdem.request_hash !== requestHash)) {
        return jsonRes({ error: 'IDEMPOTENCY_KEY_REUSED', message: 'This idempotency key was already used with a different request.' }, 422);
      }
      return jsonRes({
        ok: true,
        idempotentReplay: true,
        message: 'Invitation already created for this idempotency key.',
        lifecycleStatus: deriveLifecycle({ primaryAdmin: state.primaryAdmin, invitations: [existingIdem] }),
        invitation: formatSafeInvitation(existingIdem)
      }, 200);
    }
  }

  const elig = validateTenantEligibility(state);
  if (!elig.ok) {
    return jsonRes({ error: elig.error, message: elig.message }, elig.status);
  }

  if (state.lifecycleStatus === 'ACTIVATED') {
    return jsonRes({ error: 'ADMIN_ALREADY_ACTIVATED', message: 'Initial Company Admin is already activated for this company.' }, 409);
  }

  if (state.activeInvitation) {
    return jsonRes({
      error: 'ACTIVE_INVITATION_EXISTS',
      message: 'An active Company Admin invitation is already pending. Use resend or revoke instead.'
    }, 409);
  }

  const existingOwnerMatch = await queryOne(
    env.DB,
    'SELECT id, is_platform_owner FROM platform_users WHERE email = ? AND deleted_at IS NULL',
    [val.normalized.email]
  );
  if (existingOwnerMatch && existingOwnerMatch.is_platform_owner === 1) {
    return jsonRes({
      error: 'ACCOUNT_CONFLICT',
      message: 'A Platform Owner email cannot be invited or converted into a Company Admin.'
    }, 409);
  }

  // Generate 256-bit cryptographically secure token and hash before persistence
  const invitationId = uuidv4();
  const rawToken = randomToken(32);
  const tokenHash = await hashSha256(rawToken);
  const expiresAt = new Date(Date.now() + val.normalized.expiresInDays * 86400000).toISOString();
  const clientIp = getTrustedClientIp(req);
  const userAgent = req.headers.get('user-agent') || 'unknown';

  const statements = [];
  // Mark any stale expired pending row cleanly before inserting a new pending invitation
  const stalePending = state.latestInvitation && state.latestInvitation.rawStatus === 'pending' ? state.latestInvitation : null;
  if (stalePending) {
    statements.push({
      sql: `UPDATE tenant_invitations SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'`,
      params: [stalePending.id]
    });
    statements.push({
      sql: `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_email, action, entity_type, entity_id, new_values, ip_address, user_agent, created_at)
            VALUES (?, ?, ?, ?, 'ADMIN_INVITATION_EXPIRED', 'tenant_invitations', ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      params: [uuidv4(), tenantId, user.id, user.email, stalePending.id, JSON.stringify({ expiredAt: stalePending.expiresAt }), clientIp, userAgent]
    });
  }

  statements.push({
    sql: `INSERT INTO tenant_invitations (
            id, tenant_id, email, role, token_hash, invited_by, expires_at, created_at,
            invitation_type, full_name, status, delivery_status, resend_count, idempotency_key, request_hash, updated_at
          ) VALUES (?, ?, ?, 'company_admin', ?, ?, ?, CURRENT_TIMESTAMP, 'initial_company_admin', ?, 'pending', 'pending', 0, ?, ?, CURRENT_TIMESTAMP)`,
    params: [invitationId, tenantId, val.normalized.email, tokenHash, user.id, expiresAt, val.normalized.fullName, idempotencyKey, requestHash]
  });

  if (state.adminContact) {
    statements.push({
      sql: `UPDATE tenant_admin_contacts SET full_name = ?, email = ?, invitation_status = 'invited', updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ?`,
      params: [val.normalized.fullName, val.normalized.email, tenantId]
    });
  } else {
    statements.push({
      sql: `INSERT INTO tenant_admin_contacts (id, tenant_id, full_name, email, mobile, designation, invitation_status)
            VALUES (?, ?, ?, ?, '0000000000', 'Company Admin', 'invited')`,
      params: [uuidv4(), tenantId, val.normalized.fullName, val.normalized.email]
    });
  }

  statements.push({
    sql: `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_email, action, entity_type, entity_id, new_values, ip_address, user_agent, created_at)
          VALUES (?, ?, ?, ?, 'ADMIN_INVITATION_CREATED', 'tenant_invitations', ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    params: [
      uuidv4(), tenantId, user.id, user.email, invitationId,
      JSON.stringify({ email: val.normalized.email, role: 'company_admin', expiresAt }),
      clientIp, userAgent
    ]
  });

  try {
    await batch(env.DB, statements);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes('UNIQUE constraint failed') || msg.includes('SQLITE_CONSTRAINT_UNIQUE')) {
      if (idempotencyKey) {
        const winner = await queryOne(env.DB, 'SELECT * FROM tenant_invitations WHERE idempotency_key = ?', [idempotencyKey]);
        if (winner) {
          if (winner.tenant_id !== tenantId || (winner.request_hash && winner.request_hash !== requestHash)) {
            return jsonRes({ error: 'IDEMPOTENCY_KEY_REUSED', message: 'This idempotency key was already used with a different request.' }, 422);
          }
          return jsonRes({ ok: true, idempotentReplay: true, invitation: formatSafeInvitation(winner) }, 200);
        }
      }
      return jsonRes({ error: 'ACTIVE_INVITATION_EXISTS', message: 'An active Company Admin invitation already exists for this tenant.' }, 409);
    }
    throw err;
  }

  const origin = resolveAppOrigin(req, env);
  const activationUrl = `${origin}/activate#token=${rawToken}`;
  const delivery = await deliverInvitationEmail(env, {
    toEmail: val.normalized.email,
    adminName: val.normalized.fullName,
    companyName: state.tenant.company_name,
    activationUrl,
    expiresAt
  });

  await execute(
    env.DB,
    `UPDATE tenant_invitations SET delivery_status = ?, delivery_provider = ?, delivery_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [delivery.deliveryStatus, delivery.provider, delivery.error, invitationId]
  );

  const createdRow = await queryOne(env.DB, 'SELECT * FROM tenant_invitations WHERE id = ?', [invitationId]);
  const isDev = Boolean(env && env.ENVIRONMENT === 'development');

  const responsePayload = {
    ok: true,
    message: delivery.delivered
      ? 'Company Admin invitation created and email delivered.'
      : `Company Admin invitation created (email delivery: ${delivery.deliveryStatus}).`,
    lifecycleStatus: 'INVITED',
    invitation: formatSafeInvitation(createdRow),
    delivery: {
      delivered: delivery.delivered,
      status: delivery.deliveryStatus,
      provider: delivery.provider,
      error: delivery.error
    }
  };

  if (isDev && !delivery.delivered) {
    responsePayload.devActivationPreview = {
      activationUrl,
      note: 'Development-only activation link preview; omitted in production.'
    };
  }

  return jsonRes(responsePayload, 201);
}

// POST /api/v1/owner/tenants/:tenantId/admin-invitations/:invitationId/resend
async function handleResendAdminInvitation(req, env, user, tenantId, invitationId) {
  const blocked = await enforceOwnerRateLimit(req, env, user, tenantId, `owner_resend:${user.id}:${tenantId}`, {
    maxAttempts: 10, windowSeconds: 60, endpoint: 'resend_admin_invitation', entityId: invitationId
  });
  if (blocked) return blocked;

  const state = await loadActivationState(env.DB, tenantId);
  if (!state) {
    return jsonRes({ error: 'NOT_FOUND', message: 'Company tenant not found.' }, 404);
  }

  const elig = validateTenantEligibility(state);
  if (!elig.ok) {
    return jsonRes({ error: elig.error, message: elig.message }, elig.status);
  }

  if (state.lifecycleStatus === 'ACTIVATED') {
    return jsonRes({ error: 'ADMIN_ALREADY_ACTIVATED', message: 'Initial Company Admin is already activated.' }, 409);
  }

  const oldInv = await queryOne(
    env.DB,
    `SELECT * FROM tenant_invitations WHERE id = ? AND tenant_id = ? AND invitation_type = 'initial_company_admin'`,
    [invitationId, tenantId]
  );
  if (!oldInv) {
    return jsonRes({ error: 'NOT_FOUND', message: 'Invitation not found for this company.' }, 404);
  }

  if (oldInv.status === 'activated') {
    return jsonRes({ error: 'ADMIN_ALREADY_ACTIVATED', message: 'Invitation has already been activated.' }, 409);
  }
  if (oldInv.status === 'revoked') {
    return jsonRes({ error: 'INVITATION_REVOKED', message: 'Revoked invitations cannot be resent. Create a new invitation instead.' }, 409);
  }
  if (oldInv.status === 'superseded') {
    return jsonRes({ error: 'INVITATION_SUPERSEDED', message: 'This invitation was already superseded by a newer invitation.' }, 409);
  }

  let body = {};
  const rawBodyText = await req.text();
  if (rawBodyText && rawBodyText.length > 8192) {
    return jsonRes({ error: 'INVALID_PAYLOAD_SIZE', message: 'Request payload exceeds size limit.' }, 400);
  }
  if (rawBodyText && rawBodyText.trim().length > 0) {
    try {
      body = JSON.parse(rawBodyText);
    } catch (_) {
      return jsonRes({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }, 400);
    }
  }

  let expiresInDays = 7;
  if (body && typeof body === 'object' && !Array.isArray(body) && body.expiresInDays !== undefined && body.expiresInDays !== null) {
    const parsedDays = Number(body.expiresInDays);
    if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 30) {
      return jsonRes({ error: 'VALIDATION_ERROR', message: 'expiresInDays must be an integer between 1 and 30.' }, 400);
    }
    expiresInDays = parsedDays;
  }

  const newInvId = uuidv4();
  const rawToken = randomToken(32);
  const newTokenHash = await hashSha256(rawToken);
  const newExpiresAt = new Date(Date.now() + expiresInDays * 86400000).toISOString();
  const nextResendCount = Number(oldInv.resend_count || 0) + 1;
  const clientIp = getTrustedClientIp(req);
  const userAgent = req.headers.get('user-agent') || 'unknown';

  const expectedOldStatus = oldInv.status; // 'pending' or 'expired'
  const statements = [
    {
      sql: `UPDATE tenant_invitations
            SET status = 'superseded', superseded_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND tenant_id = ? AND status = ?`,
      params: [oldInv.id, tenantId, expectedOldStatus]
    },
    {
      sql: `INSERT INTO tenant_invitations (
              id, tenant_id, email, role, token_hash, invited_by, expires_at, created_at,
              invitation_type, full_name, status, delivery_status, resend_count, updated_at
            ) VALUES (
              ?, ?, ?, 'company_admin', ?,
              COALESCE((
                SELECT ? FROM tenant_invitations
                WHERE id = ? AND tenant_id = ? AND status = 'superseded'
                  AND NOT EXISTS (
                    SELECT 1 FROM tenant_memberships
                    WHERE tenant_id = ? AND role = 'company_admin' AND is_primary_admin = 1 AND deleted_at IS NULL
                  )
              ), NULL),
              ?, CURRENT_TIMESTAMP, 'initial_company_admin', ?, 'pending', 'pending', ?, CURRENT_TIMESTAMP
            )`,
      params: [newInvId, tenantId, oldInv.email, newTokenHash, user.id, oldInv.id, tenantId, tenantId, newExpiresAt, oldInv.full_name, nextResendCount]
    },
    {
      sql: `UPDATE tenant_invitations SET superseded_by_invitation_id = ? WHERE id = ? AND tenant_id = ?`,
      params: [newInvId, oldInv.id, tenantId]
    },
    {
      sql: `UPDATE tenant_admin_contacts SET invitation_status = 'invited', updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ?`,
      params: [tenantId]
    },
    {
      sql: `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_email, action, entity_type, entity_id, old_values, new_values, ip_address, user_agent, created_at)
            VALUES (?, ?, ?, ?, 'ADMIN_INVITATION_RESENT', 'tenant_invitations', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      params: [
        uuidv4(), tenantId, user.id, user.email, newInvId,
        JSON.stringify({ supersededInvitationId: oldInv.id, previousStatus: expectedOldStatus }),
        JSON.stringify({ email: oldInv.email, resendCount: nextResendCount, expiresAt: newExpiresAt }),
        clientIp, userAgent
      ]
    }
  ];

  try {
    await batch(env.DB, statements);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes('NOT NULL constraint failed') || msg.includes('UNIQUE constraint failed') || msg.includes('SQLITE_CONSTRAINT')) {
      return jsonRes({ error: 'CONCURRENT_INVITATION_CONFLICT', message: 'Invitation state changed concurrently. Refresh and try again.' }, 409);
    }
    throw err;
  }

  const origin = resolveAppOrigin(req, env);
  const activationUrl = `${origin}/activate#token=${rawToken}`;
  const delivery = await deliverInvitationEmail(env, {
    toEmail: oldInv.email,
    adminName: oldInv.full_name,
    companyName: state.tenant.company_name,
    activationUrl,
    expiresAt: newExpiresAt
  });

  await execute(
    env.DB,
    `UPDATE tenant_invitations SET delivery_status = ?, delivery_provider = ?, delivery_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [delivery.deliveryStatus, delivery.provider, delivery.error, newInvId]
  );

  const createdRow = await queryOne(env.DB, 'SELECT * FROM tenant_invitations WHERE id = ?', [newInvId]);
  const isDev = Boolean(env && env.ENVIRONMENT === 'development');

  const responsePayload = {
    ok: true,
    message: delivery.delivered
      ? 'Invitation resent cleanly. Previous token invalidated.'
      : `New invitation generated (previous token invalidated; email delivery: ${delivery.deliveryStatus}).`,
    lifecycleStatus: 'INVITED',
    supersededInvitationId: oldInv.id,
    invitation: formatSafeInvitation(createdRow),
    delivery: {
      delivered: delivery.delivered,
      status: delivery.deliveryStatus,
      provider: delivery.provider,
      error: delivery.error
    }
  };

  if (isDev && !delivery.delivered) {
    responsePayload.devActivationPreview = {
      activationUrl,
      note: 'Development-only activation link preview; omitted in production.'
    };
  }

  return jsonRes(responsePayload, 201);
}

// POST /api/v1/owner/tenants/:tenantId/admin-invitations/:invitationId/revoke
async function handleRevokeAdminInvitation(req, env, user, tenantId, invitationId) {
  const blocked = await enforceOwnerRateLimit(req, env, user, tenantId, `owner_revoke:${user.id}:${tenantId}`, {
    maxAttempts: 20, windowSeconds: 60, endpoint: 'revoke_admin_invitation', entityId: invitationId
  });
  if (blocked) return blocked;

  let body = {};
  const rawBodyText = await req.text();
  if (rawBodyText && rawBodyText.length > 8192) {
    return jsonRes({ error: 'INVALID_PAYLOAD_SIZE', message: 'Request payload exceeds size limit.' }, 400);
  }
  if (rawBodyText && rawBodyText.trim().length > 0) {
    try {
      body = JSON.parse(rawBodyText);
    } catch (_) {
      return jsonRes({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }, 400);
    }
  }
  if (body && (typeof body !== 'object' || Array.isArray(body))) {
    return jsonRes({ error: 'VALIDATION_ERROR', message: 'Request body must be an object.' }, 400);
  }

  const idemRes = extractStrictIdempotencyKey(req, body);
  if (!idemRes.ok) {
    return jsonRes({ error: 'INVALID_IDEMPOTENCY_KEY', message: idemRes.error }, 400);
  }

  const rawReason = body && body.reason !== undefined && body.reason !== null ? normalizeStr(body.reason) : '';
  if (body && body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') {
    return jsonRes({ error: 'VALIDATION_ERROR', message: 'Reason must be a string.' }, 400);
  }
  if (rawReason.length > 500) {
    return jsonRes({ error: 'VALIDATION_ERROR', message: 'Reason cannot exceed 500 characters.' }, 400);
  }

  const tenant = await queryOne(env.DB, 'SELECT id FROM tenants WHERE id = ? AND deleted_at IS NULL', [tenantId]);
  if (!tenant) {
    return jsonRes({ error: 'NOT_FOUND', message: 'Company tenant not found.' }, 404);
  }

  const inv = await queryOne(
    env.DB,
    `SELECT * FROM tenant_invitations WHERE id = ? AND tenant_id = ? AND invitation_type = 'initial_company_admin'`,
    [invitationId, tenantId]
  );
  if (!inv) {
    return jsonRes({ error: 'NOT_FOUND', message: 'Invitation not found for this company.' }, 404);
  }

  const clientIp = getTrustedClientIp(req);
  const userAgent = req.headers.get('user-agent') || 'unknown';
  const nowIso = new Date().toISOString();

  if (inv.status === 'activated') {
    return jsonRes({ error: 'ADMIN_ALREADY_ACTIVATED', message: 'Cannot revoke an already activated invitation.' }, 409);
  }
  if (inv.status === 'revoked') {
    return jsonRes({ error: 'INVITATION_ALREADY_REVOKED', message: 'Invitation is already revoked.' }, 409);
  }
  if (inv.status === 'superseded') {
    return jsonRes({ error: 'INVITATION_SUPERSEDED', message: 'Superseded invitation cannot be revoked.' }, 409);
  }
  if (inv.status === 'expired' || Date.parse(inv.expires_at) <= Date.now()) {
    if (inv.status === 'pending') {
      await batch(env.DB, [
        {
          sql: `UPDATE tenant_invitations SET status = 'expired', updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND tenant_id = ? AND status = 'pending' AND datetime(expires_at) <= datetime(?)`,
          params: [invitationId, tenantId, nowIso]
        },
        {
          sql: `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_email, action, entity_type, entity_id, old_values, new_values, ip_address, user_agent, created_at)
                VALUES (?, ?, ?, ?, 'ADMIN_INVITATION_EXPIRED', 'tenant_invitations', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
          params: [
            uuidv4(), tenantId, user.id, user.email, invitationId,
            JSON.stringify({ previousStatus: 'pending' }),
            JSON.stringify({ status: 'expired', source: 'revoke_rejected_expired', expiresAt: inv.expires_at }),
            clientIp, userAgent
          ]
        }
      ]);
    }
    return jsonRes({ error: 'INVITATION_EXPIRED', message: 'Expired invitation cannot be revoked. Create a new invitation instead.' }, 409);
  }

  const results = await batch(env.DB, [
    {
      sql: `UPDATE tenant_invitations
            SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP, revoked_by = ?, revoked_reason = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND tenant_id = ? AND status = 'pending' AND datetime(expires_at) > datetime(?)`,
      params: [user.id, rawReason || null, invitationId, tenantId, nowIso]
    },
    {
      sql: `UPDATE tenant_admin_contacts
            SET invitation_status = 'pending_phase_3', updated_at = CURRENT_TIMESTAMP
            WHERE tenant_id = ? AND invitation_status != 'accepted'`,
      params: [tenantId]
    },
    {
      sql: `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_email, action, entity_type, entity_id, old_values, new_values, ip_address, user_agent, created_at)
            VALUES (?, ?, ?, ?, 'ADMIN_INVITATION_REVOKED', 'tenant_invitations', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      params: [
        uuidv4(), tenantId, user.id, user.email, invitationId,
        JSON.stringify({ previousStatus: inv.status }),
        JSON.stringify({ status: 'revoked', reason: rawReason || null }),
        clientIp, userAgent
      ]
    }
  ]);

  const changes = results[0] && results[0].meta ? results[0].meta.changes : 0;
  if (changes === 0) {
    return jsonRes({ error: 'CONCURRENT_INVITATION_CONFLICT', message: 'Invitation could not be revoked because its state changed or it expired.' }, 409);
  }

  const updated = await queryOne(env.DB, 'SELECT * FROM tenant_invitations WHERE id = ?', [invitationId]);
  return jsonRes({
    ok: true,
    message: 'Company Admin invitation revoked cleanly.',
    lifecycleStatus: 'REVOKED',
    invitation: formatSafeInvitation(updated)
  }, 200);
}

module.exports = {
  handleGetAdminActivation,
  handleCreateAdminInvitation,
  handleResendAdminInvitation,
  handleRevokeAdminInvitation,
  formatSafeInvitation
};
