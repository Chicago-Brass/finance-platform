import { FREIGHT_IN_AIRTABLE_ACCOUNT, ownsFreightLine } from "../../_shared/vendor-freight.ts";
import type { AirtableClient, AirtableRecord } from "../airtable.ts";
import { expenseWorkerFields, invoiceWorkerFields, paymentWorkerFields, POSTING_FIELDS } from "../definitions.ts";
import type { ProductHistoryRow, ReadProductHistory } from "./product-history.ts";
import { DISPLAY_PRODUCT_COST_ACCOUNTS } from "../rules/expense-accounts.ts";
import { readProductPurchases } from "./product-purchase.ts";
import { allocateInvoicePaymentGroupsCents } from "./payment-allocation.ts";

const { TABLES: T, INVOICE_FIELDS: I } = expenseWorkerFields;
const TX = invoiceWorkerFields.TABLES.transactions;
const L = paymentWorkerFields.LINE_FIELDS;
const P = paymentWorkerFields.PAYMENT_FIELDS;
const ORIGINAL_AP = { base: "apphEwXLEsPlZ3kbt", table: "tblpKrxy0EAB5hK20",
  sourceLink: "fldxrIWmy2nNlMTKo", mirrorTable: "tblvXOX5dTdz1YuTo", ownerId: "fldzCPqcKH1RjGsQP",
  includeFreight: "fldYon5TsUvZbNmRr" };
const PO = { type: expenseWorkerFields.PURCHASE_ORDER_FIELDS.type, source: "fldSjPb6jFHcEFx0E", jobs: "fldLKPkMDlN5hT8T5", invoices: "fldMH4h278hsKVkLB", otherInvoices: "fldA783xxyAAIqBYE" };
const JOB = { number: "fldF3GSkEg033ncMH", securing: "fldOztVSh1VYiNzs7" };
const OPS = "appHRH3XsxSDnNc6u";
const SCHEDULE = "appUmNWk9Fry1AB5g";
const SOURCE_PO = { table: "tbluu8xLl2sH5K6Bl", lines: "fldwQapzS10261spQ" };
const PO_LINE = { table: "tblWJa1fBZ5N3Gr2R", quantity: "fldMSFjEYFAPyvdFm", cost: "fldYT5FkehyvLTnqM", items: "fldzO8j3mmHX4Nu8l", alternateItems: "fldVXGVkQpgSK6M1G" };
const ITEM = { table: "tblwb6hTGQddUcwv3", quantity: "fldHZ8qlXNldUYKLl", job: "fld3wDEBWG7ajWbxv" };
const SCHEDULE_JOB = { table: "tblm091Iu5d3IPfaK", branch: "fldO3BsLQyMHkSOIJ" };
const configuredBranches = new Set(["Chicago", "Milwaukee", "Minneapolis"]);
const links = (record: AirtableRecord, field: string): string[] => (record.value(field) ?? []).map((link: { id: string }) => link.id);
const unique = <T>(values: T[]): T[] => [...new Set(values)];
const branch = (value: string) => configuredBranches.has(value) ? value : "Overhead";
const normalized = (values: (string | { name: string })[]) =>
  unique(values.map(value => typeof value === "string" ? value : value?.name).filter(Boolean).map(branch));
const purchaseJobs = (orders: AirtableRecord[]) =>
  unique(orders.flatMap(order => (order.text(PO.jobs).match(/\b\d+\b/g) ?? []).map(Number)));
const jobLookups = new WeakMap<AirtableClient, Map<number, string[] | null>>();

