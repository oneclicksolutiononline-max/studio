# OneClick SaaS Platform — Database Schema Specification

This document details the complete normalized schema for the SaaS database in Cloudflare D1 (`oneclick-saas-db`).

---

## 1. Schema Entity Relationship

```mermaid
erDiagram
    PLATFORM_USERS ||--o{ TENANT_MEMBERSHIPS : belongs_to
    TENANTS ||--o{ TENANT_MEMBERSHIPS : has
    TENANTS ||--o{ SUBSCRIPTIONS : holds
    TENANTS ||--o{ TENANT_DOCUMENTS : owns
    TENANTS ||--o{ SEAT_LIMITS : constrained_by
    TENANTS ||--o{ SEAT_REQUESTS : submits
    TENANTS ||--o{ INVOICES : billed_with
    SUBSCRIPTIONS ||--o{ INVOICES : generates
    INVOICES ||--o{ PAYMENTS : receives
    SUBSCRIPTION_PLANS ||--o{ SUBSCRIPTIONS : defines
    TENANTS ||--o{ TENANT_MODULES : entitles
    TENANTS ||--o{ AUDIT_LOGS : tracked_by
```

---

## 2. Table Specifications

### 2.1 Identity & Access
- **`platform_users`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `email` (TEXT UNIQUE NOT NULL)
  - `password_hash` (TEXT NOT NULL - Argon2/PBKDF2/SHA-256)
  - `full_name` (TEXT NOT NULL)
  - `phone` (TEXT)
  - `avatar_url` (TEXT)
  - `is_platform_owner` (BOOLEAN DEFAULT 0)
  - `status` (TEXT NOT NULL DEFAULT 'active' - active, suspended, locked)
  - `email_verified` (BOOLEAN DEFAULT 0)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)
  - `updated_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

- **`tenants`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `company_name` (TEXT NOT NULL)
  - `legal_name` (TEXT)
  - `company_code` (TEXT UNIQUE NOT NULL)
  - `logo_url` (TEXT)
  - `gst_number` (TEXT)
  - `pan_number` (TEXT)
  - `industry` (TEXT)
  - `website` (TEXT)
  - `address` (TEXT)
  - `city` (TEXT)
  - `state` (TEXT)
  - `country` (TEXT DEFAULT 'India')
  - `pincode` (TEXT)
  - `contact_person` (TEXT NOT NULL)
  - `contact_email` (TEXT NOT NULL)
  - `contact_phone` (TEXT NOT NULL)
  - `billing_email` (TEXT)
  - `status` (TEXT NOT NULL DEFAULT 'trial' - trial, active, pending_payment, overdue, grace_period, suspended, cancelled)
  - `suspension_reason` (TEXT)
  - `suspended_at` (DATETIME)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)
  - `updated_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

- **`tenant_memberships`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `user_id` (TEXT NOT NULL REFERENCES platform_users(id) ON DELETE CASCADE)
  - `role` (TEXT NOT NULL DEFAULT 'employee' - company_admin, hr_admin, hr_manager, accountant, site_manager, employee)
  - `is_primary_admin` (BOOLEAN DEFAULT 0)
  - `permissions` (TEXT - JSON array of granular permission flags)
  - `status` (TEXT NOT NULL DEFAULT 'active' - active, invited, suspended)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)
  - UNIQUE(tenant_id, user_id)

