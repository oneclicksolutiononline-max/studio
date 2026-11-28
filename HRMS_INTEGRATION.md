# OneClick SaaS & HRMS — Integration Contract & SSO Specification

This document details the secure integration protocols, server-to-server API contracts, and cryptographic SSO ticket specifications between the **OneClick SaaS Platform** and **OneClick HRMS**.

---

## 1. Cryptographic SSO Ticket Specification (JWT ES256)

When an authenticated user on the SaaS Platform navigates to HRMS, the SaaS Platform generates a signed, short-lived Single Sign-On ticket passed via URL fragment (`#sso=<ticket>`).

### 1.1 Ticket Structure

#### JOSE Header:
```json
{
  "alg": "ES256",
  "typ": "JWT",
  "kid": "saas-key-2026-v1"
}
```

#### JWT Claims Payload:
```json
{
  "iss": "https://studio.oneclicksolution.online",
  "aud": "oneclick-hrms",
  "sub": "usr_9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "email": "admin@rachanaconstruction.com",
  "name": "Sujit Mule",
  "tid": "tnt_5a8c2f1e-8e4b-4c2d-9a1b-3f7e5d9c2a1f",
  "site": "HO",
  "role": "admin",
  "mods": ["employees", "attendance", "leave", "payroll", "reports"],
  "iat": 1795864800,
  "nbf": 1795864800,
  "exp": 1795864860,
  "jti": "tkt_e4b2a8d1-7c9f-4e3a-8b1c-9d2f5a6e8b4c"
}
```

### 1.2 SSO Security Constraints & Anti-Replay Mechanism
1. **Short Expiry Window (`exp`)**: Valid for **60 seconds maximum**.
2. **Cryptographic Algorithm**: Signed using **ECDSA P-256 (ES256)** via WebCrypto. The private key remains exclusively in Cloudflare Worker secrets.
3. **Public JWKS Endpoint**: HRMS verifies the signature against `https://studio.oneclicksolution.online/api/jwks`.
4. **Replay Invalidation**:
   - HRMS hashes the `jti` or raw ticket with SHA-256 upon reception and records it in `hr_tickets` (`id_hash`, `expires_at`, `used_at`).
   - If the hash already exists in `hr_tickets`, HRMS rejects the ticket with `401 Unauthorized (TICKET_ALREADY_USED)`.
5. **HTTPS-Only Transport**: SSO tickets are rejected if received over plain HTTP.
6. **Redirect URL Allowlist**: SaaS redirects only to pre-registered domains matching the regex:
   `^https:\/\/([a-zA-Z0-9-]+\.)?oneclicksolution\.online(\/.*)?$`

---

## 2. Server-to-Server API Contract

All background synchronization operations (tenant provisioning, quota sync, status changes) use authenticated server-to-server endpoints.

### 2.1 Request Authentication Headers
- `X-OneClick-Key`: Public client key identifying the SaaS instance.
- `X-OneClick-Timestamp`: UTC Unix timestamp in seconds. Requests with `|now - timestamp| > 300s` are rejected.
- `X-OneClick-Signature`: Hex-encoded HMAC-SHA256:
  $$\text{Signature} = \text{HMAC-SHA256}(\text{Timestamp} + "." + \text{RawBody}, \text{IntegrationSecret})$$

---

## 3. Integration Endpoints

### 3.1 Endpoint: Tenant Provisioning (`POST /api/integration/v1/tenant-sync`)
Invoked when SaaS Owner onboards a new company.

**Request Payload:**
```json
{
  "tenant_id": "5a8c2f1e-8e4b-4c2d-9a1b-3f7e5d9c2a1f",
  "company_name": "Rachana Construction Ltd",
  "company_code": "RCL",
  "primary_site": "HO",
  "admin_user": {
    "email": "admin@rachanaconstruction.com",
    "name": "Sujit Mule",
    "role": "admin"
  },
  "limits": {
    "purchased_employees": 100,
    "purchased_users": 15
  },
  "modules": ["employees", "attendance", "leave", "payroll", "reports"]
}
```

**Response Payload (200 OK):**
```json
{
  "ok": true,
  "tenant_id": "5a8c2f1e-8e4b-4c2d-9a1b-3f7e5d9c2a1f",
  "site_code": "HO",
  "status": "provisioned",
  "created_at": "2026-11-28T11:00:00Z"
}
```

---

### 3.2 Endpoint: Quota & Limit Synchronization (`POST /api/integration/v1/limits-sync`)
Invoked when SaaS Owner approves additional seats or changes a plan.

**Request Payload:**
```json
{
  "tenant_id": "5a8c2f1e-8e4b-4c2d-9a1b-3f7e5d9c2a1f",
  "purchased_employees": 150,
  "purchased_users": 20
}
```

**Response Payload (200 OK):**
```json
{
  "ok": true,
  "tenant_id": "5a8c2f1e-8e4b-4c2d-9a1b-3f7e5d9c2a1f",
  "current_usage": {
    "used_employees": 99,
    "available_employees": 51,
    "used_users": 14,
    "available_users": 6
  }
}
```

---

### 3.3 Endpoint: Tenant Status & Suspension (`POST /api/integration/v1/tenant-status`)
Invoked when a tenant's grace period expires or when account is reactivated after payment.

**Request Payload:**
```json
{
  "tenant_id": "5a8c2f1e-8e4b-4c2d-9a1b-3f7e5d9c2a1f",
  "status": "suspended",
  "reason": "Subscription overdue past grace period"
}
```

**Response Payload (200 OK):**
```json
{
  "ok": true,
  "tenant_id": "5a8c2f1e-8e4b-4c2d-9a1b-3f7e5d9c2a1f",
  "status": "suspended",
  "access_blocked": true,
  "data_preserved": true
}
```
*Note: Suspended status rejects subsequent user logins in HRMS while preserving all employees, attendance, muster, payroll, and settings.*
