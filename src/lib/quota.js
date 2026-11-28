// Atomic Quota & Seat Limit Engine
// Eliminates race conditions via conditional SQL updates
'use strict';

const { queryOne, execute } = require('./db');

// Atomically reserves one employee seat within purchased limits
async function reserveEmployeeSeat(db, tenantId) {
  const sql = `
    UPDATE seat_limits
    SET used_employees = used_employees + 1,
        version = version + 1,
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = ?
      AND (used_employees + 1) <= purchased_employees
  `;

  const result = await execute(db, sql, [tenantId]);
  
  if (result.changes === 0) {
    const limits = await queryOne(
      db,
      'SELECT purchased_employees, used_employees FROM seat_limits WHERE tenant_id = ?',
      [tenantId]
    );
    return {
      ok: false,
      error: 'QUOTA_EXCEEDED',
      message: 'Purchased employee limit reached. Please request additional seats.',
      purchased: limits ? limits.purchased_employees : 0,
      used: limits ? limits.used_employees : 0
    };
  }

  return { ok: true };
}

// Atomically releases an employee seat (e.g. employee removed or rollback on creation failure)
async function releaseEmployeeSeat(db, tenantId) {
  const sql = `
    UPDATE seat_limits
    SET used_employees = MAX(0, used_employees - 1),
        version = version + 1,
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = ?
  `;

  const result = await execute(db, sql, [tenantId]);
  return { ok: result.changes > 0 };
}

// Atomically reserves one login user seat within purchased user limits
async function reserveUserSeat(db, tenantId) {
  const sql = `
    UPDATE seat_limits
    SET used_users = used_users + 1,
        version = version + 1,
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = ?
      AND (used_users + 1) <= purchased_users
  `;

  const result = await execute(db, sql, [tenantId]);
  
  if (result.changes === 0) {
    const limits = await queryOne(
      db,
      'SELECT purchased_users, used_users FROM seat_limits WHERE tenant_id = ?',
      [tenantId]
    );
    return {
      ok: false,
      error: 'USER_QUOTA_EXCEEDED',
      message: 'Purchased login user limit reached. Please request additional seats.',
      purchased: limits ? limits.purchased_users : 0,
      used: limits ? limits.used_users : 0
    };
  }

  return { ok: true };
}

// Atomically releases a login user seat
async function releaseUserSeat(db, tenantId) {
  const sql = `
    UPDATE seat_limits
    SET used_users = MAX(0, used_users - 1),
        version = version + 1,
        updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = ?
  `;

  const result = await execute(db, sql, [tenantId]);
  return { ok: result.changes > 0 };
}

// Retrieves current live quota status
async function getQuotaStatus(db, tenantId) {
  return await queryOne(
    db,
    `SELECT purchased_employees, used_employees,
            purchased_users, used_users,
            exclude_admin_from_billable, storage_limit_gb, storage_used_bytes
     FROM seat_limits WHERE tenant_id = ?`,
    [tenantId]
  );
}

module.exports = {
  reserveEmployeeSeat,
  releaseEmployeeSeat,
  reserveUserSeat,
  releaseUserSeat,
  getQuotaStatus
};
