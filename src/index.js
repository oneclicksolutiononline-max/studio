// OneClick SaaS Platform (Studio) — Master Worker Router
// Version: 1.0.0 (Phase 1 Foundation)
'use strict';

const { authenticate } = require('./middleware/auth');
const { resolveTenantContext } = require('./middleware/tenant');
const { requirePlatformOwner, requireRole } = require('./middleware/rbac');
const { handlePreflight, applyCorsHeaders, isOriginAllowed } = require('./lib/cors');

const { handleLogin, handleLogout, handleMe } = require('./routes/auth');
const {
  handleGetOnboardingConfig,
  handleListTenants,
  handleGetTenantById,
  handleCreateTenant,
  handleUpdateTenant,
  handleUpdateTenantStatus,
  handleListAuditLogs
} = require('./routes/owner');
const {
  handleGetProfile,
  handleUpdateSettings,
  handleListMembers,
  handleAddMember,
  handleRemoveMember
} = require('./routes/tenant');

// Global Security Headers
function applySecurityHeaders(res) {
  const headers = new Headers(res.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' https:; connect-src 'self';"
  );
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}

async function handleRequest(req, env) {
  if (req.method === 'OPTIONS') {
    return handlePreflight(req, env);
  }

  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;

  // Enforce strict Origin allowlist on API routes when Origin header is present
  const origin = req.headers.get('Origin');
  if (path.startsWith('/api/') && origin && !isOriginAllowed(origin, env)) {
    return new Response(JSON.stringify({
      error: 'CORS_ORIGIN_DENIED',
      message: 'Origin is not allowed.'
    }), {
      status: 403,
      headers: {
        'Content-Type': 'application/json',
        'Vary': 'Origin'
      }
    });
  }

  // 0. HEALTH ENDPOINT
  if (path === '/api/v1/health' && method === 'GET') {
    return new Response(JSON.stringify({
      ok: true,
      status: 'healthy',
      service: 'oneclick-saas-api',
      environment: env.ENVIRONMENT || 'development',
      timestamp: new Date().toISOString()
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // 1. PUBLIC AUTH ROUTES
  if (path === '/api/v1/auth/login' && method === 'POST') {
    return await handleLogin(req, env);
  }

  // 2. AUTHENTICATED ROUTES
  if (path.startsWith('/api/v1/')) {
    const authResult = await authenticate(req, env);
    if (!authResult.authenticated) {
      return new Response(JSON.stringify({
        error: authResult.error,
        message: 'Authentication failed.'
      }), {
        status: authResult.status || 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const user = authResult.user;

    // Route: /api/v1/auth/logout
    if (path === '/api/v1/auth/logout' && method === 'POST') {
      return await handleLogout(req, env, user);
    }

    // Route: /api/v1/auth/me
    if (path === '/api/v1/auth/me' && method === 'GET') {
      return await handleMe(req, env, user);
    }

    // --- PLATFORM OWNER ROUTES (/api/v1/owner/*) ---
    if (path.startsWith('/api/v1/owner/')) {
      const ownerCheck = requirePlatformOwner(user);
      if (!ownerCheck.allowed) {
        return new Response(JSON.stringify({ error: ownerCheck.error, message: ownerCheck.message }), {
          status: ownerCheck.status,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (path === '/api/v1/owner/onboarding/config' && method === 'GET') {
        return await handleGetOnboardingConfig(req, env);
      }

      if (path === '/api/v1/owner/tenants' && method === 'GET') {
        return await handleListTenants(req, env);
      }

      if (path === '/api/v1/owner/tenants' && method === 'POST') {
        return await handleCreateTenant(req, env, user);
      }

      const tenantDetailMatch = path.match(/^\/api\/v1\/owner\/tenants\/([a-zA-Z0-9_-]+)$/);
      if (tenantDetailMatch && method === 'GET') {
        return await handleGetTenantById(req, env, tenantDetailMatch[1]);
      }

      if (tenantDetailMatch && method === 'PUT') {
        return await handleUpdateTenant(req, env, user, tenantDetailMatch[1]);
      }

      const statusMatch = path.match(/^\/api\/v1\/owner\/tenants\/([a-zA-Z0-9_-]+)\/status$/);
      if (statusMatch && method === 'PATCH') {
        return await handleUpdateTenantStatus(req, env, user, statusMatch[1]);
      }

      if (path === '/api/v1/owner/audit-logs' && method === 'GET') {
        return await handleListAuditLogs(req, env);
      }
    }

    // --- TENANT-SCOPED ROUTES (/api/v1/tenant/*) ---
    if (path.startsWith('/api/v1/tenant/')) {
      // Execute 8-Step Server-Side Context Resolution
      const tenantRes = await resolveTenantContext(req, user, env);
      if (!tenantRes.ok) {
        return new Response(JSON.stringify({ error: tenantRes.error, message: tenantRes.message }), {
          status: tenantRes.status,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      const tenantContext = tenantRes.tenantContext;

      if (path === '/api/v1/tenant/profile' && method === 'GET') {
        return await handleGetProfile(req, env, tenantContext);
      }

      if (path === '/api/v1/tenant/settings' && method === 'PATCH') {
        const roleCheck = requireRole(tenantContext, ['company_admin']);
        if (!roleCheck.allowed) {
          return new Response(JSON.stringify({ error: roleCheck.error, message: roleCheck.message }), {
            status: roleCheck.status,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return await handleUpdateSettings(req, env, tenantContext, user);
      }

      if (path === '/api/v1/tenant/members' && method === 'GET') {
        return await handleListMembers(req, env, tenantContext);
      }

      if (path === '/api/v1/tenant/members' && method === 'POST') {
        const roleCheck = requireRole(tenantContext, ['company_admin']);
        if (!roleCheck.allowed) {
          return new Response(JSON.stringify({ error: roleCheck.error, message: roleCheck.message }), {
            status: roleCheck.status,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return await handleAddMember(req, env, tenantContext, user);
      }

      const memberMatch = path.match(/^\/api\/v1\/tenant\/members\/([a-zA-Z0-9_-]+)$/);
      if (memberMatch && method === 'DELETE') {
        const roleCheck = requireRole(tenantContext, ['company_admin']);
        if (!roleCheck.allowed) {
          return new Response(JSON.stringify({ error: roleCheck.error, message: roleCheck.message }), {
            status: roleCheck.status,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return await handleRemoveMember(req, env, tenantContext, user, memberMatch[1]);
      }
    }

    return new Response(JSON.stringify({ error: 'NOT_FOUND', message: 'API route not found.' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // 3. STATIC ASSETS FALLBACK
  if (env.ASSETS) {
    return await env.ASSETS.fetch(req);
  }

  return new Response('OneClick SaaS Platform API is live.', {
    status: 200,
    headers: { 'Content-Type': 'text/plain' }
  });
}

export default {
  async fetch(req, env, ctx) {
    try {
      const response = await handleRequest(req, env);
      return applySecurityHeaders(applyCorsHeaders(req, response, env));
    } catch (err) {
      console.error('Unhandled Server Error:', err);
      const errRes = new Response(JSON.stringify({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected server error occurred.'
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
      return applySecurityHeaders(applyCorsHeaders(req, errRes, env));
    }
  }
};

