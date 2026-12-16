import { IDs, prorate, validDate } from "./plan.ts";

export interface Observation {
  line: { id: string; po: string; finPo?: string; branch?: string };
  date: string;
  ordered: number;
  available: number;
  assignmentQuantities: number[];
  expectedVersion?: number;
}
export interface Snapshot { ordered: number; available: number; version: number; date: string }
export interface Movement { quantity: number; cents: number }

export function checkObservation(input: Observation) {
  if (!IDs.test(input.line.id) || !IDs.test(input.line.po) || !validDate(input.date) ||
      !Number.isSafeInteger(input.ordered) || input.ordered <= 0 ||
      !Number.isSafeInteger(input.available) || input.available < 0 || input.available > input.ordered ||
      !Array.isArray(input.assignmentQuantities) || input.assignmentQuantities.some(q => !Number.isSafeInteger(q) || q <= 0) ||
      input.ordered - input.assignmentQuantities.reduce((a, b) => a + b, 0) !== input.available)
    throw new Error("Available quantity must agree with the raw customer assignments on the OPS line.");
}

export function stockDelta(input: Pick<Observation, "ordered" | "available" | "date" | "expectedVersion">, baseline: Snapshot, booked: Movement, moves: Movement[]): Movement {
  if (baseline.ordered !== input.ordered || input.date < baseline.date || baseline.version !== input.expectedVersion)
    throw new Error("Stock quantity, date or snapshot version changed. Refresh the source before retrying.");
  const quantity = baseline.available - input.available;
  if (!quantity) return { quantity: 0, cents: 0 };
  const assigned = moves.reduce((total, move) => total + move.quantity, 0);
  const issued = moves.reduce((total, move) => total + Math.sign(move.quantity) * move.cents, 0);
  if (quantity > 0) {
    const remainingQuantity = booked.quantity - assigned;
    const remainingCost = booked.cents - issued;
    if (quantity > remainingQuantity || remainingCost <= 0) throw new Error("Stock consumption exceeds verified billed stock cost.");
    const cents = prorate(remainingCost, quantity, remainingQuantity);
    if (!cents) throw new Error("Stock consumption rounds to zero cost.");
    return { quantity, cents };
  }
  // Undo the most recent still-open issues at their original cost. A partial return uses
  // cumulative rounding, so returning the rest recovers the entire original issue.
  const open: { quantity: number; cents: number; returned: number }[] = [];
  let result = 0;
  for (const move of [...moves, { quantity, cents: 0 }]) {
    if (move.quantity > 0) {
      open.push({ ...move, returned: 0 });
    } else {
      let left = -move.quantity;
      result = 0;
      while (left > 0) {
        const issue = open.at(-1);
        if (!issue) throw new Error("Cancellation exceeds previously costed stock consumption.");
        const take = Math.min(left, issue.quantity - issue.returned);
        result += prorate(issue.cents, issue.returned + take, issue.quantity) - prorate(issue.cents, issue.returned, issue.quantity);
        issue.returned += take;
        if (issue.returned === issue.quantity) open.pop();
        left -= take;
      }
    }
  }
  if (!result) throw new Error("Stock cancellation rounds to zero cost.");
  return { quantity, cents: result };
}
