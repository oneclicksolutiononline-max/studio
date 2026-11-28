// Integer Minor-Unit Billing Calculation Engine (Phase 2)
// Zero floating-point arithmetic: all money is stored and computed in integer minor units (e.g., paise)
// Percentages are stored and computed in integer basis points (1% = 100 bps, 18% = 1800 bps)
'use strict';

// Safely parses numeric string/number into integer minor units (100 minor units = 1 major unit)
function toMinorUnits(val) {
  if (val === null || val === undefined || val === '') return 0;
  const str = String(val).trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Invalid monetary value: '${val}'`);
  }
  const negative = str.startsWith('-');
  const absStr = negative ? str.slice(1) : str;
  const [whole, frac = ''] = absStr.split('.');
  const paddedFrac = (frac + '00').slice(0, 2);
  const result = parseInt(whole, 10) * 100 + parseInt(paddedFrac, 10);
  return negative ? -result : result;
}

// Safely parses percentage into basis points (100 bps = 1%, max 10000 bps = 100%)
function toBasisPoints(percent) {
  return toMinorUnits(percent);
}

// Formats integer minor units back to string decimal (e.g., 10500 -> "105.00")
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

  const billableEmployees = Math.max(0, parseInt(commercial.billableEmployees || 0, 10));
  const billableLoginUsers = Math.max(0, parseInt(commercial.billableLoginUsers || 0, 10));

  const employeeChargesMinor = commercial.employeeBillingMethod === 'fixed_included'
    ? 0
    : billableEmployees * perEmployeeRateMinor;

  const userChargesMinor = billableLoginUsers * perUserRateMinor;

  const subtotalMinor = employeeChargesMinor + userChargesMinor + monthlyBaseFeeMinor + additionalChargesMinor;

  let discountMinor = 0;
  let discountValueStored = 0;

  if (commercial.discountType === 'fixed') {
    const fixedMinor = Math.max(0, toMinorUnits(commercial.discountValueInput));
    discountMinor = Math.min(subtotalMinor, fixedMinor);
    discountValueStored = fixedMinor;
  } else if (commercial.discountType === 'percentage') {
    const bps = Math.min(10000, Math.max(0, toBasisPoints(commercial.discountValueInput)));
    discountMinor = Math.round((subtotalMinor * bps) / 10000);
    discountValueStored = bps;
  }

  const taxableAmountMinor = Math.max(0, subtotalMinor - discountMinor);

  const gstRateBps = Math.min(10000, Math.max(0, toBasisPoints(commercial.gstRatePercent ?? 18)));
  const gstEnabled = Boolean(commercial.gstEnabled);
  const taxType = commercial.taxType || 'CGST_SGST';

  let gstAmountMinor = 0;
  if (gstEnabled && taxType !== 'EXEMPT') {
    gstAmountMinor = Math.round((taxableAmountMinor * gstRateBps) / 10000);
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

  return {
    currency: commercial.currency || 'INR',
    perEmployeeRateMinor,
    perUserRateMinor,
    monthlyBaseFeeMinor,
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
      monthlyBaseFee: formatMinorToMajor(monthlyBaseFeeMinor),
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
  calculateEstimatedBilling
};
