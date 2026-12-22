import type { Sql } from "npm:postgres@3.4.9";
import { DISPLAY_PRODUCT_COST_ACCOUNTS } from "../rules/expense-accounts.ts";

export interface ProductHistoryRow {
  source: string;
  rule: string;
  account: string;
  branch: string | null;
  cents: number;
  transactionType?: string | null;
}

export type ReadProductHistory = (invoiceId: string) => Promise<ProductHistoryRow[]>;
export type UsesInventoryPayment = (paymentId: string, invoiceIds: string[], date: string) => Promise<boolean>;

export function inventoryPaymentOwner(sql: Sql): UsesInventoryPayment {
  return async (paymentId, invoiceIds, date) => {
    if (!invoiceIds.length) return false;
    const [row] = await sql.begin(async tx => {
      await tx`set transaction read only`;
      await tx`set local role service_role`;
      return await tx<{ existing: boolean; legacy: boolean; payable: number; products: number }[]>`
        select
          exists(select from public.journal_entries
            where source_table='tblR61NG9i0giid28' and source_record_id=${paymentId}
              and rule_code='STK-07' and status in ('posted','pending') and reverses_entry_id is null) as existing,
          exists(select from public.journal_entries
            where source_table='tblR61NG9i0giid28' and source_record_id=${paymentId}
              and rule_code in ('EXP-16','PAY-08') and status in ('posted','pending') and reverses_entry_id is null) as legacy,
          (select count(distinct e.source_record_id)::int
            from public.journal_entries e
            where e.source_table='tbldQXuqNEp8G5pfs' and e.source_record_id=any(${invoiceIds}::text[])
              and e.rule_code in ('STK-04A','STK-04B') and e.status='posted' and e.reverses_entry_id is null
              and e.entry_date<=${date}::date and not exists (select from public.journal_entries rev
                where rev.reverses_entry_id=e.id and rev.status in ('posted','pending'))) as products,
          (select count(distinct e.source_record_id)::int
            from public.journal_entries e join public.journal_lines l on l.entry_id=e.id and l.account_code='211.100' and l.credit>0
            where e.source_table='tbldQXuqNEp8G5pfs' and e.source_record_id=any(${invoiceIds}::text[])
              and e.rule_code in ('STK-04A','STK-04B','EXP-15') and e.status='posted' and e.reverses_entry_id is null
              and e.entry_date<=${date}::date and not exists (select from public.journal_entries rev
                where rev.reverses_entry_id=e.id and rev.status in ('posted','pending'))
              ) as payable`;
    });
    if (row.existing || row.legacy) return row.existing;
    // A missing bill must not let the bank/card category post first and own this source.
    if (row.payable !== invoiceIds.length) throw new Error("Waiting for every linked product bill to be posted before settlement.");
    return row.products > 0;
  };
}

export function readProductHistory(sql: Sql): ReadProductHistory {
  return invoiceId => sql.begin(async tx => {
    await tx`set transaction read only`;
    await tx`set local role service_role`;
    const rows = await tx<{source: string; rule: string; account: string; branch: string | null; cents: string; transactionType: string | null}[]>`
      select e.source_record_id as source, e.rule_code as rule,
        l.account_code as account, l.branch,
        (sum(l.debit-l.credit)*100)::bigint::text as cents,
        min(e.transaction_type) filter (
          where e.rule_code='EXP-15' and e.adjusts_entry_id is null and e.source_entry_key=''
        ) as "transactionType"
      from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
      where e.status in ('posted','pending') and e.reverses_entry_id is null
        and not exists (select from public.journal_entries reversal
          where reversal.reverses_entry_id=e.id and reversal.status in ('posted','pending'))
        and l.invoice_ref @> ${[invoiceId]}::text[] and cardinality(l.invoice_ref)=1
        and ((e.rule_code in ('EXP-15','STK-04A','STK-04B') and e.source_record_id=${invoiceId} and (l.account_code in ('004.010','922.000','131.300','131.400') or l.account_code=any(${DISPLAY_PRODUCT_COST_ACCOUNTS}::text[])))
          or (e.rule_code in ('STK-07','EXP-16','PAY-08','PAY-10','PAY-11','PAY-12','PAY-30','INV-08','EXP-32','EXP-37','PAY-13') and l.account_code='211.100'))
      group by 1,2,3,4`;
    return rows.map(row => {
      const cents = Number(row.cents);
      if (!Number.isSafeInteger(cents)) throw new Error("Posted product balance exceeds safe cent precision.");
      return { ...row, cents };
    });
  });
}
