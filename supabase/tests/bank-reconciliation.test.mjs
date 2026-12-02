import assert from "node:assert/strict";
import { after, test } from "node:test";
import postgres from "postgres";

const url = process.env.RECONCILIATION_TEST_DATABASE_URL;
if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
  throw new Error("Use a disposable local database with the journal schema and the reconciliation migrations.");
}
const sql = postgres(url, { max: 1, prepare: false });
after(() => sql.end());

test("only verified zero-difference statements finish, with unused items carried forward and frozen history", async () => {
  const rollback = Error("roll back fixture");
  await assert.rejects(sql.begin(async tx => {
    await tx`insert into public.app_users (email,role) values ('reconciliation-finance@example.com','finance'),('reconciliation-viewer@example.com','viewer')`;
    await tx`insert into public.accounting_periods (period_month) values ('2031-10-01'),('2031-11-01') on conflict do nothing`;
    await tx`insert into public.accounts (code,name,is_bank,account_type,normal_balance,subtype) values
      ('977.401','Test Bank',true,'asset','debit',null),
      ('977.402','Test Offset',false,'equity','credit',null),
      ('977.403','Test Card',false,'liability','credit','credit_card')`;

    async function posted(account, description, increase, publish = true) {
      const [{ id }] = await tx`insert into public.journal_entries (entry_date,description) values ('2031-10-01',${description}) returning id`;
      const debit = increase === (account === "977.401") ? 40 : 0;
      const credit = 40 - debit;
      const [line] = await tx`insert into public.journal_lines (entry_id,line_no,account_code,debit,credit) values
        (${id},1,${account},${debit},${credit}),(${id},2,'977.402',${credit},${debit}) returning id::text`;
      if (description === "Deposit") {
        await tx`update public.journal_entries set vendor_names=array['Example Vendor'],client_names=array['Example Client'],
          source_table='tblR61NG9i0giid28', source_date='2031-09-30', vendor_type='AP - Product' where id=${id}`;
        await tx`update public.journal_lines set invoice_ref=array['recA1234567890123','recB1234567890123'] where id=${line.id}`;
      }
      if (publish) await tx`update public.journal_entries set status='posted' where id=${id}`;
      return line.id;
    }
    const deposit = await posted("977.401", "Deposit", true);
    const outstanding = await posted("977.401", "Outstanding", true);
    const pending = await posted("977.401", "Pending", true, false);
    const card = await posted("977.403", "Card purchase", true);

    await tx`set local role authenticated`;
    async function useMember(kind) {
      const email = `reconciliation-${kind}@example.com`;
      await tx`select set_config('request.jwt.claims',${JSON.stringify({ email, sub: "1aeb2ce0-a9f7-4799-9932-df7eb5180178" })},true)`;
    }
    const start = (opening = 0) => tx`select public.change_bank_reconciliation('start','977.401',p_start=>'2031-10-01',p_end=>'2031-10-31',p_opening=>${opening},p_ending=>4000) as data`;
    const act = (session, action, line = null, confirmed = false) => tx`select public.change_bank_reconciliation(${action},p_id=>${session},p_line=>${line},p_confirmed=>${confirmed}) as data`;
    const activity = id => tx`select public.reconciliation_activity(${id}) as data`;
    const expectRejected = (fn, expected) => assert.rejects(() => tx.savepoint(fn), expected);
    await useMember("viewer");
    const [{ data: preview }] = await tx`select public.reconciliation_preview('977.401') as data`;
    assert.deepEqual(preview.map(row => row.line_id).sort(), [deposit,outstanding].sort());
    assert.equal(preview.find(row => row.line_id === deposit).vendor_type, "AP - Product");
    await expectRejected(() => start(), /Finance access/);
    await useMember("finance");
    await expectRejected(() => start(100), /beginning balance differs/);
    const [{ data: draft }] = await start();
    const depositDetails = (await activity(draft.id))[0].data.find(row => row.line_id === deposit);
    assert.equal(depositDetails.vendor, "Example Vendor");
    assert.equal(depositDetails.client, "Example Client");
    assert.equal(depositDetails.vendor_type, "AP - Product");
    assert.equal(depositDetails.payment_date, "2031-09-30");
    assert.deepEqual(depositDetails.invoice_ids, ["recA1234567890123", "recB1234567890123"]);
    await expectRejected(() => start(), /already has a draft/);
    await expectRejected(() => act(draft.id,"finish",null,true), /cleared balance/);
    await expectRejected(() => act(draft.id,"clear",pending), /no longer eligible/);
    await expectRejected(() => act(draft.id,"clear",card), /no longer eligible/);
    await act(draft.id,"clear",deposit);
    const [{ data: duplicate }] = await act(draft.id,"clear",deposit);
    assert.equal(Object.keys(duplicate.cleared).length, 1);
    await expectRejected(() => act(draft.id,"finish"), /Confirm that you checked/);
    const [{ data: report }] = await act(draft.id,"finish",null,true);
    assert.deepEqual(Object.keys(report.cleared), [deposit]);
    assert.deepEqual(report.outstanding.map(row => row.line_id), [outstanding]);
    await expectRejected(() => act(draft.id,"unclear",deposit), /no longer an open draft/);
    await expectRejected(() => tx`update public.bank_reconciliations set finished_at = null`, { code: "42501" });
    const [{ data: next }] = await tx`select public.change_bank_reconciliation('start','977.401',p_start=>'2031-11-01',p_end=>'2031-11-30',p_opening=>4000,p_ending=>8000) as data`;
    assert.deepEqual((await activity(next.id))[0].data.map(row => row.line_id), [outstanding]);
    assert.deepEqual((await activity(report.id))[0].data.map(row => row.line_id).sort(), [deposit,outstanding].sort());
    const startCard = () => tx`select public.change_bank_reconciliation('start','977.403',p_start=>'2031-10-01',p_end=>'2031-10-31',p_opening=>0,p_ending=>4000) as data`;
    await expectRejected(startCard, { code: "23505", constraint_name: "bank_reconciliations_single_draft" });
    await act(next.id, "discard");
    const [{ remaining }] = await tx`select count(*)::int as remaining from public.bank_reconciliations where id=${next.id}`;
    assert.equal(remaining, 0);
    const [{ last_ending_cents, ledger_cents, unreconciled_count, unreconciled_cents }] = await tx`select * from public.reconciliation_account_summaries('2031-10-31') where code='977.401'`;
    assert.equal(Number(last_ending_cents), 4000);
    assert.equal(Number(ledger_cents), 8000);
    assert.equal(Number(unreconciled_count), 1);
    assert.equal(Number(unreconciled_cents), 4000);
    const [{ data: cardDraft }] = await startCard();
    assert.equal((await activity(cardDraft.id))[0].data[0].amount_cents,4000);
    throw rollback;
  }), error => error === rollback);
});
