import type { LedgerPaymentEvent, LedgerPosting } from "../ledger-payment/ledger.ts";
import { cents, IDs, prorate, validDate } from "./plan.ts";

import { RETURN_MTA_TABLE } from "../_shared/schedule-mta.ts";
export { RETURN_MTA_BASE, RETURN_MTA_TABLE } from "../_shared/schedule-mta.ts";
export const customerReturnRules = {
  "Add To Stock": { code: "STK-08", name: "Add returned customer goods to stock", debit: "131.300" },
  // Historical evidence only. New vendor returns enter through return-po-sync.
  "Request Back to Vendor": { code: "STK-09", name: "Route returned customer goods back to the vendor", debit: "131.400" },
  "For Disposal": { code: "STK-10", name: "Dispose of returned customer goods", debit: "004.012" },
} as const;

type Outcome = keyof typeof customerReturnRules;
type Original = {
  id: string; item: string; shipmentDate: string; quantity: number; costCents: number;
  po?: string; line?: string; branch?: string; vendorNames: string[];
};
type Destination = {
  line: string; handling: Outcome; date: string; disposed: boolean; vendorReturn: boolean; returnPoStatus?: string;
};
export type CustomerReturn = {
  id: string; name?: string; transaction: string; transactionType: string; item: string;
  receivedDate: string; disposalDecisionDate?: string; resolved: boolean; outcome: Outcome; quantity: number;
  originals: Original[]; destinations: Destination[]; disposalVendors?: string[];
  disposalCost?: { amountCents: number; finIds: string[] };
  stockDisposition?: { unitCostCents: number; branch?: string; vendorNames: string[]; po?: string };
  vendorDisposition?: { quantity: number; unitCostCents?: number; branch?: string; vendorNames: string[]; po?: string };
};

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

