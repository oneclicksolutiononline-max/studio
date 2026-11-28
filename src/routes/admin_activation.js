// Public & Verified-Linking Admin Activation Routes (Phase 3.1 Hardened)
// - Zero trust in client-supplied tenantId, role, email, or hashes.
// - Never silently resets passwords or links existing accounts via email equality alone.
// - Fails closed on rate-limit infrastructure errors outside development.
'use strict';

const { uuidv4, hashPassword, verifyPassword, hashSha256 } = require('../lib/crypto');
const { queryOne, execute, batch } = require('../lib/db');
const { logAudit } = require('../lib/audit');
const { authenticate, parseCookies } = require('../middleware/auth');
const { checkRateLimit, getTrustedClientIp } = require('../lib/rate_limit');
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

async function enforcePublicRateLimit(req, env, key, { maxAttempts, windowSeconds, endpoint, entityId, actorEmail = null, tenantId = null, includeState = false }) {
  const clientIp = getTrustedClientIp(req);
  const userAgent = req.headers.get('user-agent') || 'unknown';
  const rl = await checkRateLimit(env.DB, key, { maxAttempts, windowSeconds, env });

  if (rl.unavailable) {
    const payload = {
      ok: false,
      error: 'SECURITY_INFRASTRUCTURE_UNAVAILABLE',
      message: 'Verification security service is temporarily unavailable.'
    };
    if (includeState) payload.state = 'error';
    return jsonRes(payload, 503);
  }

  if (!rl.allowed) {
    await logAudit(env.DB, {
      tenantId,
      actorEmail,
      action: 'RATE_LIMIT_EXCEEDED',
      entityType: 'tenant_invitations',
      entityId,
      newValues: { endpoint },
      ipAddress: clientIp,
      userAgent
    });
    const payload = {
      ok: false,
      error: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many requests. Please try again later.'
    };
    if (includeState) payload.state = 'rate_limited';
    return jsonRes(payload, 429, { 'Retry-After': String(rl.retryAfter) });
  }

  return null;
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

async function checkInvitationPreconditions(env, inv, { step, clientIp, userAgent, isValidateRoute = false }) {
  if (inv.tenant_deleted_at !== null || inv.tenant_status === 'suspended' || inv.tenant_status === 'cancelled' || inv.onboarding_status !== 'completed') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: isValidateRoute ? 'INVALID_INVITATION_ATTEMPT' : 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'TENANT_INELIGIBLE', step },
      ipAddress: clientIp,
      userAgent
    });
    const body = { ok: false, error: 'TENANT_INELIGIBLE', message: 'This company account is not eligible for activation.' };
    if (isValidateRoute) body.state = 'tenant_ineligible';
    return jsonRes(body, 409);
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
      newValues: { step },
      ipAddress: clientIp,
      userAgent
    });
    if (isValidateRoute) {
      return jsonRes({
        ok: false,
        state: 'already_activated',
        companyName: inv.company_name,
        message: 'This Company Admin account has already been activated. You can sign in directly.'
      }, 200);
    }
    return jsonRes({ ok: false, error: 'INVITATION_ALREADY_USED', message: 'This invitation or company admin has already been activated.' }, 409);
  }

  if (inv.status === 'revoked') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: 'REVOKED_INVITATION_ATTEMPT',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { step },
      ipAddress: clientIp,
      userAgent
    });
    if (isValidateRoute) {
      return jsonRes({
        ok: false,
        state: 'revoked',
        companyName: inv.company_name,
        message: 'This invitation has been revoked by the Platform Owner.'
      }, 200);
    }
    return jsonRes({ ok: false, error: 'INVITATION_REVOKED', message: 'This invitation has been revoked.' }, 410);
  }

  if (inv.status === 'superseded') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorEmail: inv.email,
      action: isValidateRoute ? 'INVALID_INVITATION_ATTEMPT' : 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'INVITATION_SUPERSEDED', step },
      ipAddress: clientIp,
      userAgent
    });
    if (isValidateRoute) {
      return jsonRes({
        ok: false,
        state: 'superseded',
        companyName: inv.company_name,
        message: 'This invitation link has been superseded by a newer invitation.'
      }, 200);
    }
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
      newValues: { step },
      ipAddress: clientIp,
      userAgent
    });
    if (isValidateRoute) {
      return jsonRes({
        ok: false,
        state: 'expired',
        companyName: inv.company_name,
        expiresAt: inv.expires_at,
        message: 'This activation link has expired. Contact your Platform Owner for a new invitation.'
      }, 200);
    }
    return jsonRes({ ok: false, error: 'INVITATION_EXPIRED', message: 'This invitation has expired.' }, 410);
  }

  return null;
}

