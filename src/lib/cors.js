// Strict Configurable CORS Policy (SEC-02 Remediation)
// - Explicit allowed origins only
// - No wildcard '*' when credentials are enabled
// - Localhost allowed ONLY in development environment
// - Always sets Vary: Origin
'use strict';

const DEFAULT_PRODUCTION_ORIGINS = [
  'https://studio.oneclicksolution.online'
];

const DEV_LOCALHOST_REGEX = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function getAllowedOrigins(env) {
  const configured = (env && env.ALLOWED_ORIGINS)
    ? String(env.ALLOWED_ORIGINS).split(',').map(o => o.trim()).filter(Boolean)
    : DEFAULT_PRODUCTION_ORIGINS;
  return configured;
}

function isOriginAllowed(origin, env) {
  if (!origin || typeof origin !== 'string') return false;

  const isDev = env && env.ENVIRONMENT === 'development';
  if (isDev && DEV_LOCALHOST_REGEX.test(origin)) {
    return true;
  }

  const allowed = getAllowedOrigins(env);
  return allowed.includes(origin);
}

function handlePreflight(req, env) {
  const origin = req.headers.get('Origin');
  const headers = new Headers();
  headers.set('Vary', 'Origin');

  if (!origin || !isOriginAllowed(origin, env)) {
    return new Response(JSON.stringify({
      error: 'CORS_ORIGIN_DENIED',
      message: 'Origin is not allowed by CORS policy.'
    }), {
      status: 403,
      headers: {
        'Content-Type': 'application/json',
        'Vary': 'Origin'
      }
    });
  }

  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Tenant-Context, X-Tenant-Id, X-Idempotency-Key');
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.set('Access-Control-Max-Age', '86400');

  return new Response(null, {
    status: 204,
    headers
  });
}

function applyCorsHeaders(req, res, env) {
  const origin = req.headers.get('Origin');
  const headers = new Headers(res.headers);
  headers.set('Vary', 'Origin');

  if (origin && isOriginAllowed(origin, env)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Credentials', 'true');
  } else {
    headers.delete('Access-Control-Allow-Origin');
    headers.delete('Access-Control-Allow-Credentials');
  }

  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}

module.exports = {
  isOriginAllowed,
  handlePreflight,
  applyCorsHeaders,
  getAllowedOrigins
};
