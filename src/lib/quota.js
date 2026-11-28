// Atomic Quota & Seat Limit Engine (SEC-04 Hardened)
// Eliminates race conditions and partial-failure inconsistencies via D1 batch transactions + CHECK constraints
'use strict';

const { queryOne, execute, batch } = require('./db');

// Atomically reserves one employee seat within purchased limits (standalone check)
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

// Atomically reserves an employee seat AND executes dependent SQL statements in one D1 batch transaction.
// Relies on CHECK (used_employees <= purchased_employees) in seat_limits so any quota overrun
// or downstream SQL failure rolls back the entire transaction atomically.
async function executeWithEmployeeQuota(db, tenantId, dependentStatements = []) {
  const reserveStmt = {
    sql: `
      UPDATE seat_limits
      SET used_employees = used_employees + 1,
          version = version + 1,
          updated_at = CURRENT_TIMESTAMP
      WHERE tenant_id = ?
    `,
    params: [tenantId]
  };

  try {
    const results = await batch(db, [reserveStmt, ...dependentStatements]);
    const reserveResult = results[0];
    const changes = reserveResult && reserveResult.meta ? reserveResult.meta.changes : 0;
    if (changes === 0) {
      return { ok: false, error: 'TENANT_QUOTA_NOT_FOUND', message: 'Quota record not found for tenant.' };
    }
    return { ok: true, results };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes('CHECK constraint failed') || msg.includes('SQLITE_CONSTRAINT_CHECK')) {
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
    throw err;
  }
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
  executeWithEmployeeQuota,
  releaseEmployeeSeat,
  reserveUserSeat,
  releaseUserSeat,
  getQuotaStatus
};
