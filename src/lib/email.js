// Invitation Email Template & Delivery Service Abstraction (Phase 3.1 Hardened)
// - Enforces HTTPS webhook URLs outside development.
// - Enforces request timeout via AbortController.
// - Never fabricates delivery success and never exposes secrets or raw tokens in errors.
'use strict';

function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderAdminInvitationEmail({ companyName, adminName, activationUrl, expiresAt, platformName = 'OneClick SaaS Platform' }) {
  const subject = `Activate your Company Admin account for ${companyName}`;
  const expiresDisplay = expiresAt ? new Date(expiresAt).toUTCString() : '7 days';

  const text = [
    `Hello ${adminName || 'Company Admin'},`,
    '',
    `You have been invited as the initial Company Admin for ${companyName} on ${platformName}.`,
    '',
    `Complete your account activation at:`,
    `${activationUrl}`,
    '',
    `This single-use link expires on: ${expiresDisplay}`,
    '',
    'If you did not expect this invitation, you can safely ignore this message.'
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en"><body style="font-family:Inter,Arial,sans-serif;background:#f8fafc;color:#0f172a;padding:24px;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;padding:28px;">
    <h2 style="margin:0 0 12px;font-size:20px;color:#0f172a;">Activate Your Company Admin Account</h2>
    <p style="margin:0 0 12px;font-size:14px;line-height:1.55;">Hello ${escHtml(adminName || 'Company Admin')},</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.55;">
      You have been invited as the initial <strong>Company Admin</strong> for <strong>${escHtml(companyName)}</strong> on ${escHtml(platformName)}.
    </p>
    <p style="margin:0 0 20px;">
      <a href="${escHtml(activationUrl)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:6px;">
        Verify &amp; Activate Account
      </a>
    </p>
    <p style="margin:0 0 8px;font-size:12px;color:#64748b;">
      This single-use invitation expires on <strong>${escHtml(expiresDisplay)}</strong>.
    </p>
    <p style="margin:0;font-size:12px;color:#64748b;">
      If you did not expect this invitation, please ignore this email.
    </p>
  </div>
</body></html>`;

  return { subject, text, html };
}

function validateWebhookUrl(rawUrl, isDev) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { configured: false, valid: true, url: '' };
  }
  const trimmed = rawUrl.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    return { configured: true, valid: false, error: 'Invalid email webhook URL configuration.' };
  }
  if (!parsed.hostname) {
    return { configured: true, valid: false, error: 'Invalid email webhook host configuration.' };
  }
  if (parsed.protocol === 'https:') {
    return { configured: true, valid: true, url: parsed.toString() };
  }
  if (isDev && parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
    return { configured: true, valid: true, url: parsed.toString() };
  }
  return {
    configured: true,
    valid: false,
    error: 'Email webhook URL must use HTTPS in non-development environments.'
  };
}

async function deliverInvitationEmail(env, { toEmail, adminName, companyName, activationUrl, expiresAt }) {
  const isDev = Boolean(env && env.ENVIRONMENT === 'development');
  const platformName = (env && env.PLATFORM_NAME) || 'OneClick SaaS Platform';
  const rendered = renderAdminInvitationEmail({ companyName, adminName, activationUrl, expiresAt, platformName });

  const provider = (env && typeof env.EMAIL_PROVIDER === 'string' && env.EMAIL_PROVIDER.trim())
    ? env.EMAIL_PROVIDER.trim().slice(0, 64)
    : 'webhook';

  const urlCheck = validateWebhookUrl(env ? env.EMAIL_WEBHOOK_URL : '', isDev);
  if (!urlCheck.configured) {
    return {
      delivered: false,
      deliveryStatus: 'unavailable',
      provider: 'none',
      error: null,
      template: rendered
    };
  }
  if (!urlCheck.valid) {
    return {
      delivered: false,
      deliveryStatus: 'failed',
      provider,
      error: urlCheck.error,
      template: rendered
    };
  }

  const headers = { 'Content-Type': 'application/json' };
  if (env && env.EMAIL_API_KEY !== undefined && env.EMAIL_API_KEY !== null) {
    if (typeof env.EMAIL_API_KEY !== 'string' || !env.EMAIL_API_KEY.trim()) {
      return {
        delivered: false,
        deliveryStatus: 'failed',
        provider,
        error: 'Invalid email provider credentials configuration.',
        template: rendered
      };
    }
    headers['Authorization'] = `Bearer ${env.EMAIL_API_KEY.trim()}`;
  }

  const rawTimeout = env && env.EMAIL_WEBHOOK_TIMEOUT_MS !== undefined ? Number(env.EMAIL_WEBHOOK_TIMEOUT_MS) : 8000;
  const timeoutMs = Number.isFinite(rawTimeout) ? Math.max(250, Math.min(15000, Math.floor(rawTimeout))) : 8000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(urlCheck.url, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        to: toEmail,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html
      })
    });
    if (!res.ok) {
      const safeErr = (res.status === 401 || res.status === 403)
        ? 'Email provider rejected credentials.'
        : `Email provider responded with HTTP ${res.status}.`;
      return {
        delivered: false,
        deliveryStatus: 'failed',
        provider,
        error: safeErr,
        template: rendered
      };
    }
    return {
      delivered: true,
      deliveryStatus: 'sent',
      provider,
      error: null,
      template: rendered
    };
  } catch (err) {
    const isTimeout = Boolean(err && (err.name === 'AbortError' || String(err.message || '').toLowerCase().includes('abort')));
    return {
      delivered: false,
      deliveryStatus: 'failed',
      provider,
      error: isTimeout ? 'Email delivery request timed out.' : 'Email delivery request failed.',
      template: rendered
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  renderAdminInvitationEmail,
  deliverInvitationEmail,
  validateWebhookUrl
};
