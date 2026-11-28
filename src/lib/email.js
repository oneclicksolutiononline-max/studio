// Invitation Email Template & Delivery Service Abstraction (Phase 3)
// Never fabricates delivery success; reports 'sent', 'failed', or 'unavailable' honestly.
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
    `Complete your account activation by setting your password at:`,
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
        Set Password &amp; Activate Account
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

async function deliverInvitationEmail(env, { toEmail, adminName, companyName, activationUrl, expiresAt }) {
  const platformName = (env && env.PLATFORM_NAME) || 'OneClick SaaS Platform';
  const rendered = renderAdminInvitationEmail({ companyName, adminName, activationUrl, expiresAt, platformName });

  const webhookUrl = env && typeof env.EMAIL_WEBHOOK_URL === 'string' ? env.EMAIL_WEBHOOK_URL.trim() : '';
  if (!webhookUrl) {
    return {
      delivered: false,
      deliveryStatus: 'unavailable',
      provider: 'none',
      error: null,
      template: rendered
    };
  }

  const provider = (env && env.EMAIL_PROVIDER) || 'webhook';
  const headers = { 'Content-Type': 'application/json' };
  if (env && typeof env.EMAIL_API_KEY === 'string' && env.EMAIL_API_KEY.trim()) {
    headers['Authorization'] = `Bearer ${env.EMAIL_API_KEY.trim()}`;
  }

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        to: toEmail,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html
      })
    });
    if (!res.ok) {
      return {
        delivered: false,
        deliveryStatus: 'failed',
        provider,
        error: `Email provider responded with HTTP ${res.status}.`,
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
    return {
      delivered: false,
      deliveryStatus: 'failed',
      provider,
      error: 'Email delivery request failed.',
      template: rendered
    };
  }
}

module.exports = {
  renderAdminInvitationEmail,
  deliverInvitationEmail
};