// POST /api/v1/admin/invitations/validate
async function handleValidateAdminInvitation(req, env) {
  const clientIp = getTrustedClientIp(req);
  const userAgent = req.headers.get('user-agent') || 'unknown';

  const rlRes = await enforcePublicRateLimit(req, env, `act_val_ip:${clientIp}`, {
    maxAttempts: 30,
    windowSeconds: 60,
    endpoint: 'validate_admin_invitation',
    entityId: clientIp,
    includeState: true
  });
  if (rlRes) return rlRes;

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

  const preErr = await checkInvitationPreconditions(env, inv, { step: 'validate', clientIp, userAgent, isValidateRoute: true });
  if (preErr) return preErr;

  const existingUser = await queryOne(
    env.DB,
    'SELECT id, email, is_platform_owner, status FROM platform_users WHERE email = ? AND deleted_at IS NULL',
    [inv.email.toLowerCase()]
  );

  if (existingUser && existingUser.is_platform_owner === 1) {
    return jsonRes({
      ok: false,
      state: 'account_conflict',
      companyName: inv.company_name,
      message: 'This email belongs to a Platform Owner account and cannot be used for Company Admin activation.'
    }, 200);
  }

  if (existingUser && existingUser.status !== 'active') {
    return jsonRes({
      ok: false,
      state: 'account_suspended',
      companyName: inv.company_name,
      message: 'The existing account for this email is suspended. Contact your Platform Owner.'
    }, 200);
  }

  await logAudit(env.DB, {
    tenantId: inv.tenant_id,
    actorEmail: inv.email,
    action: 'INVITATION_VALIDATION_ATTEMPTED',
    entityType: 'tenant_invitations',
    entityId: inv.id,
    newValues: { result: 'valid', existingAccount: Boolean(existingUser) },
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
      expiresAt: inv.expires_at,
      existingAccount: Boolean(existingUser)
    }
  }, 200);
}

