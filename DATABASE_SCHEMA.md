# OneClick SaaS Platform — Complete Database Schema Specification

This document provides the definitive, comprehensive, and normalized schema inventory for Cloudflare D1 (`oneclick-saas-db`).

---

## 1. Table Inventory Summary (32 Tables)

| # | Table Name | Purpose | Primary Key | Tenant Scoped | Soft Delete | Retention Policy |
|---|---|---|---|---|---|---|
| 1 | `platform_users` | Global user identities & authentication | `id` (UUID) | No (Global) | Yes (`deleted_at`) | Permanent |
| 2 | `system_settings` | Global platform settings & feature flags | `key` (TEXT) | No (Global) | No | Permanent |
| 3 | `tenants` | Organization / Customer legal entity | `id` (UUID) | Root Tenant | Yes (`deleted_at`) | Permanent |
| 4 | `tenant_settings` | Per-tenant operational & UI configurations | `tenant_id` (UUID) | Yes | No | Life of Tenant |
| 5 | `tenant_memberships` | Unified user-to-tenant role & access mapping | `id` (UUID) | Yes | Yes (`deleted_at`) | Audit (7 Years) |
| 6 | `tenant_invitations` | Secure single-use invitation tokens | `id` (UUID) | Yes | No (State-based) | Expired + 30 Days |
| 7 | `user_sessions` | Active session tracking & instant revocation | `id` (UUID) | Yes | No (Purged) | Session TTL + 24h |
| 8 | `subscription_plans` | Standard plan catalog | `id` (UUID) | No (Global) | Yes (`is_active`) | Permanent |
| 9 | `plan_entitlements` | Default quotas & modules per plan | `id` (UUID) | No (Global) | No | Permanent |
| 10 | `tenant_modules` | Enabled modules per tenant | `id` (UUID) | Yes | No | Life of Tenant |
| 11 | `tenant_entitlements` | Overridden feature flags & quotas per tenant | `id` (UUID) | Yes | No | Life of Tenant |
| 12 | `subscriptions` | Active & historical subscription contracts | `id` (UUID) | Yes | No (Status-based) | Permanent (Financial) |
| 13 | `subscription_history` | Immutable audit versioning of subscription changes | `id` (UUID) | Yes | No | Permanent (Financial) |
| 14 | `billing_configurations` | Tenant commercial terms & invoicing preferences | `tenant_id` (UUID) | Yes | No | Permanent |
| 15 | `billing_items` | Recurring or one-off pending billable line items | `id` (UUID) | Yes | Yes (`deleted_at`) | Until Invoiced |
| 16 | `invoices` | Immutable legal financial tax invoices | `id` (UUID) | Yes | No (Status-based) | Permanent (10 Years statutory) |
| 17 | `invoice_items` | Immutable line items of generated invoices | `id` (UUID) | Yes | No | Permanent (10 Years statutory) |
| 18 | `credit_notes` | Financial credit adjustments & refund memos | `id` (UUID) | Yes | No | Permanent (10 Years statutory) |
| 19 | `credit_note_items` | Line items of credit notes | `id` (UUID) | Yes | No | Permanent (10 Years statutory) |
| 20 | `payments` | Customer payments received | `id` (UUID) | Yes | No | Permanent (10 Years statutory) |
| 21 | `payment_transactions` | Gateway transaction logs & reconciliation | `id` (UUID) | Yes | No | Permanent (10 Years statutory) |
| 22 | `payment_webhook_events` | Inbound webhook idempotency store | `id` (UUID) | No (Global) | No | 1 Year |
| 23 | `payment_receipts` | Receipt metadata & R2 PDF links | `id` (UUID) | Yes | No | Permanent (10 Years statutory) |
| 24 | `seat_limits` | Atomic live employee & user quota tracker | `tenant_id` (UUID) | Yes | No | Permanent |
| 25 | `seat_requests` | Workflow for requesting additional seats | `id` (UUID) | Yes | No (Status-based) | 3 Years |
| 26 | `tenant_documents` | Metadata for private files stored in R2 | `id` (UUID) | Yes | Yes (`deleted_at`) | Life of Tenant + 3 Years |
| 27 | `notification_preferences` | User notification preferences | `id` (UUID) | Yes | No | Life of User |
| 28 | `support_tickets` | Customer support ticket threads | `id` (UUID) | Yes | No (Status-based) | 5 Years |
| 29 | `support_messages` | Messages & attachments within support tickets | `id` (UUID) | Yes | No | 5 Years |
| 30 | `integration_credentials` | Secure API keys & HMAC secrets for integrations | `id` (UUID) | Yes | Yes (`revoked_at`) | Permanent (Audit) |
| 31 | `integration_logs` | Server-to-server sync log for diagnostics | `id` (UUID) | Yes | No (Purged) | 90 Days |
| 32 | `audit_logs` | Immutable security audit trail | `id` (UUID) | Yes | No (Append-only) | Permanent (7 Years) |

