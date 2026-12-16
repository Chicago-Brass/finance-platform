import type { TransactionSql } from "npm:postgres@3.4.9";
import type { LedgerPaymentEvent } from "../ledger-payment/ledger.ts";
import { cents, IDs, OPS_LINE, titles } from "./plan.ts";
import { planReturnMovement, returnVendor, type ReturnedLine } from "./return-stock.ts";
import type { Snapshot } from "./stock.ts";

// Caller holds the inventory locks for the return MTA and its destination.
export async function returnedMovement(
  tx: TransactionSql,
  line: ReturnedLine & { name?: string },
  date: string,
  expectedCents: number,
) {
  const mta = line.returnIds[0];
  if (!IDs.test(line.id) || !IDs.test(mta) || line.hasPurchaseCost !== false || line.disposed !== false) {
    throw new Error("Verify the returned stock source and destination.");
  }
  const [source] = await tx<
    {
      quantity: number;
      destinations: string[];
      postedOn: string;
      stockDebit: number;
      cogsCredit: number;
      branch: string;
      vendors: string[];
      postedVendors: string[] | null;
    }[]
  >`
    select (r.plan#>>'{input,quantity}')::int quantity,
      array(select value->>'line' from jsonb_array_elements(r.plan#>'{input,destinations}')) destinations,
      j.entry_date::text "postedOn", j.vendor_names "postedVendors", min(l.branch) branch,
      array(select jsonb_array_elements_text(r.plan#>'{input,stockDisposition,vendorNames}')) vendors,
      (sum(l.debit-l.credit) filter(where l.account_code='131.300')*100)::int "stockDebit",
      (sum(l.credit-l.debit) filter(where l.account_code='004.010')*100)::int "cogsCredit"
    from ledger_private.inventory_customer_returns r join public.journal_entries j on j.id=r.journal_id
    join public.journal_lines l on l.entry_id=j.id
    where r.return_mta_id=${mta} and j.source_record_id=r.return_mta_id and j.rule_code='STK-08'
      and j.status='posted' and r.plan#>>'{input,outcome}'='Add To Stock'
      and not exists (select from public.journal_entries x where x.reverses_entry_id=j.id and x.status in ('posted','pending'))
      and not exists (select from ledger_private.inventory_bill_costs where line_record_id=${line.id})
      and not exists (select from ledger_private.inventory_direct_returns where line_record_id=${line.id})
      and not exists (select from ledger_private.inventory_customer_returns other where other.return_mta_id<>r.return_mta_id
        and other.plan#>'{input,destinations}' @> jsonb_build_array(jsonb_build_object('line',${line.id}::text)))
    group by j.id,r.return_mta_id having count(distinct l.branch)=1`;
  if (!source || source.stockDebit !== expectedCents) {
    throw new Error("The verified STK-08 cost must match the current return before issuing stock.");
  }
  const [baseline] = await tx<Snapshot[]>`
    select ordered_tenths ordered,available_tenths available,version,observed_on::text date
    from ledger_private.inventory_snapshots where line_record_id=${line.id}`;
  const history = await tx<{ quantity: number; cents: number }[]>`
    select m.quantity_tenths quantity,m.cents::int cents from ledger_private.inventory_movements m
    join public.journal_entries e on e.id=m.journal_id where m.line_record_id=${line.id}
    and e.status='posted' and e.source_record_id=m.line_record_id and e.rule_code in ('STK-05','STK-06')
    and not exists(select from public.journal_entries x where x.reverses_entry_id=e.id and x.status in ('pending','posted'))
    order by m.version`;
  const planned = planReturnMovement({ mta, ...source }, line, date, baseline, history);
  if (!planned) return null;
  const { rule, move, next, debit, credit } = planned;
  const event: LedgerPaymentEvent = {
    inventoryLineRecordId: line.id,
    source: { tableId: OPS_LINE, recordId: line.id, recordName: line.name },
    entryDate: date,
    eventType: "created",
    categories: [{
      ruleCode: rule,
      entryKey: "stock-" + next.version,
      transactionType: titles[rule],
      display: { vendorNames: returnVendor(source.postedVendors, source.vendors, line.vendorNames) },
      postings: [{
        debitAccount: { number: debit },
        creditAccount: { number: credit },
        amount: cents(move.cents),
        branch: source.branch,
        sourceRecordIds: [line.id, mta],
      }],
    }],
  };
  return { event, move, next };
}
