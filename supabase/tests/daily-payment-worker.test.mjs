import test,{after}from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import {DatabaseLedgerStore,DatabaseRunStore}from '../functions/ledger-daily/store.ts';
import {initialState}from '../functions/ledger-daily/runner.ts';
import {postPayment}from '../functions/ledger-payment/ledger.ts';
import {invoiceWorkerFields as F}from '../functions/ledger-daily/definitions.ts';
import {createCategoryEvaluator}from '../functions/ledger-daily/categories/index.ts';
import {INVOICE_CATEGORIES}from '../functions/ledger-daily/rules/invoice-entry.ts';
const url=process.env.LEDGER_TEST_DATABASE_URL;if(!url||!['127.0.0.1','localhost'].includes(new URL(url).hostname))throw Error('Use the disposable ledger test runner.');
const sql=postgres(url,{prepare:false,max:4,onnotice(){}});after(()=>sql.end());
const event=(id,rule='PAY-09',amount='10.00')=>({paymentRecordId:id,eventType:'sent',entryDate:'2026-11-01',categories:[{ruleCode:rule,transactionType:'Daily payment test',postings:[{debitAccount:{number:'211.100'},creditAccount:{number:'112.100'},amount}]}]});
test('daily scope can add a category while old webhook scope and existing posted values remain strict',async()=>{
 const original=event('recDailyAdditional');await postPayment(sql,original);const next=event('recDailyAdditional','PAY-08');
 await assert.rejects(()=>postPayment(sql,next),e=>e.code==='23505');const result=await postPayment(sql,next,{allowAdditionalCategories:true});assert.equal(result.postedCount,1);
 assert.equal((await postPayment(sql,original,{allowAdditionalCategories:true})).duplicateCount,1);
 await assert.rejects(()=>postPayment(sql,event('recDailyAdditional','PAY-09','11.00'),{allowAdditionalCategories:true}),e=>e.code==='23505');
 const rows=await sql`select * from public.journal_entries where source_record_id='recDailyAdditional'`;assert.equal(rows.length,2);
});
test('daily metadata preserves per-journal rule/key/UTC time and bulk-checks an empty source',async()=>{
 const ledger=new DatabaseLedgerStore(sql,"not-used-in-read-check");await ledger.prepareSources('tblR61NG9i0giid28',['recDailyAdditional','missing']);const refs=[...await ledger.findCategory('tblR61NG9i0giid28','recDailyAdditional','PAY-09'),...await ledger.findCategory('tblR61NG9i0giid28','recDailyAdditional','PAY-08')];assert.equal(refs.length,2);assert(refs.every(r=>/T.*Z$/.test(r.datetime)&&r.key===''));
 assert.equal((await ledger.findCategory('tblR61NG9i0giid28','recDailyAdditional','PAY-09')).length,1);assert.equal((await ledger.findCategory('tblR61NG9i0giid28','missing','PAY-09')).length,0);assert.equal(await ledger.hasReversals('tblR61NG9i0giid28','missing'),false);
});
test('run lease prevents concurrent workers and resumes saved discovery state',async()=>{
 const runs=new DatabaseRunStore(sql),state=initialState(['PAY-09'],true);const claims=await Promise.all([runs.claim('test-daily-lease',state),runs.claim('test-daily-lease',state)]);assert.equal(claims.filter(Boolean).length,1);const job=claims.find(Boolean);job.state.recordIds=['candidate'];job.state.offset='next';await runs.save(job);await runs.release(job);
 const resumed=await runs.claim('test-daily-lease',state);assert.deepEqual(resumed.state.recordIds,['candidate']);assert.equal(resumed.state.offset,'next');resumed.state.done=true;await runs.save(resumed);await runs.release(resumed);
 await assert.rejects(()=>runs.claim('test-daily-lease',initialState(['PAY-08'],true)),/different category scope/);
 await assert.rejects(()=>runs.claim('test-daily-lease',initialState(['PAY-09'],true,{tableId:'tblR61NG9i0giid28',recordId:'rec00000000000001'})),RangeError);
});
test('a paused Airtable manual post yields but can still resume its saved checkpoint', async () => {
 const runs = new DatabaseRunStore(sql);
 const targeted = initialState(['EXP-01'], false, {tableId:'tbldQXuqNEp8G5pfs',recordId:'rec00000000000002'});
 const manualKey = 'airtable-post:rec00000000000002:1';
 const scheduledKey = 'scheduled:2026-11-19';
 const manual = await runs.claim(manualKey, targeted);
 assert(manual);
 await assert.rejects(() => runs.claim(scheduledKey, targeted), error => error.runKey === manualKey);
 manual.state.offset = 'saved-candidate-page';
 await runs.release(manual);
 const scheduled = await runs.claim(scheduledKey, targeted);
 assert(scheduled);
 scheduled.state.done = true;
 await runs.release(scheduled);
 const resumed = await runs.claim(manualKey, targeted);
 assert.equal(resumed.state.offset, 'saved-candidate-page');
 resumed.state.done = true;
 await runs.release(resumed);
});
test('run checkpoints are private to the backend service role',async()=>{
 await assert.rejects(()=>sql.begin(async tx=>{await tx`set local role authenticated`;return tx`select * from public.ledger_daily_runs`}),e=>e.code==='42501');
});

