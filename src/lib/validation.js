// Server-Side Validation & Normalization Engine (Phase 2.2 Hardened)
'use strict';

const {
  toMinorUnits,
  toBasisPoints,
  parseStrictIsoDate,
  computeRenewalDate,
  CYCLE_MULTIPLIERS,
  MIN_CUSTOM_CYCLE_DAYS,
  MAX_CUSTOM_CYCLE_DAYS
} = require('./pricing');

const ALLOWED_EMPLOYEE_BILLING_METHODS = Object.freeze(['per_employee', 'tiered', 'fixed_included']);
const ALLOWED_DISCOUNT_TYPES = Object.freeze(['none', 'fixed', 'percentage']);
const ALLOWED_TAX_TYPES = Object.freeze(['CGST_SGST', 'IGST', 'EXEMPT']);
const ALLOWED_SUBSCRIPTION_TYPES = Object.freeze(['standard', 'custom', 'enterprise']);
const ALLOWED_SUBSCRIPTION_STATUSES = Object.freeze(['draft', 'pending_activation', 'trial', 'active', 'suspended', 'expired']);
const ALLOWED_AGREEMENT_STATUSES = Object.freeze(['not_required', 'pending', 'signed', 'verified']);
const ALLOWED_SEAT_POLICIES = Object.freeze(['approval_required', 'hard_block']);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;
const INTL_PHONE_REGEX = /^\+?[0-9]{7,15}$/;
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
const CIN_REGEX = /^[LUu][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/;
const INDIAN_PIN_REGEX = /^[1-9][0-9]{5}$/;
const COMPANY_CODE_REGEX = /^[A-Z0-9_-]{2,20}$/;

function normalizeStr(val) {
  return typeof val === 'string' ? val.trim() : '';
}

function normalizeUpper(val) {
  return normalizeStr(val).toUpperCase();
}

function normalizeEmail(val) {
  return normalizeStr(val).toLowerCase();
}

function normalizeMobile(val) {
  let digits = normalizeStr(val).replace(/[\s\-()]/g, '');
  if (digits.startsWith('+91') && digits.length === 13) {
    digits = digits.slice(3);
  } else if (digits.startsWith('91') && digits.length === 12) {
    digits = digits.slice(2);
  }
  return digits;
}

function isValidEmail(val) {
  return EMAIL_REGEX.test(normalizeEmail(val));
}

function isValidMobile(val, country = 'India') {
  const clean = normalizeMobile(val);
  if (normalizeStr(country).toLowerCase() === 'india') {
    return INDIAN_MOBILE_REGEX.test(clean);
  }
  return INTL_PHONE_REGEX.test(normalizeStr(val).replace(/[\s\-()]/g, ''));
}

function isValidGSTIN(val) {
  return GSTIN_REGEX.test(normalizeUpper(val));
}

function isValidPAN(val) {
  return PAN_REGEX.test(normalizeUpper(val));
}

function isValidCIN(val) {
  return CIN_REGEX.test(normalizeUpper(val));
}

function isValidPIN(val, country = 'India') {
  const clean = normalizeStr(val);
  if (normalizeStr(country).toLowerCase() === 'india') {
    return INDIAN_PIN_REGEX.test(clean);
  }
  return /^[A-Za-z0-9\s-]{3,12}$/.test(clean);
}

function isValidCompanyCode(val) {
  return COMPANY_CODE_REGEX.test(normalizeUpper(val));
}

function pick(incoming, fallback) {
  return incoming !== undefined ? incoming : fallback;
}

function validateEnum(incoming, fallback, allowedValues, fieldKey, errors) {
  if (incoming === undefined) return fallback;
  if (typeof incoming !== 'string') {
    errors[fieldKey] = `Invalid ${fieldKey}. Must be one of: ${allowedValues.join(', ')}`;
    return fallback;
  }
  const trimmed = incoming.trim();
  if (!trimmed || !allowedValues.includes(trimmed)) {
    errors[fieldKey] = `Invalid ${fieldKey}. Allowed: ${allowedValues.join(', ')}`;
    return fallback;
  }
  return trimmed;
}

function validateOptionalDate(incoming, fallback, fieldKey, errors) {
  if (incoming === undefined) return fallback || null;
  if (incoming === null) return null;
  if (typeof incoming !== 'string') {
    errors[fieldKey] = `Invalid ${fieldKey}. Expected YYYY-MM-DD date string or empty.`;
    return null;
  }
  const trimmed = incoming.trim();
  if (!trimmed) return null;
  const parsed = parseStrictIsoDate(trimmed);
  if (!parsed) {
    errors[fieldKey] = `Invalid ${fieldKey}. Must be a valid calendar date in YYYY-MM-DD format.`;
    return null;
  }
  return parsed;
}

function validateOnboardingPayload(payload, { isDraft = false, existing = null } = {}) {
  const errors = {};
  const exT = existing ? existing.tenant : null;
  const exC = existing ? existing.commercial : null;
  const exL = existing ? existing.limits : null;
  const exS = existing ? existing.subscription : null;
  const exA = existing ? existing.adminContact : null;
  const exO = existing ? existing.onboarding : null;

  const company = payload.company || {};
  const commercial = payload.commercial || {};
  const limits = payload.limits || {};
  const subscription = payload.subscription || {};
  const adminContact = payload.adminContact || {};
  const documents = payload.documents || {};

  // Reject any password fields in Phase 2 onboarding
  if (adminContact.password || adminContact.passwordHash || payload.adminPassword) {
    errors.adminPassword = 'Permanent passwords cannot be set during Phase 2 onboarding. Invitations occur in Phase 3.';
  }

  // Step 1: Company Info (preserve existing fields on PUT when omitted)
  const country = normalizeStr(pick(company.country, exT ? exT.country : 'India')) || 'India';
  const normCompany = {
    companyName: normalizeStr(pick(company.companyName, exT ? exT.company_name : '')),
    legalName: normalizeStr(pick(company.legalName, exT ? exT.legal_name : '')) || normalizeStr(pick(company.companyName, exT ? exT.company_name : '')),
    companyCode: normalizeUpper(pick(company.companyCode, exT ? exT.company_code : '')),
    industry: normalizeStr(pick(company.industry, exT ? exT.industry : '')),
    companyType: normalizeStr(pick(company.companyType, exT ? exT.company_type : '')),
    gstNumber: normalizeUpper(pick(company.gstNumber, exT ? (exT.gst_number || '') : '')),
    panNumber: normalizeUpper(pick(company.panNumber, exT ? (exT.pan_number || '') : '')),
    cinNumber: normalizeUpper(pick(company.cinNumber, exT ? (exT.cin_number || '') : '')),
    udyamNumber: normalizeUpper(pick(company.udyamNumber, exT ? (exT.udyam_number || '') : '')),
    registeredAddress: normalizeStr(pick(company.registeredAddress, exT ? (exT.address_line1 || '') : '')),
    billingAddress: normalizeStr(pick(company.billingAddress, exT ? (exT.billing_address || '') : '')) || normalizeStr(pick(company.registeredAddress, exT ? (exT.address_line1 || '') : '')),
    city: normalizeStr(pick(company.city, exT ? (exT.city || '') : '')),
    state: normalizeStr(pick(company.state, exT ? (exT.state || '') : '')),
    pincode: normalizeStr(pick(company.pincode, exT ? (exT.pincode || '') : '')),
    country,
    contactPerson: normalizeStr(pick(company.contactPerson, exT ? (exT.contact_person || '') : '')),
    contactDesignation: normalizeStr(pick(company.contactDesignation, exT ? (exT.contact_designation || '') : '')),
    primaryEmail: normalizeEmail(pick(company.primaryEmail, exT ? (exT.contact_email || '') : '')),
    primaryMobile: normalizeMobile(pick(company.primaryMobile, exT ? (exT.contact_phone || '') : '')),
    alternateMobile: pick(company.alternateMobile, exT ? exT.alternate_phone : '') ? normalizeMobile(pick(company.alternateMobile, exT ? exT.alternate_phone : '')) : '',
    website: normalizeStr(pick(company.website, exT ? (exT.website || '') : '')),
    internalNotes: normalizeStr(pick(company.internalNotes, exT ? (exT.internal_notes || '') : ''))
  };

  if (!normCompany.companyName || normCompany.companyName.length < 2 || normCompany.companyName.length > 200) {
    errors.companyName = 'Company name must be between 2 and 200 characters.';
  }
  if (!isValidCompanyCode(normCompany.companyCode)) {
    errors.companyCode = 'Company code must be 2–20 uppercase alphanumeric characters, hyphens, or underscores.';
  }

  if (!isDraft) {
    if (!normCompany.contactPerson) errors.contactPerson = 'Contact person is required.';
    if (!isValidEmail(normCompany.primaryEmail)) errors.primaryEmail = 'Valid primary email is required.';
    if (!isValidMobile(normCompany.primaryMobile, country)) {
      errors.primaryMobile = country.toLowerCase() === 'india'
        ? 'Valid 10-digit Indian mobile number starting with 6–9 is required.'
        : 'Valid contact phone number is required.';
    }
    if (!normCompany.city) errors.city = 'City is required.';
    if (!normCompany.state) errors.state = 'State is required.';
    if (!isValidPIN(normCompany.pincode, country)) errors.pincode = 'Valid PIN/postal code is required.';
  } else if (normCompany.primaryEmail && !isValidEmail(normCompany.primaryEmail)) {
    errors.primaryEmail = 'Invalid email format.';
  }

  if (normCompany.gstNumber && !isValidGSTIN(normCompany.gstNumber)) {
    errors.gstNumber = 'Invalid GSTIN format (expected 15-character Indian GSTIN).';
  }
  if (normCompany.panNumber && !isValidPAN(normCompany.panNumber)) {
    errors.panNumber = 'Invalid PAN format (expected 10-character PAN, e.g., ABCDE1234F).';
  }
  if (normCompany.cinNumber && !isValidCIN(normCompany.cinNumber)) {
    errors.cinNumber = 'Invalid CIN format (expected 21-character MCA CIN).';
  }
  if (normCompany.alternateMobile && !isValidMobile(normCompany.alternateMobile, country)) {
    errors.alternateMobile = 'Invalid alternate mobile number format.';
  }

  // Step 2 & 3: Limits & Commercials validation
  const purchasedEmployees = Number(pick(limits.purchasedEmployees, pick(commercial.purchasedEmployees, exL ? exL.purchased_employees : 50)));
  const purchasedUsers = Number(pick(limits.purchasedUsers, pick(commercial.purchasedUsers, exL ? exL.purchased_users : 10)));
  const billableEmployees = Number(pick(limits.billableEmployees, pick(commercial.billableEmployees, exC ? exC.billable_employees : purchasedEmployees)));
  const billableUsers = Number(pick(limits.billableUsers, pick(commercial.billableUsers, exC ? exC.billable_login_users : purchasedUsers)));
  const maxAdmins = Number(pick(limits.maxAdmins, exL ? exL.max_admins : 3));
  const storageLimitGb = Number(pick(limits.storageLimitGb, exL ? exL.storage_limit_gb : 5));
  const gracePeriodDays = Number(pick(commercial.gracePeriodDays, pick(subscription.gracePeriodDays, exC ? exC.grace_period_days : 7)));

  if (!Number.isInteger(purchasedEmployees) || purchasedEmployees < 1 || purchasedEmployees > 1_000_000) {
    errors.purchasedEmployees = 'Purchased employee limit must be an integer between 1 and 1,000,000.';
  }
  if (!Number.isInteger(purchasedUsers) || purchasedUsers < 1 || purchasedUsers > 1_000_000) {
    errors.purchasedUsers = 'Purchased login user limit must be an integer between 1 and 1,000,000.';
  }
  if (!Number.isInteger(billableEmployees) || billableEmployees < 0 || billableEmployees > 1_000_000) {
    errors.billableEmployees = 'Billable employees must be an integer between 0 and 1,000,000.';
  }
  if (!Number.isInteger(billableUsers) || billableUsers < 0 || billableUsers > 1_000_000) {
    errors.billableUsers = 'Billable login users must be an integer between 0 and 1,000,000.';
  }
  if (!Number.isInteger(maxAdmins) || maxAdmins < 1 || maxAdmins > 10000) {
    errors.maxAdmins = 'Maximum admins must be an integer between 1 and 10,000.';
  }
  if (!Number.isInteger(storageLimitGb) || storageLimitGb < 1 || storageLimitGb > 100000) {
    errors.storageLimitGb = 'Storage limit must be a positive integer.';
  }
  if (!Number.isInteger(gracePeriodDays) || gracePeriodDays < 0 || gracePeriodDays > 365) {
    errors.gracePeriodDays = 'Grace period days must be an integer between 0 and 365.';
  }

  // P2-01 & P2-07: Strict Monetary & Percentage Validation (No Negatives, Safe Bounds)
  const perEmployeeRateMajor = pick(commercial.perEmployeeRate, exC ? (exC.per_employee_rate_minor / 100) : 0);
  const perUserRateMajor = pick(commercial.perUserRate, exC ? (exC.per_user_rate_minor / 100) : 0);
  const monthlyBaseFeeMajor = pick(commercial.monthlyBaseFee, exC ? (exC.monthly_base_fee_minor / 100) : 0);
  const additionalChargesMajor = pick(commercial.additionalCharges, exC ? (exC.additional_charges_minor / 100) : 0);
  const setupFeeMajor = pick(commercial.setupFee, exC ? (exC.setup_fee_minor / 100) : 0);
  const discountType = validateEnum(
    commercial.discountType,
    exC ? exC.discount_type : 'none',
    ALLOWED_DISCOUNT_TYPES,
    'discountType',
    errors
  );
  const employeeBillingMethod = validateEnum(
    commercial.employeeBillingMethod,
    exC ? exC.employee_billing_method : 'per_employee',
    ALLOWED_EMPLOYEE_BILLING_METHODS,
    'employeeBillingMethod',
    errors
  );
  const taxType = validateEnum(
    commercial.taxType,
    exC ? exC.tax_type : 'CGST_SGST',
    ALLOWED_TAX_TYPES,
    'taxType',
    errors
  );
  const additionalSeatPolicy = validateEnum(
    limits.additionalSeatPolicy,
    exL ? exL.additional_seat_policy : 'approval_required',
    ALLOWED_SEAT_POLICIES,
    'additionalSeatPolicy',
    errors
  );

  const discountValueInput = pick(
    commercial.discountValue,
    exC ? (exC.discount_type === 'percentage' ? (exC.discount_value / 100) : (exC.discount_value / 100)) : 0
  );
  const gstRatePercent = pick(commercial.gstRatePercent, exC ? (exC.gst_rate_bps / 100) : 18);

  // R2-03 & A2-02: Authoritative synchronized billing cycle across commercial & subscription
  const hasCommCycle = commercial.billingCycle !== undefined;
  const hasSubCycle = subscription.billingCycle !== undefined;
  const commCycleIn = hasCommCycle ? (typeof commercial.billingCycle === 'string' ? commercial.billingCycle.trim() : null) : undefined;
  const subCycleIn = hasSubCycle ? (typeof subscription.billingCycle === 'string' ? subscription.billingCycle.trim() : null) : undefined;
  if (hasCommCycle && (!commCycleIn || !Object.prototype.hasOwnProperty.call(CYCLE_MULTIPLIERS, commCycleIn))) {
    errors.billingCycle = `Invalid commercial billingCycle. Allowed: ${Object.keys(CYCLE_MULTIPLIERS).join(', ')}`;
  }
  if (hasSubCycle && (!subCycleIn || !Object.prototype.hasOwnProperty.call(CYCLE_MULTIPLIERS, subCycleIn))) {
    errors.billingCycle = `Invalid subscription billingCycle. Allowed: ${Object.keys(CYCLE_MULTIPLIERS).join(', ')}`;
  }
  if (hasCommCycle && hasSubCycle && commCycleIn && subCycleIn && commCycleIn !== subCycleIn) {
    errors.billingCycle = `Commercial billingCycle ('${commCycleIn}') and subscription billingCycle ('${subCycleIn}') must match.`;
  }
  const billingCycle = (!errors.billingCycle && (hasCommCycle ? commCycleIn : (hasSubCycle ? subCycleIn : (exC ? exC.billing_cycle : (exS ? exS.billing_cycle : 'monthly'))))) || 'monthly';

  const checkMoneyField = (val, key) => {
    try { toMinorUnits(val); }
    catch (e) { errors[key] = e.message; }
  };
  checkMoneyField(perEmployeeRateMajor, 'perEmployeeRate');
  checkMoneyField(perUserRateMajor, 'perUserRate');
  checkMoneyField(monthlyBaseFeeMajor, 'monthlyBaseFee');
  checkMoneyField(additionalChargesMajor, 'additionalCharges');
  checkMoneyField(setupFeeMajor, 'setupFee');

  if (!errors.discountType) {
    if (discountType === 'fixed') {
      checkMoneyField(discountValueInput, 'discountValue');
    } else if (discountType === 'percentage') {
      try { toBasisPoints(discountValueInput); }
      catch (e) { errors.discountValue = e.message; }
    } else if (Number(discountValueInput) < 0) {
      errors.discountValue = 'Discount value cannot be negative.';
    }
  }

  try { toBasisPoints(gstRatePercent); }
  catch (e) { errors.gstRatePercent = e.message; }

  if (!errors.billingCycle && !Object.prototype.hasOwnProperty.call(CYCLE_MULTIPLIERS, billingCycle)) {
    errors.billingCycle = `Invalid billing cycle. Allowed: ${Object.keys(CYCLE_MULTIPLIERS).join(', ')}`;
  }

  // R2-05: Custom Cycle Duration Validation
  let customCycleDays = null;
  if (billingCycle === 'custom') {
    const rawDays = pick(commercial.customCycleDays, exC ? exC.custom_cycle_days : null);
    const parsedDays = rawDays === null || rawDays === '' ? NaN : Number(rawDays);
    if (!Number.isInteger(parsedDays) || parsedDays < MIN_CUSTOM_CYCLE_DAYS || parsedDays > MAX_CUSTOM_CYCLE_DAYS) {
      errors.customCycleDays = `Custom billing cycle requires an integer duration between ${MIN_CUSTOM_CYCLE_DAYS} and ${MAX_CUSTOM_CYCLE_DAYS} days.`;
    } else {
      customCycleDays = parsedDays;
    }
  }

  // Step 5: Subscription validation & synchronized strict calendar dates (A2-04 & A2-05)
  const defaultStart = new Date().toISOString().slice(0, 10);
  const hasCommStart = commercial.subscriptionStartDate !== undefined;
  const hasSubStart = subscription.startDate !== undefined;
  const commStartParsed = hasCommStart ? parseStrictIsoDate(commercial.subscriptionStartDate) : undefined;
  const subStartParsed = hasSubStart ? parseStrictIsoDate(subscription.startDate) : undefined;
  if (hasCommStart && !commStartParsed) {
    errors.subscriptionStartDate = 'Subscription start date must be a valid calendar date in YYYY-MM-DD format.';
  }
  if (hasSubStart && !subStartParsed) {
    errors.subscriptionStartDate = 'Subscription start date must be a valid calendar date in YYYY-MM-DD format.';
  }
  if (hasCommStart && hasSubStart && commStartParsed && subStartParsed && commStartParsed !== subStartParsed) {
    errors.subscriptionStartDate = 'Commercial subscriptionStartDate and subscription startDate must match when both are provided.';
  }
  const effectiveStartDate = commStartParsed || subStartParsed || (exC ? exC.subscription_start_date : defaultStart);

  const hasBillingStart = commercial.billingStartDate !== undefined;
  const billingStartParsed = hasBillingStart ? parseStrictIsoDate(commercial.billingStartDate) : undefined;
  if (hasBillingStart && !billingStartParsed) {
    errors.billingStartDate = 'Billing start date must be a valid calendar date in YYYY-MM-DD format.';
  }
  const effectiveBillingStartDate = billingStartParsed || (exC ? exC.billing_start_date : effectiveStartDate);

  let defaultRen = null;
  if (!errors.billingCycle && !errors.customCycleDays && !errors.subscriptionStartDate && parseStrictIsoDate(effectiveStartDate)) {
    defaultRen = computeRenewalDate(effectiveStartDate, billingCycle, customCycleDays);
  } else {
    defaultRen = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  }

  const hasCommRen = commercial.renewalDate !== undefined;
  const hasSubRen = subscription.renewalDate !== undefined;
  const commRenParsed = hasCommRen ? parseStrictIsoDate(commercial.renewalDate) : undefined;
  const subRenParsed = hasSubRen ? parseStrictIsoDate(subscription.renewalDate) : undefined;
  if ((hasCommRen && !commRenParsed) || (hasSubRen && !subRenParsed)) {
    errors.renewalDate = 'Renewal date must be a valid calendar date in YYYY-MM-DD format.';
  } else if (hasCommRen && hasSubRen && commRenParsed !== subRenParsed) {
    errors.renewalDate = 'Commercial renewalDate and subscription renewalDate must match when both are provided.';
  }
  const cycleChanged = exC && (billingCycle !== exC.billing_cycle || customCycleDays !== exC.custom_cycle_days);
  const startChanged = exC && effectiveStartDate !== exC.subscription_start_date;
  const effectiveRenewalDate = (commRenParsed || subRenParsed) !== undefined
    ? (commRenParsed || subRenParsed)
    : (cycleChanged || startChanged || !exC ? defaultRen : exC.renewal_date);

  const subName = normalizeStr(pick(subscription.subscriptionName, exS ? exS.subscription_name : '')) || `${normCompany.companyName} Subscription`;
  const subType = validateEnum(
    subscription.subscriptionType,
    exS ? exS.subscription_type : 'custom',
    ALLOWED_SUBSCRIPTION_TYPES,
    'subscriptionType',
    errors
  );
  const subStatus = validateEnum(
    subscription.status,
    exS ? exS.status : (isDraft ? 'draft' : 'active'),
    ALLOWED_SUBSCRIPTION_STATUSES,
    'subscriptionStatus',
    errors
  );

  // Step 6: Company Admin Contact validation
  const normAdmin = {
    fullName: normalizeStr(pick(adminContact.fullName, exA ? exA.full_name : normCompany.contactPerson)),
    email: normalizeEmail(pick(adminContact.email, exA ? exA.email : normCompany.primaryEmail)),
    mobile: normalizeMobile(pick(adminContact.mobile, exA ? exA.mobile : normCompany.primaryMobile)),
    designation: normalizeStr(pick(adminContact.designation, exA ? exA.designation : (normCompany.contactDesignation || 'Company Admin')))
  };

  if (!isDraft) {
    if (!normAdmin.fullName) errors.adminFullName = 'Company Admin full name is required.';
    if (!isValidEmail(normAdmin.email)) errors.adminEmail = 'Valid Company Admin email is required.';
    if (!isValidMobile(normAdmin.mobile, country)) errors.adminMobile = 'Valid Company Admin mobile is required.';
  }

  // Step 7: Documents metadata (canonical sorted categories + strict optional date & enum checks)
  const agreementStatus = validateEnum(
    documents.agreementStatus,
    exO ? exO.agreement_status : 'pending',
    ALLOWED_AGREEMENT_STATUSES,
    'agreementStatus',
    errors
  );
  const agreementDate = validateOptionalDate(documents.agreementDate, exO ? exO.agreement_date : null, 'agreementDate', errors);
  const contractStartDate = validateOptionalDate(documents.contractStartDate, exO ? exO.contract_start_date : null, 'contractStartDate', errors);
  const contractEndDate = validateOptionalDate(documents.contractEndDate, exO ? exO.contract_end_date : null, 'contractEndDate', errors);
  const trialStartDate = validateOptionalDate(subscription.trialStartDate, exS ? exS.trial_start_date : null, 'trialStartDate', errors);
  const trialEndDate = validateOptionalDate(subscription.trialEndDate, exS ? exS.trial_end_date : null, 'trialEndDate', errors);

  const exCats = exO && exO.document_categories_json ? (() => { try { return JSON.parse(exO.document_categories_json); } catch (e) { return ['Agreement', 'GST Certificate', 'PAN']; } })() : ['Agreement', 'GST Certificate', 'PAN'];
  const rawCats = Array.isArray(documents.categories) ? documents.categories : exCats;
  const normCategories = Array.from(new Set(rawCats.map(normalizeStr).filter(Boolean))).sort();

  const normDocs = {
    agreementRequired: Boolean(pick(documents.agreementRequired, exO ? exO.agreement_required === 1 : true)),
    agreementStatus,
    agreementDate,
    contractStartDate,
    contractEndDate,
    categories: normCategories,
    notes: normalizeStr(pick(documents.notes, exO ? (exO.document_notes || '') : ''))
  };

  // R2-04 & A2-04: Validate & reject duplicate products/modules, then sort canonically
  if (payload.products !== undefined && !Array.isArray(payload.products)) {
    errors.products = 'Products must be an array.';
  }
  const rawProducts = Array.isArray(payload.products)
    ? payload.products
    : (existing ? existing.products.map(p => ({ productKey: p.product_key, isEnabled: p.is_enabled === 1, config: p.config_json ? JSON.parse(p.config_json) : null })) : []);
  const seenProducts = new Set();
  const normProducts = [];
  for (const p of rawProducts) {
    const pk = p ? normalizeStr(p.productKey) : '';
    if (!pk) continue;
    if (seenProducts.has(pk)) {
      errors.products = `Duplicate product entry '${pk}' is not allowed.`;
      break;
    }
    seenProducts.add(pk);
    normProducts.push({ productKey: pk, isEnabled: Boolean(p.isEnabled), config: p.config || null });
  }
  normProducts.sort((a, b) => a.productKey.localeCompare(b.productKey));

  if (payload.modules !== undefined && !Array.isArray(payload.modules)) {
    errors.modules = 'Modules must be an array.';
  }
  const rawModules = Array.isArray(payload.modules)
    ? payload.modules
    : (existing ? existing.modules.map(m => ({ productKey: m.product_key, moduleKey: m.module_key, isEnabled: m.is_enabled === 1, moduleLimit: m.module_limit, featureFlags: m.feature_flags_json ? JSON.parse(m.feature_flags_json) : null })) : []);
  const seenModules = new Set();
  const normModules = [];
  for (const m of rawModules) {
    const pk = m ? normalizeStr(m.productKey) : '';
    const mk = m ? normalizeStr(m.moduleKey) : '';
    if (!pk || !mk) continue;
    const composite = `${pk}:${mk}`;
    if (seenModules.has(composite)) {
      errors.modules = `Duplicate module entry '${composite}' is not allowed.`;
      break;
    }
    seenModules.add(composite);
    normModules.push({
      productKey: pk,
      moduleKey: mk,
      isEnabled: Boolean(m.isEnabled),
      moduleLimit: m.moduleLimit != null ? Number(m.moduleLimit) : null,
      featureFlags: m.featureFlags || null
    });
  }
  normModules.sort((a, b) => `${a.productKey}:${a.moduleKey}`.localeCompare(`${b.productKey}:${b.moduleKey}`));

  const safeMajor = v => { try { return toMinorUnits(v) / 100; } catch (_) { return 0; } };

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized: {
      company: normCompany,
      commercial: {
        currency: normalizeUpper(pick(commercial.currency, exC ? exC.currency : 'INR')) || 'INR',
        employeeBillingMethod,
        purchasedEmployeeLimit: purchasedEmployees,
        billableEmployees,
        perEmployeeRateMajor: safeMajor(perEmployeeRateMajor),
        purchasedUserLimit: purchasedUsers,
        billableLoginUsers: billableUsers,
        perUserRateMajor: safeMajor(perUserRateMajor),
        adminExclusionEnabled: Boolean(pick(limits.adminExclusion, pick(commercial.adminExclusion, exC ? exC.admin_exclusion_enabled === 1 : true))),
        monthlyBaseFeeMajor: safeMajor(monthlyBaseFeeMajor),
        additionalChargesMajor: safeMajor(additionalChargesMajor),
        setupFeeMajor: safeMajor(setupFeeMajor),
        discountType,
        discountValueInput: Number(discountValueInput) || 0,
        billingCycle,
        customCycleDays,
        subscriptionStartDate: effectiveStartDate,
        renewalDate: effectiveRenewalDate,
        billingStartDate: effectiveBillingStartDate,
        gracePeriodDays,
        paymentTerms: normalizeStr(pick(commercial.paymentTerms, exC ? exC.payment_terms : 'Net 15')) || 'Net 15',
        gstEnabled: Boolean(pick(commercial.gstEnabled, exC ? exC.gst_enabled === 1 : true)),
        gstRatePercent: Number(gstRatePercent),
        taxType
      },
      limits: {
        purchasedEmployees,
        purchasedUsers,
        billableEmployeesLimit: billableEmployees,
        billableUsersLimit: billableUsers,
        excludeAdminFromBillable: pick(limits.adminExclusion, exL ? exL.exclude_admin_from_billable === 1 : true) ? 1 : 0,
        maxAdmins,
        additionalSeatPolicy,
        seatRequestEnabled: pick(limits.seatRequestEnabled, exL ? exL.seat_request_enabled === 1 : true) ? 1 : 0,
        storageLimitGb
      },
      subscription: {
        subscriptionName: subName,
        subscriptionType: subType,
        customPlanName: normalizeStr(pick(subscription.customPlanName, exS ? (exS.custom_plan_name || '') : '')) || null,
        startDate: effectiveStartDate,
        renewalDate: effectiveRenewalDate,
        billingCycle,
        trialEnabled: pick(subscription.trialEnabled, exS ? exS.trial_enabled === 1 : false) ? 1 : 0,
        trialStartDate,
        trialEndDate,
        gracePeriodDays,
        status: subStatus
      },
      adminContact: normAdmin,
      documents: normDocs,
      products: normProducts,
      modules: normModules
    }
  };
}

