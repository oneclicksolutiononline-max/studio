# OneClick SaaS Platform — Phase 0 Final Architecture Review

## 1. Original Architecture Assessment

The initial Phase 0 draft established the overall direction of the OneClick SaaS Platform:
- Independent repository setup (`oneclick-saas-platform` / `studio`) without modifying the existing HRMS repository (`rcl-hr-main`).
- Cloudflare-native stack (Workers, D1, R2, Static Assets).
- Three-layer operational model: Global Platform Owner, Tenant, and Company Admin.

However, a thorough audit revealed critical architectural omissions and vulnerabilities that required immediate correction before any Phase 1 code or database migration could be approved.

---

## 2. Critical Gaps Identified

1. **Database Schema Incompleteness**:
   - The initial draft stated 28 tables in the narrative but only documented 14 tables in detail, lacking critical operational and legal entities (`system_settings`, `tenant_settings`, `credit_notes`, `payment_webhook_events`, `user_sessions`, `integration_credentials`, `integration_logs`).
2. **Naive Tenant Context & Blind Trust Vulnerability**:
   - The original security plan relied on client-supplied JWT claims or headers for `tenant_id`, creating severe IDOR and privilege escalation risks.
   - It lacked an instant revocation mechanism for revoked users holding unexpired JWTs.
3. **Concurrent Quota Race Conditions**:
   - The original quota tracking relied on traditional read-then-write logic, which would allow simultaneous admin requests to breach purchased employee limits (e.g. concurrent creation on 99/100 limit resulting in 101).
4. **Financial Overwrite Vulnerability**:
   - Renegotiating a tenant's pricing lacked explicit guarantees against modifying historical invoices and billing records.
5. **SSO Ticket Vulnerabilities**:
   - The SSO specification lacked explicit replay prevention (`jti` invalidation), domain allowlisting, and key rotation definitions.
6. **Cloudflare Scalability & Capacity Planning**:
   - The architecture lacked D1 indexing specifications, cursor pagination models, queue-based background processing, and a disaster recovery / backup plan.

---

## 3. Corrections Made

All 6 critical gaps have been systematically engineered and resolved across the repository documentation:
- Designed and documented the complete **32-table normalized relational schema** in [DATABASE_SCHEMA.md](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/DATABASE_SCHEMA.md).
- Formulated the **8-step server-side context resolution protocol** with `user_sessions` instant revocation in [TENANT_SECURITY.md](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/TENANT_SECURITY.md).
- Implemented **atomic conditional SQL reservation** (`WHERE (used + 1) <= purchased`) in [TENANT_SECURITY.md](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/TENANT_SECURITY.md).
- Implemented **immutable invoice snapshots, subscription versioning, and credit note adjustment protocols** in [ARCHITECTURE.md](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/ARCHITECTURE.md).
- Hardened the **ES256 SSO specification with 60s TTL, `jti` anti-replay, and redirect allowlist** in [HRMS_INTEGRATION.md](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/HRMS_INTEGRATION.md).
- Defined D1 indexing, cursor pagination, Cloudflare Queues for async processing, and a future D1 tenant-sharding roadmap in [ARCHITECTURE.md](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/ARCHITECTURE.md).

---

## 4. Final Table Inventory (32 Tables)

The complete 32-table inventory is organized into 10 cohesive subsystems:

1. **Global & Identity (4 tables)**:
   - `platform_users` (UUID PK, Argon2id/PBKDF2, global identity)
   - `system_settings` (Key PK, global configurations, maintenance flags)
   - `tenants` (UUID PK, company legal profile, GST/PAN, lifecycle status)
   - `tenant_settings` (Tenant UUID PK, timezone, currency, IP allowlist)
2. **Unified Membership & Sessions (3 tables)**:
   - `tenant_memberships` (UUID PK, tenant-to-user mapping, roles, permissions)
   - `tenant_invitations` (UUID PK, single-use SHA-256 token hash, 48h TTL)
   - `user_sessions` (UUID PK, session fingerprint, instant revocation flag)
3. **Plans & Entitlements (4 tables)**:
   - `subscription_plans` (UUID PK, standard pricing tiers and cycles)
   - `plan_entitlements` (UUID PK, default modules per plan tier)
   - `tenant_modules` (UUID PK, enabled modules per tenant)
   - `tenant_entitlements` (UUID PK, granular feature flag overrides per tenant)
4. **Subscriptions & History (2 tables)**:
   - `subscriptions` (UUID PK, active contract, negotiated unit rates, GST)
   - `subscription_history` (UUID PK, immutable versioned change snapshots)
5. **Billing Configurations & Items (2 tables)**:
   - `billing_configurations` (Tenant UUID PK, Net terms, billing contact)
   - `billing_items` (UUID PK, pending billable recurring/one-off items)
6. **Invoicing & Adjustments (4 tables)**:
   - `invoices` (UUID PK, immutable tax invoice, company snapshot at bill time)
   - `invoice_items` (UUID PK, immutable line items)
   - `credit_notes` (UUID PK, legal credit memos for refunds/adjustments)
   - `credit_note_items` (UUID PK, credit memo line items)
7. **Payments & Reconciliation (4 tables)**:
   - `payments` (UUID PK, payments received, idempotency keys)
   - `payment_transactions` (UUID PK, gateway transaction payload dumps)
   - `payment_webhook_events` (UUID PK, webhook deduplication store)
   - `payment_receipts` (UUID PK, formal payment receipts with R2 link)
8. **Quotas & Seat Requests (2 tables)**:
   - `seat_limits` (Tenant UUID PK, atomic counters, version lock)
   - `seat_requests` (UUID PK, seat upgrade approval workflow)
9. **Private Storage & Notifications (2 tables)**:
   - `tenant_documents` (UUID PK, R2 metadata for private company KYC/contracts)
   - `notification_preferences` (UUID PK, per-user notification toggles)