async function lookupJobs(client: AirtableClient, direct: AirtableRecord[], numbers: number[]) {
  const known = jobLookups.get(client) ?? new Map<number, string[] | null>();
  jobLookups.set(client, known);
  for (const job of direct) known.set(job.value(JOB.number), normalized(job.value(JOB.securing) ?? []));
  const missing = numbers.filter(number => !known.has(number));
  for (let start = 0; start < missing.length; start += 40) {
    const batch = missing.slice(start, start + 40);
    const formula = `OR(${batch.map(number => client.eq(TX, JOB.number, number)).join(",")})`;
    const { records } = await client.queryRecords(TX, formula, Object.values(JOB));
    for (const number of batch) known.set(number, null);
    for (const job of records) known.set(job.value(JOB.number), normalized(job.value(JOB.securing) ?? []));
  }
  return known;
}

export async function prefetchProductContext(client: AirtableClient, invoices: AirtableRecord[], settlement: boolean) {
  const products = invoices.filter(invoice => invoice.text(I.vendorType) === "AP - Product");
  if (!products.length) return;
  const orders = await client.readRecords(T.purchaseOrders, unique(products.flatMap(invoice => links(invoice, I.purchaseOrders))), Object.values(PO), false);
  const direct = await client.readRecords(TX, unique(products.flatMap(invoice => links(invoice, I.transactions))), Object.values(JOB), false);
  await lookupJobs(client, direct, purchaseJobs(orders));
  if (settlement) {
    const discounted = products.filter(invoice => invoice.value(I.discountTotal));
    const parents = await client.readRecords(T.invoices, discounted.map(invoice => invoice.id), [I.lines, ORIGINAL_AP.sourceLink], false);
    await client.readRecords(T.lines, unique(parents.flatMap(invoice => links(invoice, I.lines))), [L.type, L.amount, L.discountStatus, L.invoices, L.appliedDate], false);
  }
}

interface Allocation { branch: string | null; cents: number }
export interface ProductBill { cost: Allocation[]; freight: number; gross: number; net: number; display?: boolean }

