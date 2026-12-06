type Leg = { rule: string; payment?: string; sourceAccount: string; debitAccount: string; creditAccount: string; cents: number };
export type Profile = {
  name: string; shape: "line" | "invoice" | "ar";
  vendor?: string; kind?: string; bank?: string; legs: Leg[]; freight?: number;
};
const payroll = (rule: string, payment: string, account: string, cents: number, ledgerAccount = account): Leg =>
  ({ rule, payment, sourceAccount: account, debitAccount: ledgerAccount, creditAccount: "211.100", cents });
const bill = (rule: string, account: string, cents: number, ledgerAccount = account): Leg =>
  ({ rule, sourceAccount: account, debitAccount: ledgerAccount, creditAccount: "211.100", cents });
const ar = (rule: string, creditAccount: string, cents: number): Leg =>
  ({ rule, sourceAccount: creditAccount, debitAccount: "121.100", creditAccount, cents });

export const profiles: Profile[] = [
  { name: "tech-allowance", shape: "line", bank: "112.300", legs: [payroll("EXP-05","EXP-18","005.102",38000)] },
  { name: "offshore-payroll", shape: "line", bank: "112.100", legs: [payroll("EXP-07","EXP-20","005.101",92548)] },
  { name: "w2-payroll", shape: "line", bank: "112.300", legs: [payroll("EXP-06","EXP-19","005.002",171345)] },
  { name: "owner-payroll", shape: "line", bank: "112.100", legs: [payroll("EXP-06","EXP-19","005.001",221050)] },
  { name: "w2-and-signed-insurance", shape: "line", bank: "112.300", legs: [payroll("EXP-06","EXP-19","005.002",225110),
    payroll("EXP-06","EXP-19","005.004",-9372)] },
  { name: "tech-and-offshore", shape: "line", bank: "112.300", legs: [payroll("EXP-05","EXP-18","005.102",38000),
    payroll("EXP-07","EXP-20","005.101",50000)] },
  { name: "w2-and-bonus", shape: "line", bank: "112.100", legs: [payroll("EXP-06","EXP-19","005.002",209125),
    payroll("EXP-09","EXP-21","005.201",12500)] },
  { name: "w2-two-groups-one-rule", shape: "line", bank: "112.300", legs: [payroll("EXP-06","EXP-19","005.002",181765),
    payroll("EXP-06","EXP-19","005.003",78003)] },
  { name: "income-tax", shape: "line", vendor: "AP - Expenses (Non-Sales Tax)", bank: "112.300",
    legs: [payroll("EXP-13","EXP-26","923300",76400,"011.002")] },
  { name: "utility-bill", shape: "invoice", legs: [bill("EXP-01","006.002",86931)] },
  { name: "bank-fee-bill", shape: "invoice", legs: [bill("EXP-11","007.002",3542)] },
  { name: "product-invoice-with-freight", shape: "invoice", vendor: "AP - Product", freight: 1875,
    legs: [bill("EXP-15","004.010",59510)] },
  { name: "sales-tax-illinois", shape: "invoice", vendor: "AP - Expenses (Sales Tax)",
    legs: [bill("EXP-33","212.100",511817)] },
  { name: "sales-tax-wisconsin", shape: "invoice", vendor: "AP - Expenses (Sales Tax)",
    legs: [bill("EXP-33","212.200",305964)] },
  { name: "sales-tax-minnesota", shape: "invoice", vendor: "AP - Expenses (Sales Tax)",
    legs: [bill("EXP-33","212.300",57042)] },
  { name: "customer-deposit", shape: "ar", kind: "Deposit Invoice", legs: [ar("INV-12","221.100",673551)] },
  { name: "full-customer-invoice", shape: "ar", kind: "Full Invoice", legs: [ar("INV-15","004.001",914231)] },
];

const commonScenarios = [
  "increase", "decrease", "one cent", "second edit", "idempotent nightly retry",
  "revert to prior amount", "review date change", "review branch change", "notes only",
  "missing baseline", "detect zero", "retry snapshot writeback", "restore old amount before retry",
  "reverse after two edits", "reverse before editing",
] as const;
const payrollScenarios = ["payment only goes to review", "accrual only", "cleared cash review"] as const;
const splitScenarios = ["both groups change", "second group only"] as const;
const boundaryScenarios = ["signed deduction changes", "closed period review", "explicit repost"] as const;
export type Scenario = typeof commonScenarios[number] | typeof payrollScenarios[number] | typeof splitScenarios[number] | typeof boundaryScenarios[number];
export interface Case { id: string; profile: Profile; scenario: Scenario }
export const cases: Case[] = profiles.flatMap(profile => {
  const scenarios: Scenario[] = [...commonScenarios];
  if (profile.shape === "line") scenarios.push(...payrollScenarios);
  if (profile.shape === "line" && profile.legs.length > 1 && profile.legs.every(leg=>leg.cents>0)) scenarios.push(...splitScenarios);
  if (profile.name === "w2-and-signed-insurance") scenarios.push("signed deduction changes");
  if (profile.name === "utility-bill") scenarios.push("closed period review", "explicit repost");
  return scenarios.map(scenario => ({ id: profile.name + " / " + scenario, profile, scenario }));
});