---

## 2. Detailed Table Specifications

### 2.1 Identity & Global Platform

#### 1. `platform_users`
- **Purpose**: Global user identities across OneClick platforms.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `email` (TEXT NOT NULL UNIQUE COLLATE NOCASE)
  - `password_hash` (TEXT NOT NULL) - Argon2id / WebCrypto PBKDF2
  - `full_name` (TEXT NOT NULL)
  - `phone` (TEXT)
  - `avatar_r2_key` (TEXT)
  - `is_platform_owner` (INTEGER NOT NULL DEFAULT 0)
  - `status` (TEXT NOT NULL DEFAULT 'active') - `active`, `suspended`, `locked`
  - `failed_login_attempts` (INTEGER NOT NULL DEFAULT 0)
  - `locked_until` (TEXT)
  - `email_verified_at` (TEXT)
  - `deleted_at` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_users_email` ON `platform_users(email)`, `idx_users_status` ON `platform_users(status)`
- **Access**: Read/Write by Platform Owner; Self-read/update by authenticated user.

#### 2. `system_settings`
- **Purpose**: Global SaaS control flags, default tax rates, maintenance mode, and gateway settings.
- **Columns**:
  - `key` (TEXT PRIMARY KEY)
  - `value` (TEXT NOT NULL) - JSON formatted
  - `description` (TEXT)
  - `updated_by` (TEXT REFERENCES platform_users(id))
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Access**: Strictly Platform Owner only.

#### 3. `tenants`
- **Purpose**: Organization root entity.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `company_name` (TEXT NOT NULL)
  - `legal_name` (TEXT)
  - `company_code` (TEXT NOT NULL UNIQUE COLLATE NOCASE)
  - `logo_r2_key` (TEXT)
  - `gst_number` (TEXT)
  - `pan_number` (TEXT)
  - `industry` (TEXT)
  - `website` (TEXT)
  - `address_line1` (TEXT)
  - `address_line2` (TEXT)
  - `city` (TEXT)
  - `state` (TEXT)
  - `country` (TEXT NOT NULL DEFAULT 'India')
  - `pincode` (TEXT)
  - `contact_person` (TEXT NOT NULL)
  - `contact_email` (TEXT NOT NULL COLLATE NOCASE)
  - `contact_phone` (TEXT NOT NULL)
  - `status` (TEXT NOT NULL DEFAULT 'trial') - `trial`, `active`, `pending_payment`, `overdue`, `grace_period`, `suspended`, `cancelled`
  - `suspension_reason` (TEXT)
  - `suspended_at` (TEXT)
  - `deleted_at` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_tenants_code` ON `tenants(company_code)`, `idx_tenants_status` ON `tenants(status)`
- **Access**: Global Read/Write by Platform Owner; Read/Update (restricted fields) by Company Admin.

#### 4. `tenant_settings`
- **Purpose**: Tenant-specific operational preferences.
- **Columns**:
  - `tenant_id` (TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE)
  - `timezone` (TEXT NOT NULL DEFAULT 'Asia/Kolkata')
  - `date_format` (TEXT NOT NULL DEFAULT 'DD/MM/YYYY')
  - `currency` (TEXT NOT NULL DEFAULT 'INR')
  - `fiscal_year_start_month` (INTEGER NOT NULL DEFAULT 4)
  - `allowed_ip_ranges` (TEXT) - JSON array
  - `enforce_2fa` (INTEGER NOT NULL DEFAULT 0)
  - `sso_enabled` (INTEGER NOT NULL DEFAULT 1)
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Access**: Company Admin & Platform Owner.

