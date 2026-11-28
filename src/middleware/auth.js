// Authentication Middleware
// Validates JWT, verifies session revocation against D1 user_sessions, and attaches user identity
'use strict';

const { verifyJwt, resolveJwtSecret } = require('../lib/jwt');
const { queryOne } = require('../lib/db');

function parseCookies(cookieHeader = '') {
  const cookies = {};
  cookieHeader.split(';').forEach(c => {
    const [k, ...v] = c.trim().split('=');
    if (k) cookies[k] = decodeURIComponent(v.join('='));
  });
  return cookies;
}

async function authenticate(req, env) {
  const authHeader = req.headers.get('authorization') || '';
  const cookieHeader = req.headers.get('cookie') || '';
  const cookies = parseCookies(cookieHeader);

  let token = null;
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  } else if (cookies.saas_session) {
    token = cookies.saas_session;
  }

  if (!token) {
    return { authenticated: false, error: 'MISSING_TOKEN', status: 401 };
  }

  let secret;
  try {
    secret = resolveJwtSecret(env);
  } catch (err) {
    return { authenticated: false, error: 'AUTH_CONFIGURATION_ERROR', status: 500 };
  }
  const payload = await verifyJwt(token, secret, {
    issuer: env.JWT_ISSUER || 'https://studio.oneclicksolution.online',
    audience: env.JWT_AUDIENCE || 'oneclick-saas',
    requiredClaims: ['sub', 'sid']
  });

  if (!payload || !payload.sub || !payload.sid) {
    return { authenticated: false, error: 'INVALID_OR_EXPIRED_TOKEN', status: 401 };
  }

  // Verify Session in Database (Real-time Revocation Check)
  const session = await queryOne(
    env.DB,
    'SELECT id, is_revoked, expires_at FROM user_sessions WHERE id = ?',
    [payload.sid]
  );

  if (!session || session.is_revoked === 1) {
    return { authenticated: false, error: 'SESSION_REVOKED', status: 401 };
  }

  if (new Date(session.expires_at).getTime() <= Date.now()) {
    return { authenticated: false, error: 'SESSION_EXPIRED', status: 401 };
  }

  // Verify User Status
  const user = await queryOne(
    env.DB,
    'SELECT id, email, full_name, is_platform_owner, status FROM platform_users WHERE id = ? AND deleted_at IS NULL',
    [payload.sub]
  );

  if (!user) {
    return { authenticated: false, error: 'USER_NOT_FOUND', status: 401 };
  }

  if (user.status !== 'active') {
    return { authenticated: false, error: 'ACCOUNT_SUSPENDED', status: 403 };
  }

  return {
    authenticated: true,
    user: {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      isPlatformOwner: user.is_platform_owner === 1,
      sessionId: payload.sid
    }
  };
}

module.exports = {
  authenticate,
  parseCookies
};