const ACTIVATION_TOKEN_REGEX = /^[a-f0-9]{64}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

function extractStrictIdempotencyKey(req, body) {
  const headerKey = req.headers.get('x-idempotency-key');
  const hasHeaderKey = headerKey !== null;
  const hasBodyKey = Boolean(body && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, 'idempotencyKey'));

  const validateSingle = raw => {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return IDEMPOTENCY_KEY_REGEX.test(trimmed) ? trimmed : null;
  };

  if (hasHeaderKey && hasBodyKey) {
    const validHdr = validateSingle(headerKey);
    const validBody = validateSingle(body.idempotencyKey);
    if (!validHdr || !validBody || validHdr !== validBody) {
      return { ok: false, error: 'X-Idempotency-Key header and body idempotencyKey must both be valid and match when both are provided.' };
    }
    return { ok: true, idempotencyKey: validHdr };
  }

  if (hasHeaderKey || hasBodyKey) {
    const rawKey = hasHeaderKey ? headerKey : body.idempotencyKey;
    const validKey = validateSingle(rawKey);
    if (!validKey) {
      return { ok: false, error: 'Idempotency key must be a non-empty string (1–128 alphanumeric, hyphen, or underscore characters).' };
    }
    return { ok: true, idempotencyKey: validKey };
  }

  return { ok: true, idempotencyKey: null };
}

