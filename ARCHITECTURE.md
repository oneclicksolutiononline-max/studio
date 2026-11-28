# OneClick SaaS Platform — Technical Architecture Plan

## 1. Executive Summary

The **OneClick SaaS Platform** is an independent, Cloudflare-native multi-tenant platform designed to manage the full commercial and operational lifecycle of companies subscribing to OneClick products.

This document describes the three-layer architectural model, security isolation, integration mechanics with OneClick HRMS, and the deployment blueprint.

---

## 2. Three-Layer Operating Model

```mermaid
graph TD
    subgraph Layer 1: Global Platform Owner
        PO[Platform Owner / Super Admin] -->|Manages| Tenants[Tenant Provisioning]
        PO -->|Defines| Plans[Plans & Pricing]
        PO -->|Controls| Commercials[Billing, Invoices, GST]
        PO -->|Decides| Approvals[Seat Request Approvals]
        PO -->|Configures| Entitlements[Module Entitlements]
    end

    subgraph Layer 2: Company / Tenant Boundary
        Tenants --> T_Profile[Tenant Profile & Legal Identity]
        Tenants --> T_Sub[Subscription & Renewal Lifecycle]
        Tenants --> T_Docs[Company Documents in R2]
        Tenants --> T_Limits[Employee & User Quotas]
    end

    subgraph Layer 3: Company Admin & Users
        T_Profile --> CA[Company Admin]
        CA --> CU[Company Users]
        CA --> CR[Seat Requests]
        CA --> CS[Company Settings]
        CA -->|Redirects to| HRMS_APP[HRMS Operations with Enforced Quotas]
    end
```

### Layer 1: Global SaaS Platform Owner
- Controls global configuration across all tenants.
- Creates and onboards new company tenants.
- Configures negotiated commercial rates per tenant (per-employee price, base price, discount, payment terms, GST).
- Approves or rejects seat upgrade requests.
- Reviews revenue metrics, upcoming renewals, collections, and overdue accounts.
- Completely separate role and interface from Company Admins.

### Layer 2: Company / Tenant Isolation
- Every tenant is designated by a cryptographic UUID `tenant_id` and unique `company_code`.
- Holds legal registration (GST, PAN), address, contact, and billing preferences.
- Secure R2 document folder: `documents/{tenant_id}/*`.
- Configured quota limits (`employee_limit`, `user_limit`, `storage_limit`).

### Layer 3: Company Admin & Tenant Users
- Authenticated users scoped to a single `tenant_id`.
- Company Admin manages internal organization users, departments, and operations.
- Enforces hard stop when employee count reaches purchased limits.
- Provides self-service "Request Additional Seats" workflow.

---

## 3. Modular Architecture For Future Products

```mermaid
flowchart LR
    SaaS[OneClick SaaS Control Plane]
    SaaS -->|Sync Tenants & Limits| HRMS[OneClick HRMS]
    SaaS -.->|Future Integration| CRM[OneClick CRM]
    SaaS -.->|Future Integration| Billing[OneClick Invoicing]
    SaaS -.->|Future Integration| ERP[OneClick Construction ERP]
```

The SaaS platform acts as the **Identity, Subscription, and Entitlement Provider (IdP + SubEngine)**. Products like HRMS consume entitlements via standard integration APIs and signed SSO tokens.

---

## 4. Cloudflare Infrastructure Blueprint

1. **Edge API Worker (`worker/index.ts`)**:
   - Built on Cloudflare Workers using modular routing.
   - Low latency worldwide, fast startup (< 15ms).
   - Handles JWT verification, tenant scoping, and D1 query compilation.
2. **D1 Relational Database (`oneclick-saas-db`)**:
   - Zero-cold-start SQLite at the edge.
   - Normalized schema across 28 core SaaS tables.
3. **R2 Document Storage (`oneclick-saas-documents`)**:
   - Tenant-namespaced encrypted bucket.
   - Presigned download and upload URLs with short TTL (15 minutes).
4. **Scheduled Cron Trigger (`0 2 * * *`)**:
   - Runs daily at 2:00 AM UTC.
   - Evaluates subscription renewals (30d, 15d, 7d, 3d, 0d reminders).
   - Flags overdue invoices and activates configured grace periods.
   - Enforces automated suspension when grace periods expire.
5. **Static Assets**:
   - React + Vite SPA served via Cloudflare Workers Static Assets.
