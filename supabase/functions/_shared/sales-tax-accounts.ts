export const DEFERRED_SALES_TAX = "212.900";

const SALES_TAX_STATES = [
  { code: "IL", payableAccount: "212.100", expenseAccount: "007.008", branch: "Chicago" },
  { code: "WI", payableAccount: "212.200", expenseAccount: "007.009", branch: "Milwaukee" },
  { code: "MN", payableAccount: "212.300", expenseAccount: "007.010", branch: "Minneapolis" },
];

export function salesTaxState(account?: string | null) {
  return SALES_TAX_STATES.find(state => state.payableAccount === account || state.expenseAccount === account);
}

export function salesTaxPayable(code: string) {
  return SALES_TAX_STATES.find(state => state.code === code.trim().toUpperCase())?.payableAccount;
}

export function isSalesTaxPayable(code?: string | null) {
  return SALES_TAX_STATES.some(state => state.payableAccount === code);
}