---

### 2.2 Unified Membership & Session Security

#### 5. `tenant_memberships` (Unified Model)
- **Purpose**: Eliminates duplicate `tenant_users` table. Maps users to tenants with distinct roles.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `user_id` (TEXT NOT NULL REFERENCES platform_users(id) ON DELETE CASCADE)
  - `role` (TEXT NOT NULL DEFAULT 'employee') - `company_admin`, `hr_admin`, `hr_manager`, `accountant`, `site_manager`, `employee`, `custom`
  - `is_primary_admin` (INTEGER NOT NULL DEFAULT 0)
  - `permissions` (TEXT) - JSON array of granular override permissions
  - `status` (TEXT NOT NULL DEFAULT 'active') - `active`, `suspended`, `invited`
  - `title` (TEXT)
  - `department` (TEXT)
  - `deleted_at` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Unique Constraint**: `UNIQUE(tenant_id, user_id)`
- **Indexes**: `idx_memberships_lookup` ON `tenant_memberships(user_id, tenant_id, status)`
- **Access**: Scoped by `tenant_id`.

#### 6. `tenant_invitations`
- **Purpose**: Secure, single-use invitation tokens for new admins or users.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `email` (TEXT NOT NULL COLLATE NOCASE)
  - `role` (TEXT NOT NULL)
  - `token_hash` (TEXT NOT NULL UNIQUE) - SHA-256 of random token
  - `invited_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `expires_at` (TEXT NOT NULL)
  - `accepted_at` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_invites_token` ON `tenant_invitations(token_hash)`

