import assert from "node:assert/strict";
import { after, test } from "node:test";
import postgres from "postgres";

const url = process.env.REPORT_TEST_DATABASE_URL;
if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Use the disposable report-read test runner.");
const sql = postgres(url, { prepare: false, max: 1, onnotice() {} });
after(() => sql.end());
const filter = (db, options = {}) => db`select * from public.filter_ledger(
  '2032-01-01','2032-12-31',${options.query ?? ''},${options.account ?? null},${options.offset ?? null},${options.side ?? 'all'},
  ${options.type ?? null},${options.category ?? null},${options.min ?? null},${options.max ?? null},${options.skip ?? 0},${options.take ?? 101},
  ${options.branch ?? null},${options.includePending ?? false})`;

const count = async (db, options = {}) => Number((await db`select public.count_ledger(
  '2032-01-01','2032-12-31',${options.query ?? ''},${options.account ?? null},${options.offset ?? null},${options.side ?? 'all'},
  ${options.type ?? null},${options.category ?? null},${options.min ?? null},${options.max ?? null},
  ${options.branch ?? null},${options.includePending ?? false}) as total`)[0].total);

test("all ledger filters combine before pagination, preserve cents and remain caller-scoped", async () => {
  await sql.begin(async tx => {
    const entries = await tx`insert into public.journal_entries(entry_date,description,rule_code)
      select '2032-01-01','Filtered ledger fixture ' || n,case when n > 110 then 'PAY-08' else 'PAY-09' end
      from generate_series(1,115) n returning id,entry_number,rule_code`;
    for (const [index, entry] of entries.entries()) {
      const amount = index >= 110 ? '123.45' : '1.00';
      await tx`insert into public.journal_lines(entry_id,line_no,account_code,debit,credit) values
        (${entry.id},1,'211.100',${amount},0),(${entry.id},2,'112.100',0,${amount})`;
      await tx`update public.journal_entries set status='posted' where id=${entry.id}`;
    }
    const options = { type: 'liability', category: 'PAY-08', min: '123.45', max: '123.45' };
    const all = await filter(tx, options);
    assert.equal(all.length,5);
    assert.ok(all.every(row => row.account_number==='211.100' && row.debit==='123.45' && row.rule_code==='PAY-08'));
    assert.ok(!(await filter(tx)).some(row => row.line_id===all[0].line_id), 'matches lie beyond the unfiltered first page');
    const pages = [...await filter(tx,{...options,take:2}),...await filter(tx,{...options,skip:2,take:3})];
    assert.deepEqual(pages.map(row=>row.line_id),all.map(row=>row.line_id));
    assert.equal(await count(tx),230,'count covers all pages');
    for(const scope of [options,{...options,offset:'112.100'},{query:'Filtered ledger',type:'asset'},{query:"' OR true --"},{max:0},{side:'credit',category:'PAY-08'},{min:124,max:123}]) {
      assert.equal(await count(tx,scope),(await filter(tx,{...scope,take:501})).length,'count and rows use identical filters');
    }
    const entry = all[0];
    const numbered = { ...options, query: String(entry.entry_number) };
    const matches = await filter(tx, numbered);
    assert.equal(await count(tx, numbered), matches.length);
    assert.ok(matches.some(row => row.entry_id === entry.entry_id), 'journal entry search combines with filters');
    assert.equal((await filter(tx,{...options,query:"' OR true --"})).length,0);
    assert.equal((await filter(tx,{...options,side:'credit'})).length,0);
    assert.equal((await filter(tx,{...options,account:'211.100',offset:'112.100',side:'debit'})).length,5);
    assert.equal((await filter(tx,{type:'asset',category:'PAY-08',min:123.45,max:123.45})).length,5, 'credit magnitudes use the same inclusive limits');
    assert.equal((await filter(tx,{max:0})).length,0, 'zero maximum is an active filter');
    assert.equal((await filter(tx,{min:124,max:123})).length,0);
    await tx`insert into public.app_users(email,role) values ('ledger-filter@example.com','viewer')`;
    await tx`select set_config('request.jwt.claims','{"email":"ledger-filter@example.com"}',true)`;
    await tx.unsafe('set local role authenticated');
    assert.equal((await filter(tx,options)).length,5);
    assert.equal(await count(tx,options),5);
    await tx`select set_config('request.jwt.claims','{"email":"unapproved@example.com"}',true)`;
    assert.equal((await filter(tx,options)).length,0);
    assert.equal(await count(tx,options),0);
    throw new Error('rollback');
  }).catch(error=>{if(error.message!=='rollback')throw error;});
});

