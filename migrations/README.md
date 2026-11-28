# Database Migrations Architecture & Phasing

## Migration Phasing Overview

All database migrations for the OneClick SaaS Platform (`oneclick-saas-db`) are version-controlled, forward-compatible, and executed sequentially.

---

### Phase 1: Foundational Schema (Active in `0001_phase1_foundation.sql`)
The following **9 core tables** are active in Phase 1:
1. `platform_users` — Global user identity and secure authentication
2. `system_settings` — Platform-wide configurations and maintenance flags
3. `tenants` — Organization legal entity, code, GST/PAN, contact, lifecycle status
4. `tenant_settings` — Tenant operational preferences, timezone, fiscal year
5. `tenant_memberships` — Unified user-to-tenant mapping with roles and permissions
6. `tenant_invitations` — Single-use cryptographic invite tokens
7. `user_sessions` — Active session tracking and real-time revocation
8. `seat_limits` — Atomic live employee/user quota tracker with version locking
9. `audit_logs` — Immutable security audit trail

---

### Future Phase Tables (Scheduled in Upcoming Migrations)

#### Phase 2 & 4: Commercial & Invoicing Engine (`0002_billing_financials.sql`)
- `subscription_plans` (Plan tiers catalog)
- `plan_entitlements` (Default plan modules)
- `tenant_modules` (Tenant enabled modules)
- `tenant_entitlements` (Tenant feature overrides)
- `subscriptions` (Active subscription contracts)
- `subscription_history` (Immutable versioned contract history)
- `billing_configurations` (Commercial Net terms and billing contacts)
- `billing_items` (Pending recurring/one-off billable items)
- `invoices` (Immutable legal tax invoices)
- `invoice_items` (Invoice line items)
- `credit_notes` (Formal credit adjustments and refund memos)
- `credit_note_items` (Credit note line items)
- `payments` (Customer payments recorded)
- `payment_transactions` (Gateway transaction payload dumps)
- `payment_webhook_events` (Webhook deduplication store)
- `payment_receipts` (Payment receipts with R2 links)

#### Phase 5: Quota Workflows (`0003_seat_requests.sql`)
- `seat_requests` (Company Admin self-service seat upgrade requests and approval flow)

#### Phase 7: Documents, Support & Integrations (`0004_advanced_features.sql`)
- `tenant_documents` (Private R2 documents metadata)
- `notification_preferences` (Per-user notification toggles)
- `support_tickets` (Customer support threads)
- `support_messages` (Ticket messages and attachments)
- `integration_credentials` (HMAC keys for HRMS and external products)
- `integration_logs` (Diagnostic server-to-server request/response logs)
