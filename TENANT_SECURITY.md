# OneClick SaaS Platform — Multi-Tenant Security & Context Resolution

This document specifies the strict zero-trust tenant isolation, server-side context resolution, and concurrency-safe quota enforcement for the OneClick SaaS Platform.

---

## 1. The 8-Step Server-Side Context Resolution Protocol

The platform **never trusts** `tenant_id` from JWT claims, request bodies, query parameters, or client headers. Every tenant-scoped request must pass through the following 8-step verification pipeline:

```mermaid
sequenceDiagram
    autonumber
    actor Client as Authenticated Client
    participant Edge as Edge Router (Worker)
    participant Auth as Auth Engine
    participant SessionStore as Session & Revocation Store
    participant DB as Cloudflare D1

    Client->>Edge: HTTPS Request (Cookie: __session / Bearer AccessToken, Header: X-Tenant-Context [optional])
    Edge->>Auth: Step 1: Authenticate User Token
    Auth->>Auth: Step 2: Extract Authenticated Identity (user_id)
    Auth->>SessionStore: Check Session Status (user_sessions lookup)
    alt Session Revoked or Expired
        SessionStore-->>Edge: 401 Unauthorized (SESSION_REVOKED)
    else Session Active
        Edge->>DB: Step 3: Resolve Valid Tenant Membership for user_id
        DB-->>Edge: List of Active Memberships
        Edge->>Edge: Step 4: Verify Membership Status (status === 'active')
        Edge->>Edge: Step 5: Resolve Target Tenant (matching X-Tenant-Context or default primary)
        Edge->>DB: Step 6: Verify Role & Permissions for Resolved Tenant
        DB-->>Edge: Role (e.g. 'company_admin') & Granular Permissions
        Edge->>Edge: Step 7: Construct Immutable Server-Side Context (tenant_id, role, permissions)
        Edge->>DB: Step 8: Execute Tenant-Scoped Query WHERE tenant_id = ctx.tenant_id
        DB-->>Edge: Scoped Data
        Edge-->>Client: 200 OK Response
    end
```

### Detailed Steps:
1. **Authenticate User**: Verify JWT signature, issuer, audience, and expiry (`exp`).
2. **Identify Authenticated Identity**: Extract verified `user_id`.
3. **Resolve Valid Tenant Membership**: Query `tenant_memberships` joining `tenants` for `user_id`.
4. **Verify Membership Status**: Ensure `tenant_memberships.status === 'active'`, `tenant_memberships.deleted_at IS NULL`, and `tenants.status != 'suspended'` / `'cancelled'`.
5. **Resolve Selected Tenant**: If the user belongs to multiple companies, resolve against the requested `X-Tenant-Context` header; verify that `user_id` has a valid membership in THAT specific company.
6. **Verify Role and Permissions**: Evaluate the user's role (`company_admin`, `accountant`, etc.) and granular permission array against the requested endpoint.
7. **Create Server-Side Validated Tenant Context**: Instantiate an immutable `SecurityContext { userId, tenantId, role, permissions, isPlatformOwner }`.
8. **Execute Tenant-Scoped Operations**: Pass `SecurityContext.tenantId` into queries as a parameterized binding. Discard any client-supplied `tenant_id`.

---

## 2. Instant Membership Revocation & Session Invalidation

A classic vulnerability in stateless JWT architectures is that a revoked admin retains access until the token expires.

### Dual-Layer Revocation Strategy:
1. **Stateless Access Tokens with Short TTL**: Access tokens are valid for **15 minutes only**.
2. **Database-Backed Session Fingerprints (`user_sessions`)**:
   - Every login registers an active session ID (`jti`) in `user_sessions`.
   - When a Company Admin suspends an employee or revokes a membership:
     ```sql
     UPDATE tenant_memberships
     SET status = 'suspended', updated_at = CURRENT_TIMESTAMP
     WHERE tenant_id = ? AND user_id = ?;

     UPDATE user_sessions
     SET is_revoked = 1
     WHERE tenant_id = ? AND user_id = ?;
     ```
   - Edge Worker verifies `user_sessions.is_revoked === 0` on every non-idempotent or security-sensitive call.
   - For high-throughput read operations, the revocation status is cached in Worker memory or Cloudflare KV with a 30-second TTL.

---

## 3. Concurrency-Safe Quota & Seat Limit Enforcement

### Race Condition Analysis
*Scenario*: A company has a purchased limit of 100 employees. Current count is 99. Two administrators simultaneously submit employee creation requests.

**Vulnerable Pattern (Read-then-Write)**:
```
Admin A: SELECT used_employees (returns 99) -> 99 < 100 -> Proceed
Admin B: SELECT used_employees (returns 99) -> 99 < 100 -> Proceed
Admin A: INSERT employee -> used = 100
Admin B: INSERT employee -> used = 101 (QUOTA BREACHED!)
```