// POST /api/v1/admin/activate (New Accounts Only — NEVER resets existing account passwords)
async function handleActivateAdminAccount(req, env) {
  const clientIp = getTrustedClientIp(req);
  const userAgent = req.headers.get('user-agent') || 'unknown';

  const rlIpRes = await enforcePublicRateLimit(req, env, `act_sub_ip:${clientIp}`, {
    maxAttempts: 10,
    windowSeconds: 300,
    endpoint: 'activate_admin_ip',
    entityId: clientIp
  });
  if (rlIpRes) return rlIpRes;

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
  const rlTokRes = await enforcePublicRateLimit(req, env, `act_sub_tok:${tokenHash.slice(0, 16)}`, {
    maxAttempts: 5,
    windowSeconds: 300,
    endpoint: 'activate_admin_token',
    entityId: tokenHash.slice(0, 16)
  });
  if (rlTokRes) return rlTokRes;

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

  const preErr = await checkInvitationPreconditions(env, inv, { step: 'activate', clientIp, userAgent, isValidateRoute: false });
  if (preErr) return preErr;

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

  // Reject any existing user cleanly — existing accounts MUST verify ownership via /invitations/link
  const existingUser = await queryOne(
    env.DB,
    'SELECT id, email, is_platform_owner, status FROM platform_users WHERE email = ? AND deleted_at IS NULL',
    [inv.email.toLowerCase()]
  );
  if (existingUser) {
    if (existingUser.is_platform_owner === 1) {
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

    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorId: existingUser.id,
      actorEmail: inv.email,
      action: 'ACTIVATION_FAILED',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'EXISTING_ACCOUNT_REQUIRES_VERIFIED_LINK' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({
      ok: false,
      error: 'EXISTING_ACCOUNT_LINK_REQUIRED',
      message: 'An account already exists for this email. Existing credentials cannot be overwritten by invitation; verify your current password to link your account.'
    }, 409);
  }

  const userId = uuidv4();
  const membershipId = uuidv4();
  const passwordHash = await hashPassword(body.password);

  const statements = [
    {
      sql: `INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status, email_verified_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, 0, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      params: [userId, inv.email.toLowerCase(), passwordHash, inv.full_name || 'Company Admin']
    },
    {
      sql: `UPDATE tenant_invitations
            SET status = 'activated', accepted_at = CURRENT_TIMESTAMP, activated_user_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND tenant_id = ? AND status = 'pending' AND datetime(expires_at) > datetime(?)
              AND EXISTS (
                SELECT 1 FROM tenants t
                WHERE t.id = tenant_invitations.tenant_id
                  AND t.deleted_at IS NULL
                  AND t.status NOT IN ('suspended', 'cancelled')
                  AND t.onboarding_status = 'completed'
              )
              AND NOT EXISTS (
                SELECT 1 FROM tenant_memberships
                WHERE tenant_id = ? AND role = 'company_admin' AND is_primary_admin = 1 AND deleted_at IS NULL
              )`,
      params: [userId, inv.id, inv.tenant_id, new Date().toISOString(), inv.tenant_id]
    },
    {
      sql: `INSERT INTO tenant_memberships (
              id, tenant_id, user_id, role, is_primary_admin, permissions, status, title, created_at, updated_at
            ) VALUES (
              ?, ?,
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
  ];

  return await executeActivationBatch(env, { inv, email: inv.email.toLowerCase(), statements, clientIp, userAgent, isLinkFlow: false });
}

// POST /api/v1/admin/invitations/link (Verified Existing Account Linking — preserves existing password & sessions)
async function handleLinkExistingAdminAccount(req, env) {
  const clientIp = getTrustedClientIp(req);
  const userAgent = req.headers.get('user-agent') || 'unknown';

  const rlIpRes = await enforcePublicRateLimit(req, env, `act_link_ip:${clientIp}`, {
    maxAttempts: 10,
    windowSeconds: 300,
    endpoint: 'link_admin_ip',
    entityId: clientIp
  });
  if (rlIpRes) return rlIpRes;

  const parsed = await readStrictJsonBody(req, 8192);
  if (!parsed.ok) {
    return jsonRes({ ok: false, error: parsed.error, message: parsed.message }, parsed.status);
  }

  const body = parsed.body;
  const allowedKeys = new Set(['token', 'currentPassword']);
  const unexpected = Object.keys(body).filter(k => !allowedKeys.has(k));
  if (unexpected.length > 0) {
    return jsonRes({
      ok: false,
      error: 'VALIDATION_ERROR',
      message: `Unexpected fields cannot be supplied during account linking: ${unexpected.join(', ')}`
    }, 400);
  }

  const cleanToken = validateActivationToken(body.token);
  if (!cleanToken) {
    return jsonRes({ ok: false, error: 'INVALID_TOKEN', message: 'Invalid activation token.' }, 400);
  }

  const tokenHash = await hashSha256(cleanToken);
  const rlTokRes = await enforcePublicRateLimit(req, env, `act_link_tok:${tokenHash.slice(0, 16)}`, {
    maxAttempts: 5,
    windowSeconds: 300,
    endpoint: 'link_admin_token',
    entityId: tokenHash.slice(0, 16)
  });
  if (rlTokRes) return rlTokRes;

  const inv = await lookupInvitationWithTenant(env.DB, tokenHash);
  if (!inv) {
    return jsonRes({ ok: false, error: 'INVITATION_NOT_FOUND', message: 'Invalid or unrecognized activation link.' }, 404);
  }

  const preErr = await checkInvitationPreconditions(env, inv, { step: 'link_existing', clientIp, userAgent, isValidateRoute: false });
  if (preErr) return preErr;

  const existingUser = await queryOne(
    env.DB,
    'SELECT id, email, password_hash, is_platform_owner, status FROM platform_users WHERE email = ? AND deleted_at IS NULL',
    [inv.email.toLowerCase()]
  );

  if (!existingUser) {
    return jsonRes({
      ok: false,
      error: 'ACCOUNT_NOT_FOUND',
      message: 'No existing account matches this invitation. Use standard account activation instead.'
    }, 404);
  }

  if (existingUser.is_platform_owner === 1) {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorId: existingUser.id,
      actorEmail: inv.email,
      action: 'ACCOUNT_LINK_REJECTED',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'PLATFORM_OWNER_ACCOUNT_CONFLICT' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'ACCOUNT_CONFLICT', message: 'Platform Owner accounts cannot be linked as Company Admin.' }, 409);
  }

  if (existingUser.status !== 'active') {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorId: existingUser.id,
      actorEmail: inv.email,
      action: 'ACCOUNT_LINK_REJECTED',
      entityType: 'tenant_invitations',
      entityId: inv.id,
      newValues: { reason: 'ACCOUNT_SUSPENDED' },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({ ok: false, error: 'ACCOUNT_SUSPENDED', message: 'Suspended accounts cannot be linked via invitation.' }, 403);
  }

  // Explicit Identity Verification: either matching active non-owner session OR current password verification
  const authHeader = req.headers.get('authorization') || '';
  const cookies = parseCookies(req.headers.get('cookie') || '');
  const hasSessionCred = authHeader.startsWith('Bearer ') || Boolean(cookies.saas_session);
  let verifiedOwnership = false;

  if (hasSessionCred) {
    const authRes = await authenticate(req, env);
    if (!authRes.authenticated) {
      await logAudit(env.DB, {
        tenantId: inv.tenant_id,
        actorEmail: inv.email,
        action: 'ACCOUNT_LINK_REJECTED',
        entityType: 'tenant_invitations',
        entityId: inv.id,
        newValues: { reason: 'INVALID_SESSION_FOR_LINK' },
        ipAddress: clientIp,
        userAgent
      });
      return jsonRes({ ok: false, error: authRes.error || 'UNAUTHENTICATED', message: 'Invalid or expired session.' }, authRes.status || 401);
    }
    if (authRes.user.isPlatformOwner || authRes.user.id !== existingUser.id || authRes.user.email.toLowerCase() !== inv.email.toLowerCase()) {
      await logAudit(env.DB, {
        tenantId: inv.tenant_id,
        actorId: authRes.user.id,
        actorEmail: authRes.user.email,
        action: 'ACCOUNT_LINK_REJECTED',
        entityType: 'tenant_invitations',
        entityId: inv.id,
        newValues: { reason: 'SESSION_ACCOUNT_MISMATCH' },
        ipAddress: clientIp,
        userAgent
      });
      return jsonRes({ ok: false, error: 'ACCOUNT_MISMATCH', message: 'Authenticated account does not match the invited email.' }, 403);
    }
    verifiedOwnership = true;
  } else if (typeof body.currentPassword === 'string' && body.currentPassword.length > 0) {
    const pwdValid = await verifyPassword(body.currentPassword, existingUser.password_hash);
    if (!pwdValid) {
      await logAudit(env.DB, {
        tenantId: inv.tenant_id,
        actorId: existingUser.id,
        actorEmail: inv.email,
        action: 'ACCOUNT_LINK_REJECTED',
        entityType: 'tenant_invitations',
        entityId: inv.id,
        newValues: { reason: 'INVALID_CURRENT_PASSWORD' },
        ipAddress: clientIp,
        userAgent
      });
      return jsonRes({ ok: false, error: 'INVALID_CREDENTIALS', message: 'Incorrect current password for existing account.' }, 401);
    }
    verifiedOwnership = true;
  }

  if (!verifiedOwnership) {
    return jsonRes({
      ok: false,
      error: 'AUTHENTICATION_REQUIRED',
      message: 'Sign in or provide your current account password to verify ownership before linking this company.'
    }, 401);
  }

  // Prevent overwriting or elevating an existing membership/role in the target tenant
  const existingTargetMembership = await queryOne(
    env.DB,
    'SELECT id, role FROM tenant_memberships WHERE tenant_id = ? AND user_id = ? AND deleted_at IS NULL',
    [inv.tenant_id, existingUser.id]
  );
  if (existingTargetMembership) {
    await logAudit(env.DB, {
      tenantId: inv.tenant_id,
      actorId: existingUser.id,
      actorEmail: inv.email,
      action: 'ACCOUNT_LINK_REJECTED',
      entityType: 'tenant_memberships',
      entityId: existingTargetMembership.id,
      newValues: { reason: 'EXISTING_MEMBERSHIP_ROLE_IMMUTABLE', existingRole: existingTargetMembership.role },
      ipAddress: clientIp,
      userAgent
    });
    return jsonRes({
      ok: false,
      error: 'MEMBERSHIP_ALREADY_EXISTS',
      message: 'This user already belongs to this company and cannot be elevated via invitation linking.'
    }, 409);
  }

  const membershipId = uuidv4();
  // Note: platform_users (password_hash, status), user_sessions, and other tenant memberships are NOT modified.
  const statements = [
    {
      sql: `UPDATE tenant_invitations
            SET status = 'activated', accepted_at = CURRENT_TIMESTAMP, activated_user_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND tenant_id = ? AND status = 'pending' AND datetime(expires_at) > datetime(?)
              AND EXISTS (
                SELECT 1 FROM tenants t
                WHERE t.id = tenant_invitations.tenant_id
                  AND t.deleted_at IS NULL
                  AND t.status NOT IN ('suspended', 'cancelled')
                  AND t.onboarding_status = 'completed'
              )
              AND NOT EXISTS (
                SELECT 1 FROM tenant_memberships
                WHERE tenant_id = ? AND role = 'company_admin' AND is_primary_admin = 1 AND deleted_at IS NULL
              )`,
      params: [existingUser.id, inv.id, inv.tenant_id, new Date().toISOString(), inv.tenant_id]
    },
    {
      sql: `INSERT INTO tenant_memberships (
              id, tenant_id, user_id, role, is_primary_admin, permissions, status, title, created_at, updated_at
            ) VALUES (
              ?, ?,
              COALESCE((SELECT activated_user_id FROM tenant_invitations WHERE id = ? AND tenant_id = ? AND status = 'activated' AND activated_user_id = ?), NULL),
              'company_admin', 1, '[]', 'active', 'Company Admin', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            )`,
      params: [membershipId, inv.tenant_id, inv.id, inv.tenant_id, existingUser.id]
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
            ) VALUES (?, ?, ?, ?, 'ADMIN_EXISTING_ACCOUNT_LINKED', 'tenant_memberships', ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      params: [
        uuidv4(), inv.tenant_id, existingUser.id, inv.email.toLowerCase(), membershipId,
        JSON.stringify({ invitationId: inv.id, role: 'company_admin', isPrimaryAdmin: true, verifiedVia: hasSessionCred ? 'session' : 'current_password' }),
        clientIp, userAgent
      ]
    }
  ];

  return await executeActivationBatch(env, { inv, email: inv.email.toLowerCase(), statements, clientIp, userAgent, isLinkFlow: true });
}

async function executeActivationBatch(env, { inv, email, statements, clientIp, userAgent, isLinkFlow }) {
  try {
    await batch(env.DB, statements);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes('CHECK constraint failed') || msg.includes('SQLITE_CONSTRAINT_CHECK')) {
      await logAudit(env.DB, {
        tenantId: inv.tenant_id,
        actorEmail: email,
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
        actorEmail: email,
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
    message: isLinkFlow
      ? 'Existing account verified and linked as Company Admin cleanly. Your existing password remains unchanged.'
      : 'Company Admin account activated successfully. You may now sign in.',
    account: {
      email,
      companyName: inv.company_name,
      role: 'company_admin',
      linkedExistingAccount: isLinkFlow
    }
  }, 200);
}

module.exports = {
  handleValidateAdminInvitation,
  handleActivateAdminAccount,
  handleLinkExistingAdminAccount
};
