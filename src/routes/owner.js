// Platform Owner Routes (/api/v1/owner/*)
// Strictly guarded by requirePlatformOwner (Phase 2.1 Hardened)
'use strict';

const { uuidv4, hashPassword, hashSha256 } = require('../lib/crypto');
const { query, queryOne, execute, batch } = require('../lib/db');
const { logAudit } = require('../lib/audit');
const { validateOnboardingPayload } = require('../lib/validation');
const { calculateEstimatedBilling } = require('../lib/pricing');
const { ONBOARDING_CATALOG } = require('../lib/onboarding_config');

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function handleGetOnboardingConfig() {
  return jsonRes({ ok: true, config: ONBOARDING_CATALOG }, 200);
}

async function handleListTenants(req, env) {
  const url = new URL(req.url);
  const q = (url.searchParams.get('q') || '').trim().toLowerCase();
  const statusFilter = (url.searchParams.get('status') || '').trim().toLowerCase();

  let sql = `
    SELECT t.id, t.company_name, t.legal_name, t.company_code, t.company_type, t.industry,
           t.gst_number, t.pan_number, t.city, t.state, t.country,
           t.contact_person, t.contact_email, t.contact_phone, t.status, t.onboarding_status, t.created_at,
           sl.purchased_employees, sl.used_employees, sl.purchased_users, sl.used_users,
           cc.currency, cc.billing_cycle, cc.estimated_total_recurring_minor,
           sc.subscription_name, sc.status AS subscription_status,
           ac.email AS admin_contact_email, ac.invitation_status AS admin_invitation_status
    FROM tenants t
    LEFT JOIN seat_limits sl ON t.id = sl.tenant_id
    LEFT JOIN tenant_commercial_configurations cc ON t.id = cc.tenant_id
    LEFT JOIN tenant_subscription_configurations sc ON t.id = sc.tenant_id
    LEFT JOIN tenant_admin_contacts ac ON t.id = ac.tenant_id
    WHERE t.deleted_at IS NULL
  `;
  const params = [];

  if (statusFilter && statusFilter !== 'all') {
    sql += ` AND LOWER(t.status) = ?`;
    params.push(statusFilter);
  }

  if (q) {
    sql += ` AND (LOWER(t.company_name) LIKE ? OR LOWER(t.company_code) LIKE ? OR LOWER(COALESCE(t.gst_number, '')) LIKE ? OR LOWER(t.contact_email) LIKE ?)`;
    const pattern = `%${q}%`;
    params.push(pattern, pattern, pattern, pattern);
  }

  sql += ` ORDER BY t.created_at DESC`;

  const tenants = await query(env.DB, sql, params);

  return jsonRes({ ok: true, count: tenants.length, tenants }, 200);
}

async function loadTenantBundle(db, tenantId) {
  const tenant = await queryOne(db, `SELECT * FROM tenants WHERE id = ? AND deleted_at IS NULL`, [tenantId]);
  if (!tenant) return null;

  const [settings, limits, commercial, subscription, products, modules, adminContact, onboarding, auditLogs] = await Promise.all([
    queryOne(db, 'SELECT * FROM tenant_settings WHERE tenant_id = ?', [tenantId]),
    queryOne(db, 'SELECT * FROM seat_limits WHERE tenant_id = ?', [tenantId]),
    queryOne(db, 'SELECT * FROM tenant_commercial_configurations WHERE tenant_id = ?', [tenantId]),
    queryOne(db, 'SELECT * FROM tenant_subscription_configurations WHERE tenant_id = ?', [tenantId]),
    query(db, 'SELECT * FROM tenant_product_access WHERE tenant_id = ?', [tenantId]),
    query(db, 'SELECT * FROM tenant_module_access WHERE tenant_id = ?', [tenantId]),
    queryOne(db, 'SELECT * FROM tenant_admin_contacts WHERE tenant_id = ?', [tenantId]),
    queryOne(db, 'SELECT * FROM tenant_onboarding_records WHERE tenant_id = ?', [tenantId]),
    query(db, 'SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 20', [tenantId])
  ]);

  return { tenant, settings, limits, commercial, subscription, products, modules, adminContact, onboarding, auditLogs };
}

async function handleGetTenantById(req, env, tenantId) {
  const bundle = await loadTenantBundle(env.DB, tenantId);
  if (!bundle) {
    return jsonRes({ error: 'NOT_FOUND', message: 'Company tenant not found.' }, 404);
  }
  return jsonRes({ ok: true, ...bundle }, 200);
}

const TENANT_STATUS_MAP = {
  draft: 'trial',
  pending_activation: 'pending_payment',
  trial: 'trial',
  active: 'active',
  suspended: 'suspended',
  expired: 'cancelled'
};