10. **Support, Integrations & Audit (5 tables)**:
    - `support_tickets` (UUID PK, customer support threads)
    - `support_messages` (UUID PK, ticket messages and R2 attachments)
    - `integration_credentials` (UUID PK, HMAC keys for external products)
    - `integration_logs` (UUID PK, diagnostic server-to-server sync log)
    - `audit_logs` (UUID PK, immutable append-only security log)

---

## 5. Final Security Architecture

- **Zero-Trust Context Resolution**: 8-step server-side verification extracts authenticated identity, checks `user_sessions.is_revoked`, verifies active `tenant_memberships`, validates permissions, and parameterizes all queries with the resolved `tenant_id`.
- **Instant Revocation**: Suspending a user immediately flags `user_sessions.is_revoked = 1`, terminating access within 0 to 30 seconds across the global edge network.
- **R2 Storage Isolation**: Files are stored under `tenants/{tenant_id}/{doc_id}_{filename}`. Presigned URLs are generated only after D1 verifies tenant membership.

---

## 6. Final Billing Architecture

- **Financial Immutability**: Invoices serialize customer details and legal GST data at publication. Rate renegotiations create new subscription versions without touching historical records.
- **Formal Credit Adjustments**: Refunds and billing errors generate immutable `credit_notes` rather than mutating existing invoices.
- **Webhook Idempotency**: Inbound payment callbacks are checked against `payment_webhook_events(event_id)`. Duplicate webhook deliveries are acknowledged with 200 OK and discarded.

---

## 7. Final Quota Architecture

- **Race Condition Immunity**: Atomic conditional SQL increments:
  ```sql
  UPDATE seat_limits
  SET used_employees = used_employees + 1,
      version = version + 1
  WHERE tenant_id = ? AND (used_employees + 1) <= purchased_employees;
  ```
- If `changes === 0`, the transaction aborts with HTTP 409 `QUOTA_EXCEEDED`, preventing 99/100 limit overruns.
- Failed operations trigger compensating decrements.
- Admin accounts are excluded from the employee headcount when configured (`exclude_admin_from_billable === 1`).

---

## 8. Final HRMS Integration Architecture

- **Cryptographic SSO**: Short-lived (60s) ES256 JWT tickets signed by SaaS private key, verified via public JWKS.
- **Anti-Replay Mechanism**: HRMS consumes tickets once by hashing the `jti` in `hr_tickets`.
- **Server-to-Server Sync**: HMAC-SHA256 authenticated API requests (`X-OneClick-Signature`) for tenant provisioning, quota synchronization, and automated account suspension.

---

## 9. Final Cloudflare Architecture

- **Cloudflare Workers**: High-performance TypeScript API runtime.
- **Cloudflare D1**: SQLite relational database with composite indexes and cursor-based pagination.
- **Cloudflare R2**: Secure private file storage with presigned URLs.
- **Cloudflare Queues**: Background asynchronous processing for invoice generation and emails.
- **Cloudflare Cron Triggers**: Daily scheduled checks for subscription renewal alerts and overdue grace expirations.
- **Cloudflare WAF & Turnstile**: Bot mitigation and endpoint rate limiting.

---

## 10. Phase 1 Scope

When approved, Phase 1 will deliver the foundation of the platform:
1. Initialize the Cloudflare Worker TypeScript project in `oneclick-saas-platform`.
2. Configure `wrangler.json` with D1, R2, and KV bindings.
3. Author initial SQL schema migration files (`0001_initial_schema.sql`) covering the complete 32 tables.
4. Implement WebCrypto authentication engine (Argon2/PBKDF2 password hashing, JWT generation, session management).
5. Implement the 8-Step Tenant Context Middleware.
6. Build seed scripts for Platform Owner super admin account.
7. Implement automated Unit and Integration tests for Authentication, Session Revocation, and Tenant Context isolation.

---

## 11. Phase 1 Migration Strategy

- **D1 Migrations**: Managed via `wrangler d1 migrations` in ordered sequential files:
  - `migrations/0001_core_schema.sql` (Tables 1–13)
  - `migrations/0002_billing_financials.sql` (Tables 14–23)
  - `migrations/0003_limits_documents_support.sql` (Tables 24–32)
- Zero manual D1 alterations. Every change committed to version control.

---

## 12. Phase 1 Testing Plan

1. **Unit Tests**:
   - Password hashing and verification.
   - JWT ES256 signing and JWKS verification.
   - Quota increment logic.
2. **Integration Tests (Synthetic Tenants Alpha & Beta)**:
   - Tenant context resolution: User Alpha cannot resolve Tenant Beta.
   - Session revocation: Session marked revoked is blocked immediately.
   - Atomic quota enforcement: Parallel simulated requests against a 99/100 limit correctly reject excess creations.

---

## 13. Remaining Risks & Mitigations

| Risk | Severity | Mitigation Strategy |
| :--- | :--- | :--- |
| **D1 Concurrent Write Serialization** | Medium | Keep transactions brief; utilize atomic single-statement updates; avoid long-running locks. |
| **Email Deliverability for Invitations** | Low | Modular notification layer supporting Cloudflare Email Routing, SendGrid, or Postmark with fallback logging. |
| **Clock Drift on HMAC Integrations** | Low | Enforce strict 300-second timestamp drift tolerance with NTP-synchronized edge workers. |

---

## 14. Phase 1 Readiness Verdict

### **VERDICT: READY FOR PHASE 1 IMPLEMENTATION** ✅

All architectural gaps, database completeness requirements, concurrency edge cases, financial immutability constraints, and security review points have been fully resolved and documented in the repository.

*Phase 1 implementation will commence only upon your explicit approval.*