test('targeted and date-scoped runs survive JSONB checkpoint storage and resume',async()=>{
 const runs=new DatabaseRunStore(sql),state=initialState(['EXP-05'],false,{tableId:'tblV26TC0f6CKDneL',recordId:'rec00000000000001'},{from:'2026-01-01',to:'2026-11-12'});
 const job=await runs.claim('test-targeted-checkpoint',state);assert(job);
 job.state.done=true;await runs.save(job);await runs.release(job);
 const resumed=await runs.claim('test-targeted-checkpoint',state);assert(resumed.state.done);await runs.release(resumed);
});

test('two payments against the same five invoices post only their allocated cash and deduplicate',async()=>{
 const {TABLES:T,INVOICE_FIELDS:I,PAYMENT_FIELDS:P,ACCOUNT_FIELDS:A}=F,rows=new Map(),id=n=>'rec'+String(n).padStart(14,'0');
 const put=(tableId,recordId,fields)=>{const row={tableId,id:recordId,name:recordId,value:f=>fields[f]??null,text:f=>{const v=fields[f];return v==null?'':Array.isArray(v)?v.map(x=>x.name??x).join(', '):typeof v==='object'?v.name:String(v);}};rows.set(tableId+'/'+recordId,row);return row;};
 const invoices=[0,1,2,3,4].map(n=>put(T.invoices,id(5100+n),{[I.type]:{name:'AR'},[I.vendorTypeAR]:{name:'AR - Product'},[I.kind]:{name:n<3?'Deposit Invoice':'Full Invoice'},[I.amount]:100,[I.paymentProportion]:0.2,[I.date]:'2026-11-01',[I.branch]:{name:'Chicago'}}));
 const account=put(T.accounts,id(5300),{[A.number]:'112.100'});
 const client={async readRecord(t,n){return rows.get(t+'/'+n)??null;},async readRecords(t,ids){return ids.map(n=>{const row=rows.get(t+'/'+n);assert(row);return row;});}};
 const evaluate=createCategoryEvaluator(client),paymentIds=[];
 for(const [index,amount]of [200,300].entries()){
  const payment=put(T.payments,id(5200+index),{[P.amount]:amount,[P.sent]:true,[P.recordType]:{name:'Regular Payment'},[P.date]:'2026-11-02',[P.invoices]:invoices.map(i=>({id:i.id})),[P.accounts]:[{id:account.id}]});paymentIds.push(payment.id);
  for(const code of ['INV-13','INV-16']){
   const event=await evaluate(INVOICE_CATEGORIES.find(c=>c.code===code),payment);assert(event);
   assert.equal((await postPayment(sql,event,{allowAdditionalCategories:true})).postedCount,1);
   assert.equal((await postPayment(sql,event,{allowAdditionalCategories:true})).duplicateCount,1);
  }
 }
 const entries=await sql`select id from public.journal_entries where source_record_id in ${sql(paymentIds)}`;assert.equal(entries.length,4);
 const totals=await sql`select l.account_code,sum(l.debit)::text debit,sum(l.credit)::text credit from public.journal_lines l join public.journal_entries e on e.id=l.entry_id where e.source_record_id in ${sql(paymentIds)} group by l.account_code`;
 assert.equal(Number(totals.find(x=>x.account_code==='112.100').debit),500);assert.equal(Number(totals.find(x=>x.account_code==='121.100').credit),500);
});

