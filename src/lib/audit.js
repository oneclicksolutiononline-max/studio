// Security Audit Logger
// Writes immutable audit events to the audit_logs table
'use strict';

const { uuidv4 } = require('./crypto');
const { execute } = require('./db');

async function logAudit(db, {
  tenantId = null,
  actorId = null,
  actorEmail = null,
  action,
  entityType,
  entityId,
  oldValues = null,
  newValues = null,
  ipAddress = null,
  userAgent = null
}) {
  try {
    const id = uuidv4();
    const sql = `
      INSERT INTO audit_logs (
        id, tenant_id, actor_id, actor_email, action, entity_type, entity_id,
        old_values, new_values, ip_address, user_agent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `;

    const params = [
      id,
      tenantId,
      actorId,
      actorEmail,
      action,
      entityType,
      String(entityId),
      oldValues ? JSON.stringify(oldValues) : null,
      newValues ? JSON.stringify(newValues) : null,
      ipAddress,
      userAgent
    ];

    await execute(db, sql, params);
    return id;
  } catch (err) {
    // Audit log failure should be logged to console but not crash core operations if non-fatal
    console.error('Failed to write audit log:', err);
    return null;
  }
}

module.exports = {
  logAudit
};