test("negative lines retain their account side in ledger reads, counts and trial balances", async () => {
  await sql.begin(async tx => {
    const [entry] = await tx`insert into public.journal_entries(entry_date,description,rule_code,reference_number,source_record_name,client_names,vendor_names)
      values ('2032-03-01','Signed invoice filter fixture','INV-08','REF-TEST-2555','Source document fixture',array['Synthetic customer'],array['Synthetic vendor']) returning id`;
    await tx`insert into public.journal_lines(entry_id,line_no,account_code,debit,credit,branch) values
      (${entry.id},1,'211.100',-25.55,0,'Corporate'),(${entry.id},2,'131.400',0,-25.55,'Operations')`;
    await tx`update public.journal_entries set status='posted' where id=${entry.id}`;
    for (const scope of [{side:'debit'},{side:'credit'},{side:'debit',query:'Signed invoice'},{side:'credit',offset:'211.100'}]) {
      const rows = await filter(tx,scope);
      assert.equal(rows.length,1);
      assert.equal(await count(tx,scope),1);
      assert.equal(rows[0].account_number,scope.side==='debit'?'211.100':'131.400');
    }
    for (const query of ['REF-TEST-2555', 'Source document fixture', 'Synthetic customer', 'Synthetic vendor']) {
      const options = { query, branch: 'Overhead', min: 25.55, max: 25.55 };
      assert.equal((await filter(tx, options)).length, 2);
      assert.equal(await count(tx, options), 2);
    }
    assert.equal(await count(tx, { branch: 'Overhead', min: 0, max: 25.54 }), 0);
    assert.equal(await count(tx, { branch: 'Chicago', min: 0 }), 0);
    const [overhead] = await tx`select total_debit from public.get_trial_balance('2032-12-31','2032-01-01','Overhead') where account_number='211.100'`;
    const [drawer] = await tx`select public.get_account_activity_filtered('211.100','2032-01-01','2032-12-31','Overhead') activity`;
    assert.equal(Number(overhead.total_debit), -25.55);
    assert.equal(drawer.activity.total, 1);
    const search = await tx`select * from public.search_ledger('2032-01-01','2032-12-31','Signed invoice',null,null,'debit',0,101)`;
    assert.equal(search.length,1);assert.equal(search[0].debit,'-25.55');
    const conformance = await tx`select line_no,side::text,matches_rule from public.v_rule_conformance where entry_id=${entry.id} order by line_no`;
    assert.deepEqual(conformance.map(row=>row.side),['debit','credit']);
    const balances = await tx`select * from public.get_trial_balance('2032-12-31','2032-01-01')`;
    assert.equal(Number(balances.find(row=>row.account_number==='211.100').total_debit),-25.55);
    throw new Error('rollback');
  }).catch(error=>{if(error.message!=='rollback')throw error;});
});

test("ledger filter bounds reject malformed inputs and do not permit anonymous access", async () => {
  for (const options of [{type:'unknown'},{category:"PAY-08' OR true"},{min:-1},{max:'NaN'},{min:'Infinity'},{max:'1.001'},{min:'999999999999999999'},{take:502},{skip:-1}]) {
    await assert.rejects(()=>filter(sql,options),error=>error.code==='22023');
  }
  const [rights] = await sql`select has_function_privilege('anon','public.filter_ledger(date,date,text,text,text,text,text,text,numeric,numeric,bigint,integer,text,boolean)','execute') as anon,
    (select prosecdef from pg_proc where oid='public.filter_ledger(date,date,text,text,text,text,text,text,numeric,numeric,bigint,integer,text,boolean)'::regprocedure) as definer`;
  assert.equal(rights.anon,false);assert.equal(rights.definer,false);
});