function units(value: unknown, precision = 2, label = "AP Product amount or quantity"): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} is missing or invalid.`);
  const [digits, exponent = "0"] = String(Math.abs(value)).split("e");
  const result = Math.sign(value) * Math.round(Number(`${digits}e${Number(exponent) + precision}`));
  if (!Number.isSafeInteger(result)) throw new Error("AP Product amount exceeds safe precision.");
  return result;
}

export function splitProductCost(cents: number, quantities: Allocation[]): Allocation[] {
  const total = quantities.reduce((sum, row) => sum + row.cents, 0);
  if (!Number.isSafeInteger(total) || total <= 0 || quantities.some(row => row.cents <= 0)) throw new Error("PO item quantities are invalid.");
  const sign = Math.sign(cents);
  const denominator = BigInt(total);
  const parts = quantities.map(row => {
    const numerator = BigInt(Math.abs(cents)) * BigInt(row.cents);
    return { branch: row.branch, cents: Number(numerator / denominator), remainder: numerator % denominator };
  });
  let left = Math.abs(cents) - parts.reduce((sum, row) => sum + row.cents, 0);
  return parts.sort((a, b) => a.remainder === b.remainder ? (a.branch ?? "").localeCompare(b.branch ?? "") : a.remainder > b.remainder ? -1 : 1)
    .map(row => ({ branch: row.branch, cents: sign * (row.cents + (left-- > 0 ? 1 : 0)) }));
}

function groupAmounts(rows: Allocation[]): Allocation[] {
  const amounts = new Map<string | null, number>();
  for (const row of rows) amounts.set(row.branch, (amounts.get(row.branch) ?? 0) + row.cents);
  return [...amounts].sort(([a], [b]) => (a ?? "").localeCompare(b ?? "")).filter(([, cents]) => cents !== 0).map(([branch, cents]) => ({ branch, cents }));
}

function invoiceGross(invoice: AirtableRecord): number {
  return units((units(invoice.value(I.amount), 4, "Invoice Amount") -
    units(invoice.value(I.discountTotal) ?? 0, 4, "Discount Lines Total")) / 10_000);
}

function singleBillPurchaseOrderFreight(invoice: AirtableRecord, gross: number, orders: AirtableRecord[]): number {
  const planned = units(invoice.value(I.poFreight) ?? 0, 2, "Purchase Order Freight");
  if (!planned || links(invoice, I.purchaseOrders).length !== 1 || orders.length !== 1 ||
      units(invoice.value(I.poTotal) ?? 0, 2, "Purchase Order Total") !== gross) return 0;
  const [order] = orders;
  // Each linked bill sees the full PO freight rollup.
  const primary = links(order, PO.invoices);
  return primary.length === 1 && primary[0] === invoice.id &&
    links(order, PO.otherInvoices).every(id => id === invoice.id) ? planned : 0;
}

export async function billedProductFreight(
  client: AirtableClient, invoice: AirtableRecord, gross: number, orders: AirtableRecord[],
): Promise<number> {
  const reported = units(invoice.value(I.lineFreight) ?? 0, 2, "Freight from Lines");
  const fallback = reported ? 0 : singleBillPurchaseOrderFreight(invoice, gross, orders);
  if (!reported && !fallback) return 0;
  const lineIds = unique(links(invoice, I.lines));
  const rows = await client.readRecords(T.lines, lineIds, [L.accounts, L.invoices, L.amount], false);
  if (rows.length !== lineIds.length) throw new Error("A linked invoice line could not be read for freight.");
  const freight = rows.filter(line => links(line, L.accounts).includes(FREIGHT_IN_AIRTABLE_ACCOUNT));
  if (freight.some(line => !ownsFreightLine(invoice.id, links(line, L.invoices)))) {
    throw new Error("A freight invoice line must belong to exactly one bill.");
  }
  const lineAmount = units(freight.reduce((sum, line) =>
    sum + units(line.value(L.amount), 4, "Freight invoice line amount"), 0) / 10_000);
  if (lineAmount !== reported) throw new Error("Freight from Lines does not match the linked freight lines.");
  return freight.length ? lineAmount : fallback;
}

export async function productBill(client: AirtableClient, invoice: AirtableRecord): Promise<ProductBill> {
  const net = units(invoice.value(I.amount), 2, "Invoice Amount");
  const gross = invoiceGross(invoice);
  if (!gross) return { cost: [], freight: 0, gross, net };
  const orders = await client.readRecords(T.purchaseOrders, links(invoice, I.purchaseOrders), Object.values(PO), false);
  // The vendor return already releases the product cost. A second cost credit would double it.
  if (gross < 0 && orders.some(order => order.text(PO.type) === "Return PO"))
    throw new Error("Match the signed Return PO credit to its posted vendor returns in 131.400 before posting.");
  if (orders.some(order => order.text(PO.type) === "Display PO")) {
    const purchases = await readProductPurchases(client, [invoice]);
    if (purchases.kind(invoice) === "mixed") throw new Error("Invoice must use separate bills for Display and other purchase orders.");
    return { cost: [{ branch: purchases.branch(invoice)[0] ?? null, cents: gross }], freight: 0, gross, net, display: true };
  }
  const freight = await billedProductFreight(client, invoice, gross, orders);
  if (freight && (Math.sign(freight) !== Math.sign(gross) || Math.abs(freight) > Math.abs(gross))) {
    throw new Error("Billed freight must fit within its gross amount.");
  }
  if (gross === freight) return { cost: [], freight, gross, net };

  const direct = await client.readRecords(TX, links(invoice, I.transactions), Object.values(JOB), false);
  const poJobs = purchaseJobs(orders);
  const jobs = await lookupJobs(client, direct, poJobs);
  const jobBranches = unique([...direct.map(job => job.value(JOB.number)), ...poJobs])
    .flatMap(number => jobs.get(number) ? [jobs.get(number)!] : []);
  const branches = unique(jobBranches.flat());
  if (branches.length === 1 && jobBranches.every(row => row.length === 1) && poJobs.every(number => jobs.get(number) !== null) &&
      (!orders.length || poJobs.length > 0)) {
    return { cost: [{ branch: branches[0], cents: gross - freight }], freight, gross, net };
  }
  const weights = await poCostWeights(client, orders.map(order => order.text(PO.source)).filter(Boolean));
  const cost = weights.length ? splitProductCost(gross - freight, weights).filter(row => row.cents) : [{ branch: null, cents: gross - freight }];
  return { cost, freight, gross, net };
}

async function poCostWeights(client: AirtableClient, ids: string[]): Promise<Allocation[]> {
  if (!ids.length) return [];
  const orders = await client.readSourceRecords(OPS, SOURCE_PO.table, ids, [SOURCE_PO.lines], false);
  const lineIds = unique(orders.flatMap(order => order.fields[SOURCE_PO.lines] ?? []));
  const lines = await client.readSourceRecords(OPS, PO_LINE.table, lineIds, Object.values(PO_LINE).slice(1), false);
  const mtaIds = (fields: Record<string, any>): string[] => unique(
    [fields[PO_LINE.items], fields[PO_LINE.alternateItems]].flat().join(",").match(/\brec[A-Za-z0-9]{14}\b/g) ?? []);
  const items = await client.readSourceRecords(SCHEDULE, ITEM.table, lines.flatMap(line => mtaIds(line.fields)), [ITEM.quantity, ITEM.job], false);
  const jobs = await client.readSourceRecords(SCHEDULE, SCHEDULE_JOB.table, items.flatMap(item => item.fields[ITEM.job] ?? []), [SCHEDULE_JOB.branch], false);
  const itemById = new Map(items.map(item => [item.id, item.fields]));
  const jobsById = new Map(jobs.map(job => [job.id, job.fields]));
  return groupAmounts(lines.flatMap(({ fields: line }) => {
    const cost = units(line[PO_LINE.cost] ?? 0);
    if (cost <= 0) return [];
    const quantity = Math.abs(units(line[PO_LINE.quantity] ?? 0, 4));
    const assigned = mtaIds(line).flatMap(id => {
      const item = itemById.get(id);
      if (!item) return [];
      const transactionIds = item[ITEM.job] ?? [];
      const codes = normalized(jobsById.get(transactionIds[0])?.[SCHEDULE_JOB.branch] ?? []);
      return [{ branch: transactionIds.length === 1 && codes.length === 1 ? codes[0] : null,
        cents: Math.abs(units(item[ITEM.quantity] ?? 0, 4)) }];
    });
    const assignedQuantity = assigned.reduce((sum, row) => sum + row.cents, 0);
    if (quantity && assignedQuantity > quantity && unique(assigned.filter(row => row.cents > 0).map(row => row.branch)).length > 1) {
      return [{ branch: null, cents: cost }];
    }
    const missing = Math.max(0, quantity - assignedQuantity);
    const weights = groupAmounts([...assigned, { branch: null, cents: missing }]);
    return weights.length ? splitProductCost(cost, weights) : [{ branch: null, cents: cost }];
  }));
}

async function freightDiscountPolicy(client: AirtableClient, invoice: AirtableRecord): Promise<boolean> {
  const source = await client.readRecord(T.invoices, invoice.id, [ORIGINAL_AP.sourceLink]);
  const mirrors = source ? links(source, ORIGINAL_AP.sourceLink) : [];
  if (mirrors.length !== 1) return false;
  const mirror = await client.readRecord(ORIGINAL_AP.mirrorTable, mirrors[0], [ORIGINAL_AP.ownerId]);
  const owner = mirror?.text(ORIGINAL_AP.ownerId);
  if (!owner) return false;
  const original = await client.readSourceRecords(ORIGINAL_AP.base, ORIGINAL_AP.table, [owner], [ORIGINAL_AP.includeFreight], false);
  const policy = unique((original[0]?.fields[ORIGINAL_AP.includeFreight] ?? []) as string[]);
  return policy.length === 1 && policy[0] === "Yes";
}

export async function productDiscounts(client: AirtableClient, invoice: AirtableRecord, bill: ProductBill) {
  const expected = bill.gross - bill.net;
  if (!expected) return [];
  const invoiceWithLines = await client.readRecord(T.invoices, invoice.id, [I.lines]);
  if (!invoiceWithLines) throw new Error("The product invoice is missing its discount details.");
  const lines = await client.readRecords(T.lines, links(invoiceWithLines, I.lines), [L.type, L.amount, L.discountStatus, L.invoices, L.appliedDate]);
  const applied = lines.filter(line => line.text(L.type) === "Discount" && line.text(L.discountStatus) === "Applied").map(line => {
    const parents = links(line, L.invoices);
    if (parents.length !== 1 || parents[0] !== invoice.id) throw new Error("A discount line must belong to exactly one billed invoice.");
    const cents = -units(line.value(L.amount));
    if (cents <= 0) throw new Error("An applied product discount must reduce the amount payable.");
    return { id: line.id, cents, date: line.text(L.appliedDate).slice(0, 10) };
  });
  const discount = applied.reduce((sum, line) => sum + line.cents, 0);
  if (!discount) return [];
  let basis = bill.cost.filter(row => row.cents > 0);
  if (bill.freight > 0 && (!basis.length || await freightDiscountPolicy(client, invoice))) {
    basis = groupAmounts([...basis, { branch: "Overhead", cents: bill.freight }]);
  }
  if (!basis.length || discount > bill.gross) throw new Error("The discount exceeds its eligible billed cost.");
  let remaining = splitProductCost(discount, basis).filter(row => row.cents);
  return applied.sort((a, b) => a.id.localeCompare(b.id)).map(line => {
    const shares = splitProductCost(line.cents, remaining).filter(row => row.cents);
    remaining = groupAmounts([...remaining, ...shares.map(row => ({ branch: row.branch, cents: -row.cents }))]);
    return { id: line.id, shares, date: line.date };
  });
}

export function productSettlement(bill: ProductBill, paid: number, deductions: Allocation[] = []): Allocation[] {
  if (!paid) return [];
  const original = groupAmounts([...bill.cost, { branch: "Overhead", cents: bill.freight }]);
  if (original.length === 1) return [{ branch: original[0].branch, cents: paid }];
  const remaining = groupAmounts([...original, ...deductions.map(row => ({ branch: row.branch, cents: -row.cents }))])
    .filter(row => row.cents > 0);
  if (paid < 0) {
    const weights = original.filter(row => row.cents > 0);
    return weights.length ? splitProductCost(paid, weights).filter(row => row.cents) : [{ branch: null, cents: paid }];
  }
  const covered = Math.min(paid, remaining.reduce((sum, row) => sum + row.cents, 0));
  const applied = covered ? splitProductCost(covered, remaining) : [];
  const excess = paid - covered;
  return groupAmounts([...applied, ...(excess ? [{ branch: null, cents: excess }] : [])]);
}

async function earlierProductPayments(client: AirtableClient, payment: AirtableRecord, invoice: AirtableRecord): Promise<AirtableRecord[]> {
  const historyIds = links(invoice, I.payments).filter(id => id !== payment.id);
  if (!historyIds.length) return [];
  const controls = POSTING_FIELDS[T.payments];
  const day = payment.text(P.date).slice(0, 10);
  return (await client.readRecords(T.payments, historyIds, [P.date, P.invoices, P.amount, P.sent, P.cancelled,
    P.recordType, controls.reverse, controls.reverseDate], false))
    .filter(row => row.value(P.sent) && !row.value(P.cancelled) && !row.value(controls.reverse) && !row.value(controls.reverseDate)
      && ["Regular Payment", "Return Payment", "Repayment"].includes(row.text(P.recordType))
      && row.text(P.date) && (row.text(P.date).slice(0, 10).localeCompare(day) || row.id.localeCompare(payment.id)) < 0)
    .sort((a, b) => a.text(P.date).localeCompare(b.text(P.date)) || a.id.localeCompare(b.id));
}

export async function productBillForSettlement(client: AirtableClient, invoice: AirtableRecord, history: ProductHistoryRow[]): Promise<ProductBill> {
  const booked = history.filter(row => ["EXP-15", "STK-04A", "STK-04B"].includes(row.rule));
  if (!booked.length) return productBill(client, invoice);
  const cost = groupAmounts(booked.filter(row => row.account === "004.010" || DISPLAY_PRODUCT_COST_ACCOUNTS.includes(row.account) || row.account === "131.300" || row.account === "131.400"));
  const freight = booked.filter(row => row.account === "922.000").reduce((sum, row) => sum + row.cents, 0);
  const gross = cost.reduce((sum, row) => sum + row.cents, freight);
  return { cost, freight, gross, net: gross + units(invoice.value(I.discountTotal) ?? 0), display: booked.some(row => row.cents !== 0 && DISPLAY_PRODUCT_COST_ACCOUNTS.includes(row.account)) };
}

export async function productPayment(client: AirtableClient, payment: AirtableRecord, invoices: AirtableRecord[], matching: AirtableRecord[], readHistory?: ReadProductHistory) {
  const shares = allocateInvoicePaymentGroupsCents(payment.value(P.amount), invoices, matching.map(invoice => [invoice]), I.paymentProportion, I.vendorType);
  const allocated = [];
  const day = payment.text(P.date).slice(0, 10);
  for (const [index, invoice] of matching.entries()) {
    if (!shares[index]) continue;
    const history = await readHistory?.(invoice.id) ?? [];
    const bill = await productBillForSettlement(client, invoice, history);
    const discounts = await productDiscounts(client, invoice, bill);
    const credits = (ids: Set<string>) => history.filter(row => row.rule === "PAY-11" && ids.has(row.source));
    const discountShares = (asOf?: string) => discounts.flatMap(line => {
      const booked = history.filter(row => row.rule === "PAY-10" && row.source === line.id);
      return !asOf || (line.date || day) <= asOf ? (booked.length ? booked : line.shares) : [];
    });
    let previous: Allocation[] = [];
    const priorPayments = await earlierProductPayments(client, payment, invoice);
    const previousIds = new Set<string>();
    for (const prior of priorPayments) {
      previousIds.add(prior.id);
      const booked = history.filter(row => row.source === prior.id && ["STK-07", "EXP-16", "PAY-08", "PAY-12", "PAY-30"].includes(row.rule));
      if (booked.length) {
        previous = groupAmounts([...previous, ...booked]);
        continue;
      }
      const linked = await client.readRecords(T.invoices, links(prior, P.invoices), [I.paymentProportion, I.vendorType]);
      if (!linked.some(candidate => candidate.id === invoice.id)) throw new Error("Earlier payment does not link back to this bill.");
      const [cents] = allocateInvoicePaymentGroupsCents(prior.value(P.amount), linked, [[invoice]], I.paymentProportion, I.vendorType);
      const settled = productSettlement(bill, cents, [...previous, ...discountShares(prior.text(P.date).slice(0, 10)), ...credits(previousIds)]);
      previous = groupAmounts([...previous, ...settled]);
    }
    previousIds.add(payment.id);
    const settled = [...previous, ...credits(previousIds)];
    const allDiscounts = discountShares();
    const closesBill = shares[index] + [...settled, ...allDiscounts].reduce((sum, row) => sum + row.cents, 0) === bill.gross;
    allocated.push({ invoice, display: bill.display, shares: productSettlement(bill, shares[index], [...settled, ...(closesBill ? allDiscounts : discountShares(day))]) });
  }
  return allocated;
}
