# OneClick SaaS Platform — Phase 3.1 Security Review
## Audit Findings Closure, Hardening & Threat Re-Evaluation

**Branch**: `feature/phase3-company-admin-activation`  
**Audit Baseline**: `PHASE3_INDEPENDENT_AUDIT_REPORT.md` (`APPROVED WITH CONDITIONS` on `68eded4`)  
**Date**: `2026-11-28`

---

## 1. Audit Findings Resolution Matrix

| Finding ID | Orig. Severity | Security Concern | Remediation Implemented & Verified | Current Status |
| :--- | :--- | :--- | :--- | :--- |
| **P3-AUD-01** | Low | Inviting an existing non-owner email allowed `/activate` to reset shared `platform_users.password_hash` via email-link possession alone. | `/activate` now strictly rejects existing accounts (`409 EXISTING_ACCOUNT_LINK_REQUIRED`); added explicit `/api/v1/admin/invitations/link` requiring existing-password or matching-session proof without altering `password_hash`, `user_sessions`, or other tenant roles; same-tenant role escalation blocked (`409 MEMBERSHIP_ALREADY_EXISTS`); Platform Owners blocked upfront & on activation/linking (`409 ACCOUNT_CONFLICT`). | **RESOLVED** ✅ |
| **P3-AUD-02** | Low | `handleRevokeAdminInvitation` checked raw DB `inv.status` instead of `expires_at <= now`. | Checks effective `Date.parse(inv.expires_at) <= Date.now()`, materializes stale `pending` rows to `'expired'` (`ADMIN_INVITATION_EXPIRED` audit log), rejects with `409 INVITATION_EXPIRED`, and guards revoke SQL with `AND status = 'pending' AND datetime(expires_at) > datetime(?)`. | **RESOLVED** ✅ |
| **P3-AUD-03** | Low | Rate limiters passed `failOpenOnMissingTable: true` universally and risked bypassing limits if `0004` were missing. | Consolidated `getTrustedClientIp(req)` (ignoring `X-Forwarded-For`, `X-Real-IP`, `Forwarded`) and `checkRateLimit(db, key, { env })`: skips missing table ONLY when `env.ENVIRONMENT === 'development'`, and fails CLOSED (`503 SECURITY_INFRASTRUCTURE_UNAVAILABLE`) in production/non-dev across all endpoints. | **RESOLVED** ✅ |
| **P3-AUD-03B** | Low / Ops | `rate_limits` table lacked bounded cleanup for expired windows. | Added `cleanupExpiredRateLimits(db, { maxAgeSeconds: 86400, limit: 500 })` preserving active windows, wired via `scheduled()` Cron handler in `src/index.js` + `wrangler.json` (`"0 */6 * * *"`). | **RESOLVED** ✅ |
| **P3-AUD-04** | Low | Resend/Revoke error handlers left button labels stuck (`Resending...`/`Revoking...`). | Restores original button `textContent` and `disabled` state cleanly, preserves typed revoke reason, prevents concurrent double clicks via `state.invActionInFlight`, and implements `/activate` verified linking form (`#form_link_existing_admin`). | **RESOLVED** ✅ |
| **P3-AUD-05** | Low | Webhook email client lacked HTTPS enforcement, request timeout, and credential error sanitization. | Added `validateWebhookUrl()` (HTTPS mandatory outside dev localhost), `AbortController` timeout (`EMAIL_WEBHOOK_TIMEOUT_MS`, default 8s), blank API key check, and static error sanitization (zero upstream body, secret, or token leakage). | **RESOLVED** ✅ |
| **P3-AUD-06** | Info | Doc env names (`EMAIL_WEBHOOK_AUTH_TOKEN`, `EMAIL_FROM_ADDRESS`) mismatched code (`EMAIL_PROVIDER`, `EMAIL_API_KEY`). | Standardized canonical email configuration contract across `src/lib/email.js`, `PHASE3_IMPLEMENTATION_REPORT.md`, `PHASE3_SECURITY_REVIEW.md`, and Phase 3.1 docs. | **RESOLVED** ✅ |

---

## 2. Full End-to-End Security Control Re-Verification

- **Cryptography & Secrets**: `randomToken(32)` CSPRNG (`crypto.getRandomValues`), SHA-256 `token_hash` storage, `PBKDF2-HMAC-SHA256` (`100,000` rounds, 16-byte random salt), `resolveJwtSecret` fail-closed in production (rejects missing secret & `DEV_FALLBACK_JWT_SECRET`). Zero secrets/credentials in code or bundles.
- **Activation & Linking Atomicity (`PRAGMA foreign_keys = ON`)**: Single `db.batch()` across both `/activate` and `/link` ensures any constraint violation (`CHECK` quota limit, `NOT NULL`, `UNIQUE` `idx_memberships_one_primary_admin` or `tenant_id + user_id`) rolls back completely with zero orphan users, unconsumed tokens, or inflated seat counters.
- **Multi-Tenant Isolation & RBAC**: Verified across Tenant X (existing `employee` membership), Tenant Y (newly linked `company_admin` membership), and Owner endpoints. Neither JWT claims, query params (`?tenantId=`), headers (`X-Tenant-ID`, `X-Tenant-Context`), nor request bodies can cross tenant boundaries or escalate roles.
- **Transport & Browser Security**: Direct `/activate` asset fetch without `/index.html` 307 redirect, HTTP `Referrer-Policy: no-referrer`, `<meta name="referrer" content="no-referrer">`, URL hash scrubbing via `history.replaceState`, `X-Frame-Options: DENY`, CSP `default-src 'self'`, and strict CORS origin allowlisting.

---

## 3. Residual Risks & Production Deployment Prerequisites

| Category | Description | Operational Requirement Before Go-Live |
| :--- | :--- | :--- |
| **Production Environment Bindings** | `wrangler.json` uses placeholder local `database_id` (`00000000-...`) and `ENVIRONMENT: "development"` defaults for safe local development. | Set real D1 `database_id`, R2 bucket bindings, `ENVIRONMENT = "production"`, and secret `JWT_SECRET` (32+ bytes). |
| **Database Schema State** | Production rate limiting now fails closed (`503`) if `rate_limits` (`0004`) is absent. | Apply `0001_phase1_foundation.sql` through `0004_phase3_admin_activation.sql` to remote D1 BEFORE deploying Worker code. |
| **Outbound Email Relay** | Invitations persist safely as `delivery_status = 'unavailable'` until webhook configuration is supplied. | Configure `EMAIL_WEBHOOK_URL` (`https://`), optional `EMAIL_API_KEY`, `EMAIL_PROVIDER`, and optional `EMAIL_WEBHOOK_TIMEOUT_MS`. |
| **Cron Execution** | Scheduled `rate_limits` pruning runs every 6 hours via Cloudflare Workers Cron (`0 */6 * * *`). | Confirm Workers Cron trigger activation in Cloudflare Dashboard after initial production deploy. |

---

## 4. Security Summary Counts (Post Phase 3.1 Remediation)
- **Critical**: `0`
- **High**: `0`
- **Medium**: `0`
- **Low**: `0` unresolved (all 6 Low/operational items remediated cleanly)
- **Info**: `2` non-blocking deployment prerequisites (`P3-AUD-07` prod bindings/secrets, `P3-AUD-08` `src/index.js` mixed CJS/ESM tested via `wrangler dev`).