#### 7. `user_sessions`
- **Purpose**: Instant revocation of access even when stateless JWTs exist.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4 (Session ID / JTI)
  - `user_id` (TEXT NOT NULL REFERENCES platform_users(id) ON DELETE CASCADE)
  - `tenant_id` (TEXT REFERENCES tenants(id) ON DELETE CASCADE)
  - `refresh_token_hash` (TEXT NOT NULL UNIQUE)
  - `ip_address` (TEXT)
  - `user_agent` (TEXT)
  - `is_revoked` (INTEGER NOT NULL DEFAULT 0)
  - `expires_at` (TEXT NOT NULL)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_sessions_user` ON `user_sessions(user_id, is_revoked)`

---

### 2.3 Plans, Entitlements & Subscriptions

#### 8. `subscription_plans`
- **Purpose**: Master product plan tiers.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `name` (TEXT NOT NULL)
  - `code` (TEXT NOT NULL UNIQUE COLLATE NOCASE)
  - `pricing_model` (TEXT NOT NULL DEFAULT 'per_employee') - `per_employee`, `per_user`, `hybrid`, `fixed`, `custom`
  - `base_price` (REAL NOT NULL DEFAULT 0.0)
  - `employee_unit_price` (REAL NOT NULL DEFAULT 0.0)
  - `user_unit_price` (REAL NOT NULL DEFAULT 0.0)
  - `billing_cycle` (TEXT NOT NULL DEFAULT 'monthly') - `monthly`, `quarterly`, `half_yearly`, `yearly`
  - `trial_days` (INTEGER NOT NULL DEFAULT 14)
  - `default_employee_limit` (INTEGER NOT NULL DEFAULT 50)
  - `default_user_limit` (INTEGER NOT NULL DEFAULT 10)
  - `default_storage_gb` (INTEGER NOT NULL DEFAULT 5)
  - `is_active` (INTEGER NOT NULL DEFAULT 1)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)

#### 9. `plan_entitlements`
- **Purpose**: Modules included by default in a plan.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `plan_id` (TEXT NOT NULL REFERENCES subscription_plans(id) ON DELETE CASCADE)
  - `module_key` (TEXT NOT NULL)
  - `is_included` (INTEGER NOT NULL DEFAULT 1)
  - `config` (TEXT) - JSON
- **Unique Constraint**: `UNIQUE(plan_id, module_key)`

#### 10. `tenant_modules`
- **Purpose**: Enabled modules per tenant.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `module_key` (TEXT NOT NULL)
  - `is_enabled` (INTEGER NOT NULL DEFAULT 1)
  - `custom_config` (TEXT) - JSON
- **Unique Constraint**: `UNIQUE(tenant_id, module_key)`

#### 11. `tenant_entitlements`
- **Purpose**: Granular overrides for specific tenant feature flags.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `feature_key` (TEXT NOT NULL)
  - `is_granted` (INTEGER NOT NULL DEFAULT 1)
  - `value` (TEXT) - String or JSON limit override
- **Unique Constraint**: `UNIQUE(tenant_id, feature_key)`

#### 12. `subscriptions`
- **Purpose**: The currently active subscription contract for the tenant.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `plan_id` (TEXT REFERENCES subscription_plans(id))
  - `version` (INTEGER NOT NULL DEFAULT 1)
  - `billing_cycle` (TEXT NOT NULL) - `monthly`, `quarterly`, `half_yearly`, `yearly`
  - `start_date` (TEXT NOT NULL)
  - `end_date` (TEXT NOT NULL)
  - `renewal_date` (TEXT NOT NULL)
  - `grace_period_days` (INTEGER NOT NULL DEFAULT 7)
  - `purchased_employee_count` (INTEGER NOT NULL)
  - `purchased_user_count` (INTEGER NOT NULL)
  - `employee_unit_price` (REAL NOT NULL)
  - `user_unit_price` (REAL NOT NULL DEFAULT 0.0)
  - `base_fee` (REAL NOT NULL DEFAULT 0.0)
  - `discount_amount` (REAL NOT NULL DEFAULT 0.0)
  - `discount_type` (TEXT NOT NULL DEFAULT 'fixed') - `fixed`, `percentage`
  - `gst_applicable` (INTEGER NOT NULL DEFAULT 1)
  - `gst_rate_percent` (REAL NOT NULL DEFAULT 18.0)
  - `subtotal_amount` (REAL NOT NULL)
  - `tax_amount` (REAL NOT NULL)
  - `total_payable_amount` (REAL NOT NULL)
  - `status` (TEXT NOT NULL DEFAULT 'active') - `trial`, `active`, `pending_payment`, `overdue`, `grace_period`, `suspended`, `cancelled`
  - `notes` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_subscriptions_tenant` ON `subscriptions(tenant_id, status)`

#### 13. `subscription_history`
- **Purpose**: Immutable audit log of every subscription change (price changes, upgrades, renewals).
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `subscription_id` (TEXT NOT NULL)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `version` (INTEGER NOT NULL)
  - `change_type` (TEXT NOT NULL) - `created`, `renewed`, `seat_upgrade`, `price_amendment`, `suspended`, `reactivated`, `cancelled`
  - `snapshot` (TEXT NOT NULL) - JSON complete record of the subscription at that version
  - `changed_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `reason` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_sub_hist_tenant` ON `subscription_history(tenant_id, created_at DESC)`

---

### 2.4 Billing, Invoices & Financial Immutability

#### 14. `billing_configurations`
- **Purpose**: Billing and commercial preferences per tenant.
- **Columns**:
  - `tenant_id` (TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE)
  - `billing_contact_name` (TEXT NOT NULL)
  - `billing_email` (TEXT NOT NULL COLLATE NOCASE)
  - `billing_phone` (TEXT)
  - `billing_address` (TEXT NOT NULL)
  - `billing_state` (TEXT NOT NULL)
  - `gstin` (TEXT)
  - `payment_terms_days` (INTEGER NOT NULL DEFAULT 15) - Net-15, Net-30
  - `auto_generate_invoices` (INTEGER NOT NULL DEFAULT 1)
  - `po_number_required` (INTEGER NOT NULL DEFAULT 0)
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)

