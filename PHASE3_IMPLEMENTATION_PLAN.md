# OneClick SaaS Platform — Phase 3 Implementation Plan
## Secure Company Admin Activation, Identity, Membership & Tenant Access

**Date**: 2026-11-28  
**Branch**: `feature/phase3-company-admin-activation` (branched from `feature/phase2-3-remediation` @ `795615d`)  
**Repository**: `https://github.com/oneclicksolutiononline-max/studio.git`

---

## 1. Existing Architecture Discovered

- **Stack**: Cloudflare Workers (`src/index.js`), Cloudflare D1 (`env.DB` via `src/lib/db.js`), Static Assets (`env.ASSETS` serving `public/`), WebCrypto PBKDF2 + SHA-256 + CSPRNG (`src/lib/crypto.js`), strict HS256 JWT with fail-closed `resolveJwtSecret(env)` (`src/lib/jwt.js`), `user_sessions` DB session tracking (`src/middleware/auth.js`), `requirePlatformOwner` & `requireRole` RBAC (`src/middleware/rbac.js`), 8-step server-side tenant context resolution (`src/middleware/tenant.js`), strict origin-allowlist CORS (`src/lib/cors.js`), and immutable `audit_logs` (`src/lib/audit.js`).
- **Existing Schema & Reused Components**:
  - `platform_users` (`0001`): Global user table (`email COLLATE NOCASE`, `password_hash`, `is_platform_owner`, `status`, lockout tracking). Reused cleanly—no duplicate user table required.
  - `tenant_invitations` (`0001`): Foundational invitation table (`id`, `tenant_id`, `email`, `role`, `token_hash UNIQUE`, `invited_by`, `expires_at`, `accepted_at`, `created_at`). Extended non-destructively in `0004` rather than creating a redundant table.
  - `tenant_memberships` (`0001`): Unified user-to-tenant table (`role` includes `'company_admin'`, `is_primary_admin`, `status`, `deleted_at`, `UNIQUE(tenant_id, user_id)`). Reused directly.
  - `seat_limits` (`0001` & `0002`): Live quota counters (`purchased_users`, `used_users`, `CHECK (used_users >= 0 AND used_users <= purchased_users)`). Initial Company Admin activation atomically increments `used_users` without inflating employee count (`exclude_admin_from_billable`).
  - `tenant_admin_contacts` (`0002`): Captures Phase 2 intended admin contact metadata (`invitation_status IN ('pending_phase_3', 'invited', 'accepted')`). Updated atomically during invitation & activation.
  - `user_sessions` (`0001`): Stateful revocation-capable sessions (`is_revoked`). Reused on Company Admin login.
  - **Email Infrastructure**: No email provider/binding currently exists in `wrangler.json` or `src/`. Must build an honest provider abstraction (`src/lib/email.js`) returning `unavailable` unless a provider is explicitly configured.

---

## 2. Database Changes & Migration Strategy (`migrations/0004_phase3_admin_activation.sql`)

Additive migration preserving existing `0001`–`0003` schemas cleanly:
1. Extend `tenant_invitations` with additive columns:
   - `invitation_type TEXT NOT NULL DEFAULT 'initial_company_admin'`
   - `full_name TEXT`
   - `status TEXT NOT NULL DEFAULT 'pending'`
   - `delivery_status TEXT NOT NULL DEFAULT 'pending'`
   - `delivery_provider TEXT`
   - `delivery_error TEXT`
   - `resend_count INTEGER NOT NULL DEFAULT 0`
   - `superseded_at TEXT`, `superseded_by_invitation_id TEXT`
   - `revoked_at TEXT`, `revoked_by TEXT`, `revoked_reason TEXT`
   - `activated_user_id TEXT`, `idempotency_key TEXT`, `updated_at TEXT`
2. Constraints & Indexes:
   - `idx_invites_one_active_initial`: Partial unique index `ON tenant_invitations(tenant_id) WHERE invitation_type = 'initial_company_admin' AND status = 'pending'` (prevents concurrent duplicate active invitations at DB layer).
   - `idx_memberships_one_primary_admin`: Partial unique index `ON tenant_memberships(tenant_id) WHERE role = 'company_admin' AND is_primary_admin = 1 AND deleted_at IS NULL` (guarantees at most one active primary Company Admin per tenant).
   - `idx_invites_idem_key`: Partial unique index `ON tenant_invitations(idempotency_key) WHERE idempotency_key IS NOT NULL`.
   - `idx_invites_tenant_status`: `ON tenant_invitations(tenant_id, invitation_type, status, created_at DESC)`.
