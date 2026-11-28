// Integer Minor-Unit Billing Calculation Engine (Phase 2.2 Hardened)
// - Zero floating-point arithmetic: all money is computed in integer minor units (e.g., paise)
// - Percentages are computed in integer basis points (1% = 100 bps, 18% = 1800 bps)
// - Rounding: Half-up (Math.round) for percentage discounts, GST, and 30-day custom proration;
//   remainder-preserving 50/50 split for CGST/SGST
// - Billing Cycles:
//     monthly (1x / 30d), quarterly (3x / 90d), half_yearly (6x / 180d), yearly (12x / 365d),
//     custom (prorated from 30-day monthly rates: Math.round((monthlyMinor * customCycleDays) / 30))
'use strict';

const MAX_SAFE_MINOR_INPUT = 10_000_000_000_00;
const MIN_CUSTOM_CYCLE_DAYS = 1;
const MAX_CUSTOM_CYCLE_DAYS = 1095; // 3 years max custom cycle

const CYCLE_MULTIPLIERS = Object.freeze({
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12,
  custom: null // Prorated by customCycleDays / 30
});

const CYCLE_DEFAULT_DAYS = Object.freeze({
  monthly: 30,
  quarterly: 90,
  half_yearly: 180,
  yearly: 365
});

function assertSafeInteger(val, label) {
  if (typeof val !== 'number' || !Number.isSafeInteger(val)) {
    throw new Error(`Arithmetic overflow or non-integer detected for ${label}.`);
  }
}

