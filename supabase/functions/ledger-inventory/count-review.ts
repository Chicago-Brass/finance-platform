import type { Sql, TransactionSql } from "npm:postgres@3.4.9";
import { postPayment } from "../ledger-payment/ledger.ts";
import { OPS_LINE } from "../_shared/ops-po-line.ts";
import type { planStockCount } from "./count-adjustments.ts";

// Called with the PO line locked. Approval promotes this same journal in place.
export async function stageStockCount(sql: Sql, tx: TransactionSql, { event, identity }: ReturnType<typeof planStockCount>) {
  const lineId = event.inventoryLineRecordId!;
  const [saved] = await tx<{ same: boolean; journal_id: string; status: string; request_id: string; active: boolean }[]>`
    select a.identity=${tx.json(identity)}::jsonb as same, a.journal_id::text, j.status, j.posting_request_id::text as request_id,
      (j.status in ('pending','posted','rejected') and not exists (
        select from public.journal_entries r where r.reverses_entry_id=j.id and r.status in ('posted','pending')
      )) as active
    from ledger_private.inventory_count_adjustments a join public.journal_entries j on j.id=a.journal_id
    where a.line_record_id=${lineId}`;
  if (saved) {
    if (!saved.same || !saved.active) throw new Error("This count adjustment already has a journal. Review its original posting.");
    if (saved.status !== "posted") return {
      status: saved.status === "pending" ? "pending_review" : "rejected",
      requestId: saved.request_id, journalEntryIds: [saved.journal_id], identity,
    };
    return { status: "duplicate", journalEntryIds: [saved.journal_id], identity };
  }
  const result = await postPayment(sql, event, { transaction: tx, inventory: true });
  if (result.status !== "pending_review" || !result.requestId || result.journalEntryIds.length !== 1)
    throw new Error("Expected one inventory count journal awaiting approval.");
  await tx`insert into ledger_private.inventory_count_adjustments(line_record_id,identity,journal_id)
    values (${lineId},${tx.json(identity)},${result.journalEntryIds[0]}::uuid)`;
  return { status: result.status, requestId: result.requestId, journalEntryIds: result.journalEntryIds, identity };
}

// Run under the same line lock as staging. A retry may only reuse the identical pending request.
export async function checkHistoricalOverage(tx: TransactionSql, line: string, identity: ReturnType<typeof planStockCount>["identity"], release = false) {
  const [row] = await tx<{ blocked: boolean }[]>`
    select exists (
      select from public.journal_entries j
      where j.source_table=${OPS_LINE} and j.source_record_id=${line}
        and not exists (
          select from ledger_private.inventory_count_adjustments a
          where a.line_record_id=${line} and a.journal_id=j.id and a.identity=${tx.json(identity)}::jsonb
            and (j.status='pending' or (${release} and j.status='posted')) and j.rule_code='STK-12B'
        )
      union all select from ledger_private.inventory_snapshots where line_record_id=${line}
      union all select from ledger_private.inventory_bill_costs where line_record_id=${line}
      union all select from ledger_private.inventory_customer_returns
        where plan#>'{input,destinations}' @> jsonb_build_array(jsonb_build_object('line',${line}::text))
    ) as blocked`;
  if (row.blocked) throw new Error("This line already has stock activity or another count. Review the original journal.");
  if (!release) return;
  const [approved] = await tx<{status: string}[]>`
    select j.status from ledger_private.inventory_count_adjustments a join public.journal_entries j on j.id=a.journal_id
    where a.line_record_id=${line} and a.identity=${tx.json(identity)}::jsonb
      and j.source_table=${OPS_LINE} and j.source_record_id=${line} and j.status in ('pending','posted') and j.rule_code='STK-12B'
      and j.entry_date=${identity.adjustedOn}
      and not exists (select from public.journal_entries r where r.reverses_entry_id=j.id and r.status in ('pending','posted'))
      and (select count(*)=2 and sum(debit-credit) filter(where account_code='131.300')*100=${identity.amountCents}
        and sum(credit-debit) filter(where account_code='009.102')*100=${identity.amountCents}
        from public.journal_lines where entry_id=j.id)
    for update of j`;
  if (approved?.status === "pending") return "waiting";
  if (approved?.status !== "posted") throw new Error("A matching approved, unreversed STK-12B count is required.");
}
