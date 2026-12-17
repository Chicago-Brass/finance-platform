const SALES_TAX_STATES = [
  { legacyAccount: "212.100", expenseAccount: "007.008", branch: "Chicago" },
  { legacyAccount: "212.200", expenseAccount: "007.009", branch: "Milwaukee" },
  { legacyAccount: "212.300", expenseAccount: "007.010", branch: "Minneapolis" },
];

export function salesTaxState(account?: string | null) {
  return SALES_TAX_STATES.find(state => state.legacyAccount === account || state.expenseAccount === account);
}