3. Create `rate_limits` table (`key TEXT PRIMARY KEY`, `window_start INTEGER NOT NULL`, `count INTEGER NOT NULL`, `updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP`) for cross-isolate D1-backed rate limiting (honestly documenting single-database SQLite edge caveats).

---

## 3. Admin Lifecycle & Token Security Architecture

- **Lifecycle States**:
  - `NOT_INVITED` -> `INVITED` -> `ACTIVATED`
  - Invitation transitions: `pending` -> `activated` | `revoked` | `expired` | `superseded`.
  - Terminal rules: Once `ACTIVATED` (verified by `idx_memberships_one_primary_admin` and invitation state), no new initial invitations, resends, revocations, or re-activations are permitted. Revoked/Expired require issuing a new invitation (`NOT_INVITED` / `EXPIRED` / `REVOKED` -> `INVITED`), whereas Resend supersedes an active (`pending`) invitation atomically and increments `resend_count`.
- **Activation Token Design**:
  - Generated using 256 bits CSPRNG (`randomToken(32)` -> 64 lowercase hex chars).
  - Only `SHA-256(token)` is persisted in `tenant_invitations.token_hash` (`UNIQUE`). Raw tokens are never stored in D1, never logged, and omitted from ordinary APIs.
  - **URL Fragment Safe Delivery**: Activation links use `#token=<rawToken>` on `/activate` rather than query strings so browsers never send the token to server access logs or HTTP `Referer` headers. Frontend immediately reads `window.location.hash` into memory and scrubs URL history with `history.replaceState(null, '', '/activate')`, paired with `Referrer-Policy: no-referrer`.
- **Development Token Preview & Email Delivery**:
  - `src/lib/email.js` renders clean HTML + text templates without leaking internal IDs.
  - If `EMAIL_WEBHOOK_URL` / provider credentials are configured server-side, attempts HTTP delivery and persists `'sent'` or `'failed'`; otherwise marks `'unavailable'` and never claims email was sent.
  - Only when `env.ENVIRONMENT === 'development'` (Worker binding, non-spoofable) is a `devActivationPreview` URL returned in the Owner invite/resend API response for local QA/testing. Omitted completely in production/staging.

---

## 4. API & Authorization Architecture

### Platform Owner APIs (`/api/v1/owner/tenants/:tenantId/...`, guarded by `authenticate` + `requirePlatformOwner`)
- `GET /api/v1/owner/tenants/:tenantId/admin-activation` — Derived lifecycle status, admin contact, active invitation summary (no hash/raw token), activated admin profile (no password hash), full invitation timeline/history.
- `POST /api/v1/owner/tenants/:tenantId/admin-invitations` — Validates non-deleted eligible tenant, completed onboarding, valid email/name, no activated admin, no active invitation, strict `X-Idempotency-Key` / body key consistency, rate limiting; atomically inserts hashed invitation, updates `tenant_admin_contacts`, logs audit event, invokes email delivery.
- `POST /api/v1/owner/tenants/:tenantId/admin-invitations/:invitationId/resend` — Atomically supersedes prior `pending` invitation, generates fresh 256-bit token, inserts new `pending` invitation with incremented `resend_count`, logs audit event, delivers new invitation. Old token is immediately rejected (`INVITATION_SUPERSEDED`).
- `POST /api/v1/owner/tenants/:tenantId/admin-invitations/:invitationId/revoke` — Atomically marks `pending` invitation as `revoked` with actor, timestamp, optional reason, resets contact status if applicable, logs audit event.

