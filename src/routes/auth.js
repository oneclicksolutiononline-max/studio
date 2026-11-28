// Authentication Routes (/api/v1/auth/*)
'use strict';

const { verifyPassword, uuidv4, hashSha256, randomToken } = require('../lib/crypto');
const { signJwt, resolveJwtSecret } = require('../lib/jwt');
const { queryOne, execute, query } = require('../lib/db');
const { logAudit } = require('../lib/audit');
const { checkRateLimit, getTrustedClientIp } = require('../lib/rate_limit');

async function handleLogin(req, env) {
  let secret;
  try {
    secret = resolveJwtSecret(env);
  } catch (err) {
    return new Response(JSON.stringify({ error: 'AUTH_CONFIGURATION_ERROR', message: 'Authentication service is not configured.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  let body;
  try {
    body = await req.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const { email, password } = body;
  if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
    return new Response(JSON.stringify({ error: 'MISSING_FIELDS', message: 'Email and password are required.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const clientIp = getTrustedClientIp(req);

  const rlLogin = await checkRateLimit(env.DB, `login_ip:${clientIp}`, {
    maxAttempts: 25,
    windowSeconds: 60,
    env
  });
  if (rlLogin.unavailable) {
    return new Response(JSON.stringify({
      error: 'SECURITY_INFRASTRUCTURE_UNAVAILABLE',
      message: 'Authentication security service is temporarily unavailable.'
    }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  if (!rlLogin.allowed) {
    await logAudit(env.DB, {
      actorEmail: normalizedEmail,
      action: 'RATE_LIMIT_EXCEEDED',
      entityType: 'auth_login',
      entityId: clientIp,
      ipAddress: clientIp
    });
    return new Response(JSON.stringify({ error: 'RATE_LIMIT_EXCEEDED', message: 'Too many login attempts. Please wait and try again.' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': String(rlLogin.retryAfter) }
    });
  }

  // Query User
  const user = await queryOne(
    env.DB,
    `SELECT id, email, password_hash, full_name, is_platform_owner, status, failed_login_attempts, locked_until
     FROM platform_users
     WHERE email = ? AND deleted_at IS NULL`,
    [normalizedEmail]
  );

  if (!user) {
    return new Response(JSON.stringify({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // Account Status / Lockout Check
  if (user.status !== 'active') {
    return new Response(JSON.stringify({ error: 'ACCOUNT_SUSPENDED', message: 'Your account is suspended.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    return new Response(JSON.stringify({ error: 'ACCOUNT_LOCKED', message: 'Account temporarily locked due to too many failed attempts. Try again later.' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // Verify Password
  const isMatch = await verifyPassword(password, user.password_hash);
  const userAgent = req.headers.get('user-agent') || 'unknown';

  if (!isMatch) {
    const attempts = user.failed_login_attempts + 1;
    let lockSql = 'UPDATE platform_users SET failed_login_attempts = ? WHERE id = ?';
    let lockParams = [attempts, user.id];

    // Lock account for 15 minutes after 5 consecutive failed attempts
    if (attempts >= 5) {
      const lockUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      lockSql = 'UPDATE platform_users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?';
      lockParams = [attempts, lockUntil, user.id];
    }

    await execute(env.DB, lockSql, lockParams);

    await logAudit(env.DB, {
      actorId: user.id,
      actorEmail: user.email,
      action: attempts >= 5 ? 'USER_LOGIN_LOCKED' : 'USER_LOGIN_FAILED',
      entityType: 'platform_users',
      entityId: user.id,
      newValues: { attempts },
      ipAddress: clientIp,
      userAgent
    });

    return new Response(JSON.stringify({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // Successful Login: Reset failed attempts & clear lockout
  await execute(
    env.DB,
    'UPDATE platform_users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?',
    [user.id]
  );

  // Create Active Session in user_sessions
  const sessionId = uuidv4();
  const rawRefreshToken = randomToken(32);
  const refreshTokenHash = await hashSha256(rawRefreshToken);
  const sessionExpiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(); // 7 days session

  await execute(
    env.DB,
    `INSERT INTO user_sessions (id, user_id, refresh_token_hash, ip_address, user_agent, is_revoked, expires_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [sessionId, user.id, refreshTokenHash, clientIp, userAgent, sessionExpiresAt]
  );

  // Generate Access Token (JWT - 15 minutes)
  const token = await signJwt(
    {
      sub: user.id,
      email: user.email,
      name: user.full_name,
      isOwner: user.is_platform_owner === 1,
      sid: sessionId
    },
    secret,
    900, // 15 mins
    {
      issuer: env.JWT_ISSUER || 'https://studio.oneclicksolution.online',
      audience: env.JWT_AUDIENCE || 'oneclick-saas'
    }
  );

  // Fetch tenant memberships for this user
  const memberships = await query(
    env.DB,
    `SELECT tm.tenant_id, tm.role, tm.is_primary_admin, t.company_name, t.company_code, t.status
     FROM tenant_memberships tm
     JOIN tenants t ON tm.tenant_id = t.id
     WHERE tm.user_id = ? AND tm.status = 'active' AND tm.deleted_at IS NULL AND t.deleted_at IS NULL`,
    [user.id]
  );

  // Audit Log
  await logAudit(env.DB, {
    actorId: user.id,
    actorEmail: user.email,
    action: 'USER_LOGIN',
    entityType: 'platform_users',
    entityId: user.id,
    ipAddress: clientIp,
    userAgent
  });

  const cookieHeader = `saas_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=900${req.url.startsWith('https://') ? '; Secure' : ''}`;

  return new Response(JSON.stringify({
    ok: true,
    token,
    user: {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      isPlatformOwner: user.is_platform_owner === 1
    },
    memberships: memberships.map(m => ({
      tenantId: m.tenant_id,
      companyName: m.company_name,
      companyCode: m.company_code,
      role: m.role,
      isPrimaryAdmin: m.is_primary_admin === 1,
      status: m.status
    }))
  }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Set-Cookie': cookieHeader
    }
  });
}

async function handleLogout(req, env, user) {
  if (user && user.sessionId) {
    // Mark session revoked in database
    await execute(
      env.DB,
      'UPDATE user_sessions SET is_revoked = 1 WHERE id = ?',
      [user.sessionId]
    );

    // Audit Log
    await logAudit(env.DB, {
      actorId: user.id,
      actorEmail: user.email,
      action: 'USER_LOGOUT',
      entityType: 'user_sessions',
      entityId: user.sessionId,
      ipAddress: req.headers.get('cf-connecting-ip') || '127.0.0.1',
      userAgent: req.headers.get('user-agent') || 'unknown'
    });
  }

  const clearCookieHeader = 'saas_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';

  return new Response(JSON.stringify({ ok: true, message: 'Logged out successfully.' }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Set-Cookie': clearCookieHeader
    }
  });
}

async function handleMe(req, env, user) {
  const memberships = await query(
    env.DB,
    `SELECT tm.tenant_id, tm.role, tm.is_primary_admin, tm.permissions,
            t.company_name, t.company_code, t.status as tenant_status
     FROM tenant_memberships tm
     JOIN tenants t ON tm.tenant_id = t.id
     WHERE tm.user_id = ? AND tm.status = 'active' AND tm.deleted_at IS NULL AND t.deleted_at IS NULL`,
    [user.id]
  );

  return new Response(JSON.stringify({
    ok: true,
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      isPlatformOwner: user.isPlatformOwner
    },
    tenants: memberships.map(m => ({
      tenantId: m.tenant_id,
      companyName: m.company_name,
      companyCode: m.company_code,
      role: m.role,
      isPrimaryAdmin: m.is_primary_admin === 1,
      status: m.tenant_status
    }))
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

module.exports = {
  handleLogin,
  handleLogout,
  handleMe
};