test('mixed invoice payment shares clear AP, conserve cash and reverse their stored allocations',async()=>{
 const {expenseWorkerFields:E}=await import('../functions/ledger-daily/definitions.ts');
 const {CATEGORIES}=await import('../functions/ledger-daily/queries.ts');
 const {reverseJournals}=await import('../functions/ledger-reversal/reversal.ts');
 const {TABLES:T,INVOICE_FIELDS:I,PAYMENT_FIELDS:P,ACCOUNT_FIELDS:A}=E;
 for(const [index,sign]of [1,-1].entries()){
  const rows=new Map(),id=n=>'rec'+String(6100+index*20+n).padStart(14,'0');
  const put=(tableId,n,fields)=>{const r={tableId,id:n,name:n,value:f=>fields[f]??null,text:f=>{const v=fields[f];return v==null?'':typeof v==='object'?v.name:String(v);}};rows.set(tableId+'/'+n,r);return r;};
  const account=code=>{put(T.accounts,code,{[A.number]:code});return[{id:code}];};
  const invoices=[['007.003',39.45],['007.002',719.91]].map(([code,amount],i)=>put(T.invoices,id(i),{[I.type]:{name:'AP'},[I.vendorType]:{name:'AP - Expenses (Non-Sales Tax)'},[I.amount]:sign*amount,[I.paymentProportion]:amount/759.36,[I.date]:'2026-11-01',[I.accounts]:account(code),[I.branch]:{name:'Chicago'}}));
  const payment=put(T.payments,id(2),{[P.sent]:true,[P.recordType]:{name:'Regular Payment'},[P.amount]:sign*759.36,[P.date]:'2026-11-02',[P.invoices]:invoices.map(i=>({id:i.id})),[P.accounts]:account('112.100')});
  const client={async readRecord(t,n){return rows.get(t+'/'+n)??null;},async readRecords(t,ids){return ids.map(n=>{const r=rows.get(t+'/'+n);assert(r);return r;});}},evaluate=createCategoryEvaluator(client);
  for(const [code,source]of [['EXP-01',invoices[0]],['EXP-11',invoices[1]],['EXP-14',payment],['EXP-27',payment]]){
   const packet=await evaluate(CATEGORIES.find(c=>c.code===code),source);assert(packet);assert.equal((await postPayment(sql,packet,{allowAdditionalCategories:true})).postedCount,1);assert.equal((await postPayment(sql,packet,{allowAdditionalCategories:true})).duplicateCount,1);
  }
  const sourceIds=[...invoices.map(i=>i.id),payment.id];
  const totals=()=>sql`select l.account_code,sum(l.debit-l.credit)::text balance from journal_lines l join journal_entries e on e.id=l.entry_id where e.source_record_id in ${sql(sourceIds)} group by l.account_code`;
  let balances=await totals();assert.equal(Number(balances.find(x=>x.account_code==='211.100').balance),0);assert.equal(Number(balances.find(x=>x.account_code==='112.100').balance),-sign*759.36);
  const request={source:{tableId:T.payments,recordId:payment.id},reversalDate:'2026-11-03'};
  assert.equal((await reverseJournals(sql,request)).reversedCount,2);assert.equal((await reverseJournals(sql,request)).duplicateCount,2);
  balances=await totals();assert.equal(Number(balances.find(x=>x.account_code==='112.100').balance),0);
  for(const invoice of invoices)assert.equal((await reverseJournals(sql,{source:{tableId:T.invoices,recordId:invoice.id},reversalDate:'2026-11-03'})).reversedCount,1);
  assert((await totals()).every(x=>Number(x.balance)===0));
 }
});

test('reference catalog documents allocated invoice payment amounts without changing refund signs',async()=>{
 const codes=['EXP-02','EXP-14','EXP-16','EXP-17','EXP-27','INV-13','INV-16','INV-17','INV-18','PAY-29','PAY-08','PAY-13','PAY-20','PAY-21','PAY-23','PAY-24','PAY-27'];
 const rows=await sql`select rule_code,dev_notes from ledger_rules where rule_code in ${sql(codes)}`;assert.equal(rows.length,17);
 for(const row of rows){const expression='Payments.Amount * SUM(Matching Invoices.Payment Proportion For Batch Allocation)';assert(row.dev_notes.includes('Amount = '+(['PAY-29','PAY-13'].includes(row.rule_code)?'-('+expression+')':expression)),row.rule_code);}
});

