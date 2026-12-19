import type { TransactionSql } from "npm:postgres@3.4.9";
import { PostingError } from "../ledger-payment/errors.ts";
import type { LedgerPaymentEvent, LedgerPosting } from "../ledger-payment/ledger.ts";
import { lockLedgerSource } from "./period-review.ts";

const INVOICES = "tbldQXuqNEp8G5pfs";
const PREFIX = "2026-deposit-fees/";
const COORDINATION = "004.002", FREIGHT = "004.003";

export async function postedDepositFees(tx: TransactionSql, invoiceId: string) {
  const [fee] = await tx<{ id: string; date: string; coordination: string; freight: string }[]>`
    select j.id::text, j.entry_date::text as date,
      (coalesce(sum(l.credit) filter (where l.account_code=${COORDINATION}),0)*100)::bigint::text as coordination,
      (coalesce(sum(l.credit) filter (where l.account_code=${FREIGHT}),0)*100)::bigint::text as freight
    from public.journal_entries j join public.journal_lines l on l.entry_id=j.id
    where j.external_ref=${PREFIX + invoiceId} and j.source_record_id=${invoiceId} and j.source_table=${INVOICES}
      and j.status='posted' and not exists (
        select 1 from public.journal_entries r where r.reverses_entry_id=j.id and r.status='posted'
      )
    group by j.id`;
  return fee;
}

function feeAmount(amount: string) {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

export function subtractPrepostedFees(postings: LedgerPosting[], coordination: bigint, freight: bigint) {
  return postings.flatMap(posting => {
    const applied = posting.creditAccount.number === COORDINATION ? coordination
      : posting.creditAccount.number === FREIGHT ? freight : 0n;
    if (applied === 0n) return [posting];
    const remaining = feeAmount(posting.amount) - applied;
    if (remaining < 0n) throw new PostingError("The shipment fee is smaller than the amount already released in 2026.");
    if (remaining === 0n) return [];
    return [{ ...posting, amount: `${remaining / 100n}.${(remaining % 100n).toString().padStart(2, "0")}` }];
  });
}

export async function verifyDepositFeeCutover(
  tx: TransactionSql, event: LedgerPaymentEvent, date = event.entryDate,
) {
  const key = event.categories[0]?.entryKey;
  if (!event.shippingRecordId || event.categories[0]?.ruleCode !== "INV-14" || !key?.endsWith(',"airtable-history"]')) return;
  const [invoiceId] = JSON.parse(key);
  await lockLedgerSource(tx, { tableId: INVOICES, recordId: invoiceId });
  const fee = await postedDepositFees(tx, invoiceId);
  if ((fee?.id ?? null) !== (event.depositFeeCutoverJournalId ?? null) || (fee && date < fee.date)) {
    throw new PostingError("The deposit's 2026 fee release changed or falls after this shipment date. Review before approving.", "23505");
  }
}
