import assert from 'node:assert/strict';
import test from 'node:test';
import { runLedgerSync, initialState } from './runner.ts';
import { candidateFormula, CATEGORIES } from './queries.ts';
import { createCategoryEvaluator } from './categories/index.ts';
import { POSTING_FIELDS, paymentSentFields, expenseWorkerFields, depreciationFields, LOAN_RECORDS, invoiceWorkerFields, MANUAL_TABLE, MANUAL_FIELDS, MANUAL_LINE_TABLE, MANUAL_LINE_FIELDS } from './definitions.ts';
import { BudgetExceeded, RetryableError, retry } from './retry.ts';
import { serializeLedgerReferences } from '../_shared/ledger-links.ts';
import { handleDailyRequest } from './handler.ts';
const P=paymentSentFields.TABLES.payments,F=POSTING_FIELDS[P],PF=paymentSentFields.PAYMENT_FIELDS;

function setup({records=['a'],offsetPage=false,writeFailures=0,postFailures=0}={}) {
 const jobs=new Map(), metadata=new Map(),calls={updates:[],posts:0,queries:[],prepared:[]};
 const record=id=>({id,name:id,value(field){return field===PF.sent?true:null;}});
 const client={requests:0,async initialize(){},async loadLinkNames(){},clearRecordCache(){},requireWritebackBudget(){},async queryIds(table,formula,offset){calls.queries.push({table,formula,offset,updates:calls.updates.length});return offsetPage&&!offset?{ids:records.slice(0,1),offset:'next'}:{ids:offsetPage?records.slice(1):records,offset:null}},async readRecords(t,ids){return ids.map(record)},async readRecord(t,id){return record(id)},field(t,f){return'{'+f+'}'},eq(t,f,v){return this.field(t,f)+'='+JSON.stringify(v)},includes(t,f,v){return'FIND('+JSON.stringify(v)+','+this.field(t,f)+')>0'},async update(t,rows){if(writeFailures-->0)throw Error('Permission/writeback failed');calls.updates.push(...rows)}};
 const runs={async claim(key,initial){let job=jobs.get(key);if(!job){job={id:key,state:structuredClone(initial),leaseToken:'lease'};jobs.set(key,job)}return job},async save(){},async release(){}};
 const ledger={async prepareSources(t,ids){calls.prepared.push(ids)},async hasReversals(){return false},async findCategory(t,id,rule){return(metadata.get(id)||[]).filter(r=>r.rule===rule)},async syncLinks(t,id){const refs=metadata.get(id)||[];await client.update(t,[{id,fields:{[F.reference]:serializeLedgerReferences(refs)}}]);return refs},async post(event){calls.posts++;if(postFailures-->0)throw new RetryableError('Connection lost');const rows=event.categories.map((c,i)=>({rule:c.ruleCode,key:c.entryKey||'',datetime:'2026-11-01T00:00:00Z',id:'journal-'+event.source.recordId+'-'+i}));metadata.set(event.source.recordId,rows);try{await this.syncLinks(event.source.tableId,event.source.recordId)}catch(error){metadata.delete(event.source.recordId);throw error}return{postedCount:rows.length,duplicateCount:0}}};
 const evaluate=async(category,source)=>({paymentRecordId:source.id,eventType:'sent',source:{tableId:P,recordId:source.id},entryDate:new Date().toISOString().slice(0,10),categories:[{ruleCode:category.code,transactionType:'Test',postings:[{amount:'10.00',debitAccount:{number:'211.100'},creditAccount:{number:'112.100'}}]}]});
 const deps={client,runs,ledger,evaluate,deadline:Date.now()+120000,log(){}};return{deps,calls,jobs,metadata};
}

test('registry covers 19 retained payment categories; query excludes exact rule and reversed sources',()=>{
 assert.equal(new Set(CATEGORIES.filter(c=>c.code.startsWith("PAY-")).map(c=>c.code)).size,19);assert.equal(CATEGORIES.filter(c=>c.status==='deferred').length,5);
 const {deps}=setup();const formula=candidateFormula(CATEGORIES.find(c=>c.code==='PAY-09'),deps.client);
 assert(formula.includes(JSON.stringify('"main:PAY-09"')));assert(formula.includes(F.reverse));assert(formula.includes(PF.sent));
 const invoiceRule=CATEGORIES.find(c=>c.id==='PAY-28');assert.equal(invoiceRule.tableId,'tbldQXuqNEp8G5pfs');assert(candidateFormula(invoiceRule,deps.client).includes('fldtVpTc9y7AtQNx0'));
});

test('loan repayment discovery requires a nonempty linked loan',()=>{
 const {deps}=setup();
 const rule=CATEGORIES.find(c=>c.code==='PAY-16');
 assert.match(rule.related.filter(deps.client), /LEN\(\{fldSLnSA4FTOm6spx\}&""\)>0/);
});

test('a posted manual journal owns the customer invoice instead of automatic billing',async()=>{
 const tableId=invoiceWorkerFields.TABLES.invoices,recordId='rec00000000009932';
 for(const code of ['INV-12','INV-15']){
  const t=setup({records:[recordId]});
  t.metadata.set(recordId,[{rule:'MAN-01',key:'',datetime:'2026-11-01T00:00:00Z',id:'manual-journal'}]);
  t.deps.evaluate=async()=>{throw Error('The manually booked invoice must not be evaluated again');};
  const result=await runLedgerSync('manual-invoice-ownership',initialState([code],false,{tableId,recordId}),t.deps);
  assert.deepEqual([result.stats.zero,result.stats.errors,t.calls.posts,t.calls.updates.length],[1,0,0,0]);
 }
});

test('a credit-only receipt does not replay a nonexistent AR leg',async()=>{
 const id='rec00000000009931',t=setup({records:[id]});
 t.metadata.set(id,[{rule:'PAY-03',key:'',datetime:'2026-11-01T00:00:00Z',id:'credit-journal'}]);
 t.deps.evaluate=async()=>{throw Error('The receipt should not be re-evaluated');};
 const result=await runLedgerSync('credit-only-replay',initialState(['INV-16'],false,{tableId:P,recordId:id}),t.deps);
 assert.equal(result.stats.zero,1);
 assert.equal(result.stats.errors,0);
 assert.equal(t.calls.posts,0);
 assert.equal(t.calls.updates.length,1);
});

test('discovers every page before writing markers, and posts distinct sources once',async()=>{
 const t=setup({records:['a','b'],offsetPage:true});const result=await runLedgerSync('test',initialState(['PAY-09'],false),t.deps,25);
 assert.equal(t.calls.posts,2);assert.deepEqual(t.calls.queries.map(q=>q.updates),[0,0]);assert.equal(result.done,true);assert.equal(t.calls.updates.length,2);
 for(const update of t.calls.updates){const refs=JSON.parse(update.fields[F.reference]);assert.equal(refs.version,1);assert(refs.entries.every(row=>row.kind==='journal'&&row.environment==='main'));}
});

test('operating expense preloads distinct linked accounts once for the source batch',async()=>{
 const t=setup({records:['a','b','c']}),reads=[];
 const source=id=>({id,name:id,value:f=>f===expenseWorkerFields.INVOICE_FIELDS.accounts?[{id:id==='c'?'account-2':'account-1'}]:null});
 t.deps.client.readRecords=async(table,ids,fields,requireAll=true)=>{reads.push({table,ids,fields,requireAll});return ids.map(source);};
 t.deps.client.readRecord=async(_table,id)=>source(id);
 const result=await runLedgerSync('operating-bulk',initialState(['EXP-01'],true),t.deps);
 assert.equal(result.stats.matched,3);assert.equal(result.stats.errors,0);
 const accountReads=reads.filter(r=>r.table===expenseWorkerFields.TABLES.accounts);
 assert.equal(accountReads.length,1);assert.deepEqual(accountReads[0].ids,['account-1','account-2']);
 assert.deepEqual(accountReads[0].fields,Object.values(expenseWorkerFields.ACCOUNT_FIELDS));
 assert.equal(accountReads[0].requireAll,false);
});

test('missing prefetched account fails only its invoice while the rest of the batch continues',async()=>{
 const t=setup({records:['bad','good']}),A=expenseWorkerFields.TABLES.accounts,I=expenseWorkerFields.INVOICE_FIELDS.accounts;
 const source=id=>({id,name:id,value:f=>f===I?[{id:id==='bad'?'missing-account':'valid-account'}]:null});
 t.deps.client.readRecords=async(table,ids,_fields,requireAll=true)=>{
  if(table===A&&ids.includes('missing-account')){
   if(requireAll)throw Error('Missing linked records');
   return ids.filter(id=>id!=='missing-account').map(source);
  }
  return ids.map(source);
 };
 t.deps.client.readRecord=async(_table,id)=>source(id);
 const evaluate=t.deps.evaluate;
 t.deps.evaluate=async(category,record)=>{
  await t.deps.client.readRecords(A,record.value(I).map(link=>link.id),Object.values(expenseWorkerFields.ACCOUNT_FIELDS));
  return evaluate(category,record);
 };
 const result=await runLedgerSync('operating-missing-account',initialState(['EXP-01'],true),t.deps);
 assert.equal(result.stats.errors,1);assert.equal(result.errors[0].recordId,'bad');
 assert.equal(result.stats.matched,1);assert.equal(result.preview[0].recordId,'good');assert.equal(result.done,true);
});

test('operating payments batch linked invoices and both sides account references',async()=>{
 const t=setup({records:['pay-a','pay-b']}),E=expenseWorkerFields,reads=[];
 t.deps.client.queryRecords=async()=>({records:[{value:()=>[{id:'pay-a'},{id:'pay-b'}]}],offset:null});
 const payment=id=>({id,name:id,value:f=>f===E.PAYMENT_FIELDS.sent?true:f===E.PAYMENT_FIELDS.invoices?[{id:'inv-'+id}]:f===E.PAYMENT_FIELDS.accounts?[{id:'bank'}]:null});
 const invoice=id=>({id,name:id,value:f=>f===E.INVOICE_FIELDS.accounts?[{id:'expense-account'}]:null});
 t.deps.client.readRecords=async(table,ids,fields,requireAll=true)=>{
  reads.push({table,ids,fields,requireAll});return ids.map(table===E.TABLES.invoices?invoice:payment);
 };
 t.deps.client.readRecord=async(_table,id)=>payment(id);
 const result=await runLedgerSync('operating-paid-batch',initialState(['EXP-14'],true),t.deps);
 assert.equal(result.stats.matched,2);assert.equal(result.stats.errors,0);
 const parents=reads.filter(r=>r.table===E.TABLES.invoices),accounts=reads.filter(r=>r.table===E.TABLES.accounts);
 assert.equal(parents.length,1);assert.deepEqual(parents[0].ids,['inv-pay-a','inv-pay-b']);assert.equal(parents[0].requireAll,false);
 assert.deepEqual(parents[0].fields,Object.values(E.INVOICE_FIELDS));
 assert.equal(accounts.length,1);assert.deepEqual(accounts[0].ids,['expense-account','bank']);assert.equal(accounts[0].requireAll,false);
});

test('a missing linked invoice fails only its operating payment',async()=>{
 const t=setup({records:['bad','good']}),E=expenseWorkerFields;
 t.deps.client.queryRecords=async()=>({records:[{value:()=>[{id:'bad'},{id:'good'}]}],offset:null});
 const payment=id=>({id,name:id,value:f=>f===E.PAYMENT_FIELDS.sent?true:f===E.PAYMENT_FIELDS.invoices?[{id:id==='bad'?'missing':'present'}]:null});
 t.deps.client.readRecords=async(table,ids,_fields,requireAll=true)=>{
  if(table===E.TABLES.invoices&&ids.includes('missing')){
   if(requireAll)throw Error('Missing linked invoice');return ids.filter(id=>id!=='missing').map(payment);
  }
  return ids.map(payment);
 };
 t.deps.client.readRecord=async(_table,id)=>payment(id);
 const evaluate=t.deps.evaluate;
 t.deps.evaluate=async(category,source)=>{
  await t.deps.client.readRecords(E.TABLES.invoices,source.value(E.PAYMENT_FIELDS.invoices).map(link=>link.id),Object.values(E.INVOICE_FIELDS));
  return evaluate(category,source);
 };
 const result=await runLedgerSync('operating-missing-invoice',initialState(['EXP-14'],true),t.deps);
 assert.equal(result.stats.errors,1);assert.equal(result.errors[0].recordId,'bad');assert.equal(result.stats.matched,1);assert.equal(result.preview[0].recordId,'good');
});

test('disabled explicit category stays empty instead of falling back to all categories',async()=>{
 const t=setup();t.deps.enabledRuleCodes=new Set();
 const state=initialState(['PAY-09'],false),ids=[...state.categoryIds];
 const result=await runLedgerSync('disabled',state,t.deps);
 assert.equal(result.done,true);assert.equal(t.calls.posts,0);assert.equal(t.calls.queries.length,0);
 assert.deepEqual(t.jobs.get('disabled').state.categoryIds,ids);assert.deepEqual(result.disabledCategories,['PAY-09']);
});