test('fixed asset purchase accounts resolve to postable property accounts by FIN record ID',async()=>{
 const expected={
  '143.100':'recFJ4VqOAF9ywdrJ',
  '143.300':'rec212rPWpVSmXh8X',
  '151.100':'recMMetXo1rbkC23L',
  '151.200':'rec9dmL357HF378Pa',
 };
 const accounts=await sql`select code,airtable_record_id,account_type,subtype,normal_balance,is_postable
   from public.accounts where code in ${sql(Object.keys(expected))}`;
 assert.equal(accounts.length,4);
 for(const account of accounts){
  assert.equal(account.airtable_record_id,expected[account.code]);
  assert.equal(account.account_type,'asset');
  assert.equal(account.subtype,'fixed_asset');
  assert.equal(account.normal_balance,'debit');
  assert.equal(account.is_postable,true);
 }
 const rules=await sql`select rule_code,implementation_status from public.ledger_rules where rule_code in ('INV-07','INV-17')`;
 assert.equal(rules.length,2);
 assert(rules.every(rule=>rule.implementation_status==='fully'));

 const {reverseJournals}=await import('../functions/ledger-reversal/reversal.ts');
 const {TABLES:T,INVOICE_FIELDS:I,PAYMENT_FIELDS:P,ACCOUNT_FIELDS:A}=F;
 const make=(tableId,id,fields)=>({tableId,id,name:id,value:field=>fields[field]??null,text:field=>fields[field]?.name??fields[field]??''});
 const invoice=(account,index)=>make(T.invoices,'rec'+String(16910+index).padStart(14,'0'),{
  [I.type]:{name:'AP'},[I.vendorTypeAP]:{name:'AP - Assets'},[I.accounts]:[{id:account,name:'Renamed account'}],
  [I.amount]:100,[I.paymentProportion]:0.2,[I.date]:'2026-11-01',[I.branch]:{name:'Chicago'},
 });
 const fixed=Object.values(expected).map(invoice);
 const security=invoice('rec8JHlBdV2gi5u35',4);
 const payment=make(T.payments,'rec00000000016920',{
  [P.sent]:true,[P.recordType]:{name:'Regular Payment'},[P.amount]:500,[P.date]:'2026-11-02',
  [P.invoices]:[...fixed,security].map(({id})=>({id})),[P.accounts]:[{id:'112.100'}],
 });
 const bank=make(T.accounts,'112.100',{[A.number]:'112.100'});
 const rows=new Map([...fixed,security,payment,bank].map(row=>[row.id,row]));
 const evaluate=createCategoryEvaluator({
  async readRecord(_table,id){return rows.get(id);},
  async readRecords(_table,ids){return ids.map(id=>rows.get(id));},
 });
 const invoiceRule=INVOICE_CATEGORIES.find(rule=>rule.code==='INV-07');
 const paymentRule=INVOICE_CATEGORIES.find(rule=>rule.code==='INV-17');
 assert.equal(await evaluate(invoiceRule,security),null);
 const payPacket=await evaluate(paymentRule,payment);
 assert.equal(payPacket.categories[0].postings[0].amount,'400.00');
 for(const packet of [...await Promise.all(fixed.map(source=>evaluate(invoiceRule,source))),payPacket]){
  assert.equal((await postPayment(sql,packet)).postedCount,1);
  assert.equal((await postPayment(sql,packet)).duplicateCount,1);
 }
 const totals=async()=>Object.fromEntries((await sql`select l.account_code,sum(l.debit-l.credit)::text as balance
   from public.journal_lines l join public.journal_entries e on e.id=l.entry_id
   where e.source_record_id in ${sql([...fixed,payment].map(row=>row.id))}
   group by l.account_code`).map(row=>[row.account_code,Number(row.balance)]));
 const balances=await totals();
 assert.equal(balances['211.100'],0);
 assert.equal(balances['112.100'],-400);
 for(const code of Object.keys(expected))assert.equal(balances[code],100);
 for(const row of [payment,...fixed]){
  const request={source:{tableId:row.tableId,recordId:row.id},reversalDate:'2026-11-03'};
  assert.equal((await reverseJournals(sql,request)).reversedCount,1);
  assert.equal((await reverseJournals(sql,request)).duplicateCount,1);
 }
 assert(Object.values(await totals()).every(amount=>amount===0));
});