#### 15. `billing_items`
- **Purpose**: Pending or recurring charges to be rolled into the next invoice.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `item_type` (TEXT NOT NULL) - `recurring_seat`, `additional_storage`, `one_off_service`, `adjustment`
  - `description` (TEXT NOT NULL)
  - `quantity` (REAL NOT NULL DEFAULT 1)
  - `unit_price` (REAL NOT NULL)
  - `amount` (REAL NOT NULL)
  - `invoiced_in_id` (TEXT REFERENCES invoices(id))
  - `deleted_at` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)

#### 16. `invoices` (Immutable Legal Record)
- **Purpose**: Official financial tax invoices issued to tenants. Immutable once published.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `subscription_id` (TEXT REFERENCES subscriptions(id))
  - `invoice_number` (TEXT NOT NULL UNIQUE) - e.g., `INV-2026-0001`
  - `invoice_date` (TEXT NOT NULL)
  - `due_date` (TEXT NOT NULL)
  - `billing_period_start` (TEXT NOT NULL)
  - `billing_period_end` (TEXT NOT NULL)
  - `company_snapshot` (TEXT NOT NULL) - JSON of company legal name, GST, address at billing time
  - `subtotal` (REAL NOT NULL)
  - `discount_total` (REAL NOT NULL DEFAULT 0.0)
  - `taxable_amount` (REAL NOT NULL)
  - `gst_rate_percent` (REAL NOT NULL DEFAULT 18.0)
  - `cgst_amount` (REAL NOT NULL DEFAULT 0.0)
  - `sgst_amount` (REAL NOT NULL DEFAULT 0.0)
  - `igst_amount` (REAL NOT NULL DEFAULT 0.0)
  - `total_amount` (REAL NOT NULL)
  - `paid_amount` (REAL NOT NULL DEFAULT 0.0)
  - `balance_due` (REAL NOT NULL)
  - `status` (TEXT NOT NULL DEFAULT 'unpaid') - `draft`, `unpaid`, `partially_paid`, `paid`, `overdue`, `cancelled`
  - `pdf_r2_key` (TEXT)
  - `notes` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_invoices_tenant` ON `invoices(tenant_id, status)`, `idx_invoices_due` ON `invoices(due_date, status)`

#### 17. `invoice_items` (Immutable)
- **Purpose**: Line items of an issued invoice.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `invoice_id` (TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE)
  - `description` (TEXT NOT NULL)
  - `quantity` (REAL NOT NULL)
  - `unit_price` (REAL NOT NULL)
  - `tax_rate_percent` (REAL NOT NULL DEFAULT 18.0)
  - `amount` (REAL NOT NULL)

#### 18. `credit_notes`
- **Purpose**: Immutable financial adjustment / credit memos.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `invoice_id` (TEXT NOT NULL REFERENCES invoices(id))
  - `credit_note_number` (TEXT NOT NULL UNIQUE)
  - `issue_date` (TEXT NOT NULL)
  - `amount` (REAL NOT NULL)
  - `reason` (TEXT NOT NULL)
  - `pdf_r2_key` (TEXT)
  - `created_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)

#### 19. `credit_note_items`
- **Purpose**: Line items of credit notes.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `credit_note_id` (TEXT NOT NULL REFERENCES credit_notes(id) ON DELETE CASCADE)
  - `description` (TEXT NOT NULL)
  - `amount` (REAL NOT NULL)

#### 20. `payments`
- **Purpose**: Payments recorded against invoices.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `invoice_id` (TEXT REFERENCES invoices(id))
  - `payment_date` (TEXT NOT NULL)
  - `amount` (REAL NOT NULL)
  - `payment_method` (TEXT NOT NULL) - `bank_transfer`, `upi`, `cheque`, `card`, `manual`, `gateway`
  - `reference_number` (TEXT)
  - `transaction_id` (TEXT)
  - `idempotency_key` (TEXT UNIQUE)
  - `status` (TEXT NOT NULL DEFAULT 'completed') - `pending`, `completed`, `failed`, `refunded`
  - `receipt_r2_key` (TEXT)
  - `recorded_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `notes` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_payments_tenant` ON `payments(tenant_id, payment_date)`

