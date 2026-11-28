# OneClick SaaS Platform (Studio)

Production-grade Multi-Tenant SaaS Management Platform for **OneClick Solution**.

This platform acts as the global commercial control plane for OneClick software products—starting with HRMS and architected to support future products.

---

## 🏛️ Platform Architecture Overview

```
                                  +------------------------------------+
                                  |        SaaS Platform Owner         |
                                  |    (Global Super Admin Studio)     |
                                  +-----------------+------------------+
                                                    |
                         +--------------------------+--------------------------+
                         |                                                     |
            +------------v------------+                           +------------v------------+
            |    Tenant A (Company)   |                           |    Tenant B (Company)   |
            |     - Subscriptions     |                           |     - Subscriptions     |
            |     - Limits & Quotas   |                           |     - Limits & Quotas   |
            |     - Company Documents |                           |     - Company Documents |
            |     - Company Admin     |                           |     - Company Admin     |
            +------------+------------+                           +------------+------------+
                         |                                                     |
                         | (Secure Server-to-Server API / SSO Tickets)         |
                         v                                                     v
            +-------------------------------------------------------------------------------+
            |                               OneClick HRMS                                   |
            |                  (Isolated Data & Operation Execution)                        |
            +-------------------------------------------------------------------------------+
```

---

## 🚀 Cloudflare-Native Tech Stack

| Component | Technology | Role |
| :--- | :--- | :--- |
| **API / Backend** | Cloudflare Workers (TypeScript / ES Modules) | High-speed, edge compute API layer |
| **Database** | Cloudflare D1 (`oneclick-saas-db`) | Relational SQLite database with strict foreign keys & migrations |
| **Object Storage**| Cloudflare R2 (`oneclick-saas-documents`) | Encrypted, tenant-isolated company & KYC documents |
| **Frontend** | React 18, TypeScript, Vite, Tailwind CSS | High-performance, modern, responsive multi-tenant UI |
| **Security** | Cloudflare Turnstile, WebCrypto, Secure HttpOnly Cookies | Bot protection, robust password hashing, anti-CSRF |
| **Background** | Cloudflare Cron Triggers | Automated subscription lifecycle, renewal alerts, overdue handling |

---

## 📚 Documentation Index

1. [Architecture Plan & Blueprint](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/ARCHITECTURE.md)
2. [Database Schema & ERD](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/DATABASE_SCHEMA.md)
3. [Tenant Security & Isolation](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/TENANT_SECURITY.md)
4. [HRMS Integration Contract](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/HRMS_INTEGRATION.md)
5. [Implementation Roadmap & Progress](file:///c:/Users/aghug/Desktop/oneclick%20ai/oneclick-saas-platform/IMPLEMENTATION_PROGRESS.md)

---

## 🔒 Security Principles
- **Zero Frontend Trust**: Tenant identity is resolved strictly from authenticated server-side sessions, never from query parameters or request bodies.
- **Strict Data Isolation**: Every tenant record is keyed by `tenant_id` and indexed.
- **Data Preservation**: Suspended subscriptions prevent login without deleting historical company data.
