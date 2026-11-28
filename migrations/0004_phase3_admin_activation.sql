-- Phase 3: Secure Company Admin Activation, Identity, Membership & Rate Limiting
-- Migration: 0004_phase3_admin_activation.sql
-- Additive schema updates reusing tenant_invitations, platform_users, tenant_memberships, seat_limits, and audit_logs.

PRAGMA foreign_keys = ON;

-- 1. Extend tenant_invitations for complete lifecycle, delivery & revocation tracking
ALTER TABLE tenant_invitations ADD COLUMN invitation_type TEXT NOT NULL DEFAULT 'initial_company_admin' CHECK (invitation_type IN ('initial_company_admin', 'member_invite'));
ALTER TABLE tenant_invitations ADD COLUMN full_name TEXT;
ALTER TABLE tenant_invitations ADD COLUMN status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'activated', 'expired', 'revoked', 'superseded'));
ALTER TABLE tenant_invitations ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending', 'sent', 'failed', 'unavailable'));
ALTER TABLE tenant_invitations ADD COLUMN delivery_provider TEXT;
ALTER TABLE tenant_invitations ADD COLUMN delivery_error TEXT;
ALTER TABLE tenant_invitations ADD COLUMN resend_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tenant_invitations ADD COLUMN superseded_at TEXT;
ALTER TABLE tenant_invitations ADD COLUMN superseded_by_invitation_id TEXT REFERENCES tenant_invitations(id);
ALTER TABLE tenant_invitations ADD COLUMN revoked_at TEXT;
ALTER TABLE tenant_invitations ADD COLUMN revoked_by TEXT REFERENCES platform_users(id);
ALTER TABLE tenant_invitations ADD COLUMN revoked_reason TEXT;
ALTER TABLE tenant_invitations ADD COLUMN activated_user_id TEXT REFERENCES platform_users(id);
ALTER TABLE tenant_invitations ADD COLUMN idempotency_key TEXT;
ALTER TABLE tenant_invitations ADD COLUMN request_hash TEXT;
ALTER TABLE tenant_invitations ADD COLUMN updated_at TEXT;

-- 2. Partial unique & lookup indexes guaranteeing at most one active initial admin invitation & one primary admin per tenant
CREATE UNIQUE INDEX IF NOT EXISTS idx_invites_one_active_initial
ON tenant_invitations(tenant_id)
WHERE invitation_type = 'initial_company_admin' AND status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS idx_invites_idem_key
ON tenant_invitations(idempotency_key)
WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invites_tenant_status
ON tenant_invitations(tenant_id, invitation_type, status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_one_primary_admin
ON tenant_memberships(tenant_id)
WHERE role = 'company_admin' AND is_primary_admin = 1 AND deleted_at IS NULL;

-- 3. Persistent D1-backed rate limiting counters (shared across Worker isolates)
CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