### Solution: Atomic Conditional Increment with Rollback Protection

In Cloudflare D1 (SQLite), all operations on `seat_limits` MUST use atomic conditional SQL updates within a transaction:

```sql
-- Step 1: Atomic Quota Reservation
UPDATE seat_limits
SET used_employees = used_employees + 1,
    version = version + 1,
    updated_at = CURRENT_TIMESTAMP
WHERE tenant_id = ?
  AND (used_employees + 1) <= purchased_employees;
```

**Verification Logic in API**:
1. Check `result.meta.changes`.
2. If `changes === 0`: The quota limit has been reached! Immediately abort and return `HTTP 409 Conflict` with:
   ```json
   {
     "error": "QUOTA_EXCEEDED",
     "message": "Purchased employee limit reached (100/100). Please request additional seats.",
     "quota": {
       "purchased": 100,
       "used": 100,
       "remaining": 0
     }
   }
   ```
3. If `changes === 1`: Quota reserved. Proceed to insert employee in HRMS / database.
4. **Compensating Rollback**: If employee creation subsequently fails (e.g., validation error, database constraint), execute atomic decrement:
   ```sql
   UPDATE seat_limits
   SET used_employees = MAX(0, used_employees - 1),
       version = version + 1,
       updated_at = CURRENT_TIMESTAMP
   WHERE tenant_id = ?;
   ```

### Admin Accounts Exclusion Rule
- If `seat_limits.exclude_admin_from_billable === 1`, users with role `company_admin` or `platform_owner` do NOT consume `used_employees`.
- They consume `used_users` within the `purchased_users` quota using the identical atomic conditional reservation mechanism.

---

## 4. Security Review & Categorization Matrix

| # | Security Vector | Assessment | Severity / Status | Mitigation / Implementation Details |
|---|---|---|---|---|
| 1 | **Cross-Tenant Data Leakage** | Complete data boundary between tenants | **PASS** | Every query is parameterized with `WHERE tenant_id = ctx.tenantId`. |
| 2 | **IDOR (Insecure Direct Object Reference)** | Accessing resources by raw ID without tenant check | **PASS** | `WHERE id = ? AND tenant_id = ?` enforced on all fetches. |
| 3 | **Tenant ID Manipulation** | Injecting `tenant_id` in JSON body or header | **PASS** | Discarded by API parser; overridden by authenticated `SecurityContext`. |
| 4 | **Role Escalation** | Tenant user altering role to `company_admin` or `platform_owner` | **PASS** | Role changes require `manage_roles` permission; `is_platform_owner` column is ignored in tenant update queries. |
| 5 | **Platform Owner Isolation** | Global admin routes accessed by tenant admins | **PASS** | Routes under `/api/v1/owner/*` guarded by strict `requirePlatformOwner()` middleware. |
| 6 | **Company Admin Restrictions** | Admin viewing other companies or SaaS revenue | **PASS** | Tenant admin context restricted to `ctx.tenantId`. |
| 7 | **Employee Limit Bypass** | Concurrent creation past purchased limits | **PASS** | Atomic conditional SQL increment (`WHERE used + 1 <= purchased`). |
| 8 | **User Limit Bypass** | Creating unlimited login credentials | **PASS** | Atomic conditional reservation on `seat_limits.used_users`. |
| 9 | **Billing Modification Authorization** | Tenant altering unit price or discount | **PASS** | Pricing fields are strictly read-only for tenants; editable ONLY via Platform Owner endpoints. |
| 10 | **R2 File Access Traversal** | Downloading arbitrary files from R2 | **PASS** | Storage keys strictly formatted as `tenants/{tenant_id}/{doc_id}_{filename}`; presigned URL generation validates tenant ownership in D1. |
| 11 | **Invitation Token Abuse** | Reusing or brute-forcing invitation tokens | **PASS** | High-entropy SHA-256 token hashes, single-use invalidation (`accepted_at IS NOT NULL`), 48-hour expiration. |
| 12 | **Password Reset Abuse** | Account takeover via reset flow | **PASS** | Single-use reset tokens with 15-minute TTL, rate-limited to 3 requests per hour per email. |
| 13 | **API Rate Limiting** | Denial of Service / brute force | **PASS** | Cloudflare WAF / Workers rate-limiting rules applied (e.g. 100 req/min per IP, 5 login attempts per min). |
| 14 | **Webhook Replay / Spoofing** | Forging payment success callbacks | **PASS** | HMAC signature verification on raw payload + idempotency table `payment_webhook_events(event_id)`. |
| 15 | **Audit Log Tampering** | Deleting or altering audit history | **PASS** | `audit_logs` has no `UPDATE` or `DELETE` API endpoints; D1 append-only trigger. |