export function planCustomerReturn(input: CustomerReturn, previous: ReadonlyMap<string, number> = new Map()) {
  if (!IDs.test(input.id) || !IDs.test(input.transaction) || !IDs.test(input.item) ||
      input.transactionType !== "Return Transaction" || input.resolved !== true || !validDate(input.receivedDate) ||
      !Object.hasOwn(customerReturnRules, input.outcome) || !positive(input.quantity))
    throw new Error("The return MTA must identify a received, resolved customer return with one outcome.");
  const rule = customerReturnRules[input.outcome];
  const vendorReturn = input.outcome === "Request Back to Vendor";
  const disposition = vendorReturn ? input.vendorDisposition : undefined;
  if (!input.destinations.length || input.destinations.some(dest => !IDs.test(dest.line) ||
      dest.handling !== input.outcome || !validDate(dest.date) ||
      dest.disposed !== (input.outcome === "For Disposal")))
    throw new Error("The linked disposition lines do not confirm the selected return outcome.");
  if (vendorReturn &&
      input.destinations.some(dest => !dest.vendorReturn || dest.returnPoStatus !== "Fully Received"))
    throw new Error("The linked vendor Return PO must be Fully Received.");
  if (vendorReturn && disposition?.quantity !== input.quantity)
    throw new Error("The vendor Return PO line quantity must match the return MTA quantity.");
  const entryDate = input.outcome === "For Disposal"
    ? input.disposalDecisionDate
    : [input.receivedDate, ...input.destinations.map(dest => dest.date)].sort().at(-1)!;
  if (!entryDate || !validDate(entryDate))
    throw new Error("A disposal requires Received Back Last Modified Date on the return MTA.");
  // A return without an original link uses the current MTA only after the Return PO matches.
  const fallback = vendorReturn && input.originals.length === 0 ? disposition : undefined;
  const stock = input.outcome === "Add To Stock" ? input.stockDisposition : undefined;
  if (input.outcome === "Add To Stock" && (!stock || !positive(stock.unitCostCents) ||
      (stock.po !== undefined && !IDs.test(stock.po))))
    throw new Error("Verify the unit cost on the return MTA.");
  if (stock && new Set(input.destinations.map(dest => dest.line)).size !== input.destinations.length)
    throw new Error("The return MTA identifies the same stock disposition line more than once.");
  if (fallback && (!positive(fallback.unitCostCents ?? 0) || !IDs.test(fallback.po ?? "")))
    throw new Error("Verify the return MTA cost and vendor Return PO.");
  if (!stock && !fallback && (!input.originals.length || new Set(input.originals.map(row => row.id)).size !== input.originals.length ||
      input.originals.some(row => !IDs.test(row.id) || row.id === input.id ||
        (!vendorReturn && (row.item !== input.item || !validDate(row.shipmentDate) || row.shipmentDate > input.receivedDate)) ||
        !positive(row.quantity) || !positive(row.costCents) ||
        (row.po !== undefined && !IDs.test(row.po)) || (row.line !== undefined && !IDs.test(row.line)))))
    throw new Error("Link the original shipped item and verify its quantity and cost.");
  if (!stock && input.originals.length > 1 && input.originals.reduce((sum, row) => sum + row.quantity, 0) !== input.quantity)
    throw new Error("The return quantity cannot be allocated across its original MTAs.");
  const postings: LedgerPosting[] = [];
  const current = stock ?? fallback;
  if (current) {
    const amount = prorate(current.unitCostCents!, input.quantity, 10);
    if (!positive(amount)) throw new Error("The returned quantity has no positive cost at cent precision.");
    postings.push({
      amount: cents(amount), branch: current.branch, poRecordId: current.po,
      sourceRecordIds: [...new Set([input.id, input.transaction, input.item, ...input.destinations.map(dest => dest.line)])],
      debitAccount: { number: rule.debit }, creditAccount: { number: "004.010" },
    });
  }
  const disposal = input.disposalCost;
  if (disposal && (input.outcome !== "For Disposal" || !positive(disposal.amountCents) || !disposal.finIds.length ||
      disposal.finIds.some(id => !IDs.test(id)) || new Set(disposal.finIds).size !== disposal.finIds.length))
    throw new Error("Customer disposal needs verified original cost from its FIN PO lines.");
  let allocatedQuantity = 0;
  const allocations = (stock ? [] : [...input.originals]).sort((a, b) => a.id.localeCompare(b.id)).map(original => {
    const quantity = input.originals.length === 1 ? input.quantity : original.quantity;
    const before = previous.get(original.id) ?? 0;
    if (!vendorReturn && (!Number.isSafeInteger(before) || before < 0 || before + quantity > original.quantity))
      throw new Error("Cumulative customer returns exceed the original shipped quantity.");
    allocatedQuantity += quantity;
    const amount = disposal ?
      prorate(disposal.amountCents, allocatedQuantity, input.quantity) -
        prorate(disposal.amountCents, allocatedQuantity - quantity, input.quantity) :
      vendorReturn ? prorate(original.costCents, quantity, original.quantity)
      : prorate(original.costCents, before + quantity, original.quantity) - prorate(original.costCents, before, original.quantity);
    if (!positive(amount)) throw new Error("The returned quantity has no positive cost at cent precision.");
    const refs = {
      amount: cents(amount),
      branch: vendorReturn ? disposition?.branch : original.branch,
      poRecordId: vendorReturn ? disposition?.po : original.po,
      sourceRecordIds: [...new Set([input.id, input.transaction, original.id, original.line,
        ...input.destinations.map(dest => dest.line), ...(disposal?.finIds ?? [])].filter((id): id is string => Boolean(id)))],
    };
    postings.push({ ...refs, debitAccount: { number: rule.debit }, creditAccount: { number: "004.010" } });
    return { original: original.id, quantity, cents: amount };
  });
  const vendorNames = [...new Set(stock?.vendorNames ?? (vendorReturn ? disposition?.vendorNames ?? [] : input.originals.flatMap(row => row.vendorNames)))].sort();
  if (input.outcome === "For Disposal" && !vendorNames.length) vendorNames.push(...new Set(input.disposalVendors));
  const event: LedgerPaymentEvent = {
    inventoryReturnRecordId: input.id,
    source: { tableId: RETURN_MTA_TABLE, recordId: input.id, recordName: input.name },
    eventType: "created",
    entryDate,
    categories: [{ ruleCode: rule.code, transactionType: rule.name, postings, display: { vendorNames } }],
  };
  return { event, allocations };
}
