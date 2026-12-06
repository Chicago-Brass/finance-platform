import { strict as assert } from "node:assert";
import type { Sql } from "npm:postgres@3.4.9";
import { adjustSourceAmount, type LedgerPaymentEvent } from "./ledger.ts";

const invoice = { tableId: "tbldQXuqNEp8G5pfs", recordId: "rec00000000000081" };
const line = { tableId: "tblV26TC0f6CKDneL", recordId: "rec00000000000082" };
const payment = { tableId: "tblR61NG9i0giid28", recordId: "rec00000000000083" };
const date = "2026-10-01";

function journal(source: typeof invoice, rule: string, amount: string, debit: string, credit: string, key = ""): LedgerPaymentEvent {
  return {
    source, entryDate: date, eventType: source === payment ? "sent" : "entry_requested",
    categories: [{ ruleCode: rule, entryKey: key, transactionType: rule, postings: [{
      debitAccount: { number: debit }, creditAccount: { number: credit }, amount, branch: "Chicago",
      ...(source === invoice ? { sourceRecordIds: [key] } : {}), invoiceRecordId: invoice.recordId,
    }] }],
  };
}

function fixture(originals: LedgerPaymentEvent[], apBalance = "-1000", allocationKnown = true) {
  const headers: Record<string, unknown>[] = [];
  const rows = new Map<string, Record<string, unknown>[]>();
  for (const event of originals) for (const category of event.categories) {
    const id = String(headers.length + 1);
    const posting = category.postings[0];
    const side = { offset_account_code: null, notes: null, audit_link: null, vendor_ref: [], customer_ref: [], order_ref: [],
      po_ref: [], invoice_ref: [invoice.recordId], employee_ref: [], state_ref: [], state_code: null, airtable_record_id: null,
      airtable_record_ids: posting.sourceRecordIds ?? [], branch: "Chicago" };
    headers.push({ id, rule_code: category.ruleCode, status: "posted", entry_date: date, source_date: date,
      source_event_type: event.eventType, source_system: "airtable", source_table: event.source!.tableId,
      source_record_id: event.source!.recordId, source_entry_key: category.entryKey, transaction_type: category.transactionType,
      audit_link: null, external_ref: null, posting_cycle: null });
    rows.set(id, [
      { ...side, account_code: posting.debitAccount.number, debit: posting.amount, credit: "0.00" },
      { ...side, account_code: posting.creditAccount.number, debit: "0.00", credit: posting.amount },
    ]);
  }
  const writes: Record<string, unknown>[][] = [];
  const tx = (parts: TemplateStringsArray | object[], ...values: unknown[]) => {
    if (!("raw" in parts)) return parts;
    const query = parts.join("?");
    if (query.includes("ledger_source_cancellations")) return [];
    if (query.includes("current_airtable_journals")) return headers.filter(h => h.source_record_id === values[1]);
    if (query.includes("from public.accounts"))
      return ["005.301", "005.302", "211.100", "004.011", "112.100"].map(code =>
        ({ code, is_postable: true, is_bank: code === "112.100" }));
    if (query.includes("bool_and")) return [{ balance: apBalance, allowed: allocationKnown, bills: 1, payments: 1 }];
    if (query.includes("l.invoice_ref @>")) return [];
    if (query.includes("where entry_id=any")) return (values[0] as string[]).flatMap(id =>
      (rows.get(id) ?? []).map(row => ({ ...row, entry_id: id })));
    if (query.includes("from public.journal_lines")) return rows.get(String(values[0]));
    if (query.includes("clock_timestamp()")) return [{ date: "2026-12-04" }];
    if (query.includes("insert into public.journal_entries")) return [{ id: "adjustment" }];
    if (query.includes("insert into public.journal_lines")) writes.push(values[0] as Record<string, unknown>[]);
    return [];
  };
  return { sql: { begin: (fn: (connection: typeof tx) => unknown) => fn(tx) } as unknown as Sql, writes };
}

Deno.test("Paychex adjusts one unchanged invoice-line group and validates the original invoice totals", async () => {
  const first = journal(invoice, "EXP-35", "90.00", "005.301", "211.100", "fee");
  const second = journal(invoice, "EXP-35", "10.00", "005.302", "211.100", "tax");
  const newFee = journal(invoice, "EXP-35", "110.00", "005.301", "211.100", "fee");
  const options = { postedRules: ["EXP-35"], snapshotAmount: "100.00", writebackAmount: "120.00" };
  const { sql, writes } = fixture([first, second]);
  await assert.rejects(adjustSourceAmount(sql, invoice, [], [newFee], options), /Paychex invoice lines changed/);
  await assert.rejects(adjustSourceAmount(sql, invoice, [], [newFee, second], { ...options, snapshotAmount: "98.00" }), /snapshot/);
  const movedFee = structuredClone(newFee);
  movedFee.categories[0].postings[0].vendorRecordId = "rec00000000000084";
  await assert.rejects(adjustSourceAmount(sql, invoice, [], [movedFee, second], options), /source allocations changed/);
  assert.equal(writes.length, 0);
  assert.equal(await adjustSourceAmount(sql, invoice, [], [newFee, second], options), 1);
  assert.deepEqual(writes[0].map(row => [row.account_code, row.debit, row.credit]),
    [["005.301", "20.00", "0.00"], ["211.100", "0.00", "20.00"]]);
});

Deno.test("the early-discount delta requires a fully explained payable and a matching posted bank payment", async () => {
  const oldDiscount = journal(line, "PAY-10", "10.00", "211.100", "004.011");
  const newDiscount = journal(line, "PAY-10", "20.00", "211.100", "004.011");
  const sent = journal(payment, "EXP-16", "80.00", "211.100", "112.100");
  const options = { postedRules: ["PAY-10"], snapshotAmount: "-10.00", writebackAmount: "-20.00",
    paymentChecks: [{ source: payment, amount: "80.00", events: [sent] }] };
  for (const [balance, allowed] of [["0", true], ["-1000", false]] as const) {
    const { sql, writes } = fixture([oldDiscount, sent], balance, allowed);
    await assert.rejects(adjustSourceAmount(sql, line, [], [newDiscount], options), /Review the discount/);
    assert.equal(writes.length, 0);
  }
  const { sql, writes } = fixture([oldDiscount, sent]);
  const staleCash = journal(payment, "EXP-16", "70.00", "211.100", "112.100");
  await assert.rejects(adjustSourceAmount(sql, line, [], [newDiscount], { ...options,
    paymentChecks: [{ source: payment, amount: "70.00", events: [staleCash] }],
  }), /snapshot|linked payment allocation would change/);
  assert.equal(writes.length, 0);
  assert.equal(await adjustSourceAmount(sql, line, [], [newDiscount], options), 1);
  assert.deepEqual(writes[0].map(row => [row.account_code, row.debit, row.credit]),
    [["211.100", "10.00", "0.00"], ["004.011", "0.00", "10.00"]]);
});