test("record counts validate filters and deny anonymous execution",async()=>{
  for(const scope of [{type:'unknown'},{min:-1},{max:'1.001'},{query:'x'.repeat(201)}])await assert.rejects(()=>count(sql,scope),error=>error.code==='22023');
  const [rights]=await sql`select has_function_privilege('anon','public.count_ledger(date,date,text,text,text,text,text,text,numeric,numeric,text,boolean)','execute') as anon,
    (select prosecdef from pg_proc where oid='public.count_ledger(date,date,text,text,text,text,text,text,numeric,numeric,text,boolean)'::regprocedure) as definer`;
  assert.equal(rights.anon,false);assert.equal(rights.definer,false);
});

test("Unassigned, branch and consolidated runs agree across report RPCs", async () => {
  await sql.begin(async tx => {
    const entries = await tx`insert into public.journal_entries(entry_date,description)
      values ('2032-05-10','Branch scope posted'),('2032-05-10','Branch scope pending')
      returning id,description`;
    const posted = entries.find(entry => entry.description.endsWith('posted'));
    const pending = entries.find(entry => entry.description.endsWith('pending'));
    await tx`insert into public.journal_lines(entry_id,line_no,account_code,debit,credit,branch) values
      (${posted.id},1,'211.100',10,0,null),(${posted.id},2,'112.100',0,10,null),
      (${posted.id},3,'211.100',4,0,'Chicago'),(${posted.id},4,'112.100',0,4,'Chicago'),
      (${pending.id},1,'211.100',20,0,null),(${pending.id},2,'112.100',0,20,null)`;
    await tx`update public.journal_entries set status = 'posted' where id = ${posted.id}`;
    const [request] = await tx`insert into public.ledger_posting_requests
      (kind,source_table,source_record_id,event_type,accounting_date,fingerprint,payload)
      values ('posting','branch-fixture','pending-entry','sent','2032-05-10','unassigned-test',
        '{"categories":[{"ruleCode":"PAY-09"}]}') returning id`;
    await tx`set local role service_role`;
    await tx`update public.journal_entries set status = 'pending', posting_request_id = ${request.id},
      source_table = 'branch-fixture', source_record_id = 'pending-entry', source_event_type = 'sent',
      source_entry_key = '', rule_code = 'PAY-09' where id = ${pending.id}`;
    await tx`reset role`;

    for (const [branch, expectedCount, expectedDebit] of [['no-branch', 2, 10], ['Chicago', 2, 4], [null, 4, 14]]) {
      const filterOptions = { branch, query: 'Branch scope' };
      assert.equal((await filter(tx, filterOptions)).length, expectedCount);
      assert.equal(await count(tx, filterOptions), expectedCount);
      assert.equal(await count(tx, { branch }), expectedCount);
      const [single] = await tx`select total_debit from public.get_trial_balance('2032-05-10','2032-05-10',${branch}) where account_number='211.100'`;
      const [batch] = await tx`select accounts from public.get_trial_balances(array['2032-05-10'::date],array['2032-05-10'::date],${branch})`;
      assert.equal(Number(single.total_debit), expectedDebit);
      assert.equal(Number(batch.accounts.find(account => account.account_number === '211.100').total_debit), expectedDebit);
    }
    const reviewOptions = { branch: 'no-branch', includePending: true };
    assert.equal((await filter(tx, reviewOptions)).length, 4);
    assert.equal(await count(tx, reviewOptions), 4);
    assert.equal(await count(tx, { ...reviewOptions, query: 'Branch scope pending' }), 2);
    throw new Error('rollback');
  }).catch(error => { if (error.message !== 'rollback') throw error; });
});
