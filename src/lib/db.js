// Cloudflare D1 Query Helper
// Provides type-safe, parameterized queries and transaction wrappers
'use strict';

class DatabaseError extends Error {
  constructor(message, originalError) {
    super(message);
    this.name = 'DatabaseError';
    this.originalError = originalError;
  }
}

// Executes a query returning all rows
async function query(db, sql, params = []) {
  try {
    const stmt = db.prepare(sql).bind(...params);
    const { results } = await stmt.all();
    return results || [];
  } catch (err) {
    throw new DatabaseError(`Query failed: ${err.message} [SQL: ${sql}]`, err);
  }
}

// Executes a query returning the first matching row or null
async function queryOne(db, sql, params = []) {
  try {
    const stmt = db.prepare(sql).bind(...params);
    const result = await stmt.first();
    return result || null;
  } catch (err) {
    throw new DatabaseError(`QueryOne failed: ${err.message} [SQL: ${sql}]`, err);
  }
}

// Executes an INSERT / UPDATE / DELETE statement, returning { success, changes, lastRowId }
async function execute(db, sql, params = []) {
  try {
    const stmt = db.prepare(sql).bind(...params);
    const result = await stmt.run();
    return {
      success: result.success !== false,
      changes: result.meta ? result.meta.changes : (result.changes || 0),
      lastRowId: result.meta ? result.meta.last_row_id : result.lastRowId
    };
  } catch (err) {
    throw new DatabaseError(`Execute failed: ${err.message} [SQL: ${sql}]`, err);
  }
}

// Executes multiple statements as a batch/transaction
async function batch(db, statements) {
  try {
    const prepared = statements.map(({ sql, params = [] }) => db.prepare(sql).bind(...params));
    return await db.batch(prepared);
  } catch (err) {
    throw new DatabaseError(`Batch execution failed: ${err.message}`, err);
  }
}

module.exports = {
  query,
  queryOne,
  execute,
  batch,
  DatabaseError
};
