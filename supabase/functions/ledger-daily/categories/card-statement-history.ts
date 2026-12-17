import type { Sql } from "npm:postgres@3.4.9";

type CardChargeShare = { paymentId: string; branch: string | null; cents: number };
export type ReadCardStatementHistory = (paymentIds: string[], card: string) => Promise<CardChargeShare[]>;

export function readCardStatementHistory(sql: Sql): ReadCardStatementHistory {
  return (paymentIds, card) => sql.begin(async tx => {
    await tx`set transaction read only`;
    await tx`set local role service_role`;
    const rows = await tx<{ paymentId: string; branch: string | null; cents: string }[]>`
      select e.source_record_id as "paymentId", nullif(btrim(l.branch), '') as branch,
        (sum(l.credit - l.debit) * 100)::bigint::text as cents
      from public.journal_entries e
      join public.journal_lines l on l.entry_id = e.id and l.account_code = ${card}
      where e.source_table = 'tblR61NG9i0giid28'
        and e.source_record_id = any(${paymentIds}::text[])
        and e.status = 'posted'
        and e.rule_code is distinct from 'PAY-09'
        and e.reverses_entry_id is null
        and not exists (
          select from public.journal_entries r where r.reverses_entry_id = e.id and r.status = 'posted'
        )
      group by 1, 2
      order by 1, 2
    `;
    return rows.map(row => {
      const cents = Number(row.cents);
      if (!Number.isSafeInteger(cents)) throw new Error("Card charge exceeds safe cent precision.");
      return { ...row, cents };
    });
  });
}