- **`tenant_invitations`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `email` (TEXT NOT NULL)
  - `role` (TEXT NOT NULL)
  - `token_hash` (TEXT UNIQUE NOT NULL)
  - `invited_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `expires_at` (DATETIME NOT NULL)
  - `accepted_at` (DATETIME)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

---

### 2.2 Commercials & Subscriptions
- **`subscription_plans`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `name` (TEXT NOT NULL)
  - `code` (TEXT UNIQUE NOT NULL)
  - `pricing_model` (TEXT NOT NULL DEFAULT 'per_employee' - per_employee, per_user, hybrid, fixed, custom)
  - `base_price` (REAL DEFAULT 0.0)
  - `employee_unit_price` (REAL DEFAULT 0.0)
  - `user_unit_price` (REAL DEFAULT 0.0)
  - `billing_cycle` (TEXT NOT NULL DEFAULT 'monthly' - monthly, quarterly, half_yearly, yearly)
  - `trial_days` (INTEGER DEFAULT 14)
  - `default_employee_limit` (INTEGER DEFAULT 50)
  - `default_user_limit` (INTEGER DEFAULT 10)
  - `default_storage_gb` (INTEGER DEFAULT 5)
  - `is_active` (BOOLEAN DEFAULT 1)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

- **`subscriptions`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `plan_id` (TEXT REFERENCES subscription_plans(id))
  - `billing_cycle` (TEXT NOT NULL)
  - `start_date` (TEXT NOT NULL)
  - `end_date` (TEXT NOT NULL)
  - `renewal_date` (TEXT NOT NULL)
  - `grace_period_days` (INTEGER DEFAULT 7)
  - `purchased_employee_count` (INTEGER NOT NULL DEFAULT 50)
  - `purchased_user_count` (INTEGER NOT NULL DEFAULT 10)
  - `employee_unit_price` (REAL NOT NULL)
  - `user_unit_price` (REAL DEFAULT 0.0)
  - `base_fee` (REAL DEFAULT 0.0)
  - `discount_amount` (REAL DEFAULT 0.0)
  - `discount_type` (TEXT DEFAULT 'fixed' - fixed, percentage)
  - `gst_applicable` (BOOLEAN DEFAULT 1)
  - `gst_rate_percent` (REAL DEFAULT 18.0)
  - `subtotal_amount` (REAL NOT NULL)
  - `tax_amount` (REAL NOT NULL)
  - `total_payable_amount` (REAL NOT NULL)
  - `status` (TEXT NOT NULL DEFAULT 'active' - trial, active, pending_payment, overdue, grace_period, suspended, cancelled)
  - `notes` (TEXT)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

- **`subscription_history`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `subscription_id` (TEXT NOT NULL)
  - `tenant_id` (TEXT NOT NULL)
  - `action` (TEXT NOT NULL - created, renewed, limits_upgraded, suspended, reactivated, cancelled)
  - `previous_state` (TEXT - JSON snapshot)
  - `new_state` (TEXT - JSON snapshot)
  - `changed_by` (TEXT NOT NULL)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

---

### 2.3 Limits & Seat Requests
- **`seat_limits`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT UNIQUE NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `purchased_employees` (INTEGER NOT NULL DEFAULT 50)
  - `used_employees` (INTEGER NOT NULL DEFAULT 0)
  - `purchased_users` (INTEGER NOT NULL DEFAULT 10)
  - `used_users` (INTEGER NOT NULL DEFAULT 1)
  - `exclude_admin_from_billable` (BOOLEAN DEFAULT 1)
  - `storage_limit_gb` (INTEGER DEFAULT 5)
  - `storage_used_bytes` (INTEGER DEFAULT 0)
  - `updated_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

