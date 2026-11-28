// Role-Based Access Control (RBAC) Engine
'use strict';

// Platform Owner Guard
function requirePlatformOwner(user) {
  if (!user || !user.isPlatformOwner) {
    return {
      allowed: false,
      error: 'PLATFORM_OWNER_REQUIRED',
      message: 'Access Denied: This operation is restricted to the Global Platform Owner.',
      status: 403
    };
  }
  return { allowed: true };
}

// Tenant Role Guard
function requireRole(tenantContext, allowedRoles = []) {
  if (!tenantContext || !tenantContext.role) {
    return {
      allowed: false,
      error: 'ROLE_REQUIRED',
      message: 'Access Denied: Tenant context is required.',
      status: 403
    };
  }

  // Primary Company Admin always satisfies role checks for their tenant
  if (tenantContext.role === 'company_admin' || allowedRoles.includes(tenantContext.role)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    error: 'INSUFFICIENT_ROLE',
    message: `Access Denied: Requires one of the following roles: [${allowedRoles.join(', ')}]. Your role: ${tenantContext.role}`,
    status: 403
  };
}

// Granular Permission Guard
function requirePermission(tenantContext, requiredPermission) {
  if (!tenantContext) {
    return {
      allowed: false,
      error: 'PERMISSION_DENIED',
      message: 'Access Denied: Tenant context missing.',
      status: 403
    };
  }

  // Company Admin has implicit full tenant permissions
  if (tenantContext.role === 'company_admin') {
    return { allowed: true };
  }

  const hasPerm = tenantContext.permissions && tenantContext.permissions.includes(requiredPermission);
  if (!hasPerm) {
    return {
      allowed: false,
      error: 'PERMISSION_DENIED',
      message: `Access Denied: You do not possess the required permission: '${requiredPermission}'.`,
      status: 403
    };
  }

  return { allowed: true };
}

module.exports = {
  requirePlatformOwner,
  requireRole,
  requirePermission
};
