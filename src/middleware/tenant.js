// The 8-Step Server-Side Tenant Context Resolution Engine
// Eliminates IDOR and cross-tenant leakage by strictly deriving tenant context from verified memberships
'use strict';

const { query } = require('../lib/db');

async function resolveTenantContext(req, user, env) {
  // Step 1 & 2: User must be pre-authenticated with verified identity
  if (!user || !user.id) {
    return { ok: false, error: 'UNAUTHENTICATED', status: 401 };
  }

  // Step 3: Query all verified, active memberships for this user
  const memberships = await query(
    env.DB,
    `SELECT tm.id AS membership_id, tm.tenant_id, tm.role, tm.is_primary_admin, tm.permissions,
            t.company_name, t.company_code, t.status AS tenant_status
     FROM tenant_memberships tm
     JOIN tenants t ON tm.tenant_id = t.id
     WHERE tm.user_id = ?
       AND tm.status = 'active'
       AND tm.deleted_at IS NULL
       AND t.deleted_at IS NULL`,
    [user.id]
  );

  // Step 4: Verify at least one valid membership exists
  if (!memberships || memberships.length === 0) {
    return { ok: false, error: 'NO_ACTIVE_TENANT_MEMBERSHIP', message: 'You do not belong to any active company tenant.', status: 403 };
  }

  // Step 5: Resolve Target Tenant
  // Checks X-Tenant-Context / X-Tenant-Id header for multi-company users, otherwise defaults to primary
  const requestedTenantId = req.headers.get('x-tenant-context') || req.headers.get('x-tenant-id');
  let selectedMembership = null;

  if (requestedTenantId) {
    selectedMembership = memberships.find(m => m.tenant_id === requestedTenantId);
    if (!selectedMembership) {
      // User is attempting to access a tenant they do NOT belong to -> HARD BLOCK
      return {
        ok: false,
        error: 'CROSS_TENANT_ACCESS_DENIED',
        message: 'Security Violation: You are not authorized to access this tenant.',
        status: 403
      };
    }
  } else {
    // Default to primary admin membership or first available membership
    selectedMembership = memberships.find(m => m.is_primary_admin === 1) || memberships[0];
  }

  // Step 6: Verify Tenant Lifecycle Status
  if (selectedMembership.tenant_status === 'suspended') {
    return {
      ok: false,
      error: 'TENANT_SUSPENDED',
      message: 'This company subscription is suspended. Access is restricted.',
      status: 403
    };
  }

  if (selectedMembership.tenant_status === 'cancelled') {
    return {
      ok: false,
      error: 'TENANT_CANCELLED',
      message: 'This company account has been cancelled.',
      status: 403
    };
  }

  // Step 7: Parse Permissions & Role
  let permissions = [];
  try {
    permissions = selectedMembership.permissions ? JSON.parse(selectedMembership.permissions) : [];
  } catch (e) {
    permissions = [];
  }

  // Step 8: Construct Immutable Server-Side Tenant Context
  const tenantContext = Object.freeze({
    tenantId: selectedMembership.tenant_id,
    companyName: selectedMembership.company_name,
    companyCode: selectedMembership.company_code,
    role: selectedMembership.role,
    isPrimaryAdmin: selectedMembership.is_primary_admin === 1,
    permissions: Object.freeze(permissions)
  });

  return {
    ok: true,
    tenantContext,
    availableTenants: memberships.map(m => ({
      tenantId: m.tenant_id,
      companyName: m.company_name,
      companyCode: m.company_code,
      role: m.role
    }))
  };
}

module.exports = {
  resolveTenantContext
};
