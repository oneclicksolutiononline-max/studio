-- Phase 2.1 Remediation Migration: DB-Level GSTIN Uniqueness & Idempotency Request Hash
-- Migration: 0003_phase2_constraints.sql
-- Prerequisite: Before applying to an existing environment, verify zero duplicate non-empty GSTINs exist:
--   SELECT UPPER(TRIM(gst_number)) AS gst, COUNT(*) FROM tenants
--   WHERE gst_number IS NOT NULL AND TRIM(gst_number) != '' AND deleted_at IS NULL
--   GROUP BY UPPER(TRIM(gst_number)) HAVING COUNT(*) > 1;

PRAGMA foreign_keys = ON;

-- P2-04: Database-level partial unique index for normalized non-empty GSTIN values
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_gst_unique
ON tenants(UPPER(TRIM(gst_number)))
WHERE gst_number IS NOT NULL AND TRIM(gst_number) != '' AND deleted_at IS NULL;

-- P2-05: Store SHA-256 hash of normalized request payload for strict idempotency conflict detection
ALTER TABLE tenant_onboarding_records ADD COLUMN request_hash TEXT;
