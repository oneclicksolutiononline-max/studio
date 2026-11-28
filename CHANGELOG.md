# Changelog — OneClick SaaS Platform

All notable changes to the OneClick SaaS Platform (`oneclick-saas-platform` / `studio`) are documented in this file.

---

## [Phase 1 Foundation] — 2026-11-28

### Added
- **Project Foundation**: Cloudflare Workers configuration (`wrangler.json`), Node.js `package.json`, and static assets setup.
- **Database Migrations (`migrations/0001_phase1_foundation.sql`)**: 9 foundational tables for Phase 1:
  - `platform_users`
  - `system_settings`
  - `tenants`
  - `tenant_settings`
  - `tenant_memberships`
  - `tenant_invitations`
  - `user_sessions`
  - `seat_limits`
  - `audit_logs`
- **WebCrypto Cryptographic Engine (`src/lib/crypto.js`)**: PBKDF2-HMAC-SHA256 password hashing (100,000 rounds, 16-byte random salt), timing-safe verification, high-entropy tokens, UUIDv4.
- **Stateless JWT Engine (`src/lib/jwt.js`)**: WebCrypto HMAC-SHA256 JWT signing and verification with 15-minute TTL.
- **D1 Database Query Helper (`src/lib/db.js`)**: Parameterized query wrappers eliminating SQL injection.
- **Real-Time Session Revocation Middleware (`src/middleware/auth.js`)**: Validates token against `user_sessions.is_revoked`, instantly revoking access on logout or account suspension.
- **The 8-Step Server-Side Tenant Context Resolution Engine (`src/middleware/tenant.js`)**: Derives tenant context strictly from verified `tenant_memberships`, blocking IDOR and cross-tenant access.
- **Role-Based Access Control (`src/middleware/rbac.js`)**: Guards for Platform Owner (`requirePlatformOwner`) and tenant roles/permissions.
- **Concurrency-Safe Atomic Quota Engine (`src/lib/quota.js`)**: Atomic conditional SQL increment preventing 99/100 limit overruns with compensating rollback.
- **Immutable Security Audit Logger (`src/lib/audit.js`)**: Non-repudiable audit trails for authentication, tenant onboarding, status changes, and member mutations.
- **API Endpoints**:
  - `POST /api/v1/auth/login`
  - `POST /api/v1/auth/logout`
  - `GET /api/v1/auth/me`
  - `GET /api/v1/owner/tenants`
  - `POST /api/v1/owner/tenants`
  - `PATCH /api/v1/owner/tenants/:id/status`
  - `GET /api/v1/owner/audit-logs`
  - `GET /api/v1/tenant/profile`
  - `PATCH /api/v1/tenant/settings`
  - `GET /api/v1/tenant/members`
  - `POST /api/v1/tenant/members`
  - `DELETE /api/v1/tenant/members/:id`
- **Frontend Foundation (`public/index.html`)**: Responsive SaaS Studio dashboard with Platform Owner view, Company Admin view, Live Quota progress bar, and Member management.
- **Automated Test Suite (`test/run_all_tests.js`)**: 15 passing unit and integration tests executing against an in-memory SQLite D1 adapter.