#### 21. `payment_transactions`
- **Purpose**: Detailed gateway-level transaction logs.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `payment_id` (TEXT REFERENCES payments(id))
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `gateway` (TEXT NOT NULL) - `razorpay`, `stripe`, etc.
  - `gateway_order_id` (TEXT)
  - `gateway_payment_id` (TEXT)
  - `gateway_signature` (TEXT)
  - `amount` (REAL NOT NULL)
  - `currency` (TEXT NOT NULL DEFAULT 'INR')
  - `status` (TEXT NOT NULL)
  - `error_message` (TEXT)
  - `payload_dump` (TEXT) - JSON
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_pay_tx_gw` ON `payment_transactions(gateway_payment_id)`

#### 22. `payment_webhook_events`
- **Purpose**: Webhook idempotency store to prevent duplicate processing.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `event_id` (TEXT NOT NULL UNIQUE) - Gateway unique event ID
  - `gateway` (TEXT NOT NULL)
  - `event_type` (TEXT NOT NULL)
  - `payload` (TEXT NOT NULL) - JSON
  - `is_processed` (INTEGER NOT NULL DEFAULT 0)
  - `processed_at` (TEXT)
  - `error` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_webhook_event` ON `payment_webhook_events(event_id)`

#### 23. `payment_receipts`
- **Purpose**: Formal receipt metadata linked to payments.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `payment_id` (TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE)
  - `receipt_number` (TEXT NOT NULL UNIQUE)
  - `issue_date` (TEXT NOT NULL)
  - `amount` (REAL NOT NULL)
  - `pdf_r2_key` (TEXT NOT NULL)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)

---

### 2.5 Quotas, Limits & Seat Requests

#### 24. `seat_limits` (Atomic Quota Tracker)
- **Purpose**: Single row per tenant with concurrency control locks.
- **Columns**:
  - `tenant_id` (TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE)
  - `purchased_employees` (INTEGER NOT NULL DEFAULT 50)
  - `used_employees` (INTEGER NOT NULL DEFAULT 0)
  - `purchased_users` (INTEGER NOT NULL DEFAULT 10)
  - `used_users` (INTEGER NOT NULL DEFAULT 1)
  - `exclude_admin_from_billable` (INTEGER NOT NULL DEFAULT 1)
  - `storage_limit_gb` (INTEGER NOT NULL DEFAULT 5)
  - `storage_used_bytes` (INTEGER NOT NULL DEFAULT 0)
  - `version` (INTEGER NOT NULL DEFAULT 1) - Optimistic lock counter
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)

#### 25. `seat_requests`
- **Purpose**: Company Admin self-service workflow for seat upgrades.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `requested_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `request_type` (TEXT NOT NULL DEFAULT 'employee') - `employee`, `user`, `both`
  - `additional_employee_count` (INTEGER NOT NULL DEFAULT 0)
  - `additional_user_count` (INTEGER NOT NULL DEFAULT 0)
  - `proposed_price_per_unit` (REAL)
  - `reason` (TEXT NOT NULL)
  - `status` (TEXT NOT NULL DEFAULT 'pending') - `pending`, `approved`, `rejected`
  - `reviewed_by` (TEXT REFERENCES platform_users(id))
  - `reviewed_at` (TEXT)
  - `review_notes` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_seat_req_tenant` ON `seat_requests(tenant_id, status)`

---

### 2.6 Documents, Support & Integrations

#### 26. `tenant_documents`
- **Purpose**: Metadata for private files stored in R2.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `document_type` (TEXT NOT NULL) - `gst_cert`, `pan_card`, `registration_cert`, `contract_agreement`, `nda`, `other`
  - `file_name` (TEXT NOT NULL)
  - `r2_storage_key` (TEXT NOT NULL UNIQUE)
  - `file_size_bytes` (INTEGER NOT NULL)
  - `mime_type` (TEXT NOT NULL)
  - `uploaded_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `expiry_date` (TEXT)
  - `deleted_at` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_tenant_docs` ON `tenant_documents(tenant_id, document_type)`

