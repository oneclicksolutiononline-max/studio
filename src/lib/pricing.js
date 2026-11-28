// Integer Minor-Unit Billing Calculation Engine (Phase 2.1 Hardened)
// - Zero floating-point arithmetic: all money is computed in integer minor units (e.g., paise)
// - Percentages are computed in integer basis points (1% = 100 bps, 18% = 1800 bps)
// - Rounding: Half-up (Math.round) for percentage discounts and GST; remainder-preserving 50/50 split for CGST/SGST
// - Strict negative rejection and Number.isSafeInteger overflow protection
'use strict';

// Max safe minor unit input before tax/quantity multiplication (~₹100 Billion)
const MAX_SAFE_MINOR_INPUT = 10_000_000_000_00;

// Explicit Billing Cycle Multipliers applied to monthly recurring rates
const CYCLE_MULTIPLIERS = Object.freeze({
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12,
  custom: 1 // Custom cycles treat entered rates as per-custom-cycle charges
});

function assertSafeInteger(val, label) {
  if (typeof val !== 'number' || !Number.isSafeInteger(val)) {
    throw new Error(`Arithmetic overflow or non-integer detected for ${label}.`);
  }
}

// Safely parses numeric string/number into non-negative integer minor units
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

// Safely parses percentage into basis points (0..10000 bps = 0%..100%)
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
  const cycleMultiplier = CYCLE_MULTIPLIERS[billingCycle];
  if (!cycleMultiplier) {
    throw new Error(`Unsupported billing cycle: '${billingCycle}'`);
  }

  const monthlyEmployeeChargesMinor = commercial.employeeBillingMethod === 'fixed_included'
    ? 0
    : billableEmployees * perEmployeeRateMinor;
  assertSafeInteger(monthlyEmployeeChargesMinor, 'monthlyEmployeeChargesMinor');

  const monthlyUserChargesMinor = billableLoginUsers * perUserRateMinor;
  assertSafeInteger(monthlyUserChargesMinor, 'monthlyUserChargesMinor');

  const employeeChargesMinor = monthlyEmployeeChargesMinor * cycleMultiplier;
  assertSafeInteger(employeeChargesMinor, 'employeeChargesMinor');

  const userChargesMinor = monthlyUserChargesMinor * cycleMultiplier;
  assertSafeInteger(userChargesMinor, 'userChargesMinor');

  const baseFeeForCycleMinor = monthlyBaseFeeMinor * cycleMultiplier;
  assertSafeInteger(baseFeeForCycleMinor, 'baseFeeForCycleMinor');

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

  return {
    currency: commercial.currency || 'INR',
    billingCycle,
    cycleMultiplier,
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
    formatted: {
      employeeCharges: formatMinorToMajor(employeeChargesMinor),
      userCharges: formatMinorToMajor(userChargesMinor),
      monthlyBaseFee: formatMinorToMajor(baseFeeForCycleMinor),
      additionalCharges: formatMinorToMajor(additionalChargesMinor),
      setupFee: formatMinorToMajor(setupFeeMinor),
      discount: formatMinorToMajor(discountMinor),
      taxableAmount: formatMinorToMajor(taxableAmountMinor),
      gstAmount: formatMinorToMajor(gstAmountMinor),
      totalRecurring: formatMinorToMajor(totalRecurringMinor)
    }
  };
}

module.exports = {
  toMinorUnits,
  toBasisPoints,
  formatMinorToMajor,
  calculateEstimatedBilling,
  CYCLE_MULTIPLIERS,
  MAX_SAFE_MINOR_INPUT
};
