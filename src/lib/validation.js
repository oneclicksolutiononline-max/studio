// Server-Side Validation & Normalization Engine (Phase 2)
'use strict';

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

function validateOnboardingPayload(payload, { isDraft = false } = {}) {
  const errors = {};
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

  // Normalize Step 1: Company Info
  const country = normalizeStr(company.country) || 'India';
  const normCompany = {
    companyName: normalizeStr(company.companyName),
    legalName: normalizeStr(company.legalName) || normalizeStr(company.companyName),
    companyCode: normalizeUpper(company.companyCode),
    industry: normalizeStr(company.industry),
    companyType: normalizeStr(company.companyType),
    gstNumber: normalizeUpper(company.gstNumber),
    panNumber: normalizeUpper(company.panNumber),
    cinNumber: normalizeUpper(company.cinNumber),
    udyamNumber: normalizeUpper(company.udyamNumber),
    registeredAddress: normalizeStr(company.registeredAddress),
    billingAddress: normalizeStr(company.billingAddress) || normalizeStr(company.registeredAddress),
    city: normalizeStr(company.city),
    state: normalizeStr(company.state),
    pincode: normalizeStr(company.pincode),
    country,
    contactPerson: normalizeStr(company.contactPerson),
    contactDesignation: normalizeStr(company.contactDesignation),
    primaryEmail: normalizeEmail(company.primaryEmail),
    primaryMobile: normalizeMobile(company.primaryMobile),
    alternateMobile: company.alternateMobile ? normalizeMobile(company.alternateMobile) : '',
    website: normalizeStr(company.website),
    internalNotes: normalizeStr(company.internalNotes)
  };

  if (!normCompany.companyName || normCompany.companyName.length < 2) {
    errors.companyName = 'Company name is required (min 2 characters).';
  }
  if (!isValidCompanyCode(normCompany.companyCode)) {
    errors.companyCode = 'Company code must be 2–20 uppercase alphanumeric characters, hyphens, or underscores.';
  }

  // Required fields for non-draft submission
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
  } else {
    if (normCompany.primaryEmail && !isValidEmail(normCompany.primaryEmail)) {
      errors.primaryEmail = 'Invalid email format.';
    }
  }

  // Optional format validations (only validate if provided)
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
  const purchasedEmployees = Number(limits.purchasedEmployees ?? commercial.purchasedEmployees ?? 50);
  const purchasedUsers = Number(limits.purchasedUsers ?? commercial.purchasedUsers ?? 10);
  const billableEmployees = Number(limits.billableEmployees ?? commercial.billableEmployees ?? purchasedEmployees);
  const billableUsers = Number(limits.billableUsers ?? commercial.billableUsers ?? purchasedUsers);
  const maxAdmins = Number(limits.maxAdmins ?? 3);

  if (!Number.isInteger(purchasedEmployees) || purchasedEmployees < 1) {
    errors.purchasedEmployees = 'Purchased employee limit must be an integer >= 1.';
  }
  if (!Number.isInteger(purchasedUsers) || purchasedUsers < 1) {
    errors.purchasedUsers = 'Purchased login user limit must be an integer >= 1.';
  }
  if (!Number.isInteger(billableEmployees) || billableEmployees < 0) {
    errors.billableEmployees = 'Billable employees must be an integer >= 0.';
  }
  if (!Number.isInteger(billableUsers) || billableUsers < 0) {
    errors.billableUsers = 'Billable login users must be an integer >= 0.';
  }
  if (!Number.isInteger(maxAdmins) || maxAdmins < 1) {
    errors.maxAdmins = 'Maximum admins must be at least 1.';
  }

  // Step 5: Subscription validation
  const subName = normalizeStr(subscription.subscriptionName) || `${normCompany.companyName} Subscription`;
  const subStatus = normalizeStr(subscription.status) || (isDraft ? 'draft' : 'active');
  const allowedSubStatuses = ['draft', 'pending_activation', 'trial', 'active', 'suspended', 'expired'];
  if (!allowedSubStatuses.includes(subStatus)) {
    errors.subscriptionStatus = `Invalid subscription status. Allowed: ${allowedSubStatuses.join(', ')}`;
  }

  // Step 6: Company Admin Contact validation
  const normAdmin = {
    fullName: normalizeStr(adminContact.fullName) || normCompany.contactPerson,
    email: normalizeEmail(adminContact.email) || normCompany.primaryEmail,
    mobile: adminContact.mobile ? normalizeMobile(adminContact.mobile) : normCompany.primaryMobile,
    designation: normalizeStr(adminContact.designation) || normCompany.contactDesignation || 'Company Admin'
  };

  if (!isDraft) {
    if (!normAdmin.fullName) errors.adminFullName = 'Company Admin full name is required.';
    if (!isValidEmail(normAdmin.email)) errors.adminEmail = 'Valid Company Admin email is required.';
    if (!isValidMobile(normAdmin.mobile, country)) errors.adminMobile = 'Valid Company Admin mobile is required.';
  }

  // Step 7: Documents metadata
  const normDocs = {
    agreementRequired: documents.agreementRequired !== false,
    agreementStatus: normalizeStr(documents.agreementStatus) || 'pending',
    agreementDate: normalizeStr(documents.agreementDate) || null,
    contractStartDate: normalizeStr(documents.contractStartDate) || null,
    contractEndDate: normalizeStr(documents.contractEndDate) || null,
    categories: Array.isArray(documents.categories) ? documents.categories : ['GST Certificate', 'PAN', 'Agreement'],
    notes: normalizeStr(documents.notes)
  };

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized: {
      company: normCompany,
      commercial: {
        currency: normalizeUpper(commercial.currency) || 'INR',
        employeeBillingMethod: normalizeStr(commercial.employeeBillingMethod) || 'per_employee',
        purchasedEmployeeLimit: purchasedEmployees,
        billableEmployees,
        perEmployeeRateMajor: commercial.perEmployeeRate ?? 0,
        purchasedUserLimit: purchasedUsers,
        billableLoginUsers: billableUsers,
        perUserRateMajor: commercial.perUserRate ?? 0,
        adminExclusionEnabled: limits.adminExclusion !== false && commercial.adminExclusion !== false,
        monthlyBaseFeeMajor: commercial.monthlyBaseFee ?? 0,
        additionalChargesMajor: commercial.additionalCharges ?? 0,
        setupFeeMajor: commercial.setupFee ?? 0,
        discountType: normalizeStr(commercial.discountType) || 'none',
        discountValueInput: commercial.discountValue ?? 0,
        billingCycle: normalizeStr(commercial.billingCycle) || 'monthly',
        customCycleDays: commercial.customCycleDays ? Number(commercial.customCycleDays) : null,
        subscriptionStartDate: normalizeStr(commercial.subscriptionStartDate) || new Date().toISOString().slice(0, 10),
        renewalDate: normalizeStr(commercial.renewalDate) || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
        billingStartDate: normalizeStr(commercial.billingStartDate) || new Date().toISOString().slice(0, 10),
        gracePeriodDays: Number(commercial.gracePeriodDays ?? 7),
        paymentTerms: normalizeStr(commercial.paymentTerms) || 'Net 15',
        gstEnabled: commercial.gstEnabled !== false,
        gstRatePercent: commercial.gstRatePercent ?? 18,
        taxType: normalizeUpper(commercial.taxType) || 'CGST_SGST'
      },
      limits: {
        purchasedEmployees,
        purchasedUsers,
        billableEmployeesLimit: billableEmployees,
        billableUsersLimit: billableUsers,
        excludeAdminFromBillable: limits.adminExclusion !== false ? 1 : 0,
        maxAdmins,
        additionalSeatPolicy: normalizeStr(limits.additionalSeatPolicy) || 'approval_required',
        seatRequestEnabled: limits.seatRequestEnabled !== false ? 1 : 0,
        storageLimitGb: Number(limits.storageLimitGb ?? 5)
      },
      subscription: {
        subscriptionName: subName,
        subscriptionType: normalizeStr(subscription.subscriptionType) || 'custom',
        customPlanName: normalizeStr(subscription.customPlanName) || null,
        startDate: normalizeStr(subscription.startDate) || normalizeStr(commercial.subscriptionStartDate) || new Date().toISOString().slice(0, 10),
        renewalDate: normalizeStr(subscription.renewalDate) || normalizeStr(commercial.renewalDate) || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
        billingCycle: normalizeStr(subscription.billingCycle) || normalizeStr(commercial.billingCycle) || 'monthly',
        trialEnabled: subscription.trialEnabled === true ? 1 : 0,
        trialStartDate: normalizeStr(subscription.trialStartDate) || null,
        trialEndDate: normalizeStr(subscription.trialEndDate) || null,
        gracePeriodDays: Number(subscription.gracePeriodDays ?? commercial.gracePeriodDays ?? 7),
        status: subStatus
      },
      adminContact: normAdmin,
      documents: normDocs,
      products: Array.isArray(payload.products) ? payload.products : [],
      modules: Array.isArray(payload.modules) ? payload.modules : []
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
  validateOnboardingPayload
};