test('targeted retry verifies a cached posting and restores links without reposting',async()=>{
 const id='rec00000000009931',t=setup({records:[id]});
 const marker=`FIND(${JSON.stringify('"main:PAY-09"')},{${F.reference}}&"")=0`;
 t.metadata.set(id,[{rule:'PAY-09',key:'',datetime:'2026-11-01T00:00:00Z',id:'existing-journal'}]);
 t.deps.client.queryIds=async(_table,formula)=>({ids:formula.includes(marker)?[]:[id],offset:null});
 const ordinary=await runLedgerSync('cached-full',initialState(['PAY-09'],false),t.deps);
 assert.equal(ordinary.stats.processed,0);
 const targeted=await runLedgerSync('cached-targeted',initialState(['PAY-09'],false,{tableId:P,recordId:id}),t.deps);
 assert.equal(targeted.stats.existing,1);assert.equal(targeted.stats.posted,0);assert.equal(targeted.stats.errors,0);
 assert.equal(t.calls.posts,0);assert.equal(t.calls.updates.length,1);
 assert.deepEqual(JSON.parse(t.calls.updates[0].fields[F.reference]).entries.map(row=>row.id),['existing-journal']);
 const category=CATEGORIES.find(c=>c.code==='PAY-09'),formula=candidateFormula(category,t.deps.client,undefined,id);
 assert(formula.includes(`RECORD_ID()=${JSON.stringify(id)}`));assert(!formula.includes(marker));
 assert(formula.includes(F.reverse));assert(formula.includes(F.reverseDate));assert(formula.includes(PF.sent));
});

test('daily discovery skips disabled rules and processes enabled rules in the same scope',async()=>{
 const t=setup();t.deps.enabledRuleCodes=new Set(['PAY-12']);
 const result=await runLedgerSync('enabled-subset',initialState(['PAY-09','PAY-12'],true),t.deps);
 assert.equal(result.done,true);assert.equal(t.calls.queries.length,1);
 assert.deepEqual(result.preview.map(item=>item.category),['PAY-12']);assert.deepEqual(result.disabledCategories,['PAY-09']);
});

test('a disabled rule discards its resumed candidate snapshot without changing run identity',async()=>{
 const t=setup({records:['a','b']});t.deps.enabledRuleCodes=new Set(['PAY-09']);
 let result=await runLedgerSync('disable-on-resume',initialState(['PAY-09'],false),t.deps,1);
 assert.equal(result.done,false);assert.equal(t.calls.posts,1);
 const ids=[...t.jobs.get('disable-on-resume').state.categoryIds],queries=t.calls.queries.length;
 t.deps.enabledRuleCodes=new Set();
 result=await runLedgerSync('disable-on-resume',initialState(['PAY-09'],false),t.deps,25);
 assert.equal(result.done,true);assert.equal(t.calls.posts,1);assert.equal(t.calls.queries.length,queries);
 assert.deepEqual(t.jobs.get('disable-on-resume').state.categoryIds,ids);assert.equal(result.stats.processed,1);
});

test('one rolled-back source does not stop the other 99; a later run can retry it',async()=>{
 const records=Array.from({length:100},(_,i)=>String(i+1));
 const t=setup({records});const post=t.deps.ledger.post;let failed=false;
 t.deps.ledger.post=async function(event){if(event.source.recordId==='10'&&!failed){failed=true;throw Error('Airtable did not save links. New journals were rolled back.')}return post.call(this,event)};
 let result;
 do {result=await runLedgerSync('batch',initialState(['PAY-09'],false),t.deps,25)}while(!result.done);
 assert.equal(result.stats.errors,1);assert.equal(result.stats.posted,99);assert.equal(result.stats.processed,100);
 assert.equal(result.errors[0].recordId,'10');assert(!t.metadata.has('10'));assert(t.metadata.has('90'));
 result=await runLedgerSync('tomorrow',initialState(['PAY-09'],false),t.deps,100);
 assert.equal(result.stats.errors,0);assert.equal(result.stats.posted,1);assert.equal(t.metadata.size,100);
});

test('failed writeback rolls back that source without counting it as posted',async()=>{
 const t=setup({records:['bad','good'],writeFailures:1});
 const result=await runLedgerSync('rollback',initialState(['PAY-09'],false),t.deps);
 assert.equal(result.done,true);assert.equal(result.stats.posted,1);assert.equal(result.stats.errors,1);
 assert(!t.metadata.has('bad'));assert(t.metadata.has('good'));
});

test('exhausted database retries report that source and continue',async()=>{
 const t=setup({records:['bad','good'],postFailures:3});
 const result=await runLedgerSync('database-error',initialState(['PAY-09'],false),t.deps);
 assert.equal(result.stats.errors,1);assert.equal(result.stats.posted,1);assert.equal(t.calls.posts,4);assert(t.metadata.has('good'));
});

test('unconfirmed writeback is reported while later sources still finish',async()=>{
 const t=setup({records:['unknown','good']});const post=t.deps.ledger.post;
 t.deps.ledger.post=async function(event){if(event.source.recordId==='unknown')throw Error('Ledger writeback or rollback could not be confirmed. Check this source before retrying.');return post.call(this,event)};
 const result=await runLedgerSync('unknown',initialState(['PAY-09'],false),t.deps);
 assert.equal(result.done,true);assert.equal(result.stats.errors,1);assert.equal(result.stats.posted,1);
 assert.equal(result.errors[0].recordId,'unknown');assert.match(result.errors[0].message,/could not be confirmed/);
 assert(t.metadata.has('good'));
});

test('dry run calculates but never posts or patches Airtable, and maxRecords resumes',async()=>{
 const t=setup({records:['a','b']});let result=await runLedgerSync('preview',initialState(['PAY-09'],true),t.deps,1);
 assert.equal(result.done,false);assert.equal(result.preview.length,1);assert.equal(t.calls.posts,0);assert.equal(t.calls.updates.length,0);
 result=await runLedgerSync('preview',initialState(['PAY-09'],true),t.deps,5);assert.equal(result.done,true);assert.equal(result.stats.processed,2);
});

test('a failed category does not block other sources and does not acquire a posted marker',async()=>{
 const t=setup({records:['bad','good']});const evaluate=t.deps.evaluate;t.deps.evaluate=(category,source)=>{if(source.id==='bad')throw Error('Not yet implemented: missing split');return evaluate(category,source)};
 const result=await runLedgerSync('blocked',initialState(['PAY-09'],false),t.deps);assert.equal(result.stats.errors,1);assert.equal(t.calls.posts,1);assert.equal(t.calls.updates[0].id,'good');
});

test('historically reversed source is not posted; future restore remains deferred',async()=>{
 const t=setup();t.deps.ledger.hasReversals=async()=>true;const result=await runLedgerSync('reversed',initialState(['PAY-09'],false),t.deps);assert.equal(result.stats.errors,1);assert.equal(t.calls.posts,0);
});

test('simple retry backs off transient errors only',async()=>{
 const waits=[];let calls=0;const result=await retry(async()=>{if(++calls<3)throw new RetryableError('temporary');return'ok'},{wait:async ms=>waits.push(ms)});assert.equal(result,'ok');assert.deepEqual(waits,[500,1000]);
 calls=0;await assert.rejects(()=>retry(async()=>{calls++;throw Error('invalid account')},{wait:async()=>{}}));assert.equal(calls,1);
});

