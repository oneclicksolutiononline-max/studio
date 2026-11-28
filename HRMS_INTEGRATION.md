# OneClick SaaS & HRMS — Integration Contract & API Specification

## 1. Principles of Separation

1. **Independent Life Cycles**:
   - The **SaaS Platform** manages commercial rules, customer onboarding, pricing, subscriptions, billing, invoices, legal documents, and global product entitlements.
   - The **HRMS Application** manages employee master records, biometric & facial attendance, leave cycles, muster sheets, payroll processing, and site operations.
2. **Untouched HRMS Codebase**:
   - The existing HRMS codebase is NOT to be rewritten or burdened with billing or subscription logic.
   - The SaaS platform integrates via authenticated webhook / server-to-server endpoints or signed SSO tokens.

---

## 2. Integration Architecture

```mermaid
sequenceDiagram
    autonumber
    participant SaaS as OneClick SaaS Platform
    participant Cloudflare as Cloudflare Edge
    participant HRMS as OneClick HRMS Engine

    Note over SaaS,HRMS: Scenario 1: New Company Onboarding
    SaaS->>Cloudflare: POST /api/integration/v1/tenant-sync (HMAC Signature)
    Cloudflare->>HRMS: Provision New Site/Tenant (Code, Admin Email, Name, Limits)
    HRMS-->>SaaS: { ok: true, hrms_tenant_id: "...", sync_timestamp: "..." }

    Note over SaaS,HRMS: Scenario 2: Employee Quota & Limit Enforcement
    SaaS->>HRMS: POST /api/integration/v1/limits-sync { tenant_id, employee_limit, user_limit }
    HRMS-->>SaaS: { ok: true, current_employees: 48, limit: 50, remaining: 2 }

    Note over SaaS,HRMS: Scenario 3: Subscription Suspension (Overdue Grace Expired)
    SaaS->>HRMS: POST /api/integration/v1/tenant-status { tenant_id, status: "suspended" }
    HRMS-->>SaaS: { ok: true, access_blocked: true, data_preserved: true }

    Note over SaaS,HRMS: Scenario 4: Seamless SSO Redirect
    SaaS->>HRMS: User clicks "Open HRMS" -> Redirect with JWT (#sso=<ticket>)
    HRMS->>HRMS: Verify JWT Signature (JWKS / Shared Key) & Start Session
```

---

## 3. Server-to-Server Integration Contract

All integration requests between SaaS and HRMS use HMAC-SHA256 signature verification.

### Headers:
- `X-OneClick-Key`: Integration API Client Key
- `X-OneClick-Timestamp`: Unix timestamp (requests older than 300s are rejected)
- `X-OneClick-Signature`: `HMAC-SHA256(timestamp + "." + json_body, integration_secret)`

### 3.1 Endpoint: Provision Tenant in HRMS
`POST /api/integration/v1/tenant-sync`

**Request Payload:**
```json
{
  "tenant_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "company_name": "Rachana Construction Ltd",
  "company_code": "RCL",
  "admin": {
    "email": "admin@rachanaconstruction.com",
    "name": "Sujit Mule",
    "role": "admin"
  },
  "limits": {
    "purchased_employees": 100,
    "purchased_users": 15
  },
  "modules": [
    "employees",
    "attendance",
    "leave",
    "payroll",
    "reports"
  ]
}
```

**Response Payload:**
```json
{
  "ok": true,
  "tenant_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "company_code": "RCL",
  "status": "active"
}
```

---

### 3.2 Endpoint: Sync Limits & Usage
`POST /api/integration/v1/limits-sync`

**Request Payload:**
```json
{
  "tenant_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "purchased_employees": 150,
  "purchased_users": 20
}
```

**Response Payload:**
```json
{
  "ok": true,
  "used_employees": 98,
  "used_users": 12,
  "available_employees": 52,
  "available_users": 8
}
```

---

### 3.3 Endpoint: Update Tenant Status (Suspension / Reactivation)
`POST /api/integration/v1/tenant-status`

**Request Payload:**
```json
{
  "tenant_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "status": "suspended",
  "reason": "Payment overdue past grace period"
}
```

**Response Payload:**
```json
{
  "ok": true,
  "tenant_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "status": "suspended",
  "login_allowed": false,
  "data_retained": true
}
```
