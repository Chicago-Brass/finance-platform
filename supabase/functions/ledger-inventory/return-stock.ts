import { IDs, validDate } from "./plan.ts";
import { type Movement, type Snapshot, stockDelta } from "./stock.ts";

// Read-only STK-05/06 planning. Quantities are tenths and costs are cents.
// A posted STK-08 is the sole source of quantity and cost for this stock.
export interface ReturnStock {
  mta: string;
  destinations: string[];
  quantity: number;
  stockDebit: number;
  cogsCredit: number;
  postedOn: string;
}

export interface ReturnedLine {
  id: string;
  returnIds: string[];
  quantity: number;
  assigned: number;
  disposed: boolean;
  hasPurchaseCost: boolean;
  vendorNames?: string[];
}

// A legacy plan can omit vendors. Never replace a conflicting posted identity silently.
export function returnVendor(posted: string[] | null, saved?: string[], current?: string[]) {
  const names = new Set<string>();
  for (const list of [posted, saved, current]) {
    if (list == null) continue;
    if (!Array.isArray(list) || list.some(name => typeof name !== "string"))
      throw new Error("Invalid return vendor evidence.");
    for (const name of list) if (name.trim()) names.add(name.trim());
  }
  if (names.size !== 1 || !posted?.some(name => name.trim()))
    throw new Error("Verify the vendor on the posted return and its sources.");
  return [...names];
}

export function planReturnMovement(
  source: ReturnStock,
  line: ReturnedLine,
  date: string,
  baseline?: Snapshot,
  history: Movement[] = [],
) {
  if (
    !IDs.test(source.mta) || !IDs.test(line.id) || source.destinations.length !== 1 ||
    source.destinations[0] !== line.id || line.returnIds.length !== 1 || line.returnIds[0] !== source.mta
  ) {
    throw new Error("Require one reciprocal return and stock line.");
  }
  if (line.disposed || line.hasPurchaseCost) {
    throw new Error("Disposed or separately costed stock requires reconciliation.");
  }
  if (
    !validDate(source.postedOn) || !validDate(date) || date < source.postedOn ||
    !Number.isSafeInteger(source.stockDebit) || source.stockDebit <= 0 || source.stockDebit !== source.cogsCredit
  ) {
    throw new Error("Verify the posted return date and both sides of STK-08.");
  }
  const ordered = source.quantity;
  if (
    !Number.isSafeInteger(ordered) || ordered <= 0 || line.quantity !== ordered ||
    !Number.isSafeInteger(line.assigned) || line.assigned < 0 || line.assigned > ordered
  ) {
    throw new Error("Reconcile returned, received and assigned units.");
  }
  const start = baseline ?? { ordered, available: ordered, date: source.postedOn, version: 0 };
  const issued = history.reduce((sum, move) => sum + move.quantity, 0);
  if (
    start.version !== history.length || start.available !== ordered - issued ||
    start.available < 0 || start.available > ordered || start.date < source.postedOn ||
    !validDate(start.date) || history.some((m) =>
      !Number.isSafeInteger(m.quantity) || !m.quantity ||
      !Number.isSafeInteger(m.cents) || m.cents <= 0
    )
  ) {
    throw new Error("Snapshot and posted stock movement history disagree.");
  }
  // A net quantity alone cannot prove a previous issue was costed correctly.
  const booked = { quantity: ordered, cents: source.stockDebit };
  let remaining = ordered;
  const prior: Movement[] = [];
  for (const movement of history) {
    const before = { ordered, available: remaining, date, version: prior.length };
    remaining -= movement.quantity;
    const expected = stockDelta({ ordered, available: remaining, date, expectedVersion: before.version },
      before, booked, prior);
    if (expected.cents !== movement.cents) throw new Error("Posted movement cost differs from the return cost.");
    prior.push(movement);
  }
  const available = ordered - line.assigned;
  const move = stockDelta({ ordered, available, date, expectedVersion: start.version }, start, booked, history);
  if (!move.quantity) return null;
  const issue = move.quantity > 0;
  return {
    rule: issue ? "STK-05" : "STK-06",
    debit: issue ? "004.010" : "131.300",
    credit: issue ? "131.300" : "004.010",
    move,
    next: { ordered, available, date, version: start.version + 1 },
  };
}