function toMinorUnits(val, { allowNegative = false } = {}) {
  if (val === null || val === undefined || val === '') return 0;
  const str = String(val).trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Invalid monetary value: '${val}'`);
  }
  const negative = str.startsWith('-');
  if (negative && !allowNegative) {
    throw new Error(`Negative monetary values are not allowed: '${val}'`);
  }
  const absStr = negative ? str.slice(1) : str;
  const [whole, frac = ''] = absStr.split('.');
  if (whole.length > 13) {
    throw new Error(`Monetary value exceeds safe integer limit: '${val}'`);
  }
  const paddedFrac = (frac + '00').slice(0, 2);
  const wholeInt = parseInt(whole, 10);
  const fracInt = parseInt(paddedFrac, 10);
  const result = wholeInt * 100 + fracInt;

  if (!Number.isSafeInteger(result) || result > MAX_SAFE_MINOR_INPUT) {
    throw new Error(`Monetary value exceeds safe bounds: '${val}'`);
  }
  return negative ? -result : result;
}

function toBasisPoints(percent) {
  const bps = toMinorUnits(percent, { allowNegative: false });
  if (bps < 0 || bps > 10000) {
    throw new Error(`Percentage must be between 0 and 100: '${percent}'`);
  }
  return bps;
}

function formatMinorToMajor(minorUnits) {
  const num = Number(minorUnits) || 0;
  const negative = num < 0;
  const abs = Math.abs(Math.round(num));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

function parseStrictIsoDate(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return trimmed;
}

function computeRenewalDate(startDateStr, billingCycle, customCycleDays = null) {
  const validStart = parseStrictIsoDate(startDateStr);
  if (!validStart) {
    throw new Error(`Invalid start date for renewal calculation: '${startDateStr}'`);
  }
  const baseMs = Date.parse(`${validStart}T00:00:00.000Z`);
  const days = billingCycle === 'custom'
    ? Number(customCycleDays)
    : (CYCLE_DEFAULT_DAYS[billingCycle] || 30);
  if (!Number.isInteger(days) || days < MIN_CUSTOM_CYCLE_DAYS || days > MAX_CUSTOM_CYCLE_DAYS) {
    throw new Error(`Invalid cycle duration days for renewal calculation: '${days}'`);
  }
  return new Date(baseMs + days * 86400000).toISOString().slice(0, 10);
}

function prorateCycleCharge(monthlyMinor, billingCycle, customCycleDays) {
  if (billingCycle !== 'custom') {
    const mult = CYCLE_MULTIPLIERS[billingCycle];
    const prod = monthlyMinor * mult;
    assertSafeInteger(prod, 'cycle multiplication');
    return prod;
  }
  const prod = monthlyMinor * customCycleDays;
  assertSafeInteger(prod, 'custom cycle multiplication');
  return Math.round(prod / 30);
}

function calculateEstimatedBilling(commercial) {
  const perEmployeeRateMinor = toMinorUnits(commercial.perEmployeeRateMajor);
  const perUserRateMinor = toMinorUnits(commercial.perUserRateMajor);
  const monthlyBaseFeeMinor = toMinorUnits(commercial.monthlyBaseFeeMajor);
  const additionalChargesMinor = toMinorUnits(commercial.additionalChargesMajor);
  const setupFeeMinor = toMinorUnits(commercial.setupFeeMajor);

  const billableEmployees = Number(commercial.billableEmployees ?? 0);
  const billableLoginUsers = Number(commercial.billableLoginUsers ?? 0);
  if (!Number.isInteger(billableEmployees) || billableEmployees < 0 || billableEmployees > 1_000_000) {
    throw new Error('Billable employees must be a valid non-negative integer within safe bounds.');
  }
  if (!Number.isInteger(billableLoginUsers) || billableLoginUsers < 0 || billableLoginUsers > 1_000_000) {
    throw new Error('Billable login users must be a valid non-negative integer within safe bounds.');
  }

  const billingCycle = commercial.billingCycle || 'monthly';
  if (!Object.prototype.hasOwnProperty.call(CYCLE_MULTIPLIERS, billingCycle)) {
    throw new Error(`Unsupported billing cycle: '${billingCycle}'`);
  }

  let effectiveCycleDays;
  if (billingCycle === 'custom') {
    const days = Number(commercial.customCycleDays);
    if (!Number.isInteger(days) || days < MIN_CUSTOM_CYCLE_DAYS || days > MAX_CUSTOM_CYCLE_DAYS) {
      throw new Error(`Custom billing cycle requires customCycleDays integer between ${MIN_CUSTOM_CYCLE_DAYS} and ${MAX_CUSTOM_CYCLE_DAYS}.`);
    }
    effectiveCycleDays = days;
  } else {
    effectiveCycleDays = CYCLE_DEFAULT_DAYS[billingCycle];
  }

  const monthlyEmployeeChargesMinor = commercial.employeeBillingMethod === 'fixed_included'
    ? 0
    : billableEmployees * perEmployeeRateMinor;
  assertSafeInteger(monthlyEmployeeChargesMinor, 'monthlyEmployeeChargesMinor');

  const monthlyUserChargesMinor = billableLoginUsers * perUserRateMinor;
  assertSafeInteger(monthlyUserChargesMinor, 'monthlyUserChargesMinor');

  const employeeChargesMinor = prorateCycleCharge(monthlyEmployeeChargesMinor, billingCycle, effectiveCycleDays);
  const userChargesMinor = prorateCycleCharge(monthlyUserChargesMinor, billingCycle, effectiveCycleDays);
  const baseFeeForCycleMinor = prorateCycleCharge(monthlyBaseFeeMinor, billingCycle, effectiveCycleDays);

  const subtotalMinor = employeeChargesMinor + userChargesMinor + baseFeeForCycleMinor + additionalChargesMinor;
  assertSafeInteger(subtotalMinor, 'subtotalMinor');

  let discountMinor = 0;
  let discountValueStored = 0;
  const discountType = commercial.discountType || 'none';

  if (discountType === 'fixed') {
    const fixedMinor = toMinorUnits(commercial.discountValueInput);
    discountMinor = Math.min(subtotalMinor, fixedMinor);
    discountValueStored = fixedMinor;
  } else if (discountType === 'percentage') {
    const bps = toBasisPoints(commercial.discountValueInput);
    const prod = subtotalMinor * bps;
    assertSafeInteger(prod, 'discount calculation');
    discountMinor = Math.round(prod / 10000);
    discountValueStored = bps;
  }

  const taxableAmountMinor = Math.max(0, subtotalMinor - discountMinor);
  assertSafeInteger(taxableAmountMinor, 'taxableAmountMinor');

  const gstRateBps = toBasisPoints(commercial.gstRatePercent ?? 18);
  const gstEnabled = Boolean(commercial.gstEnabled);
  const taxType = commercial.taxType || 'CGST_SGST';

  let gstAmountMinor = 0;
  if (gstEnabled && taxType !== 'EXEMPT') {
    const taxProd = taxableAmountMinor * gstRateBps;
    assertSafeInteger(taxProd, 'GST calculation');
    gstAmountMinor = Math.round(taxProd / 10000);
  }

  let cgstMinor = 0;
  let sgstMinor = 0;
  let igstMinor = 0;

  if (taxType === 'CGST_SGST') {
    cgstMinor = Math.floor(gstAmountMinor / 2);
    sgstMinor = gstAmountMinor - cgstMinor;
  } else if (taxType === 'IGST') {
    igstMinor = gstAmountMinor;
  }

  const totalRecurringMinor = taxableAmountMinor + gstAmountMinor;
  assertSafeInteger(totalRecurringMinor, 'totalRecurringMinor');

  // Normalized 30-day Monthly Equivalent
  let monthlyEquivalentMinor;
  if (billingCycle === 'custom') {
    const eqProd = totalRecurringMinor * 30;
    assertSafeInteger(eqProd, 'monthly equivalent calculation');
    monthlyEquivalentMinor = Math.round(eqProd / effectiveCycleDays);
  } else {
    monthlyEquivalentMinor = Math.round(totalRecurringMinor / CYCLE_MULTIPLIERS[billingCycle]);
  }

  return {
    currency: commercial.currency || 'INR',
    billingCycle,
    customCycleDays: billingCycle === 'custom' ? effectiveCycleDays : null,
    effectiveCycleDays,
    cycleMultiplier: billingCycle === 'custom' ? Number((effectiveCycleDays / 30).toFixed(4)) : CYCLE_MULTIPLIERS[billingCycle],
    perEmployeeRateMinor,
    perUserRateMinor,
    monthlyBaseFeeMinor,
    baseFeeForCycleMinor,
    additionalChargesMinor,
    setupFeeMinor,
    discountValueStored,
    gstRateBps,
    employeeChargesMinor,
    userChargesMinor,
    subtotalMinor,
    discountMinor,
    taxableAmountMinor,
    gstAmountMinor,
    cgstMinor,
    sgstMinor,
    igstMinor,
    totalRecurringMinor,
    monthlyEquivalentMinor,
    formatted: {
      employeeCharges: formatMinorToMajor(employeeChargesMinor),
      userCharges: formatMinorToMajor(userChargesMinor),
      monthlyBaseFee: formatMinorToMajor(baseFeeForCycleMinor),
      additionalCharges: formatMinorToMajor(additionalChargesMinor),
      setupFee: formatMinorToMajor(setupFeeMinor),
      discount: formatMinorToMajor(discountMinor),
      taxableAmount: formatMinorToMajor(taxableAmountMinor),
      gstAmount: formatMinorToMajor(gstAmountMinor),
      totalRecurring: formatMinorToMajor(totalRecurringMinor),
      monthlyEquivalent: formatMinorToMajor(monthlyEquivalentMinor)
    }
  };
}

module.exports = {
  toMinorUnits,
  toBasisPoints,
  formatMinorToMajor,
  parseStrictIsoDate,
  computeRenewalDate,
  calculateEstimatedBilling,
  CYCLE_MULTIPLIERS,
  CYCLE_DEFAULT_DAYS,
  MIN_CUSTOM_CYCLE_DAYS,
  MAX_CUSTOM_CYCLE_DAYS,
  MAX_SAFE_MINOR_INPUT
};
