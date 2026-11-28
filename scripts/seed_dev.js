// Development-Only Seed Script (A2-06 Hardened)
// - Refuses execution in production or non-development environments
// - Requires explicit development confirmation (DEV_SEED_CONFIRM=true or --confirm-dev)
// - Requires secure OWNER_PASSWORD from environment (never generates or prints secrets)
'use strict';

const { hashPassword, uuidv4 } = require('../src/lib/crypto');

async function generateDevSeedSql(envMap = process.env, argv = process.argv.slice(2)) {
  const nodeEnv = String(envMap.NODE_ENV || '').trim().toLowerCase();
  const workerEnv = String(envMap.ENVIRONMENT || '').trim().toLowerCase();
  const hasProdFlag = argv.includes('--prod') || argv.includes('--production');

  // 1. Fail closed on any production indicator
  if (nodeEnv === 'production' || workerEnv === 'production' || hasProdFlag || envMap.CF_PAGES_BRANCH === 'main') {
    throw new Error('REFUSED: Development seed script cannot run in a production environment.');
  }

  // 2. Require explicit development environment and confirmation
  if (workerEnv !== 'development' || (envMap.DEV_SEED_CONFIRM !== 'true' && !argv.includes('--confirm-dev'))) {
    throw new Error('REFUSED: Set ENVIRONMENT=development and pass DEV_SEED_CONFIRM=true (or --confirm-dev) to confirm development seeding.');
  }

  // 3. Require explicit OWNER_PASSWORD from environment (no fallback, no generation)
  const rawPassword = envMap.OWNER_PASSWORD;
  if (typeof rawPassword !== 'string' || rawPassword.length < 12) {
    throw new Error('REFUSED: OWNER_PASSWORD environment variable (min 12 characters) is required. Refusing to generate fallback credentials.');
  }

  const email = String(envMap.OWNER_EMAIL || 'superadmin@oneclicksolution.online').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw new Error('REFUSED: Invalid OWNER_EMAIL format.');
  }

  const fullName = String(envMap.OWNER_NAME || 'Global Platform Owner').trim();
  const passHash = await hashPassword(rawPassword);
  const id = uuidv4();

  const escSql = v => v.replace(/'/g, "''");
  const sql = `INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)\nVALUES ('${escSql(id)}', '${escSql(email)}', '${escSql(passHash)}', '${escSql(fullName)}', 1, 'active');`;

  return { id, email, sql };
}

if (require.main === module) {
  generateDevSeedSql(process.env, process.argv.slice(2))
    .then(({ id, email, sql }) => {
      console.log(`Generated development seed SQL for Platform Owner: ${email} (id: ${id})`);
      console.log('NOTE: Password is never printed to logs.');
      console.log('\n--- Execute on your LOCAL development D1 database only ---\n');
      console.log(sql);
      console.log('\n--------------------------------------------------------\n');
    })
    .catch(err => {
      console.error(err.message);
      process.exit(1);
    });
}

module.exports = {
  generateDevSeedSql
};
