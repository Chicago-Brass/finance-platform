import type { Sql, TransactionSql } from "npm:postgres@3.4.9";
import { postPayment } from "../ledger-payment/ledger.ts";
import { InventoryAttemptRun } from "./tracking.ts";
import { sameReturnClose, returnEvents, type ReturnOrder } from "./return-po.ts";

export async function postReturnOrder(sql: Sql, order: ReturnOrder, preview: boolean) {
  const run = new InventoryAttemptRun(undefined);
  return sql.begin(async tx => {
    await tx`set local role service_role`;
    const locks = [order.id,...order.items.flatMap(item => [item.id,item.original])];
    for (const id of [...new Set(locks)].sort())
      await tx`select pg_advisory_xact_lock(hashtextextended(${"inventory:" + id},0))`;
    const [saved] = await tx`select * from ledger_private.return_po_events where po_id=${order.id} for update`;
    if (saved) {
      const previous = saved.evidence as ReturnOrder;
      if (order.date !== previous.date || (saved.closing_id &&
          !sameReturnClose(order, previous.status, previous.endDate)))
        throw new Error("Reopened or redated Return PO requires review.");
      if (saved.closing_id || !["Fully Received","Cancelled"].includes(order.status))
        return { status:"duplicate",journalEntryIds:[saved.opening_id,saved.closing_id].filter(Boolean) };
      order = {...order,items:previous.items};
    }
    const events = returnEvents(order).slice(saved ? 1 : 0);
    if (!saved) await validateReturnQuantities(tx,order);
    if (preview) return {status:"ready",events};
    const ids: string[] = saved ? [saved.opening_id] : [];
    for (const event of events) {
      run.event(event);
      const result = await postPayment(sql,event,{transaction:tx,inventory:true,allowAdditionalCategories:true});
      if (result.status || result.postedCount !== 1 || result.journalEntryIds.length !== 1)
        throw new Error("Review existing journals and accounting periods before posting the Return PO.");
      ids.push(result.journalEntryIds[0]);
    }
    if (!saved) await tx`insert into ledger_private.return_po_events(po_id,evidence,opening_id,closing_id)
      values(${order.id},${tx.json(order)},${ids[0]}::uuid,${ids[1] ?? null}::uuid)`;
    else await tx`update ledger_private.return_po_events set closing_id=${ids[1]}::uuid,evidence=${tx.json(order)} where po_id=${order.id}`;
    await run.save(tx,"succeeded");
    return {status:"posted",journalEntryIds:ids};
  });
}

async function validateReturnQuantities(tx: TransactionSql, order: ReturnOrder) {
  const originals = order.items.map(x => x.original);
  const ids = order.items.map(x => x.id);
  const prior = await tx`select item->>'original' as original,item->>'id' as id,(item->>'quantity')::integer as qty
      from ledger_private.return_po_events e cross join lateral jsonb_array_elements(e.evidence->'items') item
      where e.evidence->>'status'<>'Cancelled' and (item->>'original'=any(${originals}::text[]) or item->>'id'=any(${ids}::text[]))
    union all select a->>'original',r.return_mta_id,(a->>'quantity')::integer
      from ledger_private.inventory_customer_returns r
      left join lateral jsonb_array_elements(r.plan->'allocations') a on true
      where a->>'original'=any(${originals}::text[]) or r.return_mta_id=any(${ids}::text[])`;
  for (const item of order.items) {
    const requested = order.items.filter(x=>x.original === item.original).reduce((s,x)=>s+x.quantity,0);
    const used = prior.filter(x=>x.original === item.original).reduce((s,x)=>s+x.qty,0);
    if (requested + used > item.shipped || prior.some(x=>x.id === item.id))
      throw new Error("The return overlaps a prior disposition or exceeds shipped units.");
  }
}
