import type { Sql } from "npm:postgres@3.4.9";

export interface ProductHistoryRow {
  source: string;
  rule: string;
  account: string;
  branch: string | null;
  cents: number;
}

export type ReadProductHistory = (invoiceId: string) => Promise<ProductHistoryRow[]>;

export function readProductHistory(sql: Sql): ReadProductHistory {
  return invoiceId => sql.begin(async tx => {
    await tx`set transaction read only`;
    await tx`set local role service_role`;
    const rows = await tx<{source: string; rule: string; account: string; branch: string | null; cents: string}[]>`
      select e.source_record_id as source, e.rule_code as rule,
        l.account_code as account, l.branch,
        (sum(l.debit-l.credit)*100)::bigint::text as cents
      from public.journal_entries e join public.journal_lines l on l.entry_id=e.id
      where e.status in ('posted','pending') and e.reverses_entry_id is null
        and not exists (select from public.journal_entries reversal
          where reversal.reverses_entry_id=e.id and reversal.status in ('posted','pending'))
        and l.invoice_ref @> ${[invoiceId]}::text[] and cardinality(l.invoice_ref)=1
        and ((e.rule_code='EXP-15' and e.source_record_id=${invoiceId} and l.account_code in ('004.010','922.000','143.300'))
          or (e.rule_code in ('EXP-16','PAY-08','PAY-10','PAY-11','PAY-12','PAY-30') and l.account_code='211.100'))
      group by 1,2,3,4`;
    return rows.map(row => {
      const cents = Number(row.cents);
      if (!Number.isSafeInteger(cents)) throw new Error("Posted product balance exceeds safe cent precision.");
      return { ...row, cents };
    });
  });
}