test('HTTP authorizes before execution, defaults to dry-run and validates categories',async()=>{
 const env={databaseUrl:'test',webhookSecret:'secret',airtableToken:'test'};let called=0;
 const execute=async options=>{called++;assert.equal(options.state.dryRun,true);return{done:true}};
 const req=(body,secret='secret')=>new Request('https://example.test/ledger-daily',{method:'POST',headers:{'x-ledger-secret':secret,'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await handleDailyRequest(req({},'wrong'),env,execute)).status,401);assert.equal(called,0);
 assert.equal((await handleDailyRequest(req({categoryCodes:['PAY-99']}),env,execute)).status,400);
 assert.equal((await handleDailyRequest(req({categoryCodes:['PAY-09']}),env,execute)).status,200);assert.equal(called,1);
});

test('related invoice query narrows the payment IDs before category processing',async()=>{
 const t=setup({records:['a']});const owner=CATEGORIES.find(c=>c.code==='PAY-20');let relatedCalls=0;
 t.deps.client.queryRecords=async(table,formula,fields)=>{relatedCalls++;assert.equal(table,'tbldQXuqNEp8G5pfs');assert(formula.includes('316.100'));return{records:[{value(){return[{id:'a'}]}}],offset:null}};
 const query=t.deps.client.queryIds;t.deps.client.queryIds=async(table,formula,offset)=>{assert(formula.includes('RECORD_ID()="a"'));return query(table,formula,offset)};
 const result=await runLedgerSync('related',initialState([owner.code],false),t.deps);assert.equal(result.done,true);assert.equal(relatedCalls,1);assert.equal(t.calls.posts,1);
});

test('empty related query avoids reading every AP expense payment',async()=>{
 const t=setup();t.deps.client.queryRecords=async()=>({records:[],offset:null});const result=await runLedgerSync('empty',initialState(['PAY-20'],false),t.deps);assert.equal(result.done,true);assert.equal(t.calls.queries.length,0);assert.equal(t.calls.posts,0);
});

test('default runs list deferred payroll without turning it into a permanent daily error',()=>{
 const state=initialState([],true);assert(!state.categoryIds.includes('EXP-22'));assert(initialState(['EXP-22'],true).categoryIds.includes('EXP-22'));
});

test('finishing exactly at the source limit does not require an empty resume call',async()=>{
 const t=setup();const result=await runLedgerSync('exact-limit',initialState(['PAY-09'],true),t.deps,1);assert.equal(result.done,true);assert.equal(result.resume,null);
});


test('writeback budget pauses before posting and does not double count the match on resume',async()=>{
 const t=setup();let checks=0;
 t.deps.client.requireWritebackBudget=()=>{if(checks++===0)throw new BudgetExceeded('Reserve verification budget')};
 let result=await runLedgerSync('budget',initialState(['PAY-09'],false),t.deps);
 assert.equal(result.done,false);assert.equal(result.paused,true);assert.equal(t.calls.posts,0);assert.equal(result.stats.matched,0);
 result=await runLedgerSync('budget',initialState(['PAY-09'],false),t.deps);
 assert.equal(result.done,true);assert.equal(result.stats.matched,1);assert.equal(result.stats.posted,1);
});


test('single-record sync queries only its source and bypasses whole-table linked discovery',async()=>{
 const id='rec'+'S'.repeat(14),t=setup({records:[id]});
 t.deps.client.queryRecords=async()=>{throw Error('A single source must not scan related tables');};
 const source={tableId:P,recordId:id},state=initialState(['INV-13'],true,source);
 const result=await runLedgerSync('one-source',state,t.deps,25);
 assert.equal(result.done,true);assert.equal(result.stats.matched,1);assert.equal(t.calls.posts,0);
 assert.equal(t.calls.queries.length,1);assert.equal(t.calls.queries[0].table,P);
 assert(t.calls.queries[0].formula.includes('RECORD_ID()='+JSON.stringify(id)));
 assert.deepEqual(state.source,source);
 assert(initialState([],true,source).categoryIds.every(id=>CATEGORIES.find(c=>c.id===id).tableId===P));
});

test('single-record categories retain their linked cache but refresh owning flags before each evaluation',async()=>{
 const id='rec'+'S'.repeat(14),source={tableId:P,recordId:id},t=setup({records:[id]}),invalidations=[];
 const evaluate=t.deps.evaluate;let sourceReads=0,current;
 t.deps.client.clearRecordCache=value=>invalidations.push(value);
 t.deps.client.readRecords=async()=>{
  const sent=++sourceReads===1;
  current={id,name:id,value:field=>field===PF.sent?sent:null};return[current];
 };
 t.deps.client.readRecord=async()=>current;
 const result=await runLedgerSync('source-flags',initialState(['INV-13','INV-16'],true,source),t.deps);
 assert.equal(result.done,true);assert.equal(sourceReads,2);assert.equal(result.stats.matched,1);
 assert(invalidations.length>=2);for(const invalidated of invalidations)assert.deepEqual(invalidated,source);
 const expected=await evaluate(CATEGORIES.find(c=>c.code==='INV-13'),{id});
 assert.deepEqual(result.preview[0].entries,expected.categories);
});

test('webhook validates and preserves single-source scope on execution, preview and resume',async()=>{
 const source={tableId:P,recordId:'rec'+'S'.repeat(14)},env={databaseUrl:'db',airtableToken:'token',webhookSecret:'secret'};
 const request=body=>new Request('https://example.test/sync',{method:'POST',headers:{'x-ledger-secret':'secret'},body:JSON.stringify(body)});
 let calls=0;
 const execute=async options=>{calls++;assert.deepEqual(options.state.source,source);return{done:false};};
 const preview=async options=>{calls++;assert.deepEqual(options.source,source);return{done:true};};
 let response=await handleDailyRequest(request({source}),env,execute,preview);assert.equal(response.status,200);assert.deepEqual((await response.json()).requestForResume.source,source);
 response=await handleDailyRequest(request({source,test:true}),env,execute,preview);assert.equal(response.status,200);assert.equal(calls,2);
 for(const bad of [{tableId:'unknown',recordId:source.recordId},{tableId:P,recordId:'bad'},null,[source]]){response=await handleDailyRequest(request({source:bad}),env,execute,preview);assert.equal(response.status,400);}
 assert.equal(calls,2);
});

test('date overrides validate calendar dates and survive execution and resume',async()=>{
 const env={databaseUrl:'db',airtableToken:'token',webhookSecret:'secret'},range={from:'2025-01-01',to:'2025-12-31'};
 const request=body=>new Request('https://example.test/sync',{method:'POST',headers:{'x-ledger-secret':'secret'},body:JSON.stringify(body)});
 const response=await handleDailyRequest(request({fromDate:range.from,toDate:range.to}),env,async options=>{assert.deepEqual(options.state.dateRange,range);return{done:false};});
 const body=await response.json();assert.equal(body.requestForResume.fromDate,range.from);assert.equal(body.requestForResume.toDate,range.to);
 for(const bad of [{fromDate:'2025-02-30'},{fromDate:'bad'},{fromDate:'2026-02-01',toDate:'2026-01-01'},{fromDate:5}])assert.equal((await handleDailyRequest(request(bad),env,async()=>{throw Error('Invalid dates reached runner');})).status,400);
 const {deps}=setup();deps.client.dateRange=range;
 assert(candidateFormula(CATEGORIES.find(c=>c.code==='INV-12'),deps.client).includes('DATETIME_PARSE("2025-01-01")'));
});

test('creation cutoff restricts every owning source query without changing manual API defaults',async()=>{
 const cutoff='2026-11-17T06:00:00.000Z',t=setup();
 for(const category of CATEGORIES){
  const normal=candidateFormula(category,t.deps.client),guarded=candidateFormula(category,t.deps.client,cutoff);
  assert(!normal.includes('CREATED_TIME()'));
  assert(guarded.includes('CREATED_TIME()>=DATETIME_PARSE("2026-11-17T06:00:00.000Z")'));
 }
 const state=initialState(['PAY-09'],true,undefined,undefined,cutoff);
 await runLedgerSync('guarded',state,t.deps,1);
 assert(t.calls.queries.every(q=>q.formula.includes(cutoff)));
 assert.equal(t.jobs.get('guarded').state.createdFrom,cutoff);
 const env={databaseUrl:'db',airtableToken:'pat',webhookSecret:'secret'};
 const request=body=>new Request('https://example.test',{method:'POST',headers:{'x-ledger-secret':'secret'},body:JSON.stringify(body)});
 let captured;
 const exec=async options=>{captured=options;return {done:false}};
 let response=await handleDailyRequest(request({createdFrom:cutoff,categoryCodes:['PAY-09']}),env,exec);
 assert.equal(response.status,200);assert.equal(captured.state.createdFrom,cutoff);assert.equal((await response.json()).requestForResume.createdFrom,cutoff);
 response=await handleDailyRequest(request({fromDate:'2025-01-01',toDate:'2025-12-31',categoryCodes:['PAY-09']}),env,exec);
 assert.equal(response.status,200);assert.equal(captured.state.createdFrom,undefined);assert.equal(captured.state.dateRange.from,'2025-01-01');
 for(const createdFrom of ['2026-11-01','2026-02-30T00:00:00Z',false,'invalid'])assert.equal((await handleDailyRequest(request({createdFrom}),env,exec)).status,400);
});

test('fresh creation-bounded categories discover owners without scanning related tables',async()=>{
 const cutoff='2026-11-17T06:00:00.000Z';
 for(const category of CATEGORIES.filter(c=>c.status==='implemented'&&c.related)){
  const t=setup({records:['eligible','not-linked']}),evaluate=t.deps.evaluate;
  t.deps.client.queryRecords=async()=>{throw Error('Bounded discovery must not scan related history');};
  t.deps.evaluate=async(c,source)=>source.id==='eligible'?evaluate(c,source):null;
  const result=await runLedgerSync('bounded-'+category.code,initialState([category.code],true,undefined,undefined,cutoff),t.deps);
  assert.equal(result.done,true,category.code);assert.equal(result.stats.errors,0,category.code);
  assert.equal(t.calls.queries.length,1,category.code);assert.equal(t.calls.queries[0].table,category.tableId,category.code);
  assert(t.calls.queries[0].formula.includes('CREATED_TIME()>=DATETIME_PARSE("'+cutoff+'")'),category.code);
  assert.equal(result.stats.matched,1,category.code);assert.equal(result.stats.zero,1,category.code);assert.equal(t.calls.posts,0);
 }
});

test('bounded owner-first and manual related-first payment discovery post the same eligible event',async()=>{
 const executions=[];
 for(const cutoff of [undefined,'2026-11-17T06:00:00.000Z']){
  const t=setup({records:['a','b']}),evaluate=t.deps.evaluate,query=t.deps.client.queryIds,post=t.deps.ledger.post,events=[];let relatedCalls=0;
  t.deps.client.queryRecords=async()=>{relatedCalls++;return{records:[{value(){return[{id:'a'}]}}],offset:null};};
  t.deps.client.queryIds=async(table,formula,offset)=>{const page=await query(table,formula,offset);return{...page,ids:formula.includes('RECORD_ID()="a"')?['a']:page.ids};};
  t.deps.evaluate=async(c,source)=>source.id==='a'?evaluate(c,source):null;
  t.deps.ledger.post=async event=>{events.push(structuredClone(event));return post.call(t.deps.ledger,event);};
  const result=await runLedgerSync(cutoff?'bounded':'manual',initialState(['EXP-16'],false,undefined,undefined,cutoff),t.deps);
  assert.equal(result.stats.errors,0);assert.equal(t.calls.posts,1);assert.equal(relatedCalls,cutoff?0:1);
  executions.push(events);
 }
 assert.deepEqual(executions[0],executions[1]);
});

test('empty bounded owner query never scans historical parents',async()=>{
 const t=setup({records:[]});t.deps.client.queryRecords=async()=>{throw Error('Unexpected historical query');};
 const result=await runLedgerSync('bounded-empty',initialState(['EXP-16'],false,undefined,undefined,'2026-11-17T06:00:00.000Z'),t.deps);
 assert.equal(result.done,true);assert.equal(result.stats.errors,0);assert.equal(t.calls.queries.length,1);assert.equal(t.calls.posts,0);assert.equal(t.calls.prepared.length,0);
});

test('bounded owner pagination checkpoints the owner offset before any posting',async()=>{
 const t=setup({records:['a','b'],offsetPage:true}),query=t.deps.client.queryIds,cutoff='2026-11-17T06:00:00.000Z';let interrupted=false;
 t.deps.client.queryRecords=async()=>{throw Error('Unexpected historical query');};
 t.deps.client.queryIds=async(...args)=>{if(args[2]==='next'&&!interrupted){interrupted=true;throw new BudgetExceeded('Pause owner pagination');}return query(...args);};
 let result=await runLedgerSync('bounded-pages',initialState(['EXP-16'],false,undefined,undefined,cutoff),t.deps,1);
 assert.equal(result.paused,true);assert.equal(t.calls.posts,0);assert.equal(t.jobs.get('bounded-pages').state.phase,'discover');assert.equal(t.jobs.get('bounded-pages').state.offset,'next');
 result=await runLedgerSync('bounded-pages',initialState(['EXP-16'],false,undefined,undefined,cutoff),t.deps,1);
 assert.equal(result.done,false);assert.equal(t.calls.posts,1);assert.deepEqual(t.calls.queries.map(q=>q.offset),[null,'next']);assert(t.calls.queries.every(q=>q.table===P&&q.updates===0));
 result=await runLedgerSync('bounded-pages',initialState(['EXP-16'],false,undefined,undefined,cutoff),t.deps,1);
 assert.equal(result.done,true);assert.equal(result.stats.errors,0);assert.equal(t.calls.posts,2);assert.equal(t.calls.queries.length,2);
});

test('existing creation-bounded related snapshots keep their table offsets and IDs on resume',async()=>{
 for(const phase of ['related','discover']){
  const t=setup(),state=initialState(['EXP-16'],false,undefined,undefined,'2026-11-17T06:00:00.000Z'),query=t.deps.client.queryIds;let relatedCalls=0;
  state.phase=phase;state.offset=phase==='related'?'parent-next':null;state.relatedIds=phase==='discover'?['a']:[];
  t.deps.client.queryRecords=async(table,formula,fields,offset)=>{relatedCalls++;assert.equal(table,'tbldQXuqNEp8G5pfs');assert.equal(offset,'parent-next');return{records:[{value(){return[{id:'a'}]}}],offset:null};};
  t.deps.client.queryIds=async(table,formula,offset)=>{assert(formula.includes('RECORD_ID()="a"'));return query(table,formula,offset);};
  const result=await runLedgerSync('old-snapshot-'+phase,state,t.deps);
  assert.equal(result.done,true);assert.equal(result.stats.errors,0);assert.equal(t.calls.posts,1);assert.equal(relatedCalls,phase==='related'?1:0);
 }
});

test('sync telemetry queues one final source/category outcome after posting and records safe failures',async()=>{
 const t=setup({records:['bad','good']}),evaluate=t.deps.evaluate;
 t.deps.evaluate=(category,source)=>{if(source.id==='bad')throw Error('Database password=private-token@example.test');return evaluate(category,source);};
 const result=await runLedgerSync('attempts',initialState(['PAY-09'],false),t.deps);
 assert.equal(result.stats.posted,1);const attempts=t.jobs.get('attempts').attempts;assert.equal(attempts.length,2);assert.deepEqual(attempts.map(a=>[a.sourceRecordId,a.outcome]),[['bad','failed'],['good','succeeded']]);
 assert(attempts.every(a=>a.ruleCode==='PAY-09'&&a.sourceTable===P&&Number.isFinite(Date.parse(a.occurredAt))));
 assert(!attempts[0].error.includes('private-token'));assert.equal(attempts[1].error,null);
});
test('no-write runs, skipped sources and budget resumptions never create attempt telemetry',async()=>{
 const dry=setup();await runLedgerSync('dry-attempts',initialState(['PAY-09'],true),dry.deps);assert.equal(dry.jobs.get('dry-attempts').attempts,undefined);
 const zero=setup();zero.deps.evaluate=async()=>null;await runLedgerSync('zero-attempts',initialState(['PAY-09'],false),zero.deps);assert.equal(zero.jobs.get('zero-attempts').attempts,undefined);
 const budget=setup();budget.deps.client.requireWritebackBudget=()=>{throw new BudgetExceeded('Wait for next invocation');};await runLedgerSync('budget-attempts',initialState(['PAY-09'],false),budget.deps);assert.equal(budget.jobs.get('budget-attempts').attempts,undefined);
});
test('period review outcomes remain pending rather than successful posting attempts',async()=>{
 const t=setup();t.deps.ledger.post=async()=>({status:'pending_review',requestId:'review',postedCount:0,duplicateCount:0});
 const result=await runLedgerSync('review-attempts',initialState(['PAY-09'],false),t.deps);
 assert.equal(result.stats.posted,0);assert.equal(t.jobs.get('review-attempts').attempts[0].outcome,'pending');
});

test('daily sync skips empty groups and keeps exact filters for nonempty or rejected groups', async () => {
 const clock = new Date().toISOString().slice(0,10);
 const range = {from:clock,to:clock};
 for (const outcome of ["empty","match","rejected"]) {
  const empty = outcome === "empty";
  const t = setup(), originalQuery = t.deps.client.queryIds, groupQueries = [];
  t.deps.client.queryIds = async (table, formula, offset, maxRecords) => {
   if (maxRecords !== 1) return originalQuery.call(t.deps.client,table,formula,offset);
   groupQueries.push(formula);
   if (outcome === 'rejected') throw Error('Airtable GET failed (422): invalid formula');
   return {ids:empty?[]:['a'],offset:null};
  };
  const result = await runLedgerSync('daily-group',initialState(['EXP-02','EXP-14'],false,undefined,range,clock+'T00:00:00.000Z'),t.deps);
  assert.equal(groupQueries.length,1);
  assert.match(groupQueries[0], /CREATED_TIME/);
  for (const code of ['EXP-02','EXP-14']) assert(groupQueries[0].includes(JSON.stringify('"main:'+code+'"')));
  assert.equal(result.skippedDiscovery,empty?2:0);
  assert.equal(t.calls.queries.length,empty?0:2);
  assert.equal(t.calls.posts,empty?0:2);
  assert.equal(result.stats.errors,0);
  assert.equal(result.done,true);
 }
});

test('isolated history checks branch journals and ignores FIN posting markers without rewriting them', async () => {
 const t = setup();
 t.deps.client.ignorePostingMarkers = true;
 t.metadata.set('a',[{rule:'EXP-14',id:'staging-journal'}]);
 const target = {tableId:P,recordId:'rec'+'I'.repeat(14)};
 const result = await runLedgerSync('isolated-history',initialState(['EXP-14'],false,target),t.deps);
 assert.equal(result.stats.existing,1);
 assert.equal(result.stats.posted,0);
 assert.equal(result.stats.errors,0);
 assert.equal(t.calls.updates.length,0);
 const formula=candidateFormula(CATEGORIES.find(c=>c.code==='EXP-14'),t.deps.client);
 assert(!formula.includes(F.reference));
 assert(formula.includes(F.reverse));
 assert(formula.includes(F.reverseDate));
 assert(formula.includes(PF.sent));
});

test('scheduled discovery uses accounting dates on payment owners regardless of creation time', async () => {
 const t=setup();
 t.deps.client.queryRecords=async()=>{throw Error('Daily payment discovery must use its owner date');};
 const day=new Date().toISOString().slice(0,10);
 const result=await runLedgerSync('scheduled:'+day,initialState(['EXP-14'],true,undefined,{from:day,to:day}),t.deps);
 assert.equal(result.stats.matched,1);
 assert.match(t.calls.queries[0].formula,/DATETIME_PARSE/);
 assert(!t.calls.queries[0].formula.includes('CREATED_TIME'));
});

test('repost requests require an enabled gate, exactly one source and rule, and a stable retry ID', async () => {
 const env={databaseUrl:'db',airtableToken:'token',webhookSecret:'secret',repostEnabled:true};
 const source={tableId:'tbldQXuqNEp8G5pfs',recordId:'rec'+'R'.repeat(14)};
 const cycle='c9dc02b5-ce56-4b33-9607-30642f6bc290';
 const request=body=>new Request('https://example.test',{method:'POST',headers:{'x-ledger-secret':'secret'},body:JSON.stringify(body)});
 const body={source,categoryCodes:['EXP-01'],dryRun:false,repostId:cycle,runKey:cycle};
 const execute=async ({state})=>{assert.equal(state.repostId,cycle);assert.deepEqual(state.source,source);return {done:false};};
 assert.equal((await handleDailyRequest(request(body),{...env,repostEnabled:false},execute)).status,409);
 assert.equal((await handleDailyRequest(request({...body,runKey:'different'}),env,execute)).status,400);
 assert.equal((await handleDailyRequest(request({...body,source:undefined}),env,execute)).status,400);
 assert.equal((await handleDailyRequest(request({...body,categoryCodes:['EXP-14']}),env,execute)).status,400);
 const response=await handleDailyRequest(request(body),env,execute);
 assert.equal(response.status,200);
 assert.equal((await response.json()).requestForResume.repostId,cycle);
});

test('the Airtable queue accepts only invoices and loans and never invokes the posting worker', async () => {
 const env={databaseUrl:'db',airtableToken:'token',webhookSecret:'secret',repostEnabled:true};
 const makeRequest=body=>new Request('https://example.test/ledger-daily',{
  method:'POST',headers:{'x-ledger-secret':'secret'},body:JSON.stringify(body),
 });
 const recordId='rec00000000000001';
 const execute=async()=>assert.fail('Queue should never post');
 const enqueue=async source=>[{id:source.recordId,ruleCode:'EXP-01',repostOn:'2026-11-20'}];
 const body=tableId=>({enqueueRepost:true,source:{tableId,recordId}});
 for(const table of ['tbldQXuqNEp8G5pfs','tblzYDob4qF6Kha8u']){
  const res=await handleDailyRequest(makeRequest(body(table)),env,execute,undefined,undefined,enqueue);
  assert.equal(res.status,202);
  assert.equal((await res.json()).repostOn,'2026-11-20');
 }
 assert.equal((await handleDailyRequest(makeRequest(body('tblR61NG9i0giid28')),env,execute,undefined,undefined,enqueue)).status,400);
 const invoice=makeRequest(body('tbldQXuqNEp8G5pfs'));
 assert.equal((await handleDailyRequest(invoice,env,execute,undefined,undefined,async()=>[])).status,409);
});

test('receipt discovery merges paginated candidates in date and record ID order', async()=>{
 const t=setup(), records=['recZ0000000000000','recB0000000000000','recA0000000000000'];
 t.deps.client.queryRecords=async()=>({records:[],offset:null});
 t.deps.client.queryIds=async(_table,_formula,offset,_limit,_sort,dateField)=>{
  assert.equal(dateField,PF.date);
  return offset ? {ids:records.slice(1),dates:{[records[1]]:'2026-11-01',[records[2]]:'2026-11-01'},offset:null} :
   {ids:[records[0]],dates:{[records[0]]:'2026-11-02'},offset:'next'};
 };
 const result=await runLedgerSync('scheduled:receipt-order-test',initialState(['INV-16'],false,undefined,{from:'2026-11-01',to:'2026-11-30'}),t.deps);
 assert.equal(result.stats.errors,0);
 assert.deepEqual(t.calls.prepared.flat(),[records[2],records[1],records[0]]);
});

test('the scheduled adjustment reads old flagged invoices and advances the snapshot after posting', async () => {
  const t = setup();
  const id = 'rec00000000000001';
  const snapshotId = 'fldIQUSA3CtINvcs1', flagId = 'fldO3NIp5kPjP9kyy';
  const tableId = expenseWorkerFields.TABLES.invoices, amountId = expenseWorkerFields.INVOICE_FIELDS.amount;
  let snapshot = 1000;
  const calls = [];
  t.deps.client.queryIds = async (table, formula) => {
    const adjustmentQuery = formula === '{' + flagId + '}=1';
    if (adjustmentQuery) assert.equal(table, tableId);
    return { ids: adjustmentQuery ? [id] : [], offset: null };
  };
  t.deps.client.readRecord = async () => ({
    id, value: field => ({ [snapshotId]: snapshot, [amountId]: 1200, [flagId]: Number(snapshot !== 1200) })[field] ?? null,
  });
  t.deps.evaluate = async (category) => ({
    eventType: 'created', source: { tableId, recordId: id }, invoiceRecordId: id,
    entryDate: '2026-01-05', categories: [{ ruleCode: category.code, postings: [{ amount: '1200.00' }] }],
  });
  t.deps.ledger.adjustInvoiceAmount = async (event, baseline, target) => {
    calls.push(['post', event.source.recordId, baseline, target]);
    return 1;
  };
  t.deps.client.update = async (table, records) => {
    assert.equal(table, tableId);
    assert.deepEqual(records, [{ id, fields: { [snapshotId]: 1200 } }]);
    calls.push(['snapshot']);
    snapshot = 1200;
  };
  const state = initialState(['EXP-01'], false, undefined, { from: '2026-11-17', to: '2026-12-02' });
  const result = await runLedgerSync('scheduled:invoice-amount-test', state, t.deps);
  assert.equal(result.done, true);
  assert.equal(result.stats.posted, 1);
  assert.equal(result.stats.errors, 0);
  assert.deepEqual(calls, [['post', id, '1000.00', '1200.00'], ['snapshot']]);
});

test('the scheduled adjustment reads old flagged card statement payments and advances the snapshot after posting', async () => {
  const t = setup();
  const id = 'rec00000000000001';
  const snapshotId = 'fld4AFbT2TYCcP1Fn', flagId = 'fldqFxmVmcIpSXCVl';
  const tableId = expenseWorkerFields.TABLES.payments, amountId = expenseWorkerFields.PAYMENT_FIELDS.amount;
  let snapshot = 1000;
  const calls = [];
  t.deps.client.queryIds = async (table, formula) => {
    const adjustmentQuery = formula === '{' + flagId + '}=1';
    if (adjustmentQuery) assert.equal(table, tableId);
    return { ids: adjustmentQuery ? [id] : [], offset: null };
  };
  t.deps.client.readRecord = async () => ({
    id, value: field => ({ [snapshotId]: snapshot, [amountId]: 1200, [flagId]: Number(snapshot !== 1200) })[field] ?? null,
  });
  t.deps.evaluate = async (category) => ({
    eventType: 'sent', source: { tableId, recordId: id }, paymentRecordId: id,
    entryDate: '2026-01-05', categories: [{ ruleCode: category.code, postings: [{ amount: '1200.00' }] }],
  });
  t.deps.ledger.adjustPaymentAmount = async (event, baseline, target) => {
    calls.push(['post', event.source.recordId, baseline, target]);
    return 1;
  };
  t.deps.client.update = async (table, records) => {
    assert.equal(table, tableId);
    assert.deepEqual(records, [{ id, fields: { [snapshotId]: 1200 } }]);
    calls.push(['snapshot']);
    snapshot = 1200;
  };
  const state = initialState(['PAY-09'], false, undefined, { from: '2026-11-17', to: '2026-12-02' });
  const result = await runLedgerSync('scheduled:payment-amount-test', state, t.deps);
  assert.equal(result.done, true);
  assert.equal(result.stats.posted, 1);
  assert.equal(result.stats.errors, 0);
  assert.deepEqual(calls, [['post', id, '1000.00', '1200.00'], ['snapshot']]);
});

test('an amount review is recorded, refreshed without a duplicate, and removed when a source matches its snapshot again', async () => {
  const { deps, metadata, calls } = setup({ records: [] });
  const id = 'rec00000000000001', tableId = expenseWorkerFields.TABLES.invoices;
  const flag = 'fldO3NIp5kPjP9kyy', snapshot = 'fldIQUSA3CtINvcs1', amount = expenseWorkerFields.INVOICE_FIELDS.amount;
  const openReviews = new Map();
  let current = 1200;
  let saved = 1000;
  metadata.set(id, [{ rule: 'EXP-01', key: '', datetime: '2026-01-05', id: 'original' }]);
  deps.ledger.listAmountReviews = async () => [...openReviews.keys()];
  deps.runs.save = async job => {
    for (const item of job.amountReviews?.splice(0) ?? []) {
      if (item.reason) openReviews.set(item.sourceRecordId, item);
      else openReviews.delete(item.sourceRecordId);
    }
  };
  deps.client.queryIds = async (_table, formula) => ({
    ids: formula === '{' + flag + '}=1' && saved !== null && current !== saved ? [id] : [], offset: null,
  });
  deps.client.readRecord = async () => ({
    id, value: field => ({ [snapshot]: saved, [amount]: current, [flag]: Number(saved !== null && current !== saved) })[field] ?? null,
  });
  deps.evaluate = async category => ({
    eventType: 'created', source: { tableId, recordId: id }, invoiceRecordId: id,
    entryDate: '2026-01-05', categories: [{ ruleCode: category.code, postings: [{ amount: '1200.00' }] }],
  });
  deps.ledger.adjustInvoiceAmount = async () => { throw new Error('Posted accounts, branch, or source allocations changed.'); };
  for (const day of ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']) {
    if (day.endsWith('04')) saved = null;
    if (day.endsWith('05')) saved = current = 1000;
    const state = initialState(['EXP-01'], false, undefined, { from: '2026-11-17', to: day });
    const result = await runLedgerSync('scheduled:review-test:' + day, state, deps);
    assert.equal(result.stats.errors, Number(current !== 1000));
    assert.equal(openReviews.size, Number(current !== 1000));
    if (current !== 1000) assert.deepEqual(openReviews.get(id), {
      sourceTable: tableId, sourceRecordId: id, ruleCode: 'EXP-01',
      reason: saved === null ? 'The Airtable snapshot does not match a verified current amount.' :
        'Posted accounts, branch, or source allocations changed.',
    });
  }
  assert.deepEqual(calls.updates, []);
});

test('recovers a committed writeback after the source returns to the old snapshot', async () => {
  const { deps } = setup({ records: [] });
  const id = 'rec00000000000001', tableId = expenseWorkerFields.TABLES.invoices;
  const snapshotField = 'fldIQUSA3CtINvcs1', flag = 'fldO3NIp5kPjP9kyy';
  const amount = expenseWorkerFields.INVOICE_FIELDS.amount;
  let snapshot = 1000;
  let pending = { revision: 'first', amount: '1200.00' };
  const calls = [];
  deps.ledger.listAmountWritebacks = async () => [id];
  deps.ledger.amountWriteback = async () => pending;
  deps.ledger.syncLinks = async () => { calls.push('links'); return []; };
  deps.ledger.finishAmountWriteback = async (_table, _id, revision) => {
    assert.equal(revision, pending.revision);
    calls.push('clear-' + revision);
    pending = undefined;
  };
  deps.client.readRecord = async () => ({
    id, value: field => ({ [snapshotField]: snapshot, [amount]: 1000, [flag]: Number(snapshot !== 1000) })[field] ?? null,
  });
  deps.client.update = async (_table, rows) => {
    snapshot = rows[0].fields[snapshotField];
    calls.push(snapshot);
  };
  deps.evaluate = async category => ({
    eventType: 'created', source: { tableId, recordId: id }, invoiceRecordId: id, entryDate: '2026-01-05',
    categories: [{ ruleCode: category.code, postings: [{ amount: '1000.00' }] }],
  });
  deps.ledger.adjustInvoiceAmount = async (_event, before, after) => {
    assert.equal(before, '1200.00');
    pending = { revision: 'second', amount: after };
    calls.push('delta');
    return 1;
  };
  const state = initialState(['EXP-01'], false, undefined, { from: '2026-11-17', to: '2026-12-02' });
  const result = await runLedgerSync('scheduled:amount-back-to-baseline', state, deps);
  assert.equal(result.stats.errors, 0);
  assert.equal(result.stats.posted, 1);
  assert.deepEqual(calls, ['links', 1200, 'clear-first', 'delta', 1000, 'clear-second']);
  assert.equal(pending, undefined);
});

test('a flagged product invoice replays the gross posting and leaves linked batches for review', async () => {
  const id = 'rec00000000000003';
  const snapshotField = 'fldIQUSA3CtINvcs1', flag = 'fldO3NIp5kPjP9kyy', amount = 'fldm5nXoW7MrwjkhW';
  for (const linked of [false, true]) {
    const t = setup();
    const calls = [];
    let snapshot = 8340.20, override;
    t.deps.client.queryIds = async (_table, formula) => ({ ids: formula === '{'+flag+'}=1' ? [id] : [], offset: null });
    t.deps.client.readRecord = async () => ({
      id, text: () => 'AP',
      value: field => ({ [snapshotField]: snapshot, [flag]: 1, [amount]: override ?? 8256.80,
        fldeNFOgl9OBHPlNm: linked ? [{id:'rec00000000000004'}] : [] })[field] ?? null,
    });
    t.deps.client.withAmount = async (_source, field, value, replay) => {
      assert.equal(field, amount);
      override = value;
      try { return await replay(); } finally { override = undefined; }
    };
    t.deps.evaluate = async (category, record) => ({
      eventType: 'created', entryDate: '2026-11-30',
      source: { tableId: category.tableId, recordId: id },
      categories: [{ ruleCode: category.code, postings: [{ amount: (record.value(amount) + 83.40).toFixed(2) }] }],
    });
    t.deps.ledger.adjustInvoiceAmount = async () => { throw new Error('Unexpected whole-amount adjustment'); };
    t.deps.ledger.adjustEvaluatedAmount = async (previous, desired) => {
      calls.push([previous.categories[0].postings[0].amount, desired.categories[0].postings[0].amount]);
      return 0;
    };
    t.deps.client.update = async (_table, records) => { snapshot = records[0].fields[snapshotField]; };
    const state = initialState(['EXP-15'], false, undefined, { from: '2026-11-17', to: '2026-12-02' });
    const result = await runLedgerSync('scheduled:split-invoice-test', state, t.deps);
    assert.equal(result.stats.posted, 0);
    assert.equal(result.stats.errors, Number(linked));
    assert.deepEqual(calls, linked ? [] : [['8423.60', '8340.20']]);
    assert.equal(snapshot, linked ? 8340.20 : 8256.80);
  }
});

test('a standalone deposit amount can replay its original rule before any settlement', async () => {
  const t = setup({ records: [] });
  const id = 'rec00000000000004', snapshotField = 'fldIQUSA3CtINvcs1';
  const flag = 'fldO3NIp5kPjP9kyy', amount = expenseWorkerFields.INVOICE_FIELDS.amount;
  let snapshot = 1000, evaluatedAmount = 1200;
  t.deps.client.queryIds = async (_table, formula) => ({ ids: formula === '{'+flag+'}=1' ? [id] : [], offset: null });
  t.deps.client.readRecord = async () => ({
    id, value: field => ({ [snapshotField]: snapshot, [flag]: 1, [amount]: evaluatedAmount })[field] ?? null,
  });
  t.deps.client.withAmount = async (_source, field, value, replay) => {
    assert.equal(field, amount);
    evaluatedAmount = value;
    try { return await replay(); } finally { evaluatedAmount = 1200; }
  };
  t.deps.evaluate = async (category, record) => ({
    eventType: 'entry_requested', entryDate: '2026-01-01',
    source: { tableId: category.tableId, recordId: record.id },
    categories: [{ ruleCode: category.code, postings: [{ amount: record.value(amount).toFixed(2) }] }],
  });
  t.deps.ledger.adjustInvoiceAmount = async () => { throw new Error('Unexpected whole-amount adjustment'); };
  t.deps.ledger.adjustEvaluatedAmount = async (before, after, target) => {
    assert.equal(before.categories[0].ruleCode, 'INV-12');
    assert.equal(before.categories[0].postings[0].amount, '1000.00');
    assert.equal(after.categories[0].postings[0].amount, '1200.00');
    assert.equal(target, '1200.00');
    return 1;
  };
  t.deps.client.update = async (_table, rows) => { snapshot = rows[0].fields[snapshotField]; };
  const state = initialState(['INV-12'], false, undefined, { from: '2026-11-17', to: '2026-12-02' });
  const result = await runLedgerSync('scheduled:deposit-amount-test', state, t.deps);
  assert.equal(result.stats.errors, 0);
  assert.equal(result.stats.posted, 1);
  assert.equal(snapshot, 1200);
});

test('the nightly run discovers the depreciation snapshot fields and reuses its posting rule', async () => {
  const { deps } = setup({ records: [] });
  const table = depreciationFields.TABLE, id = 'rec00000000000005';
  const snapshotField = 'depreciation-snapshot', flag = 'depreciation-flag', amount = depreciationFields.FIELDS.amount;
  let snapshot = 100, value = 120;
  deps.client.table = tableId => {
    assert.equal(tableId, table);
    return { fields: [
      {id: snapshotField, name: 'Ledger Amount Snapshot', type: 'currency'},
      {id: flag, name: 'Needs Ledger Amount Adjustment', type: 'formula'},
    ] };
  };
  deps.client.queryIds = async (tableId, formula) => ({
    ids: tableId === table && formula === '{'+flag+'}=1' ? [id] : [], offset: null,
  });
  deps.client.readRecord = async () => ({
    id, value: field => ({ [snapshotField]: snapshot, [flag]: Number(snapshot !== value), [amount]: value })[field] ?? null,
  });
  deps.client.withAmount = async (_source, _field, prior, replay) => {
    value = prior;
    try { return await replay(); } finally { value = 120; }
  };
  deps.evaluate = async (category, record) => ({
    source: {tableId: table, recordId: record.id}, eventType: 'created', entryDate: '2026-02-01',
    categories: [{ ruleCode: category.code, postings: [{ amount: record.value(amount).toFixed(2) }] }],
  });
  deps.ledger.adjustEvaluatedAmount = async (before, after, target) => {
    assert.equal(before.categories[0].postings[0].amount, '100.00');
    assert.equal(after.categories[0].ruleCode, 'EXP-10');
    assert.equal(target, '120.00');
    return 1;
  };
  deps.client.update = async (_table, rows) => { snapshot = rows[0].fields[snapshotField]; };
  const state = initialState(['EXP-10'], false, undefined, { from: '2026-11-17', to: '2026-12-02' });
  const result = await runLedgerSync('scheduled:depreciation-amount-test', state, deps);
  assert.equal(result.stats.errors, 0);
  assert.equal(result.stats.posted, 1);
  assert.equal(snapshot, 120);
});

test('a mixed cash payment replays all matched rules before and after the change', async () => {
  const { deps } = setup({ records: [] });
  const id = 'rec00000000000006', snapshotId = 'fld4AFbT2TYCcP1Fn', flag = 'fldqFxmVmcIpSXCVl';
  let snapshot = 100, value = 80;
  deps.client.queryIds = async (_table, formula) => ({ ids: formula === '{'+flag+'}=1' ? [id] : [], offset: null });
  deps.client.readRecord = async () => ({
    id, value: field => ({ [snapshotId]: snapshot, [flag]: Number(snapshot !== value), [PF.amount]: value })[field] ?? null,
  });
  deps.client.withAmount = async (_source, field, before, replay) => {
    assert.equal(field, PF.amount);
    value = before;
    try { return await replay(); } finally { value = 80; }
  };
  deps.evaluate = async (category, source) => ({
    source: {tableId: P, recordId: source.id}, paymentRecordId: id, eventType: 'sent', entryDate: '2026-02-01',
    categories: [{ ruleCode: category.code, postings: [{ amount: (source.value(PF.amount) * (category.code === 'EXP-14' ? .6 : .4)).toFixed(2) }] }],
  });
  deps.ledger.adjustPaymentAmount = async () => { throw new Error('Expected an atomic cash batch delta'); };
  deps.ledger.adjustCashPayment = async (before, after, baseline, target) => {
    assert.deepEqual(before.map(e => e.categories[0].postings[0].amount), ['60.00','40.00']);
    assert.deepEqual(after.map(e => e.categories[0].postings[0].amount), ['48.00','32.00']);
    assert.equal(baseline, '100.00');
    assert.equal(target, '80.00');
    return 2;
  };
  deps.client.update = async (_table, rows) => { snapshot = rows[0].fields[snapshotId]; };
  const state = initialState(['EXP-14','EXP-16'], false, undefined, { from: '2026-11-17', to: '2026-12-02' });
  const result = await runLedgerSync('scheduled:mixed-payment-amount-test', state, deps);
  assert.equal(result.stats.errors, 0);
  assert.equal(result.stats.posted, 2);
  assert.equal(snapshot, 80);
});

test('an AP invoice adjustment verifies linked cash at its current amount', async () => {
  const { deps } = setup({ records: [] });
  const invoices = expenseWorkerFields.TABLES.invoices;
  const invoice = expenseWorkerFields.INVOICE_FIELDS;
  const id = 'rec00000000000007', linkedId = 'rec00000000000008';
  const snapshotField = 'fldIQUSA3CtINvcs1', flag = 'fldO3NIp5kPjP9kyy';
  let snapshot = 1000, value = 1200, verified = false;
  deps.client.queryIds = async (_table, formula) => ({
    ids: formula === '{'+flag+'}=1' ? [id] : [], offset: null,
  });
  deps.client.readRecord = async () => ({
    id, text: field => field === invoice.type ? 'AP' : '', value: field => ({
      [snapshotField]: snapshot, [flag]: Number(snapshot !== value), [invoice.type]: {name: 'AP'},
      [invoice.amount]: value, [invoice.payments]: [{id: linkedId}],
    })[field] ?? null,
  });
  deps.client.readRecords = async (table, ids, fields) => {
    assert.equal(table, P);
    assert.deepEqual(ids, [linkedId]);
    assert(fields.includes(PF.date));
    return [{id: linkedId, value: field => ({[PF.amount]: 600, [PF.date]: '2026-12-18'})[field] ?? null}];
  };
  deps.client.withAmount = async (_source, _field, prior, replay) => {
    value = prior;
    try { return await replay(); } finally { value = 1200; }
  };
  deps.evaluate = async (category, source) => ({
    source: {tableId: category.tableId, recordId: source.id},
    eventType: category.eventType, entryDate: '2026-02-01',
    categories: [{ruleCode: category.code, postings: [{
      amount: source.value(category.tableId === invoices ? invoice.amount : PF.amount).toFixed(2),
    }]}],
  });
  deps.ledger.adjustInvoiceAmount = async () => { throw new Error('Expected a verified linked payment'); };
  deps.ledger.adjustEvaluatedAmount = async (before, after, target, checks) => {
    assert.equal(before.categories[0].postings[0].amount, '1000.00');
    assert.equal(after.categories[0].postings[0].amount, '1200.00');
    assert.equal(target, '1200.00');
    assert.deepEqual(checks.map(check => [check.source.recordId, check.amount, check.date, check.events[0].categories[0].ruleCode]),
      [[linkedId, '600.00', '2026-12-18', 'EXP-16']]);
    verified = true;
    return 1;
  };
  deps.client.update = async (_table, rows) => { snapshot = rows[0].fields[snapshotField]; };
  const state = initialState(['EXP-15','EXP-16'], false, undefined, { from: '2026-11-17', to: '2026-12-02' });
  const result = await runLedgerSync('scheduled:ap-invoice-with-payment', state, deps);
  assert.equal(result.stats.errors, 0);
  assert.equal(result.stats.posted, 1);
  assert.equal(snapshot, 1200);
  assert(verified);
});

test('regular posting passes the evaluated source amount to the shared journal writeback', async () => {
  const id = 'rec00000000000009';
  const { deps, calls } = setup({ records: [id] });
  deps.client.readRecord = async () => ({
    id, value: field => ({[PF.sent]:true, [PF.amount]:100})[field] ?? null,
  });
  deps.ledger.post = async (event, sourceAmount) => {
    assert.equal(event.source.recordId, id);
    assert.equal(sourceAmount, 100);
    calls.posts++;
    return {postedCount:1,duplicateCount:0};
  };
  const result = await runLedgerSync('shared-amount-writeback', initialState(['EXP-14'], false, {tableId:P, recordId:id}), deps);
  assert.equal(result.stats.errors, 0);
  assert.equal(calls.posts, 1);
  assert.equal(calls.updates.length, 0);
});

test('targeted AR adjustments replay the linked receipt and hold an overpayment', async () => {
  const {TABLES: T, INVOICE_FIELDS: I, PAYMENT_FIELDS: R, ACCOUNT_FIELDS: A} = invoiceWorkerFields;
  const invoiceId = 'rec00000000000201', paymentId = 'rec00000000000202', bankId = 'rec00000000000203';
  const otherId = 'rec00000000000204';
  const amountFlag = 'fldO3NIp5kPjP9kyy', snapshot = 'fldIQUSA3CtINvcs1';
  const day = '2026-12-07';
  const record = (id, fields) => ({id, name: id, value: field => fields[field] ?? null, text: field => String(fields[field] ?? '')});

  for (const [kind, rule, receiptRule, amount] of [
    ['Deposit Invoice', 'INV-12', 'INV-13', 80],
    ['Full Invoice', 'INV-15', 'INV-16', 80],
    ['Full Invoice', 'INV-15', 'INV-16', 70],
  ]) {
    const {deps, calls} = setup({records: []});
    const records = new Map([
      [invoiceId, record(invoiceId, {[I.type]: 'AR', [I.kind]: kind, [I.vendorTypeAR]: 'AR - Product',
        [I.date]: day, [I.amount]: amount, [I.paymentProportion]: 1, [I.payments]: [{id: paymentId}],
        [amountFlag]: 1, [snapshot]: 100})],
      [paymentId, record(paymentId, {[R.date]: day, [R.amount]: 80, [R.sent]: true, [R.recordType]: 'Regular Payment',
        [R.invoices]: [{id: invoiceId}], [R.accounts]: [{id: bankId}]})],
      [bankId, record(bankId, {[A.number]: '112.300'})],
    ]);
    deps.client.queryIds = async (table, formula) => ({
      ids: table === T.invoices && formula.includes('{'+amountFlag+'}=1') ? [invoiceId, otherId] : [],
      offset: null,
    });
    deps.client.readRecord = async (_table, id) => {
      assert.notEqual(id, otherId);
      return records.get(id);
    };
    deps.client.readRecords = async (table, ids) => Promise.all(ids.map(id => deps.client.readRecord(table, id)));
    deps.evaluate = createCategoryEvaluator(deps.client);
    deps.ledger.adjustEvaluatedAmount = async () => assert.fail('Expected the posted journal comparison');
    let writerCalls = 0;
    deps.ledger.adjustPostedAmount = async (owner, _events, rules, baseline, target, checks) => {
      assert.deepEqual([owner.recordId, rules, baseline, target], [invoiceId, [rule], '100.00', '80.00']);
      const [check] = checks;
      const [credit] = check.events[0].categories;
      assert.deepEqual([check.source.recordId, check.amount, credit.ruleCode], [paymentId, '80.00', receiptRule]);
      assert.deepEqual(credit.postings.map(posting => [posting.debitAccount.number, posting.creditAccount.number, posting.amount]),
        [['112.300', '121.100', '80.00']]);
      assert.equal(receiptRule !== 'INV-16' || check.events[0].customerSettlement.receivables[0].openCents === 8000, true);
      writerCalls++;
      return 1;
    };
    const result = await runLedgerSync('target-ar-change-'+rule+'-'+amount, initialState([rule], false,
      {tableId: T.invoices, recordId: invoiceId}, {from: day, to: day}), deps);
    assert.equal(result.done, true);
    assert.equal(writerCalls, amount === 80 ? 1 : 0);
    assert.equal(result.stats.errors, amount === 80 ? 0 : 1);
    assert.deepEqual(calls.updates.map(row => [row.id, row.fields[snapshot]]), amount === 80 ? [[invoiceId, 80]] : []);
  }
});

test('a dirty invoice outside replay coverage is reviewed under its actual posted rule', async () => {
  const id = 'rec00000000000010', table = expenseWorkerFields.TABLES.invoices;
  const flag = 'fldO3NIp5kPjP9kyy', snapshot = 'fldIQUSA3CtINvcs1';
  const { deps, jobs, metadata, calls } = setup({records: []});
  metadata.set(id, [{rule: 'PAY-28', key: '', datetime: '2026-02-01T00:00:00Z', id: 'credit-journal'}]);
  deps.client.queryIds = async (_table, formula) => ({ids: formula === `{${flag}}=1` ? [id] : [], offset: null});
  deps.client.readRecord = async () => ({id, value: field => ({
    [flag]: 1, [snapshot]: -100, [expenseWorkerFields.INVOICE_FIELDS.amount]: -120,
  })[field] ?? null});
  deps.ledger.adjustInvoiceAmount = async () => { throw Error('Unsupported credit must not post'); };
  deps.evaluate = async () => null;
  const key = 'scheduled:review-posted-rule';
  const state = initialState(['EXP-01', 'PAY-28'], false, undefined, {from: '2026-11-17', to: '2026-12-02'});
  const result = await runLedgerSync(key, state, deps);
  assert.equal(result.stats.errors, 1);
  assert.equal(result.errors[0].category, 'PAY-28');
  assert.deepEqual(jobs.get(key).attempts.map(attempt => [attempt.ruleCode, attempt.sourceTable, attempt.outcome]),
    [['PAY-28', table, 'failed']]);
  assert.equal(calls.updates.length, 0);
  assert.equal(calls.posts, 0);
});

test('invoice line replay uses its signed snapshot even after the parent is paid', async () => {
  const { TABLES, LINE_FIELDS, INVOICE_FIELDS } = paymentSentFields;
  const { lines, invoices } = TABLES;
  const id = 'rec00000000000011', invoiceId = 'rec00000000000012';
  for (const status of ['Unpaid', 'Partially Paid', 'Fully Paid', 'With credit', 'Cancelled']) {
    const { deps, calls } = setup({records: []});
    let amount = -75, saved = -60, posted = 0;
    const fields = [{id: 'snapshot', name: 'Ledger Amount Snapshot', type: 'currency'},
      {id: 'flag', name: 'Needs Ledger Amount Adjustment', type: 'formula'}];
    deps.client.table = table => ({fields: table === lines ? fields : []});
    deps.client.queryRecords = async () => ({records: [], offset: null});
    deps.client.queryIds = async (table, formula) => ({
      ids: table === lines && formula === '{flag}=1' ? [id] : [], offset: null,
    });
    const parent = {
      [INVOICE_FIELDS.paymentStatus]: status,
      [expenseWorkerFields.INVOICE_FIELDS.payments]: status.endsWith('Paid') ? [{id: 'rec00000000000013'}] : null,
      [INVOICE_FIELDS.creditsApplied]: status === 'With credit' ? [{id: 'rec00000000000014'}] : null,
      [POSTING_FIELDS[invoices].cancelled]: status === 'Cancelled',
    };
    deps.client.readRecord = async table => table === invoices
      ? {id: invoiceId, value: field => parent[field] ?? null, text: field => parent[field] ?? ''}
      : {id, value: field => ({snapshot: saved, flag: saved !== amount, [LINE_FIELDS.amount]: amount,
        [LINE_FIELDS.invoices]: [{id: invoiceId}]})[field] ?? null};
    deps.client.withAmount = async (_source, _field, prior, evaluate) => {
      amount = prior;
      try { return await evaluate(); } finally { amount = -75; }
    };
    deps.evaluate = async (rule, line) => ({source: {tableId: lines, recordId: id},
      categories: [{ruleCode: rule.code, postings: [{amount: Math.abs(line.value(LINE_FIELDS.amount)).toFixed(2)}]}]});
    deps.ledger.adjustEvaluatedAmount = async (before, after, target) => {
      assert.equal(before.categories[0].postings[0].amount, '60.00');
      assert.equal(after.categories[0].postings[0].amount, '75.00');
      assert.equal(target, '-75.00');
      posted++;
      return 1;
    };
    deps.client.update = async (_table, rows) => { saved = rows[0].fields.snapshot; calls.updates.push(...rows); };
    const result = await runLedgerSync('scheduled:invoice-line', initialState(['EXP-06'], false,
      undefined, {from: '2026-11-17', to: '2026-12-02'}), deps);
    const review = status === 'With credit' || status === 'Cancelled';
    assert.equal(result.stats.errors, review ? 1 : 0);
    assert.equal(posted, review ? 0 : 1);
    assert.equal(saved, review ? -60 : -75);
  }
});

test('a vendor refund edit keeps its signed amount and holds a refund with a linked payment', async () => {
  const id = 'rec00000000000013', invoice = expenseWorkerFields.INVOICE_FIELDS;
  const table = expenseWorkerFields.TABLES.invoices;
  const snapshot = 'fldIQUSA3CtINvcs1', flag = 'fldO3NIp5kPjP9kyy';
  for (const settled of [false, true]) {
    const { deps, calls } = setup({records: []});
    let amount = -110, saved = -85, posted = 0;
    deps.client.queryRecords = async () => ({records: [], offset: null});
    deps.client.queryIds = async (_table, formula) => ({ids: formula === `{${flag}}=1` ? [id] : [], offset: null});
    deps.client.readRecord = async () => ({
      id, text: () => 'AP',
      value: field => ({[flag]: saved !== amount, [snapshot]: saved, [invoice.amount]: amount,
        [invoice.payments]: settled ? [{id: 'rec00000000000014'}] : []})[field] ?? null,
    });
    deps.client.withAmount = async (_source, _field, prior, evaluate) => {
      amount = prior;
      try { return await evaluate(); } finally { amount = -110; }
    };
    deps.evaluate = async (rule, source) => ({source: {tableId: table, recordId: id},
      categories: [{ruleCode: rule.code, postings: [{amount: Math.abs(source.value(invoice.amount)).toFixed(2)}]}]});
    deps.ledger.adjustInvoiceAmount = async () => { throw Error('Refund must use normal rule replay'); };
    deps.ledger.adjustEvaluatedAmount = async (before, after, target) => {
      assert.equal(before.categories[0].postings[0].amount, '85.00');
      assert.equal(after.categories[0].postings[0].amount, '110.00');
      assert.equal(target, '-110.00');
      posted++;
      return 1;
    };
    deps.client.update = async (_table, rows) => { saved = rows[0].fields[snapshot]; calls.updates.push(...rows); };
    const result = await runLedgerSync('scheduled:refund-invoice', initialState(['EXP-32'], false,
      undefined, {from: '2026-11-17', to: '2026-12-02'}), deps);
    assert.equal(result.stats.errors, settled ? 1 : 0);
    assert.equal(posted, settled ? 0 : 1);
    assert.equal(saved, settled ? -85 : -110);
  }
});

test('vendor credit replay requires a negative unused credit with a known application method', async () => {
  const { TABLES, INVOICE_FIELDS, CREDIT_FIELDS } = paymentSentFields;
  const table = TABLES.invoices, id = 'rec00000000000015';
  const snapshot = 'fldIQUSA3CtINvcs1', flag = 'fldO3NIp5kPjP9kyy';
  for (const example of ['unused', 'linked bill', 'cash refund', 'available balance', 'sign flip']) {
    const { deps } = setup({records: []});
    const target = example === 'sign flip' ? 125 : -125;
    const application = example === 'cash refund' ? 'Cash Refund' : 'Credit to Another Order';
    let current = target, lastPosted = -100, posted = 0;
    deps.client.queryRecords = async () => ({records: [], offset: null});
    deps.client.queryIds = async (_table, formula) => ({ids: formula === `{${flag}}=1` ? [id] : [], offset: null});
    deps.client.readRecord = async () => ({
      id, text: field => field === INVOICE_FIELDS.application ? application : 'AP',
      value: field => ({
        [INVOICE_FIELDS.amount]: current,
        [CREDIT_FIELDS.recipientInvoices]: example === 'linked bill' ? [{id: 'rec00000000000016'}] : [],
        [CREDIT_FIELDS.available]: example === 'available balance' ? -50 : 0,
        [snapshot]: lastPosted, [flag]: lastPosted !== current,
      })[field] ?? null,
    });
    deps.client.withAmount = async (_source, _field, prior, evaluate) => {
      current = prior;
      try { return await evaluate(); } finally { current = target; }
    };
    deps.client.update = async (_table, writes) => { lastPosted = writes[0].fields[snapshot]; };
    deps.evaluate = async (rule, record) => ({
      source: {tableId: table, recordId: id},
      categories: [{ruleCode: rule.code, postings: [{amount: Math.abs(record.value(INVOICE_FIELDS.amount)).toFixed(2)}]}],
    });
    deps.ledger.adjustInvoiceAmount = async () => { throw Error('Vendor credit must use normal rule replay'); };
    deps.ledger.adjustEvaluatedAmount = async (before, after, amount) => {
      assert.equal(before.categories[0].postings[0].amount, '100.00');
      assert.equal(after.categories[0].postings[0].amount, '125.00');
      assert.equal(amount, '-125.00');
      posted++;
      return 1;
    };
    const result = await runLedgerSync('scheduled:vendor-credit', initialState(['INV-08'], false,
      undefined, {from: '2026-11-17', to: '2026-12-02'}), deps);
    assert.equal(result.stats.errors, example === 'unused' ? 0 : 1, example);
    assert.equal(posted, example === 'unused' ? 1 : 0, example);
    assert.equal(lastPosted, example === 'unused' ? -125 : -100, example);
  }
});

test('insurance payout amount changes require the payment to link to Fifth Third', async () => {
  const id = 'rec00000000000017', snapshot = 'fld4AFbT2TYCcP1Fn', flag = 'fldqFxmVmcIpSXCVl';
  for (const account of ['112.100', '112.300']) {
    const { deps } = setup({ records: [] });
    let amount = 150, saved = 100, posted = 0;
    const accounts = paymentSentFields.TABLES.accounts;
    deps.client.queryRecords = async () => ({records: [], offset: null});
    deps.client.queryIds = async (_table, formula) => ({ids: formula === `{${flag}}=1` ? [id] : [], offset: null});
    deps.client.readRecord = async table => table === accounts
      ? {text: field => field === paymentSentFields.ACCOUNT_FIELDS.number ? account : ''}
      : {id, value: field => ({[flag]: saved !== amount, [snapshot]: saved, [PF.amount]: amount,
        [PF.accounts]: [{id: 'rec00000000000018'}]})[field] ?? null};
    deps.client.withAmount = async (_source, _field, prior, evaluate) => {
      amount = prior;
      try { return await evaluate(); } finally { amount = 150; }
    };
    deps.evaluate = async (rule, record) => ({source: {tableId: P, recordId: id},
      categories: [{ruleCode: rule.code, postings: [{amount: record.value(PF.amount).toFixed(2)}]}]});
    deps.ledger.adjustPaymentAmount = async () => { throw Error('Insurance payout must use cash replay'); };
    deps.ledger.adjustCashPayment = async (before, after, baseline, target) => {
      assert.equal(before[0].categories[0].postings[0].amount, baseline);
      assert.equal(after[0].categories[0].postings[0].amount, target);
      posted++;
      return 1;
    };
    deps.client.update = async (_table, rows) => { saved = rows[0].fields[snapshot]; };
    const result = await runLedgerSync('scheduled:insurance-payout', initialState(['PAY-23'], false,
      undefined, {from: '2026-11-17', to: '2026-12-02'}), deps);
    assert.equal(result.stats.errors, account === '112.100' ? 0 : 1);
    assert.equal(posted, account === '112.100' ? 1 : 0);
    assert.equal(saved, account === '112.100' ? 150 : 100);
  }
});

test('a changed loan amount keeps the original and records review under the posted funding rule', async () => {
  const { table, amount, setup: setupField, cashSetup, purchaseSetup } = LOAN_RECORDS;
  const id = 'rec00000000000019';
  for (const [loanSetup, rule, hasPosted] of [[cashSetup, 'PAY-31', true], [purchaseSetup, 'PAY-33', false]]) {
    const { deps, jobs, calls, metadata } = setup({records: []});
    const fields = [
      {id: 'snapshot', name: 'Ledger Amount Snapshot', type: 'currency'},
      {id: 'flag', name: 'Needs Ledger Amount Adjustment', type: 'formula'},
    ];
    deps.client.table = source => ({fields: source === table ? fields : []});
    deps.client.queryRecords = async () => ({records: [], offset: null});
    deps.client.queryIds = async (source, formula) => ({
      ids: source === table && formula === '{flag}=1' ? [id] : [], offset: null,
    });
    deps.client.readRecord = async () => ({
      id, value: field => ({[amount]: 1200, snapshot: 1000, flag: 1})[field] ?? null,
      text: field => field === setupField ? loanSetup : '',
    });
    if (hasPosted) metadata.set(id, [{rule, key: '', id: 'original', datetime: '2026-11-01T00:00:00Z'}]);
    deps.ledger.adjustEvaluatedAmount = async () => { throw Error('Loan change must be sent to review'); };
    deps.evaluate = async () => { throw Error('Loan change must not go through ordinary posting'); };
    const key = 'scheduled:changed-loan';
    const result = await runLedgerSync(key, initialState(['PAY-31','PAY-33'], false,
      undefined, {from: '2026-11-17', to: '2026-12-02'}), deps);
    assert.equal(result.stats.errors, 1);
    assert.match(result.errors[0].message, /funding or opening journal and linked principal/);
    assert.deepEqual(jobs.get(key).attempts.map(x => [x.ruleCode, x.sourceTable, x.outcome]), [[rule, table, 'failed']]);
    assert.equal(calls.updates.length, 0);
    assert.equal(calls.posts, 0);
  }
});

test('ordinary sync cannot create a second full journal while an amount adjustment is pending', async () => {
  const tableId = expenseWorkerFields.TABLES.invoices, id = 'rec00000000000020';
  for (const dirty of [true, false]) {
    const { deps, calls } = setup({records: [id]});
    const flag = 'fldO3NIp5kPjP9kyy';
    deps.client.readRecord = async (_table, _id, fields) => {
      assert(fields.includes(flag));
      return {id, value: field => field === flag ? Number(dirty) : null};
    };
    deps.evaluate = async () => {
      if (dirty) throw Error('Dirty amount entered ordinary rule evaluation');
      return {source: {tableId, recordId: id}, entryDate: '2026-12-02',
        categories: [{ruleCode: 'EXP-01', postings: [{amount: '1200.00'}]}]};
    };
    const state = initialState(['EXP-01'], false, {tableId, recordId: id});
    const result = await runLedgerSync('manual:dirty-source', state, deps);
    assert.equal(calls.posts, dirty ? 0 : 1);
    assert.equal(result.stats.errors, dirty ? 1 : 0);
    if (dirty) assert.match(result.errors[0].message, /adjustment is pending/);
  }
});

test('shipment amount discovery replays only affected shipments and preserves the review outcome', async () => {
  const { TABLES, MTA_FIELDS } = invoiceWorkerFields;
  const absorbed = 'rec00000000000021', changed = 'rec00000000000022', removed = 'rec00000000000023';
  const item = 'rec00000000000024', transaction = 'rec00000000000025', deposit = 'rec00000000000026';
  const paymentKey = n => JSON.stringify([deposit, n, 'airtable-history']);
  const { deps, calls, jobs, metadata } = setup({records: []});
  metadata.set(changed, [{rule:'INV-14',key:paymentKey(50000),id:'original',datetime:'2026-11-22T00:00:00Z'}]);
  deps.client.queryRecords = async (table,formula) => {
    if (table !== TABLES.mtas) return {records: [], offset: null};
    assert.match(formula, /LAST_MODIFIED_TIME/);
    assert.match(formula, /2026-12-01/);
    return {records: [{id: item,value: field => field === MTA_FIELDS.transactions ? [{id:transaction}] : null}],offset:null};
  };
  deps.client.queryIds = async (table,formula) => ({
    ids: table === TABLES.shipping ? [changed] : [],
    offset: null,
  });
  deps.ledger.shipmentAmountCandidates = async (items, transactions, shipments) => {
    assert.deepEqual([items, transactions, shipments], [[item], [transaction], [changed]]);
    return [absorbed, changed, removed].map(recordId => ({
      recordId, postingKeys:[paymentKey(50000)], release:'400.00', freight:'50.00',
    }));
  };
  const evaluated = [];
  deps.evaluate = async (_category, record) => {
    evaluated.push(record.id);
    if (record.id === removed) return null;
    return {categories:[{entryKey:paymentKey(42000),postings:[
      {amount: record.id === absorbed ? '350.00' : '340.00', creditAccount:{number:'004.001'}},
      {amount:'50.00', creditAccount:{number:'004.003'}},
    ]}]};
  };
  const key = 'scheduled:shipment-value-audit';
  const result = await runLedgerSync(key, initialState(['INV-14'], false, undefined,
    {from:'2026-11-17',to:'2026-12-02'}), deps);
  assert.equal(result.stats.errors, 2);
  assert.deepEqual(evaluated, [absorbed, changed, removed]);
  assert.deepEqual(jobs.get(key).attempts.map(x=>[x.sourceRecordId,x.outcome]), [[changed,'failed'],[removed,'failed']]);
  assert.equal(calls.posts, 0);
  assert.equal(calls.updates.length, 0);
});

test('a direct journal line change is reviewed on its existing parent and never reposts it', async () => {
  const parent = 'rec00000000000027', changedParent = 'rec00000000000028', line = 'rec00000000000029';
  const { deps, calls, jobs } = setup({ records: [] });
  deps.client.queryRecords = async (table, formula) => {
    assert.equal(table, MANUAL_LINE_TABLE);
    assert.match(formula, /LAST_MODIFIED_TIME/);
    return {records:[{id:line, value: field => field === MANUAL_LINE_FIELDS.parents ? [{id:changedParent}] : null}],offset:null};
  };
  deps.client.queryIds = async (table, formula) => ({
    ids: table === MANUAL_TABLE && formula.includes('LAST_MODIFIED_TIME') ? [parent] : [changedParent],
    offset:null,
  });
  deps.client.readRecord = async (_table,id) => ({
    id,value: field => field === MANUAL_FIELDS.posted ? true : null,
  });
  deps.ledger.manualAmountCandidates = async (lines, parents) => {
    assert.deepEqual(lines,[line]);
    assert(parents.includes(parent) && parents.includes(changedParent));
    return [parent,changedParent];
  };
  const evaluated = [];
  deps.evaluate = async (rule, source, allowPosted) => {
    assert.equal(rule.code,'MAN-01');
    assert.equal(allowPosted,true);
    evaluated.push(source.id);
    return {source:{tableId:MANUAL_TABLE,recordId:source.id},categories:[]};
  };
  deps.ledger.verifyPostedAmount = async event => {
    if (event.source.recordId === changedParent) throw Error('The Airtable snapshot does not match the posted amount history.');
  };
  const key = 'scheduled:manual-amount-review';
  const result = await runLedgerSync(key, initialState(['MAN-01'], false, undefined,
    {from:'2026-11-17',to:'2026-12-02'}), deps);
  assert.deepEqual(evaluated,[parent,changedParent]);
  assert.equal(result.stats.errors,1);
  assert.equal(calls.posts,0);
  assert.equal(calls.updates.length,0);
  assert.deepEqual(jobs.get(key).attempts.map(a=>[a.sourceTable,a.sourceRecordId,a.outcome]),
    [[MANUAL_TABLE,changedParent,'failed']]);
});

test('settlement invoice lines with saved snapshots send edited amounts to the original rule for review', async () => {
  const { TABLES, LINE_FIELDS } = paymentSentFields;
  const id = 'rec00000000000030', table = TABLES.lines;
  for (const [rule, starting, posted, message] of [
    ['PAY-10', -12.35, '12.35', /discount amount changed/],
    ['PAY-16', 450, '450.00', /repayment line amount changed/],
  ]) {
    const { deps, calls, jobs, metadata } = setup({records: [id]});
    const fields = [
      {id:'snapshot',name:'Ledger Amount Snapshot',type:'currency'},
      {id:'flag',name:'Needs Ledger Amount Adjustment',type:'formula'},
    ];
    let current = starting, snapshot = null;
    deps.client.table = key => ({ fields: key === table ? fields : [] });
    deps.client.queryRecords = async () => ({ records:[], offset:null });
    deps.client.queryIds = async (key,formula) => ({offset:null,
      ids: key===table && (formula==='{flag}=1' || !formula.includes('LAST_MODIFIED_TIME')) ? [id] : []});
    deps.client.readRecord = async () => ({id,value: field => ({
      [LINE_FIELDS.amount]: current, snapshot, flag: snapshot !== null && current !== snapshot,
    })[field] ?? null});
    deps.client.update = async (_table,rows) => {snapshot=rows[0].fields.snapshot;};
    deps.ledger.post = async (_event, sourceAmount) => {
      assert.equal(sourceAmount, starting);
      snapshot = sourceAmount;
      calls.posts++;
      metadata.set(id,[{rule,key:'',id:'original',datetime:'2026-12-01T00:00:00Z'}]);
      return {postedCount:1,duplicateCount:0};
    };
    deps.ledger.adjustEvaluatedAmount = async () => {throw Error('A settlement line must not adjust independently');};
    deps.evaluate = async () => {
      assert.equal(current, starting);
      return {source:{tableId:table,recordId:id},entryDate:'2026-12-01',
        categories:[{ruleCode:rule,postings:[{amount:posted}]}]};
    };
    const run = await runLedgerSync('manual:seed-settlement-line',initialState([rule],false,{tableId:table,recordId:id}),deps);
    assert.equal(run.stats.errors,0);
    assert.equal(snapshot,starting);
    current += 5;
    const key = 'scheduled:edit-settlement-line';
    const edited = await runLedgerSync(key,initialState([rule],false,undefined,{from:'2026-11-17',to:'2026-12-02'}),deps);
    assert.equal(edited.stats.errors,1);
    assert.match(edited.errors[0].message,message);
    assert.equal(snapshot,starting);
    assert.equal(calls.posts,1);
    assert.deepEqual(jobs.get(key).attempts.map(a=>[a.ruleCode,a.sourceRecordId,a.outcome]),[[rule,id,'failed']]);
  }
});

test('settlement line edits enter review even before Airtable snapshot fields exist', async () => {
  const table = paymentSentFields.TABLES.lines;
  const discount = 'rec00000000000031', repayment = 'rec00000000000032', unposted = 'rec00000000000033';
  const { deps, calls, jobs, metadata } = setup({records: []});
  for (const [id,rule] of [[discount,'PAY-10'],[repayment,'PAY-16']])
    metadata.set(id,[{rule,key:'',id:'original-'+id,datetime:'2026-12-01T00:00:00Z'}]);
  deps.client.queryRecords = async () => ({records:[],offset:null});
  deps.client.queryIds = async (source,formula) => {
    if (source===table && formula.includes('LAST_MODIFIED_TIME')) {
      assert(formula.includes(paymentSentFields.LINE_FIELDS.manualAmount));
      assert(formula.includes(paymentSentFields.LINE_FIELDS.type));
      assert(!formula.includes(paymentSentFields.LINE_FIELDS.amount));
      return {ids:[discount,repayment,unposted],offset:null};
    }
    return {ids:[],offset:null};
  };
  deps.client.readRecord = async (_table,id) => ({id,value:()=>null});
  deps.evaluate = async (rule,source) => ({source:{tableId:table,recordId:source.id},
    categories:[{ruleCode:rule.code,postings:[]}]});
  const verified = [];
  deps.ledger.verifyPostedAmount = async event => {
    verified.push(event.source.recordId);
    if (event.source.recordId===repayment) throw Error('Posted amount did not match.');
  };
  const key = 'scheduled:settlement-line-without-snapshot-fields';
  const result = await runLedgerSync(key,initialState(['PAY-10','PAY-16'],false,undefined,
    {from:'2026-11-17',to:'2026-12-02'}),deps);
  assert.deepEqual(verified,[discount,repayment]);
  assert.equal(result.stats.errors,1);
  assert.match(result.errors[0].message,/repayment line amount changed/);
  assert.equal(calls.posts,0);
  assert.equal(calls.updates.length,0);
  assert.deepEqual(jobs.get(key).attempts.map(a=>[a.ruleCode,a.sourceRecordId,a.outcome]),[['PAY-16',repayment,'failed']]);
});

test('AR receipt amount changes use the normal cash replay only if no credit was generated', async () => {
  const id = 'rec00000000000035', invoiceId = 'rec00000000000036';
  const snap='fld4AFbT2TYCcP1Fn', flag='fldqFxmVmcIpSXCVl';
  for (const hasCredit of [false,true]) {
    const {deps, calls} = setup({records:[]});
    let amount=120,snapshot=100,adjusted=0;
    deps.client.queryRecords=async()=>({records:[],offset:null});
    deps.client.queryIds=async (_table,formula)=>({ids:formula===`{${flag}}=1`?[id]:[],offset:null});
    deps.client.readRecord=async()=>({id,value:field=>({
      [PF.amount]:amount,[snap]:snapshot,[flag]:snapshot!==amount,
      [invoiceWorkerFields.PAYMENT_FIELDS.generatedCredits]:hasCredit?[{id:'rec00000000000037'}]:[],
    })[field]??null});
    deps.client.withAmount=async(_source,_field,value,replay)=>{
      amount=value;
      try {return await replay();} finally {amount=120;}
    };
    deps.client.update=async(_table,rows)=>{snapshot=rows[0].fields[snap];};
    deps.evaluate=async(rule,source)=>({source:{tableId:P,recordId:id},
      categories:[{ruleCode:rule.code,postings:[{amount:source.value(PF.amount).toFixed(2)}]}],
      customerSettlement:{receivables:[{invoiceId,openCents:15000}]}});
    deps.ledger.adjustPaymentAmount=async()=>{throw Error('Receipt should use normal cash replay');};
    deps.ledger.adjustCashPayment=async(before,after,baseline,target)=>{
      assert.equal(before[0].categories[0].postings[0].amount,baseline);
      assert.equal(after[0].categories[0].postings[0].amount,target);
      assert.equal(after[0].customerSettlement.receivables[0].invoiceId,invoiceId);
      adjusted++;
      return 1;
    };
    const result=await runLedgerSync('scheduled:ar-receipt-amount',
      initialState(['INV-16'],false,undefined,{from:'2026-11-17',to:'2026-12-02'}),deps);
    assert.equal(result.stats.errors,hasCredit?1:0);
    assert.equal(snapshot,hasCredit?100:120);
    assert.equal(adjusted,hasCredit?0:1);
    assert.equal(calls.posts,0);
  }
});

test('edited payroll and credit payments report the dependency under the rules that posted them', async () => {
  const id='rec00000000000038', snapshot='fld4AFbT2TYCcP1Fn', flag='fldqFxmVmcIpSXCVl';
  for (const [rule, message] of [
    ['EXP-18',/derived from invoice lines/], ['EXP-19',/derived from invoice lines/],
    ['EXP-20',/derived from invoice lines/], ['EXP-21',/derived from invoice lines/],
    ['EXP-23',/derived from invoice lines/], ['EXP-26',/derived from invoice lines/],
    ['PAY-03',/linked credit/], ['PAY-11',/linked credit/],
  ]) {
    const { deps, calls, jobs, metadata } = setup({records: []});
    metadata.set(id,[{rule,key:'',id:'original',datetime:'2026-12-01T00:00:00Z'}]);
    deps.client.queryRecords = async () => ({records:[],offset:null});
    deps.client.queryIds = async (_table,formula) => ({ids:formula===`{${flag}}=1`?[id]:[],offset:null});
    deps.client.readRecord = async () => ({id,value:field=>({[PF.amount]:150,[snapshot]:100,[flag]:1})[field]??null});
    deps.ledger.adjustPaymentAmount = async () => {throw Error('Linked payment must be reviewed');};
    deps.ledger.adjustCashPayment = async () => {throw Error('Linked payment must be reviewed');};
    deps.evaluate = async () => {throw Error('Should review before trying unrelated categories');};
    const key='scheduled:dependent-payment';
    const result=await runLedgerSync(key,
      initialState([rule],false,undefined,{from:'2026-11-17',to:'2026-12-02'}),deps);
    assert.equal(result.stats.errors,1);
    assert.match(result.errors[0].message,message);
    assert.deepEqual(jobs.get(key).attempts.map(a=>[a.ruleCode,a.outcome]),[[rule,'failed']]);
    assert.equal(calls.posts,0);
    assert.equal(calls.updates.length,0);
  }
});

test('single-rule scheduled runs report applied customer credit edits for review', async () => {
  const table = expenseWorkerFields.TABLES.invoices, id = 'rec00000000000039';
  const snapshot = 'fldIQUSA3CtINvcs1', flag = 'fldO3NIp5kPjP9kyy';
  const amount = invoiceWorkerFields.INVOICE_FIELDS.amount;
  for (const rule of ['PAY-28']) {
    const { deps, jobs, calls, metadata } = setup({ records: [] });
    deps.client.queryRecords = async () => ({ records: [], offset: null });
    deps.client.queryIds = async (source, formula) => ({
      ids: source === table && formula === `{${flag}}=1` ? [id] : [], offset: null,
    });
    deps.client.readRecord = async () => ({
      id, value: field => ({ [amount]: 1200, [snapshot]: 1000, [flag]: 1 })[field] ?? null,
    });
    metadata.set(id, [{ rule, id: 'original', key: '', datetime: '2026-11-01T00:00:00Z' }]);
    deps.evaluate = async () => { throw Error('review-only rule must not be evaluated for automatic adjustment'); };
    deps.ledger.adjustInvoiceAmount = async () => { throw Error('review-only rule must not post a difference'); };
    const key = 'scheduled:review-' + rule;
    const result = await runLedgerSync(key, initialState([rule], false, undefined,
      { from: '2026-11-17', to: '2026-12-03' }), deps);
    assert.equal(result.stats.errors, 1);
    assert.match(result.errors[0].message, /no longer matches an amount posting rule/);
    assert.deepEqual(jobs.get(key).attempts.map(a => [a.ruleCode, a.outcome]), [[rule, 'failed']]);
    assert.equal(calls.posts, 0);
    assert.equal(calls.updates.length, 0);
  }
});

test('scheduled amount edits replay Paychex by bill and early discounts by line', async () => {
  const invoices = paymentSentFields.TABLES.invoices, lines = paymentSentFields.TABLES.lines;
  const invoiceId = 'rec00000000000081', lineId = 'rec00000000000082', paymentId = 'rec00000000000083';
  for (const [rule, allowed] of [['EXP-35', true], ['PAY-10', true], ['PAY-10', false]]) {
    const { deps, calls, metadata } = setup({ records: [] });
    const discount = rule === 'PAY-10';
    const table = discount ? lines : invoices, id = discount ? lineId : invoiceId;
    const flag = discount ? 'flag' : 'fldO3NIp5kPjP9kyy', snapshot = discount ? 'snapshot' : 'fldIQUSA3CtINvcs1';
    const amount = discount ? paymentSentFields.LINE_FIELDS.amount : invoiceWorkerFields.INVOICE_FIELDS.amount;
    const parent = { id: invoiceId, value: field => ({
      [invoiceWorkerFields.INVOICE_FIELDS.amount]: 80, [invoiceWorkerFields.INVOICE_FIELDS.payments]: [{id:paymentId}],
    })[field] ?? null };
    let adjusted = 0;
    deps.client.table = key => ({fields: key === lines ? [
      {id:flag,name:'Needs Ledger Amount Adjustment',type:'formula'}, {id:snapshot,name:'Ledger Amount Snapshot',type:'currency'},
    ] : []});
    deps.client.queryIds = async (key, formula) => ({ids:key===table && formula===`{${flag}}=1`?[id]:[],offset:null});
    deps.client.queryRecords = async () => ({records:[],offset:null});
    deps.client.readRecord = async (_key, source) => discount && source === invoiceId ? parent : ({
      id, value: field => ({[flag]: true, [snapshot]: discount ? -10 : 100, [amount]: discount ? -20 : 120,
        [paymentSentFields.LINE_FIELDS.invoices]: [{id:invoiceId}]})[field] ?? null,
    });
    deps.client.readRecords = async () => [{id: paymentId, value: f => ({
      [PF.amount]: allowed ? 80 : 90, [PF.invoices]: [{id:invoiceId}],
    })[f] ?? null}];
    metadata.set(id,[{rule,key:'',id:'original',datetime:'2026-10-01T00:00:00Z'}]);
    deps.evaluate = async (category, source, replay) => {
      assert.equal(Boolean(replay), category.code === 'PAY-10');
      return {source:{tableId:category.tableId,recordId:source.id},entryDate:'2026-10-01',
        categories:[{ruleCode:category.code,entryKey:category.code==='EXP-35'?lineId:undefined,
          postings:[{amount: category.code==='PAY-10'?'20.00':category.code==='EXP-16'?'80.00':'120.00'}]}]};
    };
    deps.ledger.adjustPostedAmount = async (source, events, scope, previous, target, payments) => {
      assert(allowed);
      assert.equal(source.recordId,id);
      assert.deepEqual(events.map(e=>e.categories[0].ruleCode), [rule]);
      assert.deepEqual(scope,[rule]);
      assert.equal(previous,discount?'-10.00':'100.00');
      assert.equal(target,discount?'-20.00':'120.00');
      assert.deepEqual(payments.map(p=>[p.source.recordId,p.amount]),discount?[[paymentId,'80.00']]:[]);
      adjusted++;
      return 1;
    };
    const codes = discount ? ['PAY-10','EXP-16'] : ['EXP-35'];
    const result=await runLedgerSync('scheduled:linked-amount-'+rule,initialState(codes,false,undefined,
      {from:'2026-11-17',to:'2026-12-03'}),deps);
    assert.equal(result.stats.errors,allowed?0:1);
    assert.equal(adjusted,allowed?1:0);
    assert.deepEqual(calls.updates.map(row=>row.fields[snapshot]),allowed?[discount?-20:120]:[]);
    if (!allowed) assert.match(result.errors[0].message, /Review the discount/);
  }
});

test('nightly adjustment uses the ordinary evaluator once for each matching payment rule', async () => {
  const {deps, calls} = setup({records:[]});
  const id = 'rec00000000000045';
  const snapshotField = 'fld4AFbT2TYCcP1Fn', flag = 'fldqFxmVmcIpSXCVl';
  const rules = ['INV-13','INV-16','PAY-03'];
  const evaluated = [];
  let snapshot = 100, applied = false;
  deps.client.queryRecords = async () => ({records:[],offset:null});
  deps.client.queryIds = async (table,formula) => ({ids:table===P && formula===`{${flag}}=1` ? [id] : [],offset:null});
  deps.client.readRecord = async () => ({id,name:'Split customer receipt',value:field =>
    ({[snapshotField]:snapshot,[flag]:snapshot!==120,[PF.amount]:120})[field] ?? null});
  deps.client.withAmount = async () => assert.fail('The old amount must come from the posted journals.');
  deps.client.update = async (_table,rows) => {
    assert.equal(applied,true);
    snapshot = rows[0].fields[snapshotField];
  };
  const evaluate = deps.evaluate;
  deps.evaluate = async (rule,record) => {
    evaluated.push(rule.code);
    return evaluate(rule,record);
  };
  deps.ledger.adjustPaymentAmount = async () => assert.fail('Unexpected card statement adjustment');
  deps.ledger.adjustPostedAmount = async (source,events,scope,previous,current) => {
    assert.equal(source.recordId,id);
    assert.deepEqual(events.map(event => event.categories[0].ruleCode),['INV-13','INV-16']);
    assert.deepEqual(scope.toSorted(),rules.toSorted());
    assert.equal(previous,'100.00');
    assert.equal(current,'120.00');
    applied = true;
    return 2;
  };
  const result = await runLedgerSync('scheduled:current-calculation-only',
    initialState(rules,false,undefined,{from:'2026-11-17',to:'2026-12-02'}),deps);
  assert.deepEqual(evaluated,['INV-13','INV-16'],JSON.stringify(result));
  assert.equal(snapshot,120);
  assert.equal(result.stats.posted,2);
  assert.equal(result.stats.errors,0);
  assert.equal(calls.posts,0);
});