function validateActivationToken(token) {
  if (typeof token !== 'string') return null;
  const cleaned = token.trim().toLowerCase();
  return ACTIVATION_TOKEN_REGEX.test(cleaned) ? cleaned : null;
}

function validateAdminPassword(password, confirmPassword, { email = '', companyCode = '' } = {}) {
  const errors = {};
  if (typeof password !== 'string') {
    errors.password = 'Password must be a string.';
    return { valid: false, errors };
  }
  if (typeof confirmPassword !== 'string') {
    errors.confirmPassword = 'Password confirmation is required.';
    return { valid: false, errors };
  }
  if (password.length < 12 || password.length > 128) {
    errors.password = 'Password must be between 12 and 128 characters long.';
  } else if (password !== password.trim()) {
    errors.password = 'Password cannot begin or end with whitespace.';
  } else {
    const hasUpper = /[A-Z]/.test(password);
    const hasLower = /[a-z]/.test(password);
    const hasDigit = /[0-9]/.test(password);
    const hasSpecial = /[^A-Za-z0-9\s]/.test(password);
    if (!hasUpper || !hasLower || !hasDigit || !hasSpecial) {
      errors.password = 'Password must include uppercase, lowercase, digit, and special character.';
    } else {
      const lowerPwd = password.toLowerCase();
      const emailLocal = normalizeEmail(email).split('@')[0] || '';
      const codeLower = normalizeStr(companyCode).toLowerCase();
      const weakTokens = ['password', 'admin@123', 'qwerty', '123456789012', 'oneclick'];
      if (weakTokens.some(w => lowerPwd.includes(w))) {
        errors.password = 'Password contains a common weak phrase.';
      } else if (emailLocal.length >= 4 && lowerPwd.includes(emailLocal)) {
        errors.password = 'Password must not contain parts of your email address.';
      } else if (codeLower.length >= 3 && lowerPwd.includes(codeLower)) {
        errors.password = 'Password must not contain your company code.';
      }
    }
  }

  if (password !== confirmPassword) {
    errors.confirmPassword = 'Password and confirmation do not match.';
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

function validateInvitationCreatePayload(body, fallbackContact = null) {
  const errors = {};
  if (body !== null && (typeof body !== 'object' || Array.isArray(body))) {
    return { valid: false, errors: { payload: 'Request body must be a JSON object.' }, normalized: null };
  }
  const src = body || {};
  const forbiddenKeys = ['role', 'tenantId', 'tenant_id', 'userId', 'user_id', 'status', 'token', 'tokenHash', 'token_hash', 'password', 'passwordHash', 'password_hash', 'isPlatformOwner', 'invitationType'];
  for (const fk of forbiddenKeys) {
    if (Object.prototype.hasOwnProperty.call(src, fk)) {
      errors[fk] = `Field '${fk}' cannot be overridden by client input.`;
    }
  }

  const rawEmail = src.email !== undefined ? src.email : (fallbackContact ? fallbackContact.email : '');
  const rawName = src.fullName !== undefined ? src.fullName : (fallbackContact ? fallbackContact.full_name : '');
  const email = typeof rawEmail === 'string' ? normalizeEmail(rawEmail) : '';
  const fullName = typeof rawName === 'string' ? normalizeStr(rawName) : '';

  if (!email || email.length > 200 || !isValidEmail(email)) {
    errors.email = 'Valid Company Admin email address is required.';
  }
  if (!fullName || fullName.length < 2 || fullName.length > 150) {
    errors.fullName = 'Company Admin full name must be between 2 and 150 characters.';
  }

  let expiresInDays = 7;
  if (src.expiresInDays !== undefined && src.expiresInDays !== null) {
    const parsedDays = Number(src.expiresInDays);
    if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 30) {
      errors.expiresInDays = 'Expiration days must be an integer between 1 and 30.';
    } else {
      expiresInDays = parsedDays;
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized: {
      email,
      fullName,
      expiresInDays
    }
  };
}

module.exports = {
  normalizeStr,
  normalizeUpper,
  normalizeEmail,
  normalizeMobile,
  isValidEmail,
  isValidMobile,
  isValidGSTIN,
  isValidPAN,
  isValidCIN,
  isValidPIN,
  isValidCompanyCode,
  validateOnboardingPayload,
  extractStrictIdempotencyKey,
  validateActivationToken,
  validateAdminPassword,
  validateInvitationCreatePayload,
  UUID_REGEX
};
