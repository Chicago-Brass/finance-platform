import type { LedgerPaymentEvent, LedgerPosting } from "../ledger-payment/ledger.ts";
import { OPS_LINE } from "../_shared/ops-po-line.ts";

export { OPS_LINE };
export const FIN_INVOICE = "tbldQXuqNEp8G5pfs";
export const IDs = /^rec[A-Za-z0-9]{14}$/;
const AP = "211.100", GRNI = "211.200", UNBILLED = "131.200", STOCK = "131.300", COGS = "004.010";

export interface Line {
  id: string;
  po: string;
  finPo?: string;
  quantity: number; // Tenths of a unit.
  poCost: number; // Total ordered cost, in cents.
  stock: boolean;
  customerQuantity?: number; // Verified MTA quantity, in tenths. Absent in legacy replay payloads.
  poExtras?: number;
  linkedInvoice?: boolean; // Also covers linked invoices outside the AP posting population.
  received?: { date: string; quantity: number };
  branch?: string;
  name?: string;
  vendorNames?: string[];
}
export interface Bill {
  id: string;
  date: string;
  lineIds: string[];
  gross: number;
  freight: number;
  branch?: string;
  allocations?: { lineId: string; quantity: number; cents: number; customerQuantity?: number }[];
  name?: string;
  vendors?: string[];
  vendorNames?: string[];
}
export interface Commitment {
  id: string;
  date: string;
  quantity: number;
  cents: number;
}
export interface AllocatedCommitment extends Commitment {
  shippedQuantity: number;
  shippedCents: number;
  asOf: string;
}
type Category = LedgerPaymentEvent["categories"][number];
type Share = { line: Line; nominal: number; billed: number; quantity?: number; customerQuantity?: number };
type State = { line: Line; ordered: number; billed: number; billedQuantity: number; customerBilled: number; accrued: number; cleared: number; uncertain: boolean; quantityKnown: boolean };
export type Issue = { id: string; kind: "bill" | "match" | "receipt"; cents: number };
export interface PostedInventory {
  receipts: Map<string, { cents: number; date: string; branch?: string }>;
  releases: Map<string, { line: string; cents: number; rule: string }[]>;
}
export const titles: Record<string, string> = {
  "STK-01": "Track confirmed PO commitments through shipment",
  "STK-02": "Goods arrive before the vendor bill",
  "STK-03A": "Vendor bills received goods for a customer order",
  "STK-03B": "Vendor bills received goods purchased for stock",
  "STK-04A": "Vendor bills goods for a customer order",
  "STK-04B": "Vendor bills goods purchased for stock",
  "STK-05": "Purchase from stock for a customer order",
  "STK-06": "Return cancelled order quantities to stock",
};

export function cents(n: number): string {
  return (n / 100).toFixed(2);
}

// Round the line total once, including half-cent costs on fractional purchases.
export function orderedCents(quantity: number, unit: number, rounding = 0): number {
  const value = (quantity * unit + rounding) * 100;
  return Math.round(value + Math.abs(value) * Number.EPSILON * 3);
}

export function prorate(total: number, take: number, quantity: number): number {
  if (take === quantity) return total;
  return Number((BigInt(total) * BigInt(take) * 2n + BigInt(quantity)) / (2n * BigInt(quantity)));
}

