# OneClick SaaS Platform — Multi-Tenant Security & Isolation Model

Tenant isolation is the foundational requirement of this platform. A multi-tenant SaaS application that allows cross-tenant leakage or IDOR breaches commercial trust.

---

## 1. Threat Matrix & Defense Strategy

| Threat Vector | Attack Scenario | Mitigation in OneClick SaaS |
| :--- | :--- | :--- |
| **IDOR (Insecure Direct Object Reference)** | Company Admin A requests `GET /api/v1/invoices/inv_99` belonging to Company B | All object queries enforce `WHERE id = ? AND tenant_id = ?`. Tenant ID is extracted from authenticated context, never user input. |
| **Tenant ID Manipulation** | User modifies `{ tenant_id: "tenant-B" }` in POST body or header | The backend authorization middleware overrides or discards any request payload `tenant_id` with the authenticated session's `tenant_id`. |
| **Role Escalation** | Company Admin alters their own membership record to `role: 'platform_owner'` | Only routes verified by `requirePlatformOwner()` middleware can write to platform-level tables. |
| **Document Access Bypass** | Malicious actor attempts to download another company's GST/PAN | R2 keys are formatted as `tenants/{tenant_id}/{doc_id}_{filename}`. Downloads require a presigned URL generated ONLY after tenant-ownership verification in D1. |
| **Quota Bypass** | Automated script sends parallel employee creation requests past limits | Atomic transactions or `UPDATE seat_limits SET used_employees = used_employees + 1 WHERE tenant_id = ? AND used_employees < purchased_employees` ensuring race-condition-free enforcement. |
| **Cross-Tenant Data Leakage in Search** | Global search across companies exposed to tenant user | Search queries in tenant endpoints always append `WHERE tenant_id = :session_tenant_id`. |

---

## 2. Server-Side Context Resolution

```mermaid
sequenceDiagram
    autonumber
    actor Client as Browser / Frontend
    participant Edge as Cloudflare Worker Edge
    participant Auth as Auth & Session Layer
    participant Guard as Tenant Boundary Guard
    participant D1 as Cloudflare D1

    Client->>Edge: HTTPS Request (Cookie: __session / Bearer JWT)
    Edge->>Auth: Validate Token Signature & Session Status
    Auth-->>Edge: User Context (user_id, is_platform_owner)
    alt Platform Owner Route (/api/v1/owner/*)
        Edge->>Guard: Verify is_platform_owner === true
        Guard-->>Edge: Access Approved (Global Scope)
    else Tenant Scoped Route (/api/v1/tenant/*)
        Edge->>Guard: Lookup Membership(user_id, active_tenant_id)
        Guard-->>Edge: Verified Tenant Context (tenant_id, role, permissions)
        Edge->>D1: Query WHERE tenant_id = ctx.tenant_id
        D1-->>Edge: Isolated Tenant Data
    end
    Edge-->>Client: 200 OK Response
```

---

## 3. Strict Verification & Automated Isolation Testing

As specified in Rule 18 and Phase 8:
We maintain automated test suites with at least **two synthetic tenants**:
- `tenant-alpha-001`
- `tenant-beta-002`

Tests systematically verify:
1. `User_Alpha` CANNOT view or query `tenant-beta` invoices, members, tickets, or documents.
2. `User_Alpha` attempting to access `/api/v1/tenant/documents?tenant_id=tenant-beta` receives `403 Forbidden` or `404 Not Found`.
3. Any document download URL for `tenant-beta` requested by `User_Alpha` is rejected with `403 Forbidden`.
4. Platform Owner endpoints `/api/v1/owner/*` are strictly blocked (`403 Forbidden`) for any Company Admin or Tenant User.
