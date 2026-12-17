import type { Sql, TransactionSql } from "npm:postgres@3.4.9";
import { postPayment } from "../ledger-payment/ledger.ts";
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