- **`seat_requests`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `requested_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `request_type` (TEXT NOT NULL DEFAULT 'employee' - employee, user, both)
  - `additional_employee_count` (INTEGER DEFAULT 0)
  - `additional_user_count` (INTEGER DEFAULT 0)
  - `proposed_price_per_unit` (REAL)
  - `reason` (TEXT NOT NULL)
  - `status` (TEXT NOT NULL DEFAULT 'pending' - pending, approved, rejected)
  - `reviewed_by` (TEXT REFERENCES platform_users(id))
  - `reviewed_at` (DATETIME)
  - `review_notes` (TEXT)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

---

### 2.4 Invoicing & Payments
- **`invoices`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `invoice_number` (TEXT UNIQUE NOT NULL)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `subscription_id` (TEXT REFERENCES subscriptions(id))
  - `invoice_date` (TEXT NOT NULL)
  - `due_date` (TEXT NOT NULL)
  - `subtotal` (REAL NOT NULL)
  - `discount_total` (REAL DEFAULT 0.0)
  - `gst_rate_percent` (REAL DEFAULT 18.0)
  - `cgst_amount` (REAL DEFAULT 0.0)
  - `sgst_amount` (REAL DEFAULT 0.0)
  - `igst_amount` (REAL DEFAULT 0.0)
  - `total_amount` (REAL NOT NULL)
  - `paid_amount` (REAL DEFAULT 0.0)
  - `balance_due` (REAL NOT NULL)
  - `status` (TEXT NOT NULL DEFAULT 'unpaid' - draft, unpaid, partially_paid, paid, overdue, cancelled)
  - `pdf_r2_path` (TEXT)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

- **`invoice_items`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `invoice_id` (TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE)
  - `description` (TEXT NOT NULL)
  - `quantity` (INTEGER NOT NULL DEFAULT 1)
  - `unit_price` (REAL NOT NULL)
  - `amount` (REAL NOT NULL)

- **`payments`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `invoice_id` (TEXT REFERENCES invoices(id))
  - `payment_date` (TEXT NOT NULL)
  - `amount` (REAL NOT NULL)
  - `payment_method` (TEXT NOT NULL - bank_transfer, upi, cheque, card, manual, razorpay)
  - `reference_number` (TEXT)
  - `transaction_id` (TEXT)
  - `status` (TEXT NOT NULL DEFAULT 'completed' - pending, completed, failed, refunded)
  - `receipt_url` (TEXT)
  - `recorded_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `notes` (TEXT)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

---

### 2.5 Documents & R2 Metadata
- **`tenant_documents`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `document_type` (TEXT NOT NULL - gst_cert, pan_card, registration_cert, contract_agreement, nda, other)
  - `file_name` (TEXT NOT NULL)
  - `r2_storage_key` (TEXT NOT NULL)
  - `file_size_bytes` (INTEGER NOT NULL)
  - `mime_type` (TEXT NOT NULL)
  - `uploaded_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `expiry_date` (TEXT)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

---

### 2.6 Modules, Support & Audit
- **`tenant_modules`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `module_key` (TEXT NOT NULL - employees, attendance, leave, payroll, recruitment, reports, documents, sites)
  - `is_enabled` (BOOLEAN DEFAULT 1)
  - `custom_config` (TEXT - JSON)
  - UNIQUE(tenant_id, module_key)

- **`support_tickets`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE)
  - `ticket_number` (TEXT UNIQUE NOT NULL)
  - `subject` (TEXT NOT NULL)
  - `category` (TEXT NOT NULL - billing, technical, limits, feature_request, general)
  - `priority` (TEXT NOT NULL DEFAULT 'medium' - low, medium, high, urgent)
  - `status` (TEXT NOT NULL DEFAULT 'open' - open, in_progress, waiting_customer, resolved, closed)
  - `created_by` (TEXT NOT NULL REFERENCES platform_users(id))
  - `assigned_to` (TEXT REFERENCES platform_users(id))
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

- **`support_messages`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `ticket_id` (TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE)
  - `sender_id` (TEXT NOT NULL REFERENCES platform_users(id))
  - `is_internal_note` (BOOLEAN DEFAULT 0)
  - `message` (TEXT NOT NULL)
  - `attachments` (TEXT - JSON array of R2 keys)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)

- **`audit_logs`**:
  - `id` (TEXT PRIMARY KEY - UUID)
  - `tenant_id` (TEXT REFERENCES tenants(id) ON DELETE SET NULL)
  - `actor_id` (TEXT REFERENCES platform_users(id) ON DELETE SET NULL)
  - `actor_email` (TEXT)
  - `action` (TEXT NOT NULL)
  - `entity_type` (TEXT NOT NULL)
  - `entity_id` (TEXT NOT NULL)
  - `old_values` (TEXT - JSON)
  - `new_values` (TEXT - JSON)
  - `ip_address` (TEXT)
  - `user_agent` (TEXT)
  - `created_at` (DATETIME DEFAULT CURRENT_TIMESTAMP)