#### 27. `notification_preferences`
- **Purpose**: Granular notification toggles per user.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `user_id` (TEXT NOT NULL REFERENCES platform_users(id) ON DELETE CASCADE)
  - `tenant_id` (TEXT REFERENCES tenants(id) ON DELETE CASCADE)
  - `email_renewals` (INTEGER NOT NULL DEFAULT 1)
  - `email_invoices` (INTEGER NOT NULL DEFAULT 1)
  - `email_quota_warnings` (INTEGER NOT NULL DEFAULT 1)
  - `email_support_updates` (INTEGER NOT NULL DEFAULT 1)
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Unique Constraint**: `UNIQUE(user_id, tenant_id)`

#### 28. `support_tickets`
- **Purpose**: Support ticketing threads.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `ticket_number` (TEXT NOT NULL UNIQUE) - e.g., `TCK-2026-001`
  - `subject` (TEXT NOT NULL)
  - `category` (TEXT NOT NULL) - `billing`, `technical`, `limits`, `feature_request`, `general`
  - `priority` (TEXT NOT NULL DEFAULT 'medium') - `low`, `medium`, `high`, `urgent`
  - `status` (TEXT NOT NULL DEFAULT 'open') - `open`, `in_progress`, `waiting_customer`, `resolved`, `closed`
  - `created_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `assigned_to` (TEXT REFERENCES platform_users(id))
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
  - `updated_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_tickets_tenant` ON `support_tickets(tenant_id, status)`

#### 29. `support_messages`
- **Purpose**: Messages within a support ticket.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `ticket_id` (TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE)
  - `sender_id` (TEXT NOT NULL REFERENCES platform_users(id))
  - `is_internal_note` (INTEGER NOT NULL DEFAULT 0)
  - `message` (TEXT NOT NULL)
  - `attachments` (TEXT) - JSON array of R2 storage keys
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_messages_ticket` ON `support_messages(ticket_id, created_at ASC)`

#### 30. `integration_credentials`
- **Purpose**: API keys and HMAC secrets for external communication.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `product_name` (TEXT NOT NULL) - `oneclick_hrms`, `oneclick_crm`, etc.
  - `client_key` (TEXT NOT NULL UNIQUE)
  - `secret_hash` (TEXT NOT NULL) - SHA-256 hash of secret
  - `allowed_ips` (TEXT) - JSON array
  - `status` (TEXT NOT NULL DEFAULT 'active') - `active`, `revoked`
  - `revoked_at` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_int_creds_key` ON `integration_credentials(client_key)`

#### 31. `integration_logs`
- **Purpose**: Diagnostic log for server-to-server operations with HRMS.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `direction` (TEXT NOT NULL) - `inbound`, `outbound`
  - `endpoint` (TEXT NOT NULL)
  - `status_code` (INTEGER NOT NULL)
  - `latency_ms` (INTEGER NOT NULL)
  - `request_hash` (TEXT)
  - `error_message` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_int_logs_tenant` ON `integration_logs(tenant_id, created_at DESC)`

#### 32. `audit_logs` (Immutable Security Trail)
- **Purpose**: System-wide non-repudiable audit logging.
- **Columns**:
  - `id` (TEXT PRIMARY KEY) - UUIDv4
  - `tenant_id` (TEXT REFERENCES tenants(id) ON DELETE SET NULL)
  - `actor_id` (TEXT REFERENCES platform_users(id) ON DELETE SET NULL)
  - `actor_email` (TEXT)
  - `action` (TEXT NOT NULL)
  - `entity_type` (TEXT NOT NULL)
  - `entity_id` (TEXT NOT NULL)
  - `old_values` (TEXT) - JSON
  - `new_values` (TEXT) - JSON
  - `ip_address` (TEXT)
  - `user_agent` (TEXT)
  - `created_at` (TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)
- **Indexes**: `idx_audit_tenant` ON `audit_logs(tenant_id, created_at DESC)`, `idx_audit_actor` ON `audit_logs(actor_id, created_at DESC)`