function money(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

// A whole release must have one effective date. Never offset GRNI before it exists.
export function releaseDate(event: LedgerPaymentEvent, posted: PostedInventory): string {
  const dates = new Set<string>();
  for (const category of event.categories) {
    if (!category.ruleCode.startsWith("STK-03")) continue;
    for (const row of category.postings) {
      const booked = posted.receipts.get(row.sourceRecordIds![0]);
      dates.add(booked && booked.date > event.entryDate ? booked.date : event.entryDate);
    }
  }
  if (dates.size > 1) throw new Error("Receipt releases span different accounting dates. Review the source receipts.");
  return [...dates][0] ?? event.entryDate;
}

export function validDate(date: string): boolean {
  return typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

function pair(debit: string, credit: string, amount: number, line?: Line, bill?: Bill, branch?: string): LedgerPosting {
  return {
    debitAccount: { number: debit }, creditAccount: { number: credit }, amount: cents(amount),
    ...(line && { sourceRecordIds: [line.id], poRecordId: line.finPo ?? line.po }),
    ...(bill && { invoiceRecordId: bill.id, vendorRecordIds: bill.vendors }),
    branch: branch ?? line?.branch ?? bill?.branch,
  };
}

function category(categories: Category[], ruleCode: string, posting: LedgerPosting, entryKey?: string) {
  let row = categories.find(row => row.ruleCode === ruleCode);
  if (!row) {
    row = { ruleCode, entryKey, transactionType: titles[ruleCode], postings: [] };
    categories.push(row);
  }
  row.postings.push(posting);
}

function uniqueSubset<T>(items: T[], target: number, amount: (item: T) => number): T[] | undefined {
  const possibilities = new Map<number, T[] | null>([[0, []]]);
  for (const item of items) {
    const value = amount(item);
    if (!value || value > target) continue;
    for (const [total, match] of [...possibilities]) {
      const next = total + value;
      if (next > target) continue;
      possibilities.set(next, possibilities.has(next) || !match ? null : [...match, item]);
    }
    if (possibilities.size > 12_000) return undefined;
  }
  return possibilities.get(target) ?? undefined;
}

function wholeOrderAllocations(bills: Bill[], lines: Line[]): Bill[] {
  if (!bills.length || bills.some(b => b.allocations) || !lines.every(l => l.po === lines[0].po && !l.stock)) return bills;
  const total = lines.reduce((sum, line) => sum + line.poCost, 0);
  const gross = bills.reduce((sum, bill) => sum + bill.gross, 0);
  const freight = bills.reduce((sum, bill) => sum + bill.freight, 0);
  const extra = lines[0].poExtras ?? 0;
  const rounding = Math.max(1, lines.length);
  if (Math.abs(gross - freight - total) > rounding && (!extra || freight || Math.abs(gross - total - extra) > rounding)) return bills;
  const ordered = bills.toSorted((a, b) => (a.gross - a.freight) - (b.gross - b.freight));
  let remaining = lines.filter(l => l.poCost > 0);
  const resolved: Bill[] = [];
  for (const bill of ordered.slice(0, -1)) {
    const selected = uniqueSubset(remaining, bill.gross - bill.freight, line => line.poCost);
    if (!selected?.length) return bills;
    const ids = new Set(selected.map(l => l.id));
    resolved.push({ ...bill, allocations: selected.map(l => ({ lineId: l.id, quantity: l.quantity, cents: l.poCost })) });
    remaining = remaining.filter(line => !ids.has(line.id));
  }
  const last = ordered.at(-1)!;
  const leftover = remaining.reduce((sum, line) => sum + line.poCost, 0);
  // Unitemized freight stays in the existing bill cost treatment. The full PO amount can
  // still prove which remaining ordered units were billed.
  const merchandise = last.gross - last.freight;
  if (!leftover || !merchandise) return bills;
  let cumulative = 0;
  resolved.push({ ...last, allocations: remaining.map(line => {
    const before = prorate(merchandise, cumulative, leftover);
    cumulative += line.poCost;
    return { lineId: line.id, quantity: line.quantity, cents: prorate(merchandise, cumulative, leftover) - before };
  }) });
  return resolved;
}

export function lineEvent(line: Line, date: string, rule: string, debit: string, credit: string, amount: number, key: string): LedgerPaymentEvent {
  const categories: Category[] = [];
  category(categories, rule, pair(debit, credit, amount, line), key);
  categories[0].display = { vendorNames: line.vendorNames };
  return {
    inventoryLineRecordId: line.id,
    source: { tableId: OPS_LINE, recordId: line.id, recordName: line.name },
    entryDate: date, eventType: "created", categories,
  };
}

function sharesFor(bill: Bill, states: State[]): Share[] {
  const merchandise = bill.gross - bill.freight;
  if (!merchandise) return [];
  if (bill.allocations) {
    const byId = new Map(states.map(s => [s.line.id, s]));
    const shares = bill.allocations.map(({ lineId, quantity, cents: billed, customerQuantity }) => {
      const state = byId.get(lineId);
      if (!state || !state.quantityKnown || !Number.isSafeInteger(quantity) || quantity <= 0 ||
          quantity + state.billedQuantity > state.line.quantity || !money(billed))
        throw new Error("Invoice allocation exceeds remaining PO line quantities.");
      const nominal = prorate(state.ordered, state.billedQuantity + quantity, state.line.quantity) - state.billed;
      return { line: state.line, nominal, billed, quantity, customerQuantity };
    });
    if (new Set(shares.map(s => s.line.id)).size !== shares.length || shares.reduce((sum, s) => sum + s.billed, 0) !== merchandise)
      throw new Error("Invoice allocation must equal billed merchandise.");
    return shares;
  }
  const eligible = states.filter(s => s.billed < s.ordered && !s.uncertain);
  if (states.some(s => s.uncertain)) return [];
  const remaining = eligible.reduce((sum, state) => sum + state.ordered - state.billed, 0);
  if (remaining > 0 && Math.abs(remaining - merchandise) <= 1) {
    return eligible.map((s, i) => ({
      line: s.line,
      nominal: s.ordered - s.billed,
      billed: s.ordered - s.billed + (i === 0 ? merchandise - remaining : 0),
      quantity: s.quantityKnown ? s.line.quantity - s.billedQuantity : undefined,
    }));
  }
  if (eligible.length === 1 && merchandise < remaining) {
    const [s] = eligible;
    const cumulative = s.billed + merchandise;
    const billedQuantity = Math.round(cumulative * s.line.quantity / s.ordered);
    const quantity = s.quantityKnown && billedQuantity > s.billedQuantity &&
      prorate(s.ordered, billedQuantity, s.line.quantity) === cumulative ? billedQuantity - s.billedQuantity : undefined;
    if (!s.line.stock || quantity !== undefined) return [{ line: s.line, nominal: merchandise, billed: merchandise, quantity }];
  }
  // Use a whole-line match only if the raw remaining amounts identify one possible set.
  const exact = uniqueSubset(eligible, merchandise, s => s.ordered - s.billed);
  if (exact) return exact.map(s => ({ line: s.line, nominal: s.ordered - s.billed, billed: s.ordered - s.billed,
    quantity: s.quantityKnown ? s.line.quantity - s.billedQuantity : undefined }));
  if (merchandise < remaining && eligible.length && eligible.every(s =>
    !s.line.stock && s.accrued - s.cleared === s.ordered - s.billed && s.line.branch === eligible[0].line.branch)) {
    // Allocate the bill amount among same-branch customer lines for AP only.
    let prior = 0;
    return eligible.flatMap(s => {
      const before = prorate(merchandise, prior, remaining);
      prior += s.ordered - s.billed;
      const amount = prorate(merchandise, prior, remaining) - before;
      return amount ? [{ line: s.line, nominal: amount, billed: amount }] : [];
    });
  }
  return [];
}

function customerUnits(share: Share, state: State): number | undefined {
  const line = state.line;
  const assigned = line.customerQuantity ?? (line.stock ? 0 : line.quantity);
  const remainingCustomer = assigned - state.customerBilled;
  const remainingStock = line.quantity - state.billedQuantity - remainingCustomer;
  if (share.quantity === undefined) {
    if (share.customerQuantity !== undefined || (assigned > 0 && assigned < line.quantity)) return undefined;
    return assigned === 0 ? 0 : -1;
  }
  const least = Math.max(0, share.quantity - remainingStock);
  const most = Math.min(share.quantity, remainingCustomer);
  const exact = share.customerQuantity ?? (least === most ? least : undefined);
  return typeof exact === "number" && Number.isSafeInteger(exact) && exact >= least && exact <= most ? exact : undefined;
}

/**
 * Build a chronological, immutable receipt and bill plan. Same-day bills precede receipts
 * because the source stores dates without a time. Receipt accruals use original PO cost.
 */
export function buildPlan(lines: Line[], bills: Bill[], posted?: PostedInventory, accrualFrom?: string) {
  const states = new Map<string, State>();
  const events: LedgerPaymentEvent[] = [];
  const issues: Issue[] = [];
  const costs: { bill: string; line: string; quantity: number; cents: number; stock: boolean }[] = [];
  for (const line of lines) {
    if (!IDs.test(line.id) || !IDs.test(line.po) || states.has(line.id) || !money(line.poCost) ||
        !Number.isSafeInteger(line.quantity) || line.quantity <= 0 || typeof line.stock !== "boolean" ||
        (line.customerQuantity !== undefined && (!money(line.customerQuantity) || line.customerQuantity > line.quantity ||
          line.stock !== (line.customerQuantity === 0))) ||
        (line.received && (!validDate(line.received.date) || !Number.isSafeInteger(line.received.quantity) ||
                           line.received.quantity <= 0 || line.received.quantity > line.quantity)))
      throw new Error("Invalid OPS PO line or receipt.");
    // An invoice entered late can predate a receipt already posted in this ledger.
    // Only actual booked receipts qualify. Never create an accrual for a future receipt.
    const booked = posted?.receipts.get(line.id);
    if (booked && (booked.date !== line.received?.date || booked.cents > line.poCost))
      throw new Error("The posted receipt date or source cost changed.");
    states.set(line.id, { line, ordered: line.poCost, billed: 0, billedQuantity: 0, customerBilled: 0, accrued: booked?.cents ?? 0, cleared: 0, uncertain: false, quantityKnown: true });
  }
  if (new Set(bills.map(b => b.id)).size !== bills.length) throw new Error("A bill must be provided once.");
  const billGroups = new Map<string, { lines: string[]; bills: Bill[] }>();
  for (const bill of bills) {
    const ids = [...bill.lineIds].sort();
    if (!ids.every(id => states.has(id) && !states.get(id)!.line.stock)) continue;
    const key = ids.join(",");
    if (!billGroups.has(key)) billGroups.set(key, { lines: ids, bills: [] });
    billGroups.get(key)!.bills.push(bill);
  }
  const groupsByLine = new Map<string, number>();
  for (const group of billGroups.values()) for (const id of group.lines)
    groupsByLine.set(id, (groupsByLine.get(id) ?? 0) + 1);
  const allocated = new Map<string, Bill>();
  for (const group of billGroups.values()) {
    if (group.lines.some(id => groupsByLine.get(id) !== 1)) continue;
    for (const bill of wholeOrderAllocations(group.bills, group.lines.map(id => states.get(id)!.line))) allocated.set(bill.id, bill);
  }
  const byPo = new Map<string, State[]>();
  for (const state of states.values()) {
    const group = byPo.get(state.line.po) ?? [];
    group.push(state);
    byPo.set(state.line.po, group);
  }
  const invoiced = new Set<string>();
  const timeline = [
    ...bills.map(input => ({ date: input.date, id: input.id, bill: allocated.get(input.id) ?? input })),
    ...lines.flatMap(line => line.received ? [{ date: line.received.date, id: line.id, line }] : []),
  ].sort((a, b) => a.date.localeCompare(b.date) || Number("line" in a) - Number("line" in b) || a.id.localeCompare(b.id));
  for (const row of timeline) {
    if ("line" in row) {
      const state = states.get(row.id)!;
      const line = row.line;
      const value = state.ordered;
      if (posted?.receipts.has(line.id)) continue;
      // Earlier source receipts explain the PO history. Only a booked receipt or a
      // receipt inside this run's window can create a balance for a bill to clear.
      if (accrualFrom && row.date < accrualFrom) continue;
      if (invoiced.has(line.po) || line.linkedInvoice) continue;
      state.accrued = value;
      if (value) events.push(lineEvent(line, row.date, "STK-02", UNBILLED, GRNI, value, "receipt"));
      continue;
    }
    const bill = row.bill;
    if (!IDs.test(bill.id) || !validDate(bill.date) || !money(bill.gross) || !money(bill.freight) ||
        !bill.gross || bill.freight > bill.gross || !bill.lineIds.length || new Set(bill.lineIds).size !== bill.lineIds.length)
      throw new Error("Invalid FIN vendor bill.");
    const candidates = bill.lineIds.map(id => states.get(id));
    if (candidates.some(s => !s)) throw new Error("Bill references an unknown OPS PO line.");
    const linked = candidates as State[];
    const categories: Category[] = [];
    const bookedReleases = posted?.releases.get(bill.id) ?? [];
    for (const release of bookedReleases) {
      const state = states.get(release.line);
      if (!state || state.accrued - state.cleared < release.cents)
        throw new Error("A previously posted GRNI release no longer has its source receipt.");
      state.cleared += release.cents;
    }
    const merchandise = bill.gross - bill.freight;
    const shares = sharesFor(bill, linked);
    for (const state of linked) invoiced.add(state.line.po);
    const splits = shares.map(share => {
      const state = states.get(share.line.id)!;
      const customer = customerUnits(share, state);
      return { share, state, customer };
    });
    if (splits.some(row => row.customer === undefined)) {
      for (const s of linked) s.uncertain = true;
      issues.push({ id: bill.id, kind: "bill", cents: bill.gross });
      continue;
    }
    for (const { share, state: s, customer } of splits) {
      s.billed += share.nominal;
      s.billedQuantity += share.quantity ?? 0;
      s.customerBilled += Math.max(0, customer!);
      s.quantityKnown &&= share.quantity !== undefined;
      const customerPart = (amount: number) => share.quantity
        ? prorate(amount, customer!, share.quantity)
        : customer === -1 ? amount : 0;
      const customerCost = customerPart(share.billed);
      for (const part of [
        { stock: false, qty: Math.max(0, customer!), cost: customerCost },
        { stock: true, qty: (share.quantity ?? 0) - Math.max(0, customer!), cost: share.billed - customerCost },
      ]) {
        const split = part.stock ? "B" : "A";
        if (part.cost) category(categories, `STK-04${split}`, pair(part.stock ? STOCK : COGS, AP, part.cost, s.line, bill));
        if (part.cost && part.qty) costs.push({ bill: bill.id, line: s.line.id, quantity: part.qty, cents: part.cost, stock: part.stock });
      }
    }
    if (merchandise && !shares.length) {
      const stock = linked.every(s => s.line.stock);
      const customer = linked.every(s => (s.line.customerQuantity ?? (s.line.stock ? 0 : s.line.quantity)) === s.line.quantity);
      if (!stock && !customer) {
        for (const s of linked) s.uncertain = true;
        issues.push({ id: bill.id, kind: "bill", cents: bill.gross });
        continue;
      }
      const available = linked.filter(s => s.billed < s.ordered);
      const branch = new Set(available.map(s => s.line.branch));
      // Keep line-level allocation conservative. Aggregate AP is unambiguous in a single inventory class.
      for (const s of available) s.uncertain = true;
      if (stock) issues.push({ id: bill.id, kind: "match", cents: merchandise });
      const posting = pair(stock ? STOCK : COGS, AP, merchandise, undefined, bill, branch.size === 1 ? available[0]?.line.branch : undefined);
      posting.poRecordIds = [...new Set(linked.map(s => s.line.finPo ?? s.line.po))];
      category(categories, stock ? "STK-04B" : "STK-04A", posting);
    }
    if (bill.freight) {
      const freight = pair("922.000", AP, bill.freight, undefined, bill, "Overhead");
      freight.poRecordIds = [...new Set(linked.map(s => s.line.finPo ?? s.line.po))];
      category(categories, linked.every(s => s.line.stock) ? "STK-04B" : "STK-04A", freight);
    }
    const releases: Category[] = [];
    // The first bill closes the whole PO at original cost. Invoice allocation only affects AP.
    for (const po of new Set(linked.map(s => s.line.po))) {
      for (const state of byPo.get(po)!) {
        const line = state.line;
        const open = state.accrued - state.cleared;
        if (!open) continue;
        const customer = prorate(open, line.customerQuantity ?? (line.stock ? 0 : line.quantity), line.quantity);
        for (const [rule, amount] of [["STK-03A", customer], ["STK-03B", open - customer]] as const) {
          if (!amount || bookedReleases.some(release => release.rule === rule)) continue;
          const posting = pair(GRNI, UNBILLED, amount, line, bill);
          const original = posted?.receipts.get(line.id);
          if (original) posting.branch = original.branch ?? [];
          category(releases, rule, posting);
          state.cleared += amount;
        }
      }
    }
    categories.unshift(...releases);
    for (const row of categories) row.display = { vendorNames: bill.vendorNames };
    events.push({ invoiceRecordId: bill.id, source: { tableId: FIN_INVOICE, recordId: bill.id, recordName: bill.name },
      entryDate: row.date, eventType: "created", categories });
  }
  return { events, issues, costs };
}
