import { strict as assert } from "node:assert";
import type { Sql } from "npm:postgres@3.4.9";
import { adjustInvoiceAmount, adjustSourceAmount, type LedgerPaymentEvent } from "./ledger.ts";

Deno.test("invoice changes preserve the original journals and adjust only changed posting groups", async () => {
  const tableId = "tbldQXuqNEp8G5pfs", recordId = "rec00000000000001";
  const invoices = [recordId];
  const base = {
    id: "original", rule_code: "EXP-01", status: "posted", entry_date: "2026-11-18", source_date: "2026-11-18",
    source_event_type: "entry_requested", source_system: "airtable", source_table: tableId, source_record_id: recordId,
    source_entry_key: "", transaction_type: "Operating expense", audit_link: null, external_ref: recordId,
    notes: "Original journal memo", posting_cycle: null,
  };
  const side = {
    offset_account_code: null, notes: "Original line memo", audit_link: null, vendor_ref: [], customer_ref: [], order_ref: [],
    po_ref: [], invoice_ref: invoices, employee_ref: [], state_ref: [], state_code: null, airtable_record_id: null,
    airtable_record_ids: [], branch: "Chicago",
  };
  const original = [
    { ...side, account_code: "006.002", debit: "1000.00", credit: "0.00" },
    { ...side, account_code: "211.100", debit: "0.00", credit: "1000.00" },
  ];
  const headers = [base];
  const lines = new Map([[base.id, original]]);
  const tx = (parts: TemplateStringsArray | object[], ...values: unknown[]) => {
    if (!("raw" in parts)) return parts;
    const query = parts.join("?");
    if (query.includes("ledger_source_cancellations")) return [];
    if (query.includes("current_airtable_journals")) return headers;
    if (query.includes("from public.accounts"))
      return [...original.map(line => line.account_code), "006.003"]
      .map(code => ({ code, airtable_record_id: null, is_postable: true }));
    if (query.includes("l.invoice_ref @>")) return [];
    if (query.includes("where entry_id=any")) {
      return (values[0] as string[]).flatMap(id => (lines.get(id) ?? []).map(line => ({ ...line, entry_id: id })));
    }
    if (query.includes("from public.journal_lines")) return lines.get(String(values[0]));
    if (query.includes("clock_timestamp()")) return [{ date: "2026-12-03" }];
    if (query.includes("insert into public.journal_entries")) {
      const id = "adjustment-" + headers.length;
      headers.push({ ...base, id, entry_date: String(values[0]), rule_code: String(values[3]), source_entry_key: String(values[12]) });
      return [{ id }];
    }
    if (query.includes("insert into public.journal_lines")) {
      lines.set(headers.at(-1)!.id, values[0] as typeof original);
      return [];
    }
    return [];
  };
  const sql = { begin: (fn: (connection: typeof tx) => unknown) => fn(tx) } as unknown as Sql;
  const event = (amount: string, branch = "Chicago"): LedgerPaymentEvent => ({
    source: { tableId, recordId }, invoiceRecordId: recordId, eventType: "entry_requested", entryDate: base.entry_date,
    categories: [{
      ruleCode: base.rule_code, transactionType: base.transaction_type,
      postings: [{ amount, branch, debitAccount: { number: "006.002" }, creditAccount: { number: "211.100" } }],
    }],
  });
  const sameAmount = event("1000.00");
  sameAmount.categories[0].notes = "Edited header memo";
  sameAmount.categories[0].postings[0].notes = "Edited line memo";
  assert.equal(await adjustInvoiceAmount(sql, sameAmount, "1000.00", "1000.00"), 0);
  assert.equal(await adjustSourceAmount(sql, sameAmount.source!, [], [sameAmount], {
    postedRules: ["EXP-01"], snapshotAmount: "1000.00", writebackAmount: "1000.00",
  }), 0);
  assert.equal(headers[0].notes, "Original journal memo");
  assert(original.every(line => line.notes === "Original line memo"));

  assert.equal(await adjustInvoiceAmount(sql, event("1200.00"), "1000.00", "1200.00"), 1);
  assert.equal(await adjustInvoiceAmount(sql, event("1200.00"), "1000.00", "1200.00"), 0);
  assert.equal(await adjustInvoiceAmount(sql, event("1150.00"), "1200.00", "1150.00"), 1);
  assert.deepEqual([...lines.values()].map(rows => rows.map(row => [row.debit, row.credit])), [
    [["1000.00", "0.00"], ["0.00", "1000.00"]],
    [["200.00", "0.00"], ["0.00", "200.00"]],
    [["0.00", "50.00"], ["50.00", "0.00"]],
  ]);
  await assert.rejects(adjustInvoiceAmount(sql, event("1250.00", "Milwaukee"), "1150.00", "1250.00"), /branch/);
  await assert.rejects(adjustInvoiceAmount(sql, event("1300.00"), "1180.00", "1300.00"), /snapshot/);
  assert.equal(headers.length, 3);
  assert.equal(headers[0].entry_date, base.entry_date);
  assert(headers.slice(1).every(row => row.entry_date === "2026-12-03"));

  const freight = { ...base, id: "freight", rule_code: "EXP-04", source_entry_key: "" };
  headers.push(freight);
  lines.set(freight.id, original.map(line => ({ ...line,
    debit: line.debit === "0.00" ? "0.00" : "100.00", credit: line.credit === "0.00" ? "0.00" : "100.00",
  })));
  const split = (amount: string): LedgerPaymentEvent => {
    const e = event(amount);
    return { ...e, categories: [...e.categories, { ...event("100.00").categories[0], ruleCode: freight.rule_code }] };
  };
  assert.equal(await adjustSourceAmount(sql, split("1250.00").source!, [], [split("1250.00")], {
    postedRules: ["EXP-01", "EXP-04"], snapshotAmount: "1150.00", writebackAmount: "1250.00",
  }), 1);
  assert.equal(await adjustSourceAmount(sql, event("1150.00").source!, [split("1150.00")], [split("1250.00")]), 0);
  assert.match(headers.at(-1)!.source_entry_key, /^amount-adjustment:original:/);
  assert.deepEqual(lines.get(headers.at(-1)!.id)?.map(row => [row.debit, row.credit]), [["100.00", "0.00"], ["0.00", "100.00"]]);
  const recoded = split("1300.00");
  recoded.categories[1].postings[0].debitAccount.number = "006.003";
  await assert.rejects(adjustSourceAmount(sql, event("1250.00").source!, [split("1250.00")], [recoded]),
    /Posted accounts, branch, or source allocations changed/);
  assert.equal(headers.length, 5);

  const zero = { postedRules: ["EXP-01", "EXP-04"], snapshotAmount: "1250.00", writebackAmount: "0.00" };
  await assert.rejects(adjustSourceAmount(sql, sameAmount.source!, [], [], zero), /unverified zero/);
  await assert.rejects(adjustSourceAmount(sql, sameAmount.source!, [event("1250.00")], [], zero), /every original posting group/);
  await assert.rejects(adjustSourceAmount(sql, sameAmount.source!, [split("1100.00")], [], zero), /effective posted amount/);
  const recodedBaseline = split("1250.00");
  recodedBaseline.categories[0].postings[0].branch = "Milwaukee";
  await assert.rejects(adjustSourceAmount(sql, sameAmount.source!, [recodedBaseline], [], zero), /effective posted amount/);
  assert.equal(headers.length, 5);
  assert.equal(await adjustSourceAmount(sql, sameAmount.source!, [split("1250.00")], [], zero), 2);
  assert.equal(await adjustSourceAmount(sql, sameAmount.source!, [split("1250.00")], [], zero), 0);
  assert.deepEqual(headers.slice(-2).map(row => lines.get(row.id)?.map(({ debit, credit }) => [debit, credit])),
    [[["0.00", "1250.00"], ["1250.00", "0.00"]], [["0.00", "100.00"], ["100.00", "0.00"]]]);
  const restore = { ...zero, snapshotAmount: "0.00", writebackAmount: "1250.00" };
  await assert.rejects(adjustSourceAmount(sql, sameAmount.source!, [], [recodedBaseline], restore), /branch/);
  assert.equal(await adjustSourceAmount(sql, sameAmount.source!, [], [split("1250.00")], restore), 2);
  assert.equal(await adjustSourceAmount(sql, sameAmount.source!, [], [split("1250.00")], restore), 0);
  assert.equal(headers.length, 9);
});

