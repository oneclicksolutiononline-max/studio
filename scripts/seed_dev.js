// Seed script for development / staging
// Seeds the primary Platform Owner super admin
'use strict';

const { hashPassword } = require('../src/lib/crypto');
const { uuidv4 } = require('../src/lib/crypto');

async function seed() {
  const email = process.env.OWNER_EMAIL || 'superadmin@oneclicksolution.online';
  const rawPassword = process.env.OWNER_PASSWORD || 'Owner@OneClick2026!';
  const fullName = 'Global Platform Owner';

  console.log(`Generating seed credentials for: ${email}`);
  const passHash = await hashPassword(rawPassword);
  const id = uuidv4();

  const sql = `
INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status)
VALUES ('${id}', '${email}', '${passHash}', '${fullName}', 1, 'active');
  `.trim();

  console.log('\n--- Execute the following SQL on your development Cloudflare D1 database: ---\n');
  console.log(sql);
  console.log('\n--------------------------------------------------------------------------\n');
}

seed().catch(console.error);