### Public Admin Activation APIs (`/api/v1/admin/...`, JSON POST body, rate-limited, no DB/tenant enumeration)
- `POST /api/v1/admin/invitations/validate` — Validates 64-hex token in POST body, verifies hash, expiry, revocation, superseded state, tenant eligibility, and already-activated state; returns safe UI status (`valid`, `invalid`, `expired`, `revoked`, `superseded`, `already_activated`, `tenant_ineligible`) and non-sensitive company/admin context; logs audit event cleanly.
- `POST /api/v1/admin/activate` — Strict input allowlist (`{ token, password, confirmPassword }` only—rejects client-supplied `email`, `role`, `tenantId`, `status`, `tokenHash`, `passwordHash`). Enforces password complexity (`12..128` chars, upper/lower/digit/symbol, not matching email/companyCode). Executes atomic D1 `batch()`:
  1. Creates (or activates non-owner existing user matching email) row in `platform_users` with PBKDF2-HMAC-SHA256 (100k rounds) first so `activated_user_id` FK holds cleanly under `PRAGMA foreign_keys = ON`.
  2. Conditionally updates `tenant_invitations` (`WHERE id = ? AND status = 'pending' AND datetime(expires_at) > datetime(?) AND EXISTS (...eligible non-deleted tenant...)`).
  3. Atomically inserts `tenant_memberships` (`role = 'company_admin'`, `is_primary_admin = 1`) using `COALESCE((SELECT activated_user_id FROM tenant_invitations WHERE id = ? AND tenant_id = ? AND status = 'activated' AND activated_user_id = ?), NULL)` into `NOT NULL` column `user_id` + `idx_memberships_one_primary_admin` — guaranteeing concurrency/revoke/expiry failure rolls back the entire batch!
  4. Increments `seat_limits.used_users` (`CHECK (used_users <= purchased_users)`).
  5. Marks `tenant_admin_contacts.invitation_status = 'accepted'`.
  6. Appends `ADMIN_ACTIVATION_COMPLETED` to `audit_logs`.
- **Router & Asset Delivery (`wrangler.json` + `src/index.js`)**: `assets.run_worker_first: ["/", "/activate", "/api/*"]` ensures `/activate` enters Worker fetch first; Worker serves `env.ASSETS.fetch(new URL('/', req.url))` directly without `/index.html` 307 redirect so `#token=` fragments and `Referrer-Policy: no-referrer` remain intact.

### Authenticated Company Admin APIs (`/api/v1/auth/login`, `/api/v1/auth/me`, `/api/v1/tenant/*`)
- Existing `POST /api/v1/auth/login` + `resolveTenantContext` enforce tenant isolation from DB memberships only, blocking Owner APIs (`403`) and cross-tenant IDOR (`403`).
- Additional D1 rate-limiting on `/api/v1/auth/login` complements account lockout.

---

## 5. Frontend Design (`public/index.html`, `public/app.js`, `public/styles.css`)

1. **Owner Company Details -> `Admin Activation` Tab** (with lifecycle badge on `Company Info` & list):
   - Full company/subscription summary, Admin contact details, Lifecycle status badge (`NOT_INVITED`, `INVITED`, `ACTIVATED`, `EXPIRED`, `REVOKED`), context-sensitive actions (`Invite Company Admin`, `Resend Invitation`, `Revoke Invitation`, `Create New Invitation`), honest email delivery status, dev-only copyable preview link when returned by backend, and chronological Invitation & Activation History table.
2. **Dedicated Activation Screen (`/activate` / `#activate=<token>`)**:
   - Mobile/desktop responsive centered card matching studio design system, zero internal DB IDs exposed, all 14 states (loading, valid + password strength meter + confirmation, invalid, expired, revoked, superseded, already activated, validation failure, mismatch, processing, success + Sign In CTA, network error, 429 rate-limit, generic safe error).

---

## 6. Verification & Documentation Plan

- **Phase 3 Automated Suite (`test/phase3_admin_activation.test.js`)**: Owner authz, invitation creation, resend, revocation, activation negative/positive paths, password quality, role/tenant manipulation blocking, batch atomicity/rollback simulation, concurrent double-activation races, cross-tenant isolation (Tenant A vs Tenant B across all APIs), rate limiting, disposable D1 migration tests, plus 93/93 regression preservation.
- **Live `wrangler dev` + Local D1 E2E Probes**: Full HTTP lifecycle against Miniflare Worker + real local SQLite D1 (prod vs dev preview omission, owner invite/resend/revoke, activate, admin login, admin accessing `/api/v1/tenant/profile`, admin blocked from `/api/v1/owner/*`, concurrency race, rate limits, CORS, `wrangler deploy --dry-run`).
- **Scope Exclusions**: No Phase 4 invoices/payments, no Phase 6 HRMS sync, no production deploys, no edits to `main` or `rcl-hr-main`.
- **Deliverables**: `PHASE3_IMPLEMENTATION_PLAN.md`, `PHASE3_IMPLEMENTATION_REPORT.md`, `PHASE3_SECURITY_REVIEW.md`, updated `CHANGELOG.md` and `IMPLEMENTATION_PROGRESS.md`.