Deno.test("cash reaches zero only after a full baseline replay and reconciliation checks", async () => {
  const tableId = "tblR61NG9i0giid28", recordId = "rec00000000000002";
  const source = { tableId, recordId };
  const base = {
    id: "original", rule_code: "EXP-16", status: "posted", entry_date: "2026-11-18", source_date: "2026-11-18",
    source_event_type: "sent", source_system: "airtable", source_table: tableId, source_record_id: recordId,
    source_entry_key: "", transaction_type: "Product payment", audit_link: null, external_ref: null,
    notes: null, posting_cycle: null,
  };
  const context = {
    offset_account_code: null, notes: null, audit_link: null, vendor_ref: [], customer_ref: [], order_ref: [],
    po_ref: [], invoice_ref: ["rec00000000000003"], employee_ref: [], state_ref: [], state_code: null,
    airtable_record_id: null, airtable_record_ids: [], branch: "Chicago",
  };
  const original = [
    { ...context, account_code: "211.100", debit: "50.00", credit: "0.00" },
    { ...context, account_code: "112.300", debit: "0.00", credit: "50.00" },
  ];
  const headers = [base];
  const lines = new Map([[base.id, original]]);
  let cleared = true;
  const tx = (parts: TemplateStringsArray | object[], ...values: unknown[]) => {
    if (!("raw" in parts)) return parts;
    const query = parts.join("?");
    if (query.includes("current_airtable_journals")) return headers;
    if (query.includes("from public.accounts")) return [
      { code: "211.100", is_postable: true }, { code: "112.300", is_postable: true, is_bank: true },
    ];
    if (query.includes("join public.bank_reconciliations")) return cleared ? [{}] : [];
    if (query.includes("where entry_id=any")) {
      return (values[0] as string[]).flatMap(id => (lines.get(id) ?? []).map(line => ({ ...line, entry_id: id })));
    }
    if (query.includes("clock_timestamp()")) return [{ date: "2026-12-03" }];
    if (query.includes("insert into public.journal_entries")) {
      const id = "adjustment-" + headers.length;
      headers.push({ ...base, id, entry_date: String(values[0]), source_entry_key: String(values[12]) });
      return [{ id }];
    }
    if (query.includes("insert into public.journal_lines")) lines.set(headers.at(-1)!.id, values[0] as typeof original);
    return [];
  };
  const sql = { begin: (fn: (connection: typeof tx) => unknown) => fn(tx) } as unknown as Sql;
  const event = (amount: string): LedgerPaymentEvent => ({
    source, paymentRecordId: recordId, eventType: "sent", entryDate: base.entry_date,
    categories: [{
      ruleCode: base.rule_code, transactionType: base.transaction_type,
      postings: [{ amount, branch: "Chicago", invoiceRecordId: context.invoice_ref[0],
        debitAccount: { number: "211.100" }, creditAccount: { number: "112.300" } }],
    }],
  });
  const zero = { postedRules: ["EXP-16"], snapshotAmount: "50.00", previousCashAmount: "50.00", writebackAmount: "0.00" };
  await assert.rejects(adjustSourceAmount(sql, source, [event("50.00")], [], zero), /reconciled or cleared/i);
  assert.equal(headers.length, 1);
  cleared = false;
  const incorrectCash = { ...zero, previousCashAmount: "52.00" };
  await assert.rejects(adjustSourceAmount(sql, source, [event("50.00")], [], incorrectCash), /entire amount/);
  assert.equal(await adjustSourceAmount(sql, source, [event("50.00")], [], zero), 1);
  assert.deepEqual(lines.get(headers.at(-1)!.id)?.map(({ debit, credit }) => [debit, credit]),
    [["0.00", "50.00"], ["50.00", "0.00"]]);
  assert.equal(await adjustSourceAmount(sql, source, [event("50.00")], [], zero), 0);
  assert.equal(await adjustSourceAmount(sql, source, [], [event("70.00")],
    { ...zero, snapshotAmount: "0.00", previousCashAmount: "0.00", writebackAmount: "70.00" }), 1);
  assert.equal(headers.length, 3);
});
