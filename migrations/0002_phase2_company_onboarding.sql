-- Phase 2 Company Onboarding & Tenant Provisioning Schema Migration
-- Migration: 0002_phase2_company_onboarding.sql
-- Integer minor units (paise/cents) and basis points (bps) are used for all financial values (zero floating-point arithmetic).

PRAGMA foreign_keys = ON;

-- 1. Additive Onboarding Columns on Tenants
ALTER TABLE tenants ADD COLUMN company_type TEXT;
ALTER TABLE tenants ADD COLUMN cin_number TEXT;
ALTER TABLE tenants ADD COLUMN udyam_number TEXT;
ALTER TABLE tenants ADD COLUMN billing_address TEXT;
ALTER TABLE tenants ADD COLUMN contact_designation TEXT;
ALTER TABLE tenants ADD COLUMN alternate_phone TEXT;
ALTER TABLE tenants ADD COLUMN internal_notes TEXT;
ALTER TABLE tenants ADD COLUMN onboarding_status TEXT NOT NULL DEFAULT 'completed';

-- 2. Additive Limit Columns on Seat Limits
ALTER TABLE seat_limits ADD COLUMN billable_employees_limit INTEGER NOT NULL DEFAULT 50;
ALTER TABLE seat_limits ADD COLUMN billable_users_limit INTEGER NOT NULL DEFAULT 10;
ALTER TABLE seat_limits ADD COLUMN max_admins INTEGER NOT NULL DEFAULT 3;
ALTER TABLE seat_limits ADD COLUMN additional_seat_policy TEXT NOT NULL DEFAULT 'approval_required';
ALTER TABLE seat_limits ADD COLUMN seat_request_enabled INTEGER NOT NULL DEFAULT 1;

-- 3. Tenant Commercial Configurations (Integer Minor Units & Basis Points)
CREATE TABLE IF NOT EXISTS tenant_commercial_configurations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
    currency TEXT NOT NULL DEFAULT 'INR',
    employee_billing_method TEXT NOT NULL DEFAULT 'per_employee' CHECK (employee_billing_method IN ('per_employee', 'tiered', 'fixed_included')),
    purchased_employee_limit INTEGER NOT NULL DEFAULT 50,
    billable_employees INTEGER NOT NULL DEFAULT 50,
    per_employee_rate_minor INTEGER NOT NULL DEFAULT 0,
    purchased_user_limit INTEGER NOT NULL DEFAULT 10,
    billable_login_users INTEGER NOT NULL DEFAULT 10,
    per_user_rate_minor INTEGER NOT NULL DEFAULT 0,
    admin_exclusion_enabled INTEGER NOT NULL DEFAULT 1,
    monthly_base_fee_minor INTEGER NOT NULL DEFAULT 0,
    additional_charges_minor INTEGER NOT NULL DEFAULT 0,
    setup_fee_minor INTEGER NOT NULL DEFAULT 0,
    discount_type TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'fixed', 'percentage')),
    discount_value INTEGER NOT NULL DEFAULT 0,
    billing_cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'quarterly', 'half_yearly', 'yearly', 'custom')),
    custom_cycle_days INTEGER,
    subscription_start_date TEXT NOT NULL,
    renewal_date TEXT NOT NULL,
    billing_start_date TEXT NOT NULL,
    grace_period_days INTEGER NOT NULL DEFAULT 7,
    payment_terms TEXT NOT NULL DEFAULT 'Net 15',
    gst_enabled INTEGER NOT NULL DEFAULT 1,
    gst_rate_bps INTEGER NOT NULL DEFAULT 1800,
    tax_type TEXT NOT NULL DEFAULT 'CGST_SGST' CHECK (tax_type IN ('CGST_SGST', 'IGST', 'EXEMPT')),
    estimated_employee_charges_minor INTEGER NOT NULL DEFAULT 0,
    estimated_user_charges_minor INTEGER NOT NULL DEFAULT 0,
    estimated_discount_minor INTEGER NOT NULL DEFAULT 0,
    estimated_taxable_amount_minor INTEGER NOT NULL DEFAULT 0,
    estimated_gst_amount_minor INTEGER NOT NULL DEFAULT 0,
    estimated_total_recurring_minor INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_comm_tenant ON tenant_commercial_configurations(tenant_id);

-- 4. Tenant Subscription Configurations
CREATE TABLE IF NOT EXISTS tenant_subscription_configurations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
    subscription_name TEXT NOT NULL,
    subscription_type TEXT NOT NULL DEFAULT 'custom' CHECK (subscription_type IN ('standard', 'custom', 'enterprise')),
    custom_plan_name TEXT,
    start_date TEXT NOT NULL,
    renewal_date TEXT NOT NULL,
    billing_cycle TEXT NOT NULL DEFAULT 'monthly',
    trial_enabled INTEGER NOT NULL DEFAULT 0,
    trial_start_date TEXT,
    trial_end_date TEXT,
    grace_period_days INTEGER NOT NULL DEFAULT 7,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'pending_activation', 'trial', 'active', 'suspended', 'expired')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_subcfg_tenant ON tenant_subscription_configurations(tenant_id, status);

-- 5. Tenant Product Access
CREATE TABLE IF NOT EXISTS tenant_product_access (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_key TEXT NOT NULL,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    config_json TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(tenant_id, product_key)
);

CREATE INDEX IF NOT EXISTS idx_prod_access_tenant ON tenant_product_access(tenant_id, is_enabled);

-- 6. Tenant Module Access & Feature Flags
CREATE TABLE IF NOT EXISTS tenant_module_access (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_key TEXT NOT NULL,
    module_key TEXT NOT NULL,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    module_limit INTEGER,
    feature_flags_json TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(tenant_id, product_key, module_key)
);

CREATE INDEX IF NOT EXISTS idx_mod_access_tenant ON tenant_module_access(tenant_id, product_key, is_enabled);

-- 7. Tenant Admin Contacts (Onboarding Metadata Only - Activation in Phase 3)
CREATE TABLE IF NOT EXISTS tenant_admin_contacts (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE,
    mobile TEXT NOT NULL,
    designation TEXT,
    invitation_status TEXT NOT NULL DEFAULT 'pending_phase_3' CHECK (invitation_status IN ('pending_phase_3', 'invited', 'accepted')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_admin_contact_tenant ON tenant_admin_contacts(tenant_id);

-- 8. Tenant Onboarding Records & Agreement Metadata (Idempotent)
CREATE TABLE IF NOT EXISTS tenant_onboarding_records (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
    idempotency_key TEXT UNIQUE,
    onboarding_state TEXT NOT NULL DEFAULT 'completed' CHECK (onboarding_state IN ('draft', 'completed')),
    agreement_required INTEGER NOT NULL DEFAULT 1,
    agreement_status TEXT NOT NULL DEFAULT 'pending' CHECK (agreement_status IN ('not_required', 'pending', 'signed', 'verified')),
    agreement_date TEXT,
    contract_start_date TEXT,
    contract_end_date TEXT,
    document_categories_json TEXT,
    document_notes TEXT,
    created_by TEXT NOT NULL REFERENCES platform_users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_onboarding_tenant ON tenant_onboarding_records(tenant_id);
CREATE INDEX IF NOT EXISTS idx_onboarding_idem ON tenant_onboarding_records(idempotency_key);
