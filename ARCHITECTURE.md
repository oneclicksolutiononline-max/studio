# OneClick SaaS Platform — Technical Architecture Plan

## 1. Executive Summary

The **OneClick SaaS Platform** (`oneclick-saas-platform` / `studio`) is an independent, Cloudflare-native multi-tenant control plane. It orchestrates tenant provisioning, commercial negotiations, subscription versions, billing calculations, quota limits, company document security in R2, and integration with OneClick HRMS.

---

## 2. Three-Layer Operating Model

```mermaid
graph TD
    subgraph Layer 1: Global SaaS Platform Owner
        PO[Platform Owner / Super Admin] -->|Provisions| Tenants[Tenant Organizations]
        PO -->|Negotiates| CustomPricing[Custom Plans & Contract Pricing]
        PO -->|Issues| Invoices[Financial Tax Invoices & Credit Notes]
        PO -->|Evaluates| Approvals[Seat Upgrade Requests]
        PO -->|Monitors| Analytics[Global MRR, ARR, Churn, Collections]
    end

    subgraph Layer 2: Company / Tenant Boundary
        Tenants --> T_Profile[Legal Profile, GST & PAN]
        Tenants --> T_Sub[Subscription Lifecycle & Version History]
        Tenants --> T_Docs[Secure Private Documents in R2]
        Tenants --> T_Quotas[Atomic Quota Enforcement Engine]
    end

    subgraph Layer 3: Company Admin & Tenant Users
        Tenants --> CA[Company Admin]
        CA --> OrgUsers[Manage Tenant Memberships]
        CA --> QuotaReq[Self-Service Seat Request Workflow]
        CA -->|SSO Ticket ES256| HRMS_App[OneClick HRMS Operations]
    end
```

---

## 3. Financial Immutability & Billing Architecture

Financial data in OneClick SaaS is strictly non-repudiable and immutable.

### 3.1 Historical Pricing Integrity
- Modifying a tenant's pricing or plan terms creates a **new subscription version** in `subscriptions` and logs a snapshot in `subscription_history`.
- **Existing invoices are never recalculated or modified**.
- Example:
  - In January, Company A was billed 50 employees × ₹100 = ₹5,000 (+ 18% GST = ₹5,900).
  - In February, the SaaS Owner renegotiates terms to 50 employees × ₹80.
  - The January invoice remains frozen at ₹5,900 in `invoices` and `invoice_items`.
  - The February invoice is generated at 50 × ₹80 = ₹4,000 (+ GST = ₹4,720).

### 3.2 Invoice Snapshots & Adjustments
- When an invoice transitions from `draft` to `unpaid` (published), the tenant's legal name, registered billing address, and GSTIN are serialized into `invoices.company_snapshot`.
- If billing adjustments or refunds occur, the original invoice is preserved. Adjustments are issued exclusively via formal `credit_notes` and `credit_note_items` referencing the invoice ID.

### 3.3 Payment Reconciliation & Webhook Idempotency
- All gateway transactions and manual entries generate an `idempotency_key`.
- Inbound payment gateway webhooks are logged in `payment_webhook_events(event_id)`.
- If an event ID has already been marked as `is_processed = 1`, the edge worker immediately acknowledges the webhook with `200 OK` and skips execution, completely preventing duplicate balance updates or credit additions.

---

## 4. Cloudflare Scalability & Edge Performance

```mermaid
flowchart TD
    Traffic[Incoming Client Traffic] --> WAF[Cloudflare WAF & Rate Limiting]
    WAF --> Edge[Cloudflare Worker API]
    
    subgraph Storage & Compute
        Edge --> D1[(Cloudflare D1: oneclick-saas-db)]
        Edge --> R2[(Cloudflare R2: oneclick-saas-documents)]
        Edge --> KV[(Cloudflare KV: Caching JWKS & Catalogs)]
        Edge --> Queues[Cloudflare Queues: Async Notifications]
    end

    Cron[Cloudflare Cron Trigger 0 2 * * *] --> Edge
```

### 4.1 D1 Query Optimization & Indexing
- Every tenant table is indexed on `(tenant_id, created_at DESC)` or `(tenant_id, status)`.
- **Cursor-Based Pagination**: APIs avoid expensive `OFFSET` queries, utilizing cursor conditions (`WHERE id < :cursor_id ORDER BY id DESC LIMIT 50`) for constant-time $O(1)$ query execution.
- Read-heavy, slowly changing data (such as public JWKS and standard plans) is cached in Worker memory / KV with 10-minute invalidation.

### 4.2 Cloudflare Queues for Background Processing
- Asynchronous tasks (generating PDF invoices, sending notification emails, syncing batch quotas with HRMS) are dispatched to Cloudflare Queues (`oneclick-saas-tasks`) to avoid blocking request threads.
- Queues provide automatic exponential backoff retry for transient network errors.

### 4.3 Database Backup & Disaster Recovery Strategy
- Automated daily logical backups using Cloudflare D1 automated snapshots.
- Scheduled export script triggering `wrangler d1 export` to an encrypted, versioned R2 backup bucket (`oneclick-saas-backups`).

### 4.4 Future Sharding Path
- While a single Cloudflare D1 database comfortably handles thousands of tenants, the architecture supports horizontal database sharding:
  - Hash-based partitioning on `tenant_id`: `shard_key = hash(tenant_id) % num_shards`.
  - The Edge Worker resolves the D1 binding dynamically (`env[shard_key]`), enabling scaling to tens of thousands of organizations with zero architectural rewrite.