// Phase 2 Full Atomic Company Onboarding + Legacy Phase 1 Fixture Compatibility
async function handleCreateTenant(req, env, user) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return jsonRes({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }, 400);
  }

  // Legacy flat fixture mode used ONLY by Phase 1 isolation test scaffolding (non-wizard)
  if (!body.company && body.companyName) {
    return await handleLegacyFixtureTenantCreate(req, env, user, body);
  }

  const isDraft = body.onboardingState === 'draft';
  const idempotencyKey = req.headers.get('x-idempotency-key') || body.idempotencyKey || null;

  // 1. Server-Side Validation & Normalization FIRST (so we hash normalized payload)
  const { valid, errors, normalized } = validateOnboardingPayload(body, { isDraft });
  if (!valid) {
    return jsonRes({
      error: 'VALIDATION_ERROR',
      message: 'Please fix the highlighted validation errors.',
      errors
    }, 400);
  }

  // 2. Server-Side Authoritative Idempotency Request Hash
  const requestHash = idempotencyKey ? await hashSha256(JSON.stringify({ isDraft, normalized })) : null;

  if (idempotencyKey) {
    const existingOnboard = await queryOne(
      env.DB,
      'SELECT tenant_id, request_hash FROM tenant_onboarding_records WHERE idempotency_key = ?',
      [idempotencyKey]
    );
    if (existingOnboard) {
      if (existingOnboard.request_hash && existingOnboard.request_hash !== requestHash) {
        return jsonRes({
          error: 'IDEMPOTENCY_KEY_REUSED',
          message: 'This idempotency key has already been used with a different request payload.'
        }, 422);
      }
      const existingTenant = await queryOne(env.DB, 'SELECT id, company_name, company_code, status FROM tenants WHERE id = ?', [existingOnboard.tenant_id]);
      return jsonRes({
        ok: true,
        idempotentReplay: true,
        message: 'Tenant already created for this idempotency key.',
        tenant: existingTenant
      }, 200);
    }
  }

  const { company, commercial, limits, subscription, adminContact, documents, products, modules } = normalized;

  // 3. Duplicate Protection Pre-Checks (Backed by DB Unique Indexes)
  const existingCode = await queryOne(
    env.DB,
    'SELECT id FROM tenants WHERE company_code = ? AND deleted_at IS NULL',
    [company.companyCode]
  );
  if (existingCode) {
    return jsonRes({
      error: 'DUPLICATE_COMPANY_CODE',
      message: `Company code '${company.companyCode}' is already registered.`,
      errors: { companyCode: `Company code '${company.companyCode}' already exists.` }
    }, 409);
  }

  if (company.gstNumber) {
    const existingGst = await queryOne(
      env.DB,
      'SELECT id, company_name FROM tenants WHERE UPPER(TRIM(gst_number)) = ? AND deleted_at IS NULL',
      [company.gstNumber]
    );
    if (existingGst) {
      return jsonRes({
        error: 'DUPLICATE_GSTIN',
        message: `GSTIN '${company.gstNumber}' is already registered to ${existingGst.company_name}.`,
        errors: { gstNumber: `GSTIN already registered to ${existingGst.company_name}.` }
      }, 409);
    }
  }

  if (!body.allowDuplicateName) {
    const existingName = await queryOne(
      env.DB,
      'SELECT id FROM tenants WHERE LOWER(company_name) = LOWER(?) AND deleted_at IS NULL',
      [company.companyName]
    );
    if (existingName) {
      return jsonRes({
        error: 'DUPLICATE_COMPANY_NAME',
        message: `A company named '${company.companyName}' already exists. Set allowDuplicateName if intentional.`,
        errors: { companyName: `A company with name '${company.companyName}' already exists.` }
      }, 409);
    }
  }

  // 4. Server-Side Integer Minor-Unit Pricing Calculation
  let billingCalc;
  try {
    billingCalc = calculateEstimatedBilling(commercial);
  } catch (calcErr) {
    return jsonRes({ error: 'INVALID_PRICING', message: calcErr.message }, 400);
  }

  const tenantId = uuidv4();
  const tenantStatus = isDraft ? 'trial' : (TENANT_STATUS_MAP[subscription.status] || 'active');

  // 5. Build Atomic D1 Batch Transaction
  const statements = [
    {
      sql: `INSERT INTO tenants (
              id, company_name, legal_name, company_code, company_type, gst_number, pan_number,
              cin_number, udyam_number, industry, website, address_line1, billing_address,
              city, state, country, pincode, contact_person, contact_designation,
              contact_email, contact_phone, alternate_phone, internal_notes,
              status, onboarding_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      params: [
        tenantId, company.companyName, company.legalName, company.companyCode, company.companyType || null,
        company.gstNumber || null, company.panNumber || null, company.cinNumber || null, company.udyamNumber || null,
        company.industry || null, company.website || null, company.registeredAddress || null, company.billingAddress || null,
        company.city || null, company.state || null, company.country, company.pincode || null,
        company.contactPerson || adminContact.fullName || 'Pending', company.contactDesignation || null,
        company.primaryEmail || adminContact.email || 'pending@example.com', company.primaryMobile || adminContact.mobile || '0000000000',
        company.alternateMobile || null, company.internalNotes || null,
        tenantStatus, isDraft ? 'draft' : 'completed'
      ]
    },
    {
      sql: `INSERT INTO tenant_settings (tenant_id, timezone, date_format, currency, updated_at)
            VALUES (?, 'Asia/Kolkata', 'DD/MM/YYYY', ?, CURRENT_TIMESTAMP)`,
      params: [tenantId, billingCalc.currency]
    },
    {
      sql: `INSERT INTO seat_limits (
              tenant_id, purchased_employees, used_employees, purchased_users, used_users,
              exclude_admin_from_billable, storage_limit_gb, billable_employees_limit,
              billable_users_limit, max_admins, additional_seat_policy, seat_request_enabled,
              version, updated_at
            ) VALUES (?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)`,
      params: [
        tenantId, limits.purchasedEmployees, limits.purchasedUsers, limits.excludeAdminFromBillable,
        limits.storageLimitGb, limits.billableEmployeesLimit, limits.billableUsersLimit,
        limits.maxAdmins, limits.additionalSeatPolicy, limits.seatRequestEnabled
      ]
    },
    {
      sql: `INSERT INTO tenant_commercial_configurations (
              id, tenant_id, currency, employee_billing_method, purchased_employee_limit, billable_employees,
              per_employee_rate_minor, purchased_user_limit, billable_login_users, per_user_rate_minor,
              admin_exclusion_enabled, monthly_base_fee_minor, additional_charges_minor, setup_fee_minor,
              discount_type, discount_value, billing_cycle, custom_cycle_days,
              subscription_start_date, renewal_date, billing_start_date, grace_period_days, payment_terms,
              gst_enabled, gst_rate_bps, tax_type,
              estimated_employee_charges_minor, estimated_user_charges_minor, estimated_discount_minor,
              estimated_taxable_amount_minor, estimated_gst_amount_minor, estimated_total_recurring_minor,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      params: [
        uuidv4(), tenantId, billingCalc.currency, commercial.employeeBillingMethod,
        commercial.purchasedEmployeeLimit, commercial.billableEmployees, billingCalc.perEmployeeRateMinor,
        commercial.purchasedUserLimit, commercial.billableLoginUsers, billingCalc.perUserRateMinor,
        commercial.adminExclusionEnabled ? 1 : 0, billingCalc.monthlyBaseFeeMinor,
        billingCalc.additionalChargesMinor, billingCalc.setupFeeMinor,
        commercial.discountType, billingCalc.discountValueStored, commercial.billingCycle,
        commercial.customCycleDays, commercial.subscriptionStartDate, commercial.renewalDate,
        commercial.billingStartDate, commercial.gracePeriodDays, commercial.paymentTerms,
        commercial.gstEnabled ? 1 : 0, billingCalc.gstRateBps, commercial.taxType,
        billingCalc.employeeChargesMinor, billingCalc.userChargesMinor, billingCalc.discountMinor,
        billingCalc.taxableAmountMinor, billingCalc.gstAmountMinor, billingCalc.totalRecurringMinor
      ]
    },
    {
      sql: `INSERT INTO tenant_subscription_configurations (
              id, tenant_id, subscription_name, subscription_type, custom_plan_name,
              start_date, renewal_date, billing_cycle, trial_enabled, trial_start_date, trial_end_date,
              grace_period_days, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      params: [
        uuidv4(), tenantId, subscription.subscriptionName, subscription.subscriptionType,
        subscription.customPlanName, subscription.startDate, subscription.renewalDate,
        subscription.billingCycle, subscription.trialEnabled, subscription.trialStartDate,
        subscription.trialEndDate, subscription.gracePeriodDays, subscription.status
      ]
    },
    {
      sql: `INSERT INTO tenant_admin_contacts (
              id, tenant_id, full_name, email, mobile, designation, invitation_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'pending_phase_3', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      params: [
        uuidv4(), tenantId,
        adminContact.fullName || company.contactPerson || 'Pending Admin',
        adminContact.email || company.primaryEmail || 'pending@example.com',
        adminContact.mobile || company.primaryMobile || '0000000000',
        adminContact.designation || 'Company Admin'
      ]
    },
    {
      sql: `INSERT INTO tenant_onboarding_records (
              id, tenant_id, idempotency_key, request_hash, onboarding_state, agreement_required, agreement_status,
              agreement_date, contract_start_date, contract_end_date, document_categories_json,
              document_notes, created_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      params: [
        uuidv4(), tenantId, idempotencyKey, requestHash, isDraft ? 'draft' : 'completed',
        documents.agreementRequired ? 1 : 0, documents.agreementStatus,
        documents.agreementDate, documents.contractStartDate, documents.contractEndDate,
        JSON.stringify(documents.categories), documents.notes || null, user.id
      ]
    }
  ];

  for (const prod of products) {
    if (!prod || !prod.productKey) continue;
    statements.push({
      sql: `INSERT INTO tenant_product_access (id, tenant_id, product_key, is_enabled, config_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      params: [uuidv4(), tenantId, String(prod.productKey), prod.isEnabled ? 1 : 0, prod.config ? JSON.stringify(prod.config) : null]
    });
  }

  for (const mod of modules) {
    if (!mod || !mod.productKey || !mod.moduleKey) continue;
    statements.push({
      sql: `INSERT INTO tenant_module_access (id, tenant_id, product_key, module_key, is_enabled, module_limit, feature_flags_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      params: [
        uuidv4(), tenantId, String(mod.productKey), String(mod.moduleKey),
        mod.isEnabled ? 1 : 0, mod.moduleLimit != null ? Number(mod.moduleLimit) : null,
        mod.featureFlags ? JSON.stringify(mod.featureFlags) : null
      ]
    });
  }

  statements.push({
    sql: `INSERT INTO audit_logs (
            id, tenant_id, actor_id, actor_email, action, entity_type, entity_id,
            new_values, ip_address, created_at
          ) VALUES (?, ?, ?, ?, ?, 'tenants', ?, ?, ?, CURRENT_TIMESTAMP)`,
    params: [
      uuidv4(), tenantId, user.id, user.email,
      isDraft ? 'TENANT_ONBOARDING_DRAFT_SAVED' : 'TENANT_ONBOARDED',
      tenantId,
      JSON.stringify({
        companyName: company.companyName,
        companyCode: company.companyCode,
        currency: billingCalc.currency,
        estimatedTotalRecurringMinor: billingCalc.totalRecurringMinor,
        purchasedEmployees: limits.purchasedEmployees,
        purchasedUsers: limits.purchasedUsers,
        adminInvitationStatus: 'pending_phase_3'
      }),
      req.headers.get('cf-connecting-ip') || '127.0.0.1'
    ]
  });

  try {
    await batch(env.DB, statements);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes('UNIQUE constraint failed') || msg.includes('SQLITE_CONSTRAINT_UNIQUE')) {
      if (idempotencyKey) {
        const winner = await queryOne(env.DB, 'SELECT tenant_id, request_hash FROM tenant_onboarding_records WHERE idempotency_key = ?', [idempotencyKey]);
        if (winner) {
          if (winner.request_hash && winner.request_hash !== requestHash) {
            return jsonRes({ error: 'IDEMPOTENCY_KEY_REUSED', message: 'This idempotency key has already been used with a different request payload.' }, 422);
          }
          const winTenant = await queryOne(env.DB, 'SELECT id, company_name, company_code, status FROM tenants WHERE id = ?', [winner.tenant_id]);
          return jsonRes({ ok: true, idempotentReplay: true, message: 'Tenant already created for this idempotency key.', tenant: winTenant }, 200);
        }
      }
      if (msg.includes('gst_number') || msg.includes('idx_tenants_gst_unique')) {
        return jsonRes({ error: 'DUPLICATE_GSTIN', message: `GSTIN '${company.gstNumber}' is already registered.` }, 409);
      }
      if (msg.includes('company_code')) {
        return jsonRes({ error: 'DUPLICATE_COMPANY_CODE', message: `Company code '${company.companyCode}' is already registered.` }, 409);
      }
      return jsonRes({ error: 'DUPLICATE_RECORD', message: 'A duplicate company record already exists.' }, 409);
    }
    throw err;
  }

  return jsonRes({
    ok: true,
    message: isDraft ? 'Company onboarding draft saved.' : 'Company onboarded successfully. Admin invitation pending Phase 3.',
    tenant: {
      id: tenantId,
      companyName: company.companyName,
      companyCode: company.companyCode,
      status: tenantStatus,
      onboardingStatus: isDraft ? 'draft' : 'completed',
      estimatedBilling: billingCalc,
      adminInvitationStatus: 'pending_phase_3'
    }
  }, 201);
}

// PUT /api/v1/owner/tenants/:tenantId (Full Atomic Update with Preservation & Old-Value Audit)
async function handleUpdateTenant(req, env, user, tenantId) {
  const existing = await loadTenantBundle(env.DB, tenantId);
  if (!existing) {
    return jsonRes({ error: 'NOT_FOUND', message: 'Tenant not found.' }, 404);
  }

  let body;
  try {
    body = await req.json();
  } catch (e) {
    return jsonRes({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }, 400);
  }

  const isDraft = body.onboardingState !== undefined ? (body.onboardingState === 'draft') : (existing.tenant.onboarding_status === 'draft');
  const { valid, errors, normalized } = validateOnboardingPayload(body, { isDraft, existing });
  if (!valid) {
    return jsonRes({ error: 'VALIDATION_ERROR', message: 'Validation failed.', errors }, 400);
  }

  const { company, commercial, limits, subscription, adminContact, documents, products, modules } = normalized;

  // P2-06: Reject reducing purchased limits below active usage cleanly with 409 Conflict
  const usedEmployees = existing.limits ? existing.limits.used_employees : 0;
  const usedUsers = existing.limits ? existing.limits.used_users : 0;
  if (limits.purchasedEmployees < usedEmployees || limits.purchasedUsers < usedUsers) {
    return jsonRes({
      error: 'LIMIT_BELOW_CURRENT_USAGE',
      message: `Cannot reduce purchased limits below active usage (Employees: ${usedEmployees} used vs ${limits.purchasedEmployees} requested; Users: ${usedUsers} used vs ${limits.purchasedUsers} requested).`,
      currentUsage: { usedEmployees, usedUsers }
    }, 409);
  }

  if (company.companyCode !== existing.tenant.company_code) {
    const codeCollision = await queryOne(env.DB, 'SELECT id FROM tenants WHERE company_code = ? AND id != ? AND deleted_at IS NULL', [company.companyCode, tenantId]);
    if (codeCollision) {
      return jsonRes({ error: 'DUPLICATE_COMPANY_CODE', message: `Company code '${company.companyCode}' is already taken.` }, 409);
    }
  }

  if (company.gstNumber && company.gstNumber !== existing.tenant.gst_number) {
    const gstCollision = await queryOne(env.DB, 'SELECT id FROM tenants WHERE UPPER(TRIM(gst_number)) = ? AND id != ? AND deleted_at IS NULL', [company.gstNumber, tenantId]);
    if (gstCollision) {
      return jsonRes({ error: 'DUPLICATE_GSTIN', message: `GSTIN '${company.gstNumber}' is already registered.` }, 409);
    }
  }

  let billingCalc;
  try {
    billingCalc = calculateEstimatedBilling(commercial);
  } catch (calcErr) {
    return jsonRes({ error: 'INVALID_PRICING', message: calcErr.message }, 400);
  }

  const updatedTenantStatus = isDraft ? 'trial' : (TENANT_STATUS_MAP[subscription.status] || existing.tenant.status);

  // P2-10: Capture non-sensitive before/after values for audit trail
  const oldAuditValues = {
    companyName: existing.tenant.company_name,
    companyCode: existing.tenant.company_code,
    status: existing.tenant.status,
    currency: existing.settings ? existing.settings.currency : 'INR',
    purchasedEmployees: existing.limits ? existing.limits.purchased_employees : null,
    purchasedUsers: existing.limits ? existing.limits.purchased_users : null,
    estimatedTotalRecurringMinor: existing.commercial ? existing.commercial.estimated_total_recurring_minor : null,
    subscriptionName: existing.subscription ? existing.subscription.subscription_name : null,
    subscriptionStatus: existing.subscription ? existing.subscription.status : null
  };

  const newAuditValues = {
    companyName: company.companyName,
    companyCode: company.companyCode,
    status: updatedTenantStatus,
    currency: billingCalc.currency,
    purchasedEmployees: limits.purchasedEmployees,
    purchasedUsers: limits.purchasedUsers,
    estimatedTotalRecurringMinor: billingCalc.totalRecurringMinor,
    subscriptionName: subscription.subscriptionName,
    subscriptionStatus: subscription.status
  };

  const statements = [
    {
      sql: `UPDATE tenants SET
              company_name = ?, legal_name = ?, company_code = ?, company_type = ?, gst_number = ?,
              pan_number = ?, cin_number = ?, udyam_number = ?, industry = ?, website = ?,
              address_line1 = ?, billing_address = ?, city = ?, state = ?, country = ?, pincode = ?,
              contact_person = ?, contact_designation = ?, contact_email = ?, contact_phone = ?,
              alternate_phone = ?, internal_notes = ?, status = ?, onboarding_status = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?`,
      params: [
        company.companyName, company.legalName, company.companyCode, company.companyType || null,
        company.gstNumber || null, company.panNumber || null, company.cinNumber || null, company.udyamNumber || null,
        company.industry || null, company.website || null, company.registeredAddress || null, company.billingAddress || null,
        company.city || null, company.state || null, company.country, company.pincode || null,
        company.contactPerson, company.contactDesignation || null, company.primaryEmail, company.primaryMobile,
        company.alternateMobile || null, company.internalNotes || null, updatedTenantStatus, isDraft ? 'draft' : 'completed', tenantId
      ]
    },
    {
      sql: `UPDATE tenant_settings SET currency = ?, updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ?`,
      params: [billingCalc.currency, tenantId]
    },
    {
      sql: `UPDATE seat_limits SET
              purchased_employees = ?, purchased_users = ?, exclude_admin_from_billable = ?,
              storage_limit_gb = ?, billable_employees_limit = ?, billable_users_limit = ?,
              max_admins = ?, additional_seat_policy = ?, seat_request_enabled = ?,
              version = version + 1, updated_at = CURRENT_TIMESTAMP
            WHERE tenant_id = ?`,
      params: [
        limits.purchasedEmployees, limits.purchasedUsers, limits.excludeAdminFromBillable,
        limits.storageLimitGb, limits.billableEmployeesLimit, limits.billableUsersLimit,
        limits.maxAdmins, limits.additionalSeatPolicy, limits.seatRequestEnabled, tenantId
      ]
    },
    {
      sql: `UPDATE tenant_commercial_configurations SET
              currency = ?, employee_billing_method = ?, purchased_employee_limit = ?, billable_employees = ?,
              per_employee_rate_minor = ?, purchased_user_limit = ?, billable_login_users = ?, per_user_rate_minor = ?,
              admin_exclusion_enabled = ?, monthly_base_fee_minor = ?, additional_charges_minor = ?, setup_fee_minor = ?,
              discount_type = ?, discount_value = ?, billing_cycle = ?, custom_cycle_days = ?,
              subscription_start_date = ?, renewal_date = ?, billing_start_date = ?, grace_period_days = ?, payment_terms = ?,
              gst_enabled = ?, gst_rate_bps = ?, tax_type = ?,
              estimated_employee_charges_minor = ?, estimated_user_charges_minor = ?, estimated_discount_minor = ?,
              estimated_taxable_amount_minor = ?, estimated_gst_amount_minor = ?, estimated_total_recurring_minor = ?,
              updated_at = CURRENT_TIMESTAMP
            WHERE tenant_id = ?`,
      params: [
        billingCalc.currency, commercial.employeeBillingMethod, commercial.purchasedEmployeeLimit, commercial.billableEmployees,
        billingCalc.perEmployeeRateMinor, commercial.purchasedUserLimit, commercial.billableLoginUsers, billingCalc.perUserRateMinor,
        commercial.adminExclusionEnabled ? 1 : 0, billingCalc.monthlyBaseFeeMinor, billingCalc.additionalChargesMinor, billingCalc.setupFeeMinor,
        commercial.discountType, billingCalc.discountValueStored, commercial.billingCycle, commercial.customCycleDays,
        commercial.subscriptionStartDate, commercial.renewalDate, commercial.billingStartDate, commercial.gracePeriodDays, commercial.paymentTerms,
        commercial.gstEnabled ? 1 : 0, billingCalc.gstRateBps, commercial.taxType,
        billingCalc.employeeChargesMinor, billingCalc.userChargesMinor, billingCalc.discountMinor,
        billingCalc.taxableAmountMinor, billingCalc.gstAmountMinor, billingCalc.totalRecurringMinor, tenantId
      ]
    },
    {
      sql: `UPDATE tenant_subscription_configurations SET
              subscription_name = ?, subscription_type = ?, custom_plan_name = ?,
              start_date = ?, renewal_date = ?, billing_cycle = ?, trial_enabled = ?,
              trial_start_date = ?, trial_end_date = ?, grace_period_days = ?, status = ?,
              updated_at = CURRENT_TIMESTAMP
            WHERE tenant_id = ?`,
      params: [
        subscription.subscriptionName, subscription.subscriptionType, subscription.customPlanName,
        subscription.startDate, subscription.renewalDate, subscription.billingCycle, subscription.trialEnabled,
        subscription.trialStartDate, subscription.trialEndDate, subscription.gracePeriodDays, subscription.status, tenantId
      ]
    },
    {
      sql: `UPDATE tenant_admin_contacts SET
              full_name = ?, email = ?, mobile = ?, designation = ?, updated_at = CURRENT_TIMESTAMP
            WHERE tenant_id = ?`,
      params: [adminContact.fullName, adminContact.email, adminContact.mobile, adminContact.designation, tenantId]
    },
    {
      sql: `UPDATE tenant_onboarding_records SET
              onboarding_state = ?, agreement_required = ?, agreement_status = ?, agreement_date = ?,
              contract_start_date = ?, contract_end_date = ?, document_categories_json = ?, document_notes = ?,
              updated_at = CURRENT_TIMESTAMP
            WHERE tenant_id = ?`,
      params: [
        isDraft ? 'draft' : 'completed', documents.agreementRequired ? 1 : 0, documents.agreementStatus,
        documents.agreementDate, documents.contractStartDate, documents.contractEndDate,
        JSON.stringify(documents.categories), documents.notes || null, tenantId
      ]
    }
  ];

  for (const prod of products) {
    if (!prod || !prod.productKey) continue;
    statements.push({
      sql: `INSERT INTO tenant_product_access (id, tenant_id, product_key, is_enabled, config_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT(tenant_id, product_key) DO UPDATE SET is_enabled = excluded.is_enabled, config_json = excluded.config_json, updated_at = CURRENT_TIMESTAMP`,
      params: [uuidv4(), tenantId, String(prod.productKey), prod.isEnabled ? 1 : 0, prod.config ? JSON.stringify(prod.config) : null]
    });
  }

  for (const mod of modules) {
    if (!mod || !mod.productKey || !mod.moduleKey) continue;
    statements.push({
      sql: `INSERT INTO tenant_module_access (id, tenant_id, product_key, module_key, is_enabled, module_limit, feature_flags_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT(tenant_id, product_key, module_key) DO UPDATE SET is_enabled = excluded.is_enabled, module_limit = excluded.module_limit, feature_flags_json = excluded.feature_flags_json, updated_at = CURRENT_TIMESTAMP`,
      params: [uuidv4(), tenantId, String(mod.productKey), String(mod.moduleKey), mod.isEnabled ? 1 : 0, mod.moduleLimit != null ? Number(mod.moduleLimit) : null, mod.featureFlags ? JSON.stringify(mod.featureFlags) : null]
    });
  }

  statements.push({
    sql: `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_email, action, entity_type, entity_id, old_values, new_values, ip_address, created_at)
          VALUES (?, ?, ?, ?, 'TENANT_UPDATED', 'tenants', ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    params: [
      uuidv4(), tenantId, user.id, user.email, tenantId,
      JSON.stringify(oldAuditValues), JSON.stringify(newAuditValues),
      req.headers.get('cf-connecting-ip') || '127.0.0.1'
    ]
  });

  try {
    await batch(env.DB, statements);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes('CHECK constraint failed') || msg.includes('SQLITE_CONSTRAINT_CHECK')) {
      return jsonRes({ error: 'LIMIT_BELOW_CURRENT_USAGE', message: 'Cannot reduce purchased limits below active usage.' }, 409);
    }
    if (msg.includes('UNIQUE constraint failed') || msg.includes('SQLITE_CONSTRAINT_UNIQUE')) {
      if (msg.includes('gst_number') || msg.includes('idx_tenants_gst_unique')) {
        return jsonRes({ error: 'DUPLICATE_GSTIN', message: `GSTIN '${company.gstNumber}' is already registered.` }, 409);
      }
      if (msg.includes('company_code')) {
        return jsonRes({ error: 'DUPLICATE_COMPANY_CODE', message: `Company code '${company.companyCode}' is already registered.` }, 409);
      }
      return jsonRes({ error: 'DUPLICATE_RECORD', message: 'Duplicate record constraint violated.' }, 409);
    }
    throw err;
  }

  return jsonRes({
    ok: true,
    message: 'Tenant updated successfully.',
    tenantId,
    estimatedBilling: billingCalc
  }, 200);
}

// Legacy flat fixture mode kept ONLY for Phase 1 automated test suite compatibility
async function handleLegacyFixtureTenantCreate(req, env, user, body) {
  const {
    companyName, legalName = null, companyCode, contactPerson, contactEmail,
    contactPhone = '', gstNumber = null, panNumber = null,
    purchasedEmployees = 50, purchasedUsers = 10, adminPassword = null
  } = body;

  if (!companyName || !companyCode || !contactPerson || !contactEmail) {
    return jsonRes({ error: 'MISSING_FIELDS', message: 'companyName, companyCode, contactPerson, and contactEmail are required.' }, 400);
  }

  const cleanCode = companyCode.trim().toUpperCase();
  const cleanEmail = contactEmail.trim().toLowerCase();

  const existingCode = await queryOne(env.DB, 'SELECT id FROM tenants WHERE company_code = ? AND deleted_at IS NULL', [cleanCode]);
  if (existingCode) {
    return jsonRes({ error: 'CODE_EXISTS', message: `Company code '${cleanCode}' is already taken.` }, 409);
  }

  const tenantId = uuidv4();
  await execute(
    env.DB,
    `INSERT INTO tenants (id, company_name, legal_name, company_code, gst_number, pan_number, contact_person, contact_email, contact_phone, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [tenantId, companyName, legalName, cleanCode, gstNumber, panNumber, contactPerson, cleanEmail, contactPhone]
  );

  await execute(env.DB, `INSERT INTO tenant_settings (tenant_id, timezone, currency, updated_at) VALUES (?, 'Asia/Kolkata', 'INR', CURRENT_TIMESTAMP)`, [tenantId]);
  await execute(
    env.DB,
    `INSERT INTO seat_limits (tenant_id, purchased_employees, used_employees, purchased_users, used_users, exclude_admin_from_billable, version, updated_at)
     VALUES (?, ?, 0, ?, 1, 1, 1, CURRENT_TIMESTAMP)`,
    [tenantId, Number(purchasedEmployees) || 50, Number(purchasedUsers) || 10]
  );

  let adminUser = await queryOne(env.DB, 'SELECT id, email FROM platform_users WHERE email = ? AND deleted_at IS NULL', [cleanEmail]);
  if (!adminUser) {
    const adminId = uuidv4();
    const passwordHash = await hashPassword(adminPassword || 'Admin@OneClick2026!');
    await execute(
      env.DB,
      `INSERT INTO platform_users (id, email, password_hash, full_name, is_platform_owner, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [adminId, cleanEmail, passwordHash, contactPerson]
    );
    adminUser = { id: adminId, email: cleanEmail };
  }

  await execute(
    env.DB,
    `INSERT INTO tenant_memberships (id, tenant_id, user_id, role, is_primary_admin, permissions, status, created_at, updated_at)
     VALUES (?, ?, ?, 'company_admin', 1, '["*"]', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [uuidv4(), tenantId, adminUser.id]
  );

  await logAudit(env.DB, {
    tenantId, actorId: user.id, actorEmail: user.email, action: 'TENANT_CREATED', entityType: 'tenants', entityId: tenantId,
    newValues: { companyName, companyCode: cleanCode, purchasedEmployees, purchasedUsers, adminEmail: cleanEmail },
    ipAddress: req.headers.get('cf-connecting-ip') || '127.0.0.1'
  });

  return jsonRes({
    ok: true,
    message: 'Tenant created successfully.',
    tenant: { id: tenantId, companyName, companyCode: cleanCode, contactEmail: cleanEmail, purchasedEmployees: Number(purchasedEmployees) || 50, purchasedUsers: Number(purchasedUsers) || 10, adminUserId: adminUser.id }
  }, 201);
}

async function handleUpdateTenantStatus(req, env, user, tenantId) {
  let body;
  try {
    body = await req.json();
  } catch (e) {
    return jsonRes({ error: 'INVALID_JSON', message: 'Malformed JSON payload.' }, 400);
  }

  const { status, reason = null } = body;
  const allowedStatuses = ['trial', 'active', 'pending_payment', 'overdue', 'grace_period', 'suspended', 'cancelled'];
  if (!status || !allowedStatuses.includes(status)) {
    return jsonRes({ error: 'INVALID_STATUS', message: `Status must be one of: ${allowedStatuses.join(', ')}` }, 400);
  }

  const tenant = await queryOne(env.DB, 'SELECT id, status FROM tenants WHERE id = ?', [tenantId]);
  if (!tenant) return jsonRes({ error: 'NOT_FOUND', message: 'Tenant not found.' }, 404);

  const oldStatus = tenant.status;
  await execute(
    env.DB,
    `UPDATE tenants SET status = ?, suspension_reason = ?, suspended_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [status, reason, status === 'suspended' ? new Date().toISOString() : null, tenantId]
  );

  await logAudit(env.DB, {
    tenantId, actorId: user.id, actorEmail: user.email, action: 'TENANT_STATUS_UPDATED', entityType: 'tenants', entityId: tenantId,
    oldValues: { status: oldStatus }, newValues: { status, reason }
  });

  return jsonRes({ ok: true, message: `Tenant status changed from '${oldStatus}' to '${status}'.`, tenantId, status }, 200);
}

async function handleListAuditLogs(req, env) {
  const logs = await query(env.DB, 'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100');
  return jsonRes({ ok: true, count: logs.length, logs }, 200);
}

module.exports = {
  handleGetOnboardingConfig,
  handleListTenants,
  handleGetTenantById,
  handleCreateTenant,
  handleUpdateTenant,
  handleUpdateTenantStatus,
  handleListAuditLogs
};
