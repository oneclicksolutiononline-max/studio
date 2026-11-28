// OneClick Studio — Phase 2 Frontend Application
'use strict';

const state = {
  token: localStorage.getItem('saas_token') || '',
  user: null,
  currentTenantId: localStorage.getItem('saas_tenant_id') || '',
  config: null,
  tenants: [],
  activeSection: 'owner_dashboard',
  wizStep: 1,
  editingTenantId: null,
  wiz: null,
  wizErrors: {},
  detailTenant: null,
  detailActivation: null,
  devActivationPreview: null,
  detailTab: 'info',
  isSubmitting: false,
  invActionInFlight: false,
  act: { token: '', phase: 'loading', data: null, errorMsg: '', fieldErrors: {} }
};

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function $(id) { return document.getElementById(id); }

function toast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.style.background = isError ? '#dc2626' : '#0f172a';
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3800);
}

async function api(path, opts = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
  if (state.currentTenantId) headers['X-Tenant-Context'] = state.currentTenantId;

  const res = await fetch(path, Object.assign({}, opts, { headers }));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || 'Request failed');
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

function formatMoney(minor, currency = 'INR') {
  const sym = (state.config && state.config.currencies.find(c => c.code === currency) || { symbol: '₹' }).symbol;
  return `${sym} ${(Number(minor || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function defaultWizardData() {
  const today = new Date().toISOString().slice(0, 10);
  const nextMonth = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const products = (state.config ? state.config.products : []).map(p => ({
    productKey: p.key,
    isEnabled: p.key === 'oneclick_hrms',
    config: {}
  }));
  const modules = [];
  if (state.config) {
    state.config.products.forEach(p => {
      p.modules.forEach(m => {
        modules.push({
          productKey: p.key,
          moduleKey: m.key,
          isEnabled: p.key === 'oneclick_hrms' && m.defaultEnabled,
          moduleLimit: null
        });
      });
    });
  }

  return {
    idempotencyKey: crypto.randomUUID(),
    company: {
      companyName: '', legalName: '', companyCode: '', industry: 'Construction & Infrastructure',
      companyType: 'Private Limited (Pvt Ltd)', gstNumber: '', panNumber: '', cinNumber: '', udyamNumber: '',
      registeredAddress: '', billingAddress: '', sameAsRegistered: true, city: '', state: 'Maharashtra',
      pincode: '', country: 'India', contactPerson: '', contactDesignation: '', primaryEmail: '',
      primaryMobile: '', alternateMobile: '', website: '', internalNotes: ''
    },
    commercial: {
      currency: 'INR', employeeBillingMethod: 'per_employee',
      purchasedEmployees: 50, billableEmployees: 50, perEmployeeRate: 100,
      purchasedUsers: 10, billableUsers: 10, perUserRate: 0, adminExclusion: true,
      monthlyBaseFee: 0, additionalCharges: 0, setupFee: 0,
      discountType: 'none', discountValue: 0,
      billingCycle: 'monthly', customCycleDays: 30,
      subscriptionStartDate: today, renewalDate: nextMonth, billingStartDate: today,
      gracePeriodDays: 7, paymentTerms: 'Net 15',
      gstEnabled: true, gstRatePercent: 18, taxType: 'CGST_SGST'
    },
    limits: {
      purchasedEmployees: 50, purchasedUsers: 10, billableEmployees: 50, billableUsers: 10,
      adminExclusion: true, maxAdmins: 3, additionalSeatPolicy: 'approval_required',
      seatRequestEnabled: true, storageLimitGb: 5
    },
    products,
    modules,
    subscription: {
      subscriptionName: '', subscriptionType: 'custom', customPlanName: '',
      startDate: today, renewalDate: nextMonth, billingCycle: 'monthly',
      trialEnabled: false, trialStartDate: today, trialEndDate: nextMonth,
      gracePeriodDays: 7, status: 'active'
    },
    adminContact: { fullName: '', email: '', mobile: '', designation: 'Company Admin' },
    documents: {
      agreementRequired: true, agreementStatus: 'pending', agreementDate: '',
      contractStartDate: today, contractEndDate: '', categories: ['GST Certificate', 'PAN', 'Agreement'], notes: ''
    }
  };
}

const CYCLE_MULTIPLIERS = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
const CYCLE_DEFAULT_DAYS = { monthly: 30, quarterly: 90, half_yearly: 180, yearly: 365 };

// Integer Minor-Unit Client Preview (matches backend src/lib/pricing.js)
function computePreviewBilling(c) {
  const toMinor = v => Math.round(Math.max(0, Number(v) || 0) * 100);
  const cycle = c.billingCycle || 'monthly';
  const customDays = Math.max(1, Math.min(1095, parseInt(c.customCycleDays || 30, 10) || 30));
  const days = cycle === 'custom' ? customDays : (CYCLE_DEFAULT_DAYS[cycle] || 30);

  const scale = monthlyMinor => cycle === 'custom'
    ? Math.round((monthlyMinor * days) / 30)
    : monthlyMinor * (CYCLE_MULTIPLIERS[cycle] || 1);

  const empRate = toMinor(c.perEmployeeRate);
  const usrRate = toMinor(c.perUserRate);
  const baseFee = scale(toMinor(c.monthlyBaseFee));
  const addFee = toMinor(c.additionalCharges);
  const empCharges = scale(c.employeeBillingMethod === 'fixed_included' ? 0 : (Math.max(0, Number(c.billableEmployees) || 0)) * empRate);
  const usrCharges = scale((Math.max(0, Number(c.billableUsers) || 0)) * usrRate);
  const sub = empCharges + usrCharges + baseFee + addFee;

  let disc = 0;
  if (c.discountType === 'fixed') disc = Math.min(sub, toMinor(c.discountValue));
  else if (c.discountType === 'percentage') disc = Math.round((sub * Math.min(10000, toMinor(c.discountValue))) / 10000);

  const taxable = Math.max(0, sub - disc);
  const gstBps = Math.min(10000, toMinor(c.gstRatePercent));
  const gst = (c.gstEnabled && c.taxType !== 'EXEMPT') ? Math.round((taxable * gstBps) / 10000) : 0;
  const total = taxable + gst;
  const monthlyEquivalent = cycle === 'custom'
    ? Math.round((total * 30) / days)
    : Math.round(total / (CYCLE_MULTIPLIERS[cycle] || 1));

  return { empCharges, usrCharges, baseFee, addFee, disc, taxable, gst, total, monthlyEquivalent, days, cycle };
}

function extractActivationTokenFromLocation() {
  const hash = window.location.hash || '';
  let tok = '';
  if (hash.startsWith('#token=')) tok = decodeURIComponent(hash.slice(7));
  else if (hash.startsWith('#activate=')) tok = decodeURIComponent(hash.slice(10));
  if (window.location.pathname === '/activate' || tok) {
    if (window.history && window.history.replaceState) {
      window.history.replaceState(null, '', '/activate');
    }
    return { isActivationRoute: true, token: tok.trim() };
  }
  return { isActivationRoute: false, token: '' };
}

function evaluatePasswordStrength(pwd) {
  const s = String(pwd || '');
  const checks = {
    len: s.length >= 12 && s.length <= 128,
    upper: /[A-Z]/.test(s),
    lower: /[a-z]/.test(s),
    digit: /[0-9]/.test(s),
    special: /[^A-Za-z0-9\s]/.test(s),
    noEdgeSpace: s.length === 0 || s === s.trim()
  };
  const score = [checks.len, checks.upper, checks.lower, checks.digit, checks.special].filter(Boolean).length;
  return { checks, score, allMet: checks.len && checks.upper && checks.lower && checks.digit && checks.special && checks.noEdgeSpace };
}

function renderActivationView() {
  const el = $('act_container');
  if (!el) return;
  const a = state.act;
  const goToLoginBtn = `<button type="button" id="btn_act_go_login" class="btn btn-primary" style="width:100%;">Go to Sign In</button>`;

  if (a.phase === 'loading') {
    el.innerHTML = `<h1 style="font-size:1.3rem;font-weight:700;margin-bottom:0.5rem;">Verifying Activation Link</h1>
      <p style="font-size:0.86rem;color:var(--text-muted);margin-bottom:1.15rem;">Checking invitation status securely...</p>
      <div class="skeleton-bar" style="width:85%;"></div>
      <div class="skeleton-bar" style="width:65%;"></div>
      <div class="skeleton-bar" style="width:92%;height:38px;"></div>`;
    return;
  }

  if (a.phase === 'success') {
    const acc = (a.data && a.data.account) || {};
    const credNote = acc.linkedExistingAccount
      ? 'Your existing password and sessions were preserved cleanly. Sign in with your existing password to access your workspace.'
      : 'Your Company Admin account is now active. Sign in with your new password to access your workspace.';
    el.innerHTML = `<div class="notice notice-success"><strong>${acc.linkedExistingAccount ? 'Existing Account Linked Successfully' : 'Account Activated Successfully'}</strong></div>
      <h1 style="font-size:1.3rem;font-weight:700;margin-bottom:0.4rem;">Welcome to ${esc(acc.companyName || 'Your Company')}</h1>
      <p style="font-size:0.875rem;color:var(--text-muted);margin-bottom:1.25rem;">
        ${esc(acc.email || '')} — ${esc(credNote)}
      </p>
      <button type="button" id="btn_act_go_login" class="btn btn-primary" style="width:100%;">Sign In to Company Workspace</button>`;
    $('btn_act_go_login').onclick = () => {
      if (window.history && window.history.replaceState) window.history.replaceState(null, '', '/');
      $('view_activate').classList.add('hidden');
      init();
    };
    return;
  }

  if (a.phase !== 'valid' && a.phase !== 'submitting') {
    const stateMeta = {
      invalid: { cls: 'notice-danger', title: 'Invalid Activation Link', desc: a.errorMsg || 'This activation link is invalid or malformed.' },
      expired: { cls: 'notice-warn', title: 'Invitation Expired', desc: a.errorMsg || 'This activation link has expired. Ask your Platform Owner to issue a new invitation.' },
      revoked: { cls: 'notice-danger', title: 'Invitation Revoked', desc: a.errorMsg || 'This invitation has been revoked and can no longer be used.' },
      superseded: { cls: 'notice-warn', title: 'Invitation Superseded', desc: a.errorMsg || 'A newer invitation was issued for your account. Please use the latest invitation link.' },
      already_activated: { cls: 'notice-info', title: 'Already Activated', desc: a.errorMsg || 'Your Company Admin account is already active. Please sign in.' },
      tenant_ineligible: { cls: 'notice-danger', title: 'Account Not Eligible', desc: a.errorMsg || 'This company account is currently ineligible for activation.' },
      account_conflict: { cls: 'notice-danger', title: 'Account Not Permitted', desc: a.errorMsg || 'This email belongs to a Platform Owner account and cannot be used for Company Admin activation.' },
      account_suspended: { cls: 'notice-danger', title: 'Account Suspended', desc: a.errorMsg || 'This account is suspended. Contact your Platform Owner.' },
      rate_limited: { cls: 'notice-warn', title: 'Too Many Attempts', desc: a.errorMsg || 'Too many requests detected. Please wait a few minutes and try again.' },
      network_error: { cls: 'notice-danger', title: 'Network Connection Error', desc: a.errorMsg || 'Unable to reach the server. Please check your connection and retry.' },
      error: { cls: 'notice-danger', title: 'Activation Unavailable', desc: a.errorMsg || 'Unable to process this activation request safely.' }
    };
    const meta = stateMeta[a.phase] || stateMeta.error;
    const companyLine = a.data && a.data.companyName ? `<div class="act-meta-card"><strong>Company:</strong> ${esc(a.data.companyName)}</div>` : '';
    el.innerHTML = `<h1 style="font-size:1.3rem;font-weight:700;margin-bottom:0.75rem;">${esc(meta.title)}</h1>
      ${companyLine}
      <div class="notice ${meta.cls}">${esc(meta.desc)}</div>
      ${a.phase === 'network_error' ? `<button type="button" id="btn_act_retry" class="btn btn-secondary" style="width:100%;margin-bottom:0.6rem;">Retry Validation</button>` : ''}
      ${goToLoginBtn}`;
    if ($('btn_act_retry')) $('btn_act_retry').onclick = loadActivationView;
    $('btn_act_go_login').onclick = () => {
      if (window.history && window.history.replaceState) window.history.replaceState(null, '', '/');
      $('view_activate').classList.add('hidden');
      init();
    };
    return;
  }

  const inv = (a.data && a.data.invitation) || {};
  const errP = a.fieldErrors.password ? `<div class="field-error">${esc(a.fieldErrors.password)}</div>` : '';
  const errC = a.fieldErrors.confirmPassword ? `<div class="field-error">${esc(a.fieldErrors.confirmPassword)}</div>` : '';
  const topErr = a.errorMsg ? `<div class="notice notice-danger">${esc(a.errorMsg)}</div>` : '';
  const isBusy = a.phase === 'submitting';

  const applyServerErrorState = (resStatus, data) => {
    if (resStatus === 429) {
      state.act.phase = 'rate_limited';
      state.act.errorMsg = data.message;
    } else if (data.error === 'INVITATION_EXPIRED') {
      state.act.phase = 'expired';
      state.act.errorMsg = data.message;
    } else if (data.error === 'INVITATION_REVOKED') {
      state.act.phase = 'revoked';
      state.act.errorMsg = data.message;
    } else if (data.error === 'INVITATION_SUPERSEDED') {
      state.act.phase = 'superseded';
      state.act.errorMsg = data.message;
    } else if (data.error === 'INVITATION_ALREADY_USED') {
      state.act.phase = 'already_activated';
      state.act.errorMsg = data.message;
    } else if (data.error === 'TENANT_INELIGIBLE') {
      state.act.phase = 'tenant_ineligible';
      state.act.errorMsg = data.message;
    } else if (data.error === 'ACCOUNT_CONFLICT') {
      state.act.phase = 'account_conflict';
      state.act.errorMsg = data.message;
    } else if (data.error === 'ACCOUNT_SUSPENDED') {
      state.act.phase = 'account_suspended';
      state.act.errorMsg = data.message;
    } else if (data.error === 'EXISTING_ACCOUNT_LINK_REQUIRED') {
      state.act.phase = 'valid';
      if (state.act.data && state.act.data.invitation) state.act.data.invitation.existingAccount = true;
      state.act.errorMsg = data.message;
    } else if (resStatus === 400 && data.errors) {
      state.act.phase = 'valid';
      state.act.fieldErrors = data.errors;
      state.act.errorMsg = data.message;
    } else {
      state.act.phase = 'valid';
      state.act.errorMsg = data.message || 'Activation failed. Please verify your inputs.';
    }
  };

  if (inv.existingAccount) {
    el.innerHTML = `<h1 style="font-size:1.35rem;font-weight:700;margin-bottom:0.35rem;">Link Existing Account</h1>
      <p style="font-size:0.85rem;color:var(--text-muted);margin-bottom:1rem;">Verify your existing account password to link this Company Admin workspace without changing your credentials.</p>
      <div class="act-meta-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.4rem;">
          <strong>${esc(inv.companyName || '')}</strong>
          <span class="badge badge-invited">EXISTING ACCOUNT</span>
        </div>
        <div><strong>Admin:</strong> ${esc(inv.adminName || 'Company Admin')}</div>
        <div><strong>Email:</strong> ${esc(inv.email || '')}</div>
        <div><strong>Role:</strong> ${esc(inv.roleLabel || 'Company Admin')}</div>
      </div>
      <div class="notice notice-info">Your existing password and active sessions will remain unchanged.</div>
      ${topErr}
      <form id="form_link_existing_admin">
        <div class="form-group">
          <label class="form-label" for="act_current_password">Existing Account Password <span class="req">*</span></label>
          <input type="password" id="act_current_password" autocomplete="current-password" required ${isBusy ? 'disabled' : ''} placeholder="Enter your current account password">
        </div>
        <button type="submit" id="btn_act_link_submit" class="btn btn-primary" style="width:100%;" ${isBusy ? 'disabled' : ''}>
          ${isBusy ? 'Verifying & Linking...' : 'Verify & Link Company Admin Account'}
        </button>
      </form>`;

    $('form_link_existing_admin').onsubmit = async e => {
      e.preventDefault();
      if (state.act.phase === 'submitting') return;
      const currentPassword = $('act_current_password').value;
      if (!currentPassword) {
        state.act.errorMsg = 'Current password is required to verify account ownership.';
        renderActivationView();
        return;
      }
      state.act.phase = 'submitting';
      state.act.errorMsg = '';
      state.act.fieldErrors = {};
      renderActivationView();
      try {
        const res = await fetch('/api/v1/admin/invitations/link', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: state.act.token, currentPassword })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          state.act.token = '';
          state.act.phase = 'success';
          state.act.data = data;
          renderActivationView();
          return;
        }
        applyServerErrorState(res.status, data);
        renderActivationView();
      } catch (_) {
        state.act.phase = 'network_error';
        state.act.errorMsg = 'Network error while verifying and linking account.';
        renderActivationView();
      }
    };
    return;
  }

  el.innerHTML = `<h1 style="font-size:1.35rem;font-weight:700;margin-bottom:0.35rem;">Activate Company Admin</h1>
    <p style="font-size:0.85rem;color:var(--text-muted);margin-bottom:1rem;">Set a strong password to complete your initial Company Admin setup.</p>
    <div class="act-meta-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.4rem;">
        <strong>${esc(inv.companyName || '')}</strong>
        <span class="badge badge-invited">VALID INVITATION</span>
      </div>
      <div><strong>Admin:</strong> ${esc(inv.adminName || 'Company Admin')}</div>
      <div><strong>Email:</strong> ${esc(inv.email || '')}</div>
      <div><strong>Role:</strong> ${esc(inv.roleLabel || 'Company Admin')}</div>
    </div>
    ${topErr}
    <form id="form_activate_admin">
      <div class="form-group">
        <label class="form-label" for="act_password">Create Password <span class="req">*</span></label>
        <input type="password" id="act_password" autocomplete="new-password" required ${isBusy ? 'disabled' : ''} placeholder="Minimum 12 characters">
        <div class="pwd-meter"><div id="act_pwd_fill" class="pwd-fill"></div></div>
        <ul class="pwd-req-list">
          <li id="req_len">12+ characters</li>
          <li id="req_upper">Uppercase (A-Z)</li>
          <li id="req_lower">Lowercase (a-z)</li>
          <li id="req_digit">Number (0-9)</li>
          <li id="req_special">Special character</li>
        </ul>
        ${errP}
      </div>
      <div class="form-group">
        <label class="form-label" for="act_confirm_password">Confirm Password <span class="req">*</span></label>
        <input type="password" id="act_confirm_password" autocomplete="new-password" required ${isBusy ? 'disabled' : ''} placeholder="Re-enter password">
        ${errC}
      </div>
      <button type="submit" id="btn_act_submit" class="btn btn-primary" style="width:100%;" ${isBusy ? 'disabled' : ''}>
        ${isBusy ? 'Activating Account...' : 'Activate Company Admin Account'}
      </button>
    </form>`;

  const updatePwdMeter = () => {
    const val = $('act_password').value;
    const res = evaluatePasswordStrength(val);
    const fill = $('act_pwd_fill');
    const pct = Math.round((res.score / 5) * 100);
    fill.style.width = `${pct}%`;
    fill.style.background = res.score <= 2 ? 'var(--danger)' : (res.score <= 4 ? 'var(--warning)' : 'var(--success)');
    $('req_len').className = res.checks.len ? 'pwd-req-met' : '';
    $('req_upper').className = res.checks.upper ? 'pwd-req-met' : '';
    $('req_lower').className = res.checks.lower ? 'pwd-req-met' : '';
    $('req_digit').className = res.checks.digit ? 'pwd-req-met' : '';
    $('req_special').className = res.checks.special ? 'pwd-req-met' : '';
  };

  if ($('act_password')) {
    $('act_password').oninput = updatePwdMeter;
  }

  $('form_activate_admin').onsubmit = async e => {
    e.preventDefault();
    if (state.act.phase === 'submitting') return;
    const pwd = $('act_password').value;
    const cpwd = $('act_confirm_password').value;
    const strength = evaluatePasswordStrength(pwd);
    const fErr = {};
    if (!strength.allMet) fErr.password = 'Password must be 12–128 chars with uppercase, lowercase, number, and special character.';
    if (pwd !== cpwd) fErr.confirmPassword = 'Passwords do not match.';
    if (Object.keys(fErr).length > 0) {
      state.act.fieldErrors = fErr;
      state.act.errorMsg = '';
      renderActivationView();
      $('act_password').value = pwd;
      $('act_confirm_password').value = cpwd;
      updatePwdMeter();
      return;
    }

    state.act.phase = 'submitting';
    state.act.fieldErrors = {};
    state.act.errorMsg = '';
    renderActivationView();

    try {
      const res = await fetch('/api/v1/admin/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: state.act.token, password: pwd, confirmPassword: cpwd })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        state.act.token = '';
        state.act.phase = 'success';
        state.act.data = data;
        renderActivationView();
        return;
      }
      applyServerErrorState(res.status, data);
      renderActivationView();
    } catch (_) {
      state.act.phase = 'network_error';
      state.act.errorMsg = 'Network error while activating account.';
      renderActivationView();
    }
  };
}

async function loadActivationView() {
  if (!state.act.token) {
    state.act.phase = 'invalid';
    state.act.errorMsg = 'No activation token was found in the URL.';
    renderActivationView();
    return;
  }
  state.act.phase = 'loading';
  state.act.errorMsg = '';
  state.act.fieldErrors = {};
  renderActivationView();

  try {
    const res = await fetch('/api/v1/admin/invitations/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: state.act.token })
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 429) {
      state.act.phase = 'rate_limited';
      state.act.errorMsg = data.message;
    } else if (data.state) {
      state.act.phase = data.state;
      state.act.data = data;
      state.act.errorMsg = data.message || '';
    } else if (!res.ok) {
      state.act.phase = 'invalid';
      state.act.errorMsg = data.message || 'Invalid or expired activation token.';
    } else {
      state.act.phase = 'error';
      state.act.errorMsg = 'Unexpected validation response.';
    }
  } catch (_) {
    state.act.phase = 'network_error';
    state.act.errorMsg = 'Network error while verifying invitation link.';
  }
  renderActivationView();
}

async function init() {
  const actLoc = extractActivationTokenFromLocation();
  if (actLoc.isActivationRoute) {
    state.act.token = actLoc.token;
    $('view_login').classList.add('hidden');
    $('app_shell').classList.add('hidden');
    $('view_activate').classList.remove('hidden');
    await loadActivationView();
    return;
  }
  $('view_activate').classList.add('hidden');

  if (!state.token) {
    $('view_login').classList.remove('hidden');
    $('app_shell').classList.add('hidden');
    return;
  }
  try {
    const me = await api('/api/v1/auth/me');
    state.user = me.user;
    $('view_login').classList.add('hidden');
    $('app_shell').classList.remove('hidden');
    $('user_name').textContent = me.user.fullName;

    if (me.user.isPlatformOwner) {
      $('user_badge').textContent = 'Platform Owner';
      $('user_badge').className = 'badge badge-owner';
      $('sidebar_owner').classList.remove('hidden');
      $('sidebar_admin').classList.add('hidden');
      const cfg = await api('/api/v1/owner/onboarding/config');
      state.config = cfg.config;
      navigate('owner_dashboard');
    } else {
      $('user_badge').textContent = 'Company Workspace';
      $('user_badge').className = 'badge badge-trial';
      $('sidebar_owner').classList.add('hidden');
      $('sidebar_admin').classList.remove('hidden');
      if (me.tenants && me.tenants.length > 0 && !state.currentTenantId) {
        state.currentTenantId = me.tenants[0].tenantId;
        localStorage.setItem('saas_tenant_id', state.currentTenantId);
      }
      navigate('admin_workspace');
    }
  } catch (e) {
    logout();
  }
}

function navigate(sec) {
  state.activeSection = sec;
  ['owner_dashboard', 'owner_companies', 'owner_wizard', 'owner_details', 'owner_audit', 'admin_workspace'].forEach(s => {
    $(`sec_${s}`).classList.toggle('hidden', s !== sec);
  });
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.nav === sec);
  });

  const crumbs = {
    owner_dashboard: 'Home / <strong>Dashboard</strong>',
    owner_companies: 'Home / Customers / <strong>Companies</strong>',
    owner_wizard: `Home / Customers / Companies / <strong>${state.editingTenantId ? 'Edit Company' : 'Add Company'}</strong>`,
    owner_details: 'Home / Customers / Companies / <strong>Company Details</strong>',
    owner_audit: 'Home / Governance / <strong>Audit Logs</strong>',
    admin_workspace: 'Home / <strong>Company Dashboard</strong>'
  };
  $('breadcrumbs').innerHTML = crumbs[sec] || 'Home';

  if (sec === 'owner_dashboard') loadOwnerDashboard();
  if (sec === 'owner_companies') loadCompaniesList();
  if (sec === 'owner_wizard') renderWizard();
  if (sec === 'owner_audit') loadAuditLogs();
  if (sec === 'admin_workspace') loadAdminWorkspace();
}

async function loadOwnerDashboard() {
  try {
    const res = await api('/api/v1/owner/tenants');
    state.tenants = res.tenants || [];
    $('kpi_total').textContent = state.tenants.length;
    $('kpi_active').textContent = state.tenants.filter(t => t.status === 'active').length;
    $('kpi_trial').textContent = state.tenants.filter(t => t.status === 'trial').length;
    $('kpi_seats').textContent = state.tenants.reduce((a, t) => a + (t.purchased_employees || 0), 0);
    renderTenantTable($('dash_recent_table'), state.tenants.slice(0, 6));
  } catch (e) { toast(e.message, true); }
}

async function loadCompaniesList() {
  try {
    const q = encodeURIComponent($('filter_q').value.trim());
    const st = encodeURIComponent($('filter_status').value);
    const res = await api(`/api/v1/owner/tenants?q=${q}&status=${st}`);
    state.tenants = res.tenants || [];
    renderTenantTable($('companies_table_wrap'), state.tenants);
  } catch (e) { toast(e.message, true); }
}

function renderTenantTable(container, rows) {
  if (!rows.length) {
    container.innerHTML = `<div style="text-align:center;padding:2.5rem;color:var(--text-muted);">
      <p style="margin-bottom:0.75rem;">No companies found.</p>
      <button class="btn btn-primary btn-sm" onclick="startNewOnboarding()">+ Add First Company</button>
    </div>`;
    return;
  }
  container.innerHTML = `<table>
    <thead><tr>
      <th>Company</th><th>Code</th><th>Industry / City</th><th>Limits (Used / Limit)</th><th>Est. Recurring</th><th>Admin Status</th><th>Status</th><th>Action</th>
    </tr></thead>
    <tbody>${rows.map(t => `<tr>
      <td><strong>${esc(t.company_name)}</strong><div style="font-size:0.75rem;color:var(--text-muted);">${esc(t.gst_number || 'No GSTIN')}</div></td>
      <td><code>${esc(t.company_code)}</code></td>
      <td>${esc(t.industry || '—')}<div style="font-size:0.75rem;color:var(--text-muted);">${esc(t.city || '')}</div></td>
      <td>${t.used_employees || 0} / <strong>${t.purchased_employees || 0}</strong> emp</td>
      <td>${formatMoney(t.estimated_total_recurring_minor || 0, t.currency || 'INR')} <span style="font-size:0.72rem;color:var(--text-muted);">/${esc(t.billing_cycle || 'mo')}</span></td>
      <td><span class="badge badge-draft">${esc(t.admin_invitation_status || 'pending_phase_3')}</span></td>
      <td><span class="badge badge-${esc(t.status)}">${esc(t.status)}</span></td>
      <td><button class="btn btn-secondary btn-sm" data-view-id="${esc(t.id)}">Manage</button></td>
    </tr>`).join('')}</tbody>
  </table>`;
  container.querySelectorAll('[data-view-id]').forEach(b => {
    b.onclick = () => openTenantDetails(b.dataset.viewId);
  });
}

window.startNewOnboarding = function() {
  state.editingTenantId = null;
  state.wiz = defaultWizardData();
  state.wizStep = 1;
  state.wizErrors = {};
  $('wizard_title').textContent = 'Add Company — Onboarding Wizard';
  navigate('owner_wizard');
};

const WIZ_STEPS = [
  'Company Info', 'Commercial', 'Limits', 'Products & Modules',
  'Subscription', 'Admin Contact', 'Agreements', 'Review'
];

function renderWizard() {
  if (!state.wiz) state.wiz = defaultWizardData();
  $('wizard_stepper').innerHTML = WIZ_STEPS.map((label, i) => {
    const n = i + 1;
    const cls = n === state.wizStep ? 'active' : (n < state.wizStep ? 'done' : '');
    return `<button type="button" class="step-btn ${cls}" data-step="${n}"><span class="step-num">${n}</span>${label}</button>`;
  }).join('');

  $('wizard_stepper').querySelectorAll('.step-btn').forEach(b => {
    b.onclick = () => {
      syncWizardDomToState();
      state.wizStep = Number(b.dataset.step);
      renderWizard();
    };
  });

  $('btn_wiz_prev').disabled = state.wizStep === 1;
  $('btn_wiz_next').classList.toggle('hidden', state.wizStep === 8);
  $('btn_wiz_submit').classList.toggle('hidden', state.wizStep !== 8);
  $('btn_wiz_submit').textContent = state.editingTenantId ? 'Save Changes' : 'Create Company';

  const body = $('wizard_body');
  const w = state.wiz;
  const errHtml = k => state.wizErrors[k] ? `<div class="field-error">${esc(state.wizErrors[k])}</div>` : '';

  if (state.wizStep === 1) {
    const c = w.company;
    body.innerHTML = `<div class="grid-2">
      <div class="form-group"><label class="form-label">Company Name <span class="req">*</span></label><input id="w_c_name" type="text" value="${esc(c.companyName)}">${errHtml('companyName')}</div>
      <div class="form-group"><label class="form-label">Legal Company Name</label><input id="w_c_legal" type="text" value="${esc(c.legalName)}"></div>
      <div class="form-group"><label class="form-label">Company Code <span class="req">*</span></label><input id="w_c_code" type="text" value="${esc(c.companyCode)}" style="text-transform:uppercase;" placeholder="e.g. RCL">${errHtml('companyCode')}</div>
      <div class="form-group"><label class="form-label">Company Type</label><select id="w_c_type">${state.config.companyTypes.map(t => `<option ${c.companyType===t?'selected':''}>${esc(t)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">Industry</label><select id="w_c_ind">${state.config.industries.map(t => `<option ${c.industry===t?'selected':''}>${esc(t)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">GSTIN (Optional)</label><input id="w_c_gst" type="text" value="${esc(c.gstNumber)}" style="text-transform:uppercase;" placeholder="27AABCU9603R1ZM">${errHtml('gstNumber')}</div>
      <div class="form-group"><label class="form-label">PAN (Optional)</label><input id="w_c_pan" type="text" value="${esc(c.panNumber)}" style="text-transform:uppercase;" placeholder="AABCU9603R">${errHtml('panNumber')}</div>
      <div class="form-group"><label class="form-label">CIN (Optional)</label><input id="w_c_cin" type="text" value="${esc(c.cinNumber)}" style="text-transform:uppercase;">${errHtml('cinNumber')}</div>
      <div class="form-group"><label class="form-label">Udyam Number (Optional)</label><input id="w_c_udyam" type="text" value="${esc(c.udyamNumber)}"></div>
      <div class="form-group"><label class="form-label">Website</label><input id="w_c_web" type="text" value="${esc(c.website)}" placeholder="https://example.com"></div>
      <div class="form-group"><label class="form-label">Contact Person <span class="req">*</span></label><input id="w_c_person" type="text" value="${esc(c.contactPerson)}">${errHtml('contactPerson')}</div>
      <div class="form-group"><label class="form-label">Contact Designation</label><input id="w_c_desig" type="text" value="${esc(c.contactDesignation)}"></div>
      <div class="form-group"><label class="form-label">Primary Email <span class="req">*</span></label><input id="w_c_email" type="email" value="${esc(c.primaryEmail)}">${errHtml('primaryEmail')}</div>
      <div class="form-group"><label class="form-label">Primary Mobile <span class="req">*</span></label><input id="w_c_mobile" type="text" value="${esc(c.primaryMobile)}" placeholder="9876543210">${errHtml('primaryMobile')}</div>
      <div class="form-group"><label class="form-label">City <span class="req">*</span></label><input id="w_c_city" type="text" value="${esc(c.city)}">${errHtml('city')}</div>
      <div class="form-group"><label class="form-label">State <span class="req">*</span></label><select id="w_c_state">${state.config.indianStates.map(s => `<option ${c.state===s?'selected':''}>${esc(s)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">PIN Code <span class="req">*</span></label><input id="w_c_pin" type="text" value="${esc(c.pincode)}">${errHtml('pincode')}</div>
      <div class="form-group"><label class="form-label">Country</label><input id="w_c_country" type="text" value="${esc(c.country)}"></div>
    </div>
    <div class="grid-2">
      <div class="form-group"><label class="form-label">Registered Address</label><textarea id="w_c_raddr" rows="2">${esc(c.registeredAddress)}</textarea></div>
      <div class="form-group"><label class="form-label">Billing Address</label><textarea id="w_c_baddr" rows="2">${esc(c.billingAddress)}</textarea></div>
    </div>
    <div class="form-group"><label class="form-label">Internal Notes</label><textarea id="w_c_notes" rows="2">${esc(c.internalNotes)}</textarea></div>`;
  } else if (state.wizStep === 2) {
    const cm = w.commercial;
    const calc = computePreviewBilling(cm);
    body.innerHTML = `<div class="grid-2">
      <div>
        <div class="grid-2">
          <div class="form-group"><label class="form-label">Currency</label><select id="w_cm_cur">${state.config.currencies.map(x => `<option value="${x.code}" ${cm.currency===x.code?'selected':''}>${x.code} (${x.symbol})</option>`).join('')}</select></div>
          <div class="form-group"><label class="form-label">Billing Cycle</label><select id="w_cm_cycle">${state.config.billingCycles.map(x => `<option value="${x.key}" ${cm.billingCycle===x.key?'selected':''}>${x.label}</option>`).join('')}</select></div>
          <div id="w_cm_cdays_wrap" class="form-group ${cm.billingCycle==='custom'?'':'hidden'}"><label class="form-label">Custom Cycle Duration (Days) <span class="req">*</span></label><input id="w_cm_cdays" type="number" min="1" max="1095" value="${cm.customCycleDays || 45}">${errHtml('customCycleDays')}</div>
          <div class="form-group"><label class="form-label">Billable Employees</label><input id="w_cm_bemp" type="number" min="0" value="${cm.billableEmployees}"></div>
          <div class="form-group"><label class="form-label">Monthly Per Employee Rate</label><input id="w_cm_erate" type="number" min="0" step="0.01" value="${cm.perEmployeeRate}"></div>
          <div class="form-group"><label class="form-label">Billable Login Users</label><input id="w_cm_busr" type="number" min="0" value="${cm.billableUsers}"></div>
          <div class="form-group"><label class="form-label">Monthly Per User Rate</label><input id="w_cm_urate" type="number" min="0" step="0.01" value="${cm.perUserRate}"></div>
          <div class="form-group"><label class="form-label">Monthly Base Fee (30d unit)</label><input id="w_cm_base" type="number" min="0" step="0.01" value="${cm.monthlyBaseFee}"></div>
          <div class="form-group"><label class="form-label">Additional Cycle Charges</label><input id="w_cm_add" type="number" min="0" step="0.01" value="${cm.additionalCharges}"></div>
          <div class="form-group"><label class="form-label">Discount Type</label><select id="w_cm_dtype"><option value="none" ${cm.discountType==='none'?'selected':''}>None</option><option value="fixed" ${cm.discountType==='fixed'?'selected':''}>Fixed Cycle Amount</option><option value="percentage" ${cm.discountType==='percentage'?'selected':''}>Percentage (%)</option></select></div>
          <div class="form-group"><label class="form-label">Discount Value</label><input id="w_cm_dval" type="number" min="0" step="0.01" value="${cm.discountValue}"></div>
          <div class="form-group"><label class="form-label">Tax Type</label><select id="w_cm_ttype"><option value="CGST_SGST" ${cm.taxType==='CGST_SGST'?'selected':''}>CGST + SGST</option><option value="IGST" ${cm.taxType==='IGST'?'selected':''}>IGST</option><option value="EXEMPT" ${cm.taxType==='EXEMPT'?'selected':''}>Tax Exempt</option></select></div>
          <div class="form-group"><label class="form-label">GST Rate (%)</label><input id="w_cm_gst" type="number" min="0" max="100" step="0.01" value="${cm.gstRatePercent}"></div>
        </div>
      </div>
      <div class="billing-box">
        <h3 style="font-size:1rem;font-weight:700;margin-bottom:0.5rem;">Estimated Cycle Breakdown</h3>
        <div class="notice notice-info" style="font-size:0.78rem;">Unit rates are 30-day monthly rates scaled by billing cycle (<strong id="pv_cycle_label">${esc(calc.cycle.toUpperCase())} / ${calc.days} days</strong>). No invoice or payment is generated in Phase 2.</div>
        <div class="billing-row"><span>Cycle Employee Charges</span><strong id="pv_emp">${formatMoney(calc.empCharges, cm.currency)}</strong></div>
        <div class="billing-row"><span>Cycle User Charges</span><strong id="pv_usr">${formatMoney(calc.usrCharges, cm.currency)}</strong></div>
        <div class="billing-row"><span>Cycle Base Fee</span><strong id="pv_base">${formatMoney(calc.baseFee, cm.currency)}</strong></div>
        <div class="billing-row"><span>Additional Charges</span><strong id="pv_add">${formatMoney(calc.addFee, cm.currency)}</strong></div>
        <div class="billing-row"><span>Discount</span><strong id="pv_disc">- ${formatMoney(calc.disc, cm.currency)}</strong></div>
        <div class="billing-row"><span>Taxable Amount</span><strong id="pv_taxable">${formatMoney(calc.taxable, cm.currency)}</strong></div>
        <div class="billing-row"><span>GST</span><strong id="pv_gst">${formatMoney(calc.gst, cm.currency)}</strong></div>
        <div class="billing-row billing-total"><span>Estimated Cycle Total (<span id="pv_days_lbl">${calc.days}d</span>)</span><span id="pv_total">${formatMoney(calc.total, cm.currency)}</span></div>
        <div class="billing-row" style="font-size:0.82rem;color:var(--text-muted);margin-top:0.25rem;"><span>Monthly Equivalent (Normalized 30d)</span><strong id="pv_monthly_eq">${formatMoney(calc.monthlyEquivalent, cm.currency)} / mo</strong></div>
      </div>
    </div>`;
    ['w_cm_cur','w_cm_cycle','w_cm_cdays','w_cm_bemp','w_cm_erate','w_cm_busr','w_cm_urate','w_cm_base','w_cm_add','w_cm_dtype','w_cm_dval','w_cm_ttype','w_cm_gst'].forEach(id => {
      if (!$(id)) return;
      $(id).oninput = () => {
        syncWizardDomToState();
        $('w_cm_cdays_wrap').classList.toggle('hidden', state.wiz.commercial.billingCycle !== 'custom');
        const c2 = computePreviewBilling(state.wiz.commercial);
        const cur = state.wiz.commercial.currency;
        $('pv_cycle_label').textContent = `${c2.cycle.toUpperCase()} / ${c2.days} days`;
        $('pv_days_lbl').textContent = `${c2.days}d`;
        $('pv_emp').textContent = formatMoney(c2.empCharges, cur);
        $('pv_usr').textContent = formatMoney(c2.usrCharges, cur);
        $('pv_base').textContent = formatMoney(c2.baseFee, cur);
        $('pv_add').textContent = formatMoney(c2.addFee, cur);
        $('pv_disc').textContent = `- ${formatMoney(c2.disc, cur)}`;
        $('pv_taxable').textContent = formatMoney(c2.taxable, cur);
        $('pv_gst').textContent = formatMoney(c2.gst, cur);
        $('pv_total').textContent = formatMoney(c2.total, cur);
        $('pv_monthly_eq').textContent = `${formatMoney(c2.monthlyEquivalent, cur)} / mo`;
      };
    });
  } else if (state.wizStep === 3) {
    const l = w.limits;
    body.innerHTML = `<div class="grid-3" style="margin-bottom:1.25rem;">
      <div class="stat-card"><div class="stat-label">Employees Preview</div><div class="stat-value">0 / ${l.purchasedEmployees}</div></div>
      <div class="stat-card"><div class="stat-label">Login Users Preview</div><div class="stat-value">0 / ${l.purchasedUsers}</div></div>
      <div class="stat-card"><div class="stat-label">Billable Seats</div><div class="stat-value">${l.billableEmployees} Emp / ${l.billableUsers} Usr</div></div>
    </div>
    <div class="grid-2">
      <div class="form-group"><label class="form-label">Purchased Employee Limit</label><input id="w_l_pemp" type="number" min="1" value="${l.purchasedEmployees}">${errHtml('purchasedEmployees')}</div>
      <div class="form-group"><label class="form-label">Purchased Login User Limit</label><input id="w_l_pusr" type="number" min="1" value="${l.purchasedUsers}">${errHtml('purchasedUsers')}</div>
      <div class="form-group"><label class="form-label">Maximum Admins</label><input id="w_l_maxadm" type="number" min="1" value="${l.maxAdmins}"></div>
      <div class="form-group"><label class="form-label">Storage Limit (GB)</label><input id="w_l_stor" type="number" min="1" value="${l.storageLimitGb}"></div>
      <div class="form-group"><label class="form-label">Additional Seat Policy</label><select id="w_l_pol"><option value="approval_required" ${l.additionalSeatPolicy==='approval_required'?'selected':''}>Approval Required</option><option value="hard_block" ${l.additionalSeatPolicy==='hard_block'?'selected':''}>Hard Block</option></select></div>
    </div>
    <label class="checkbox-row"><input id="w_l_excl" type="checkbox" ${l.adminExclusion?'checked':''}> Exclude Company Admin from Billable Employee Limit</label>`;
  } else if (state.wizStep === 4) {
    body.innerHTML = `<div class="notice notice-info">Disabling any module preserves existing tenant operational data safely.</div>
    <div class="grid-2">${state.config.products.map(p => {
      const pState = w.products.find(x => x.productKey === p.key) || { isEnabled: false };
      const mods = p.modules.map(m => {
        const mState = w.modules.find(x => x.productKey === p.key && x.moduleKey === m.key) || { isEnabled: false };
        return `<label class="checkbox-row" style="margin:0.4rem 0 0.4rem 1.25rem;">
          <input type="checkbox" class="w_mod_chk" data-p="${p.key}" data-m="${m.key}" ${mState.isEnabled?'checked':''}> ${esc(m.name)}
        </label>`;
      }).join('');
      return `<div class="card" style="margin:0;">
        <label class="checkbox-row" style="font-weight:700;font-size:1rem;">
          <input type="checkbox" class="w_prod_chk" data-p="${p.key}" ${pState.isEnabled?'checked':''}> ${esc(p.name)}
        </label>
        <p style="font-size:0.78rem;color:var(--text-muted);margin:0.25rem 0 0.65rem;">${esc(p.description)}</p>
        ${mods}
      </div>`;
    }).join('')}</div>`;
  } else if (state.wizStep === 5) {
    const s = w.subscription;
    body.innerHTML = `<div class="grid-2">
      <div class="form-group"><label class="form-label">Subscription Name</label><input id="w_s_name" type="text" value="${esc(s.subscriptionName || (w.company.companyName ? w.company.companyName + ' Subscription' : ''))}"></div>
      <div class="form-group"><label class="form-label">Subscription Type</label><select id="w_s_type"><option value="custom" ${s.subscriptionType==='custom'?'selected':''}>Custom Contract</option><option value="standard" ${s.subscriptionType==='standard'?'selected':''}>Standard</option><option value="enterprise" ${s.subscriptionType==='enterprise'?'selected':''}>Enterprise</option></select></div>
      <div class="form-group"><label class="form-label">Start Date</label><input id="w_s_start" type="date" value="${esc(s.startDate)}"></div>
      <div class="form-group"><label class="form-label">Renewal Date</label><input id="w_s_ren" type="date" value="${esc(s.renewalDate)}"></div>
      <div class="form-group"><label class="form-label">Grace Period (Days)</label><input id="w_s_grace" type="number" min="0" value="${s.gracePeriodDays}"></div>
      <div class="form-group"><label class="form-label">Initial Status</label><select id="w_s_status">
        <option value="active" ${s.status==='active'?'selected':''}>Active</option>
        <option value="trial" ${s.status==='trial'?'selected':''}>Trial</option>
        <option value="pending_activation" ${s.status==='pending_activation'?'selected':''}>Pending Activation</option>
        <option value="draft" ${s.status==='draft'?'selected':''}>Draft</option>
      </select></div>
    </div>`;
  } else if (state.wizStep === 6) {
    const a = w.adminContact;
    body.innerHTML = `<div class="notice notice-warn"><strong>Company Admin Invitation — Pending Phase 3</strong><br>Phase 2 captures contact details only. No permanent password is generated and no invitation email is sent yet.</div>
    <div class="grid-2">
      <div class="form-group"><label class="form-label">Admin Full Name <span class="req">*</span></label><input id="w_a_name" type="text" value="${esc(a.fullName || w.company.contactPerson)}">${errHtml('adminFullName')}</div>
      <div class="form-group"><label class="form-label">Admin Email <span class="req">*</span></label><input id="w_a_email" type="email" value="${esc(a.email || w.company.primaryEmail)}">${errHtml('adminEmail')}</div>
      <div class="form-group"><label class="form-label">Admin Mobile <span class="req">*</span></label><input id="w_a_mobile" type="text" value="${esc(a.mobile || w.company.primaryMobile)}">${errHtml('adminMobile')}</div>
      <div class="form-group"><label class="form-label">Designation</label><input id="w_a_desig" type="text" value="${esc(a.designation)}"></div>
    </div>`;
  } else if (state.wizStep === 7) {
    const d = w.documents;
    body.innerHTML = `<div class="notice notice-info">Secure R2 Document Upload will be enabled in a dedicated phase. Metadata and expected document categories are configured here.</div>
    <div class="grid-2">
      <div class="form-group"><label class="form-label">Agreement Status</label><select id="w_d_stat"><option value="pending" ${d.agreementStatus==='pending'?'selected':''}>Pending</option><option value="signed" ${d.agreementStatus==='signed'?'selected':''}>Signed</option><option value="verified" ${d.agreementStatus==='verified'?'selected':''}>Verified</option><option value="not_required" ${d.agreementStatus==='not_required'?'selected':''}>Not Required</option></select></div>
      <div class="form-group"><label class="form-label">Contract Start Date</label><input id="w_d_start" type="date" value="${esc(d.contractStartDate)}"></div>
      <div class="form-group"><label class="form-label">Contract End Date</label><input id="w_d_end" type="date" value="${esc(d.contractEndDate)}"></div>
      <div class="form-group"><label class="form-label">Document Notes</label><input id="w_d_notes" type="text" value="${esc(d.notes)}"></div>
    </div>
    <div class="form-group"><label class="form-label">Required Document Categories</label>
      <div style="display:flex;flex-wrap:wrap;gap:0.85rem;margin-top:0.5rem;">
        ${state.config.documentCategories.map(cat => `<label class="checkbox-row"><input type="checkbox" class="w_doc_cat" value="${esc(cat)}" ${d.categories.includes(cat)?'checked':''}> ${esc(cat)}</label>`).join('')}
      </div>
    </div>`;
  } else if (state.wizStep === 8) {
    const calc = computePreviewBilling(w.commercial);
    const enabledProds = w.products.filter(p => p.isEnabled).map(p => p.productKey).join(', ') || 'None';
    body.innerHTML = `<div class="grid-2">
      <div class="billing-box">
        <h3 style="font-size:0.95rem;font-weight:700;margin-bottom:0.5rem;">1. Company &amp; Admin Contact</h3>
        <p style="font-size:0.85rem;"><strong>${esc(w.company.companyName)}</strong> (${esc(w.company.companyCode)})<br>${esc(w.company.city)}, ${esc(w.company.state)} - ${esc(w.company.pincode)}<br>GSTIN: ${esc(w.company.gstNumber || 'N/A')} | PAN: ${esc(w.company.panNumber || 'N/A')}</p>
        <p style="font-size:0.85rem;margin-top:0.5rem;"><strong>Admin Contact (Pending Phase 3):</strong> ${esc(w.adminContact.fullName || w.company.contactPerson)} (${esc(w.adminContact.email || w.company.primaryEmail)})</p>
        <h3 style="font-size:0.95rem;font-weight:700;margin:1rem 0 0.4rem;">2. Limits &amp; Modules</h3>
        <p style="font-size:0.85rem;">Employees: <strong>${w.limits.purchasedEmployees}</strong> | Users: <strong>${w.limits.purchasedUsers}</strong><br>Products: ${esc(enabledProds)}<br>Agreement: ${esc(w.documents.agreementStatus)}</p>
      </div>
      <div class="billing-box">
        <h3 style="font-size:0.95rem;font-weight:700;margin-bottom:0.5rem;">3. Estimated Commercials</h3>
        <div class="billing-row"><span>Billing Cycle</span><strong>${esc(w.commercial.billingCycle.toUpperCase())} (${calc.days} days)</strong></div>
        <div class="billing-row"><span>Taxable Subtotal</span><strong>${formatMoney(calc.taxable, w.commercial.currency)}</strong></div>
        <div class="billing-row"><span>GST (${w.commercial.gstRatePercent}%)</span><strong>${formatMoney(calc.gst, w.commercial.currency)}</strong></div>
        <div class="billing-row billing-total"><span>Estimated Cycle Total (${calc.days}d)</span><span>${formatMoney(calc.total, w.commercial.currency)}</span></div>
        <div class="billing-row" style="font-size:0.82rem;color:var(--text-muted);margin-top:0.25rem;"><span>Monthly Equivalent (30d)</span><strong>${formatMoney(calc.monthlyEquivalent, w.commercial.currency)} / mo</strong></div>
      </div>
    </div>`;
  }
}

function syncWizardDomToState() {
  const w = state.wiz;
  if (state.wizStep === 1 && $('w_c_name')) {
    w.company.companyName = $('w_c_name').value;
    w.company.legalName = $('w_c_legal').value;
    w.company.companyCode = $('w_c_code').value.toUpperCase();
    w.company.companyType = $('w_c_type').value;
    w.company.industry = $('w_c_ind').value;
    w.company.gstNumber = $('w_c_gst').value.toUpperCase();
    w.company.panNumber = $('w_c_pan').value.toUpperCase();
    w.company.cinNumber = $('w_c_cin').value.toUpperCase();
    w.company.udyamNumber = $('w_c_udyam').value.toUpperCase();
    w.company.website = $('w_c_web').value;
    w.company.contactPerson = $('w_c_person').value;
    w.company.contactDesignation = $('w_c_desig').value;
    w.company.primaryEmail = $('w_c_email').value;
    w.company.primaryMobile = $('w_c_mobile').value;
    w.company.city = $('w_c_city').value;
    w.company.state = $('w_c_state').value;
    w.company.pincode = $('w_c_pin').value;
    w.company.country = $('w_c_country').value;
    w.company.registeredAddress = $('w_c_raddr').value;
    w.company.billingAddress = $('w_c_baddr').value;
    w.company.internalNotes = $('w_c_notes').value;
  } else if (state.wizStep === 2 && $('w_cm_cur')) {
    w.commercial.currency = $('w_cm_cur').value;
    w.commercial.billingCycle = $('w_cm_cycle').value;
    w.commercial.customCycleDays = $('w_cm_cdays') && w.commercial.billingCycle === 'custom' ? Number($('w_cm_cdays').value) : null;
    w.subscription.billingCycle = w.commercial.billingCycle;
    const calcDates = computePreviewBilling(w.commercial);
    const startMs = Date.parse(w.commercial.subscriptionStartDate) || Date.now();
    const autoRen = new Date(startMs + calcDates.days * 86400000).toISOString().slice(0, 10);
    w.commercial.renewalDate = autoRen;
    w.subscription.renewalDate = autoRen;
    w.commercial.billableEmployees = Number($('w_cm_bemp').value);
    w.commercial.perEmployeeRate = Number($('w_cm_erate').value);
    w.commercial.billableUsers = Number($('w_cm_busr').value);
    w.commercial.perUserRate = Number($('w_cm_urate').value);
    w.commercial.monthlyBaseFee = Number($('w_cm_base').value);
    w.commercial.additionalCharges = Number($('w_cm_add').value);
    w.commercial.discountType = $('w_cm_dtype').value;
    w.commercial.discountValue = Number($('w_cm_dval').value);
    w.commercial.taxType = $('w_cm_ttype').value;
    w.commercial.gstRatePercent = Number($('w_cm_gst').value);
    w.limits.billableEmployees = w.commercial.billableEmployees;
    w.limits.billableUsers = w.commercial.billableUsers;
  } else if (state.wizStep === 3 && $('w_l_pemp')) {
    w.limits.purchasedEmployees = Number($('w_l_pemp').value);
    w.limits.purchasedUsers = Number($('w_l_pusr').value);
    w.limits.maxAdmins = Number($('w_l_maxadm').value);
    w.limits.storageLimitGb = Number($('w_l_stor').value);
    w.limits.additionalSeatPolicy = $('w_l_pol').value;
    w.limits.adminExclusion = $('w_l_excl').checked;
  } else if (state.wizStep === 4) {
    document.querySelectorAll('.w_prod_chk').forEach(el => {
      const p = w.products.find(x => x.productKey === el.dataset.p);
      if (p) p.isEnabled = el.checked;
    });
    document.querySelectorAll('.w_mod_chk').forEach(el => {
      const m = w.modules.find(x => x.productKey === el.dataset.p && x.moduleKey === el.dataset.m);
      if (m) m.isEnabled = el.checked;
    });
  } else if (state.wizStep === 5 && $('w_s_name')) {
    w.subscription.subscriptionName = $('w_s_name').value;
    w.subscription.subscriptionType = $('w_s_type').value;
    w.subscription.startDate = $('w_s_start').value;
    w.subscription.renewalDate = $('w_s_ren').value;
    w.commercial.subscriptionStartDate = w.subscription.startDate;
    w.commercial.renewalDate = w.subscription.renewalDate;
    w.subscription.gracePeriodDays = Number($('w_s_grace').value);
    w.commercial.gracePeriodDays = w.subscription.gracePeriodDays;
    w.subscription.status = $('w_s_status').value;
  } else if (state.wizStep === 6 && $('w_a_name')) {
    w.adminContact.fullName = $('w_a_name').value;
    w.adminContact.email = $('w_a_email').value;
    w.adminContact.mobile = $('w_a_mobile').value;
    w.adminContact.designation = $('w_a_desig').value;
  } else if (state.wizStep === 7 && $('w_d_stat')) {
    w.documents.agreementStatus = $('w_d_stat').value;
    w.documents.contractStartDate = $('w_d_start').value;
    w.documents.contractEndDate = $('w_d_end').value;
    w.documents.notes = $('w_d_notes').value;
    w.documents.categories = Array.from(document.querySelectorAll('.w_doc_cat:checked')).map(x => x.value);
  }
}

async function submitOnboarding(isDraft = false) {
  if (state.isSubmitting) return;
  state.isSubmitting = true;

  const btnSubmit = $('btn_wiz_submit');
  const btnDraft = $('btn_wiz_draft');
  const btnConfirm = $('btn_confirm_ok');
  const origSubmitText = btnSubmit.textContent;
  const origDraftText = btnDraft.textContent;

  btnSubmit.disabled = true;
  btnDraft.disabled = true;
  btnConfirm.disabled = true;
  btnSubmit.textContent = 'Saving...';
  btnDraft.textContent = 'Saving...';

  syncWizardDomToState();
  const payload = Object.assign({}, state.wiz, { onboardingState: isDraft ? 'draft' : 'completed' });
  try {
    state.wizErrors = {};
    if (state.editingTenantId) {
      await api(`/api/v1/owner/tenants/${state.editingTenantId}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      toast('Company updated successfully!');
      openTenantDetails(state.editingTenantId);
    } else {
      const res = await api('/api/v1/owner/tenants', {
        method: 'POST',
        headers: { 'X-Idempotency-Key': state.wiz.idempotencyKey },
        body: JSON.stringify(payload)
      });
      toast(res.message);
      openTenantDetails(res.tenant.id);
    }
  } catch (err) {
    if (err.data && err.data.errors) {
      state.wizErrors = err.data.errors;
      state.wizStep = 1;
      renderWizard();
    }
    toast(err.message, true);
  } finally {
    state.isSubmitting = false;
    btnSubmit.disabled = false;
    btnDraft.disabled = false;
    btnConfirm.disabled = false;
    btnSubmit.textContent = origSubmitText;
    btnDraft.textContent = origDraftText;
  }
}

async function openTenantDetails(tenantId) {
  try {
    const [res, actRes] = await Promise.all([
      api(`/api/v1/owner/tenants/${tenantId}`),
      api(`/api/v1/owner/tenants/${tenantId}/admin-activation`).catch(() => null)
    ]);
    state.detailTenant = res;
    state.detailActivation = actRes;
    state.devActivationPreview = null;
    state.detailTab = 'info';
    $('det_title').textContent = res.tenant.company_name;
    $('det_subtitle').textContent = `Code: ${res.tenant.company_code} • Status: ${res.tenant.status.toUpperCase()} • Onboarding: ${res.tenant.onboarding_status.toUpperCase()}`;
    navigate('owner_details');
    renderDetailsTabs();
  } catch (e) { toast(e.message, true); }
}

function renderDetailsTabs() {
  const tabs = [
    ['info', 'Company Info'], ['commercial', 'Commercials'], ['limits', 'Limits'],
    ['modules', 'Products & Modules'], ['subscription', 'Subscription'],
    ['admin', 'Admin Activation'], ['audit', 'Agreements & Audit']
  ];
  $('det_tabs').innerHTML = tabs.map(([k, lbl]) =>
    `<button class="step-btn ${state.detailTab === k ? 'active' : ''}" data-dtab="${k}">${lbl}</button>`
  ).join('');
  $('det_tabs').querySelectorAll('[data-dtab]').forEach(b => {
    b.onclick = () => { state.detailTab = b.dataset.dtab; renderDetailsTabs(); };
  });

  const d = state.detailTenant;
  const act = state.detailActivation;
  const body = $('det_body');
  if (state.detailTab === 'info') {
    const t = d.tenant;
    const lc = act ? act.lifecycleStatus : 'NOT_INVITED';
    body.innerHTML = `<div class="grid-2">
      <div><strong>Legal Name:</strong> ${esc(t.legal_name)}<br><strong>GSTIN:</strong> ${esc(t.gst_number || '—')}<br><strong>PAN:</strong> ${esc(t.pan_number || '—')}<br><strong>Industry:</strong> ${esc(t.industry || '—')}<br><strong>Admin Activation:</strong> <span class="badge badge-${esc(lc.toLowerCase())}">${esc(lc)}</span></div>
      <div><strong>Address:</strong> ${esc(t.address_line1 || '')}, ${esc(t.city || '')}, ${esc(t.state || '')} - ${esc(t.pincode || '')}<br><strong>Contact:</strong> ${esc(t.contact_person)} (${esc(t.contact_email)}, ${esc(t.contact_phone)})</div>
    </div>`;
  } else if (state.detailTab === 'commercial') {
    const c = d.commercial || {};
    body.innerHTML = `<div class="billing-box">
      <div class="billing-row"><span>Currency &amp; Cycle</span><strong>${esc(c.currency)} / ${esc(c.billing_cycle)}</strong></div>
      <div class="billing-row"><span>Per Employee Rate</span><strong>${formatMoney(c.per_employee_rate_minor, c.currency)}</strong></div>
      <div class="billing-row"><span>Taxable Amount</span><strong>${formatMoney(c.estimated_taxable_amount_minor, c.currency)}</strong></div>
      <div class="billing-row"><span>GST</span><strong>${formatMoney(c.estimated_gst_amount_minor, c.currency)}</strong></div>
      <div class="billing-row billing-total"><span>Estimated Recurring Amount</span><span>${formatMoney(c.estimated_total_recurring_minor, c.currency)}</span></div>
    </div>`;
  } else if (state.detailTab === 'limits') {
    const l = d.limits || {};
    body.innerHTML = `<p>Employees: <strong>${l.used_employees} / ${l.purchased_employees}</strong><br>Login Users: <strong>${l.used_users} / ${l.purchased_users}</strong><br>Max Admins: <strong>${l.max_admins}</strong><br>Storage Limit: <strong>${l.storage_limit_gb} GB</strong></p>`;
  } else if (state.detailTab === 'modules') {
    body.innerHTML = `<p><strong>Enabled Products:</strong> ${(d.products || []).filter(p => p.is_enabled).map(p => esc(p.product_key)).join(', ') || 'None'}</p>
      <p style="margin-top:0.5rem;"><strong>Enabled Modules:</strong> ${(d.modules || []).filter(m => m.is_enabled).map(m => esc(m.module_key)).join(', ') || 'None'}</p>`;
  } else if (state.detailTab === 'subscription') {
    const s = d.subscription || {};
    body.innerHTML = `<p><strong>Name:</strong> ${esc(s.subscription_name)}<br><strong>Status:</strong> <span class="badge badge-${esc(s.status)}">${esc(s.status)}</span><br><strong>Start:</strong> ${esc(s.start_date)} | <strong>Renewal:</strong> ${esc(s.renewal_date)}</p>`;
  } else if (state.detailTab === 'admin') {
    renderOwnerAdminActivationTab(body);
  } else {
    const o = d.onboarding || {};
    body.innerHTML = `<p><strong>Agreement Status:</strong> ${esc(o.agreement_status)} | <strong>Notes:</strong> ${esc(o.document_notes || '—')}</p>
      <h4 style="margin:1rem 0 0.5rem;">Recent Audit History</h4>
      <table><thead><tr><th>Action</th><th>Actor</th><th>Timestamp</th></tr></thead><tbody>${(d.auditLogs || []).map(l => `<tr><td>${esc(l.action)}</td><td>${esc(l.actor_email)}</td><td>${esc(l.created_at)}</td></tr>`).join('')}</tbody></table>`;
  }
}

function renderOwnerAdminActivationTab(body) {
  const d = state.detailTenant;
  const act = state.detailActivation || {};
  const t = d.tenant || {};
  const sub = act.subscription || d.subscription || {};
  const contact = act.adminContact || d.adminContact || {};
  const lifecycle = act.lifecycleStatus || 'NOT_INVITED';
  const activeInv = act.activeInvitation;
  const latestInv = act.latestInvitation;
  const activated = act.activatedAdmin;
  const history = act.invitations || [];

  const lifecycleLower = lifecycle.toLowerCase();
  const canCreate = lifecycle === 'NOT_INVITED' || lifecycle === 'EXPIRED' || lifecycle === 'REVOKED';
  const isPending = lifecycle === 'INVITED' && activeInv;

  let actionHtml = '';
  if (lifecycle === 'ACTIVATED' && activated) {
    actionHtml = `<div class="notice notice-success">
        <strong>Company Admin Activated</strong><br>
        Account: <strong>${esc(activated.full_name)}</strong> (${esc(activated.email)}) • Role: <code>${esc(activated.role)}</code> • Status: <strong>${esc(activated.user_status)}</strong><br>
        Activated At: <strong>${esc(activated.activated_at || (latestInv && latestInv.acceptedAt) || '—')}</strong>
      </div>`;
  } else if (isPending) {
    actionHtml = `<div class="billing-box" style="margin-bottom:1rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;flex-wrap:wrap;gap:0.5rem;">
          <strong>Pending Invitation Details</strong>
          <span class="badge badge-invited">INVITED</span>
        </div>
        <div class="billing-row"><span>Invited Email</span><strong>${esc(activeInv.email)}</strong></div>
        <div class="billing-row"><span>Created At</span><span>${esc(activeInv.createdAt)}</span></div>
        <div class="billing-row"><span>Expires At</span><span>${esc(activeInv.expiresAt)}</span></div>
        <div class="billing-row"><span>Delivery Status</span><strong>${esc(activeInv.deliveryStatus)} (${esc(activeInv.deliveryProvider || 'none')})</strong></div>
        <div class="billing-row"><span>Resend Count</span><span>${esc(activeInv.resendCount)}</span></div>
        <div style="margin-top:1rem;display:flex;gap:0.65rem;flex-wrap:wrap;align-items:flex-end;">
          <button type="button" id="btn_inv_resend" class="btn btn-primary btn-sm">Resend Invitation</button>
          <div style="display:flex;gap:0.45rem;align-items:center;flex:1;min-width:220px;">
            <input type="text" id="inp_revoke_reason" placeholder="Optional revocation reason..." style="padding:0.35rem 0.6rem;font-size:0.8rem;">
            <button type="button" id="btn_inv_revoke" class="btn btn-danger btn-sm">Revoke Invitation</button>
          </div>
        </div>
      </div>`;
  } else if (canCreate) {
    const btnLabel = lifecycle === 'NOT_INVITED' ? 'Invite Company Admin' : 'Create New Invitation';
    const noteHtml = lifecycle === 'EXPIRED'
      ? `<div class="notice notice-warn">Previous invitation expired${latestInv ? ` on ${esc(latestInv.expiresAt)}` : ''}. Create a fresh invitation below.</div>`
      : (lifecycle === 'REVOKED'
        ? `<div class="notice notice-danger">Previous invitation was revoked${latestInv && latestInv.revokedAt ? ` on ${esc(latestInv.revokedAt)}` : ''}${latestInv && latestInv.revokedReason ? ` (${esc(latestInv.revokedReason)})` : ''}. Create a new invitation below.</div>`
        : `<div class="notice notice-info">Company Admin has not been invited yet. Generate a single-use cryptographic activation link.</div>`);
    actionHtml = `${noteHtml}
      <div class="billing-box" style="margin-bottom:1rem;">
        <div class="grid-3">
          <div class="form-group"><label class="form-label" for="inp_inv_name">Admin Name</label><input type="text" id="inp_inv_name" value="${esc(contact.full_name || t.contact_person || '')}"></div>
          <div class="form-group"><label class="form-label" for="inp_inv_email">Admin Email</label><input type="email" id="inp_inv_email" value="${esc(contact.email || t.contact_email || '')}"></div>
          <div class="form-group"><label class="form-label" for="inp_inv_days">Expires In (Days)</label><input type="number" id="inp_inv_days" min="1" max="30" value="7"></div>
        </div>
        <button type="button" id="btn_inv_create" class="btn btn-primary btn-sm">${btnLabel}</button>
      </div>`;
  }

  const devPreviewHtml = state.devActivationPreview && state.devActivationPreview.activationUrl
    ? `<div class="notice notice-warn" style="margin-bottom:1rem;">
        <strong>Development Activation Link Preview (Local Testing Only)</strong><br>
        <div style="font-size:0.78rem;margin:0.35rem 0;word-break:break-all;"><code>${esc(state.devActivationPreview.activationUrl)}</code></div>
        <div style="display:flex;gap:0.5rem;margin-top:0.45rem;">
          <button type="button" id="btn_copy_dev_url" class="btn btn-secondary btn-sm">Copy Link</button>
          <a href="${esc(state.devActivationPreview.activationUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm" style="text-decoration:none;">Open Activation Page</a>
        </div>
      </div>` : '';

  body.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;flex-wrap:wrap;gap:0.5rem;">
      <div>
        <div style="font-weight:700;font-size:1rem;">${esc(t.company_name)} (<code>${esc(t.company_code)}</code>)</div>
        <div style="font-size:0.82rem;color:var(--text-muted);">Company: ${esc(t.status)} • Subscription: ${esc(sub.status || '—')} (${esc(sub.start_date || '—')} to ${esc(sub.renewal_date || '—')})</div>
      </div>
      <span class="badge badge-${esc(lifecycleLower)}">${esc(lifecycle)}</span>
    </div>
    <div class="act-meta-card">
      <strong>Designated Contact:</strong> ${esc(contact.full_name || '—')} (${esc(contact.email || '—')}) • Mobile: ${esc(contact.mobile || '—')} • Designation: ${esc(contact.designation || 'Company Admin')}
    </div>
    ${actionHtml}
    ${devPreviewHtml}
    <h4 style="margin:1.25rem 0 0.5rem;font-size:0.95rem;">Invitation &amp; Activation History</h4>
    ${history.length === 0
      ? '<p style="font-size:0.84rem;color:var(--text-muted);">No invitations issued yet.</p>'
      : `<div class="table-wrap"><table>
          <thead><tr><th>Status</th><th>Email</th><th>Delivery</th><th>Resends</th><th>Created</th><th>Expires</th><th>Outcome</th></tr></thead>
          <tbody>${history.map(h => `<tr>
            <td><span class="badge badge-${esc(h.status)}">${esc(h.status)}</span></td>
            <td>${esc(h.email)}</td>
            <td>${esc(h.deliveryStatus)}</td>
            <td>${esc(h.resendCount)}</td>
            <td>${esc(h.createdAt)}</td>
            <td>${esc(h.expiresAt)}</td>
            <td>${esc(h.acceptedAt ? 'Activated: ' + h.acceptedAt : (h.revokedAt ? 'Revoked: ' + h.revokedAt + (h.revokedReason ? ' (' + h.revokedReason + ')' : '') : (h.supersededAt ? 'Superseded: ' + h.supersededAt : '—')))}</td>
          </tr>`).join('')}</tbody>
        </table></div>`}`;

  if ($('btn_copy_dev_url')) {
    $('btn_copy_dev_url').onclick = () => {
      if (navigator.clipboard) navigator.clipboard.writeText(state.devActivationPreview.activationUrl);
      toast('Development activation link copied');
    };
  }

  if ($('btn_inv_create')) {
    $('btn_inv_create').onclick = async () => {
      if (state.invActionInFlight) return;
      const btn = $('btn_inv_create');
      const origText = btn.textContent;
      state.invActionInFlight = true;
      btn.disabled = true; btn.textContent = 'Creating...';
      try {
        const res = await api(`/api/v1/owner/tenants/${t.id}/admin-invitations`, {
          method: 'POST',
          headers: { 'X-Idempotency-Key': crypto.randomUUID() },
          body: JSON.stringify({
            fullName: $('inp_inv_name').value,
            email: $('inp_inv_email').value,
            expiresInDays: Number($('inp_inv_days').value) || 7
          })
        });
        toast(res.message);
        state.detailActivation = await api(`/api/v1/owner/tenants/${t.id}/admin-activation`);
        state.devActivationPreview = res.devActivationPreview || null;
        renderDetailsTabs();
      } catch (e) {
        toast(e.message || 'Failed to create invitation.', true);
        btn.disabled = false;
        btn.textContent = origText;
      } finally {
        state.invActionInFlight = false;
      }
    };
  }

  if ($('btn_inv_resend') && activeInv) {
    $('btn_inv_resend').onclick = async () => {
      if (state.invActionInFlight) return;
      const btn = $('btn_inv_resend');
      const origText = btn.textContent;
      state.invActionInFlight = true;
      btn.disabled = true; btn.textContent = 'Resending...';
      try {
        const res = await api(`/api/v1/owner/tenants/${t.id}/admin-invitations/${activeInv.id}/resend`, {
          method: 'POST',
          body: JSON.stringify({ expiresInDays: 7 })
        });
        toast(res.message);
        state.detailActivation = await api(`/api/v1/owner/tenants/${t.id}/admin-activation`);
        state.devActivationPreview = res.devActivationPreview || null;
        renderDetailsTabs();
      } catch (e) {
        toast(e.message || 'Failed to resend invitation.', true);
        btn.disabled = false;
        btn.textContent = origText;
      } finally {
        state.invActionInFlight = false;
      }
    };
  }

  if ($('btn_inv_revoke') && activeInv) {
    $('btn_inv_revoke').onclick = async () => {
      if (state.invActionInFlight) return;
      const btn = $('btn_inv_revoke');
      const origText = btn.textContent;
      state.invActionInFlight = true;
      btn.disabled = true; btn.textContent = 'Revoking...';
      try {
        const res = await api(`/api/v1/owner/tenants/${t.id}/admin-invitations/${activeInv.id}/revoke`, {
          method: 'POST',
          body: JSON.stringify({ reason: $('inp_revoke_reason').value })
        });
        toast(res.message);
        state.detailActivation = await api(`/api/v1/owner/tenants/${t.id}/admin-activation`);
        state.devActivationPreview = null;
        renderDetailsTabs();
      } catch (e) {
        toast(e.message || 'Failed to revoke invitation.', true);
        btn.disabled = false;
        btn.textContent = origText;
      } finally {
        state.invActionInFlight = false;
      }
    };
  }
}

async function loadAuditLogs() {
  try {
    const res = await api('/api/v1/owner/audit-logs');
    $('audit_table_wrap').innerHTML = `<table><thead><tr><th>Action</th><th>Entity</th><th>Actor</th><th>Date</th></tr></thead><tbody>${
      res.logs.map(l => `<tr><td><strong>${esc(l.action)}</strong></td><td>${esc(l.entity_type)}</td><td>${esc(l.actor_email)}</td><td>${esc(l.created_at)}</td></tr>`).join('')
    }</tbody></table>`;
  } catch (e) { toast(e.message, true); }
}

async function loadAdminWorkspace() {
  try {
    const prof = await api('/api/v1/tenant/profile');
    $('adm_tenant_name').textContent = prof.tenant.company_name;
    $('adm_tenant_code').textContent = `Code: ${prof.tenant.company_code} • Status: ${prof.tenant.status.toUpperCase()}`;
    const q = prof.quota;
    $('adm_quota_badge').textContent = `${q.used_employees} / ${q.purchased_employees}`;
    $('adm_quota_bar').style.width = `${q.purchased_employees ? Math.min(100, Math.round((q.used_employees / q.purchased_employees) * 100)) : 0}%`;

    const mem = await api('/api/v1/tenant/members');
    $('adm_members_table').innerHTML = `<table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Action</th></tr></thead><tbody>${
      mem.members.map(m => `<tr><td>${esc(m.full_name)}</td><td>${esc(m.email)}</td><td>${esc(m.role)}</td><td>${m.is_primary_admin ? 'Primary' : `<button class="btn btn-danger btn-sm" data-rm-id="${esc(m.membership_id)}">Remove</button>`}</td></tr>`).join('')
    }</tbody></table>`;
    $('adm_members_table').querySelectorAll('[data-rm-id]').forEach(b => {
      b.onclick = async () => {
        try { await api(`/api/v1/tenant/members/${b.dataset.rmId}`, { method: 'DELETE' }); toast('Member removed'); loadAdminWorkspace(); } catch (err) { toast(err.message, true); }
      };
    });
  } catch (e) { toast(e.message, true); }
}

async function logout() {
  try { if (state.token) await api('/api/v1/auth/logout', { method: 'POST' }); } catch (e) {}
  state.token = ''; state.user = null;
  localStorage.removeItem('saas_token');
  init();
}

// Event Bindings
$('form_login').onsubmit = async e => {
  e.preventDefault();
  try {
    const res = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: $('login_email').value, password: $('login_password').value })
    });
    state.token = res.token;
    localStorage.setItem('saas_token', res.token);
    if (res.memberships && res.memberships.length) {
      state.currentTenantId = res.memberships[0].tenantId;
      localStorage.setItem('saas_tenant_id', state.currentTenantId);
    }
    toast('Signed in successfully');
    init();
  } catch (err) { toast(err.message, true); }
};

$('btn_logout').onclick = logout;
document.querySelectorAll('.nav-item').forEach(b => {
  b.onclick = () => {
    if (b.dataset.nav === 'owner_wizard') startNewOnboarding();
    else navigate(b.dataset.nav);
  };
});
$('btn_dash_add_company').onclick = startNewOnboarding;
$('btn_companies_add').onclick = startNewOnboarding;
$('btn_view_all_companies').onclick = () => navigate('owner_companies');
$('btn_filter_apply').onclick = loadCompaniesList;
$('btn_wizard_cancel').onclick = () => navigate('owner_companies');
$('btn_wiz_prev').onclick = () => { syncWizardDomToState(); state.wizStep = Math.max(1, state.wizStep - 1); renderWizard(); };
$('btn_wiz_next').onclick = () => { syncWizardDomToState(); state.wizStep = Math.min(8, state.wizStep + 1); renderWizard(); };
$('btn_wiz_draft').onclick = () => submitOnboarding(true);
$('btn_wiz_submit').onclick = () => {
  $('confirm_title').textContent = state.editingTenantId ? 'Confirm Company Updates' : 'Confirm Company Creation';
  $('confirm_msg').textContent = 'Are you sure you want to provision this company tenant with the configured commercial limits and module entitlements?';
  $('confirm_modal').classList.remove('hidden');
};
$('btn_confirm_cancel').onclick = () => $('confirm_modal').classList.add('hidden');
$('btn_confirm_ok').onclick = () => { $('confirm_modal').classList.add('hidden'); submitOnboarding(false); };
$('btn_det_back').onclick = () => navigate('owner_companies');
$('btn_det_edit').onclick = () => {
  const d = state.detailTenant;
  state.editingTenantId = d.tenant.id;
  state.wiz = defaultWizardData();
  state.wiz.company = {
    companyName: d.tenant.company_name, legalName: d.tenant.legal_name || '', companyCode: d.tenant.company_code,
    companyType: d.tenant.company_type || '', industry: d.tenant.industry || '', gstNumber: d.tenant.gst_number || '',
    panNumber: d.tenant.pan_number || '', cinNumber: d.tenant.cin_number || '', udyamNumber: d.tenant.udyam_number || '',
    registeredAddress: d.tenant.address_line1 || '', billingAddress: d.tenant.billing_address || '',
    city: d.tenant.city || '', state: d.tenant.state || 'Maharashtra', pincode: d.tenant.pincode || '',
    country: d.tenant.country || 'India', contactPerson: d.tenant.contact_person || '',
    contactDesignation: d.tenant.contact_designation || '', primaryEmail: d.tenant.contact_email || '',
    primaryMobile: d.tenant.contact_phone || '', alternateMobile: d.tenant.alternate_phone || '',
    website: d.tenant.website || '', internalNotes: d.tenant.internal_notes || ''
  };
  if (d.limits) {
    state.wiz.limits = {
      purchasedEmployees: d.limits.purchased_employees,
      purchasedUsers: d.limits.purchased_users,
      billableEmployees: d.limits.billable_employees_limit,
      billableUsers: d.limits.billable_users_limit,
      adminExclusion: d.limits.exclude_admin_from_billable === 1,
      maxAdmins: d.limits.max_admins,
      additionalSeatPolicy: d.limits.additional_seat_policy || 'approval_required',
      seatRequestEnabled: d.limits.seat_request_enabled === 1,
      storageLimitGb: d.limits.storage_limit_gb
    };
  }
  if (d.commercial) {
    state.wiz.commercial = {
      currency: d.commercial.currency || 'INR',
      employeeBillingMethod: d.commercial.employee_billing_method || 'per_employee',
      purchasedEmployees: d.commercial.purchased_employee_limit,
      billableEmployees: d.commercial.billable_employees,
      perEmployeeRate: (d.commercial.per_employee_rate_minor || 0) / 100,
      purchasedUsers: d.commercial.purchased_user_limit,
      billableUsers: d.commercial.billable_login_users,
      perUserRate: (d.commercial.per_user_rate_minor || 0) / 100,
      adminExclusion: d.commercial.admin_exclusion_enabled === 1,
      monthlyBaseFee: (d.commercial.monthly_base_fee_minor || 0) / 100,
      additionalCharges: (d.commercial.additional_charges_minor || 0) / 100,
      setupFee: (d.commercial.setup_fee_minor || 0) / 100,
      discountType: d.commercial.discount_type || 'none',
      discountValue: (d.commercial.discount_value || 0) / 100,
      billingCycle: d.commercial.billing_cycle || 'monthly',
      customCycleDays: d.commercial.custom_cycle_days || 30,
      subscriptionStartDate: d.commercial.subscription_start_date,
      renewalDate: d.commercial.renewal_date,
      billingStartDate: d.commercial.billing_start_date,
      gracePeriodDays: d.commercial.grace_period_days,
      paymentTerms: d.commercial.payment_terms || 'Net 15',
      gstEnabled: d.commercial.gst_enabled === 1,
      gstRatePercent: (d.commercial.gst_rate_bps || 1800) / 100,
      taxType: d.commercial.tax_type || 'CGST_SGST'
    };
  }
  if (d.subscription) {
    state.wiz.subscription = {
      subscriptionName: d.subscription.subscription_name || '',
      subscriptionType: d.subscription.subscription_type || 'custom',
      customPlanName: d.subscription.custom_plan_name || '',
      startDate: d.subscription.start_date,
      renewalDate: d.subscription.renewal_date,
      billingCycle: d.subscription.billing_cycle || 'monthly',
      trialEnabled: d.subscription.trial_enabled === 1,
      trialStartDate: d.subscription.trial_start_date || '',
      trialEndDate: d.subscription.trial_end_date || '',
      gracePeriodDays: d.subscription.grace_period_days,
      status: d.subscription.status || 'active'
    };
  }
  if (Array.isArray(d.products)) {
    state.wiz.products.forEach(p => {
      const saved = d.products.find(x => x.product_key === p.productKey);
      if (saved) p.isEnabled = saved.is_enabled === 1;
    });
  }
  if (Array.isArray(d.modules)) {
    state.wiz.modules.forEach(m => {
      const saved = d.modules.find(x => x.product_key === m.productKey && x.module_key === m.moduleKey);
      if (saved) {
        m.isEnabled = saved.is_enabled === 1;
        m.moduleLimit = saved.module_limit;
      }
    });
  }
  if (d.adminContact) {
    state.wiz.adminContact = {
      fullName: d.adminContact.full_name, email: d.adminContact.email,
      mobile: d.adminContact.mobile, designation: d.adminContact.designation
    };
  }
  if (d.onboarding) {
    let cats = ['GST Certificate', 'PAN', 'Agreement'];
    try { if (d.onboarding.document_categories_json) cats = JSON.parse(d.onboarding.document_categories_json); } catch (e) {}
    state.wiz.documents = {
      agreementRequired: d.onboarding.agreement_required === 1,
      agreementStatus: d.onboarding.agreement_status || 'pending',
      agreementDate: d.onboarding.agreement_date || '',
      contractStartDate: d.onboarding.contract_start_date || '',
      contractEndDate: d.onboarding.contract_end_date || '',
      categories: cats,
      notes: d.onboarding.document_notes || ''
    };
  }
  state.wizStep = 1;
  $('wizard_title').textContent = `Edit Company — ${d.tenant.company_name}`;
  navigate('owner_wizard');
};

$('btn_adm_add_member').onclick = () => $('member_modal').classList.remove('hidden');
$('btn_member_cancel').onclick = () => $('member_modal').classList.add('hidden');
$('form_add_member').onsubmit = async e => {
  e.preventDefault();
  try {
    await api('/api/v1/tenant/members', {
      method: 'POST',
      body: JSON.stringify({ fullName: $('m_name').value, email: $('m_email').value, role: $('m_role').value, department: $('m_dept').value })
    });
    $('member_modal').classList.add('hidden');
    toast('Member added');
    loadAdminWorkspace();
  } catch (err) { toast(err.message, true); }
};

init();
