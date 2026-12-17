import assert from 'node:assert/strict';
import test from 'node:test';
import {syncLedgerLinks,LINK_FIELDS,LedgerWritebackError} from './ledger-links.ts';
import {BudgetExceeded} from '../ledger-daily/retry.ts';

const source={tableId:'tblR61NG9i0giid28',recordId:'rec00000000000001',recordName:'private record label'},fields=LINK_FIELDS[source.tableId];
function fixture(t,{status=503,failures=1,lostAfterSave=false,stale=false,getStatus,getFailures=Infinity,invalidRead=false,databaseCode,includeAdjustment=false}={}){
 const calls=[],delays=[],logs=[],deleted=[];let saved={},now=1000000,patches=0,gets=0;
 const original={rule:'PAY-08',key:'',id:'original',datetime:'2026-11-17T19:00:00.000000Z',reversal_id:'reversal',reversal_date:'2026-11-18'};
 t.mock.method(console,'error',(...args)=>logs.push(args));
 t.mock.method(Date,'now',()=>now);
 t.mock.method(globalThis,'setTimeout',(resolve,delay)=>{delays.push(delay);now+=delay;queueMicrotask(resolve);return 0;});
 const tx=async(strings,...values)=>{
  if(databaseCode)throw Object.assign(Error('private database connection'),{code:databaseCode});
  const query=strings.join('?');
  if(query.includes('select o.rule_code'))return includeAdjustment
    ? [original,{...original,id:'adjustment',key:'amount-adjustment:original:change',reversal_id:null,reversal_date:null}]
    : [original];
  if(query.includes('delete from public.journal_entries')){deleted.push(...values[0]);return values[0].map(id=>({id}));}
  return [];
 };
 const sql={begin:async fn=>fn(tx)};
 const fetcher=async(_url,options)=>{
  const method=options.method??'GET';calls.push({method,at:now-1000000});
  if(method==='PATCH'){
   const fail=++patches<=failures;
   if(!fail||lostAfterSave)saved=JSON.parse(options.body).records[0].fields;
   if(fail){if(status==='budget')throw new BudgetExceeded('private budget detail');if(status===null)throw Error('private transport detail');if(status==='timeout'){const error=Error('private timeout detail');error.name='TimeoutError';throw error;}return new Response('private response body',{status});}
   return Response.json({});
  }
  if(!patches)return Response.json({records:[{id:source.recordId,fields:saved}]});
  if(++gets<=getFailures&&getStatus){if(getStatus==='budget')throw new BudgetExceeded('private budget detail');return new Response('private GET body',{status:getStatus});}
  return Response.json({records:invalidRead?'invalid':[{id:source.recordId,fields:stale?{}:saved}]});
 };
 return {calls,delays,logs,deleted,run:(duration=90000,newIds=[])=>syncLedgerLinks(sql,source,'private-token',fetcher,Date.now()+duration,newIds),get saved(){return saved;}};
}
const methods=f=>f.calls.map(call=>call.method);

for(const status of [503,429,null,'timeout'])test('transient PATCH is verified before retry: '+status,async t=>{
 const f=fixture(t,{status});
 const result=await f.run();
 assert.deepEqual(methods(f),['GET','PATCH','GET','PATCH','GET']);
 assert.deepEqual(f.delays,[status===429?30000:500]);
 assert.equal(f.calls[2].at,status===429?30000:0,'429 cools down before any verification GET');
 assert.deepEqual(result.reversalJournalEntryIds,['reversal']);
 assert.deepEqual(JSON.parse(f.saved[fields.reference]).entries.filter(entry=>entry.kind==='reversal').map(entry=>entry.id),['reversal']);
 assert.equal(f.logs[0][1].status,typeof status==='number'?status:null);assert.equal(f.logs[0][1].operation,'PATCH');
 assert(!JSON.stringify(f.logs).includes('private'));
});

for(const newIds of [[],['original']])test('three PATCH attempts recover two transient failures, new journals='+newIds.length,async t=>{
 const f=fixture(t,{failures:2});
 await f.run(90000,newIds);
 assert.deepEqual(methods(f),['GET','PATCH','GET','PATCH','GET','PATCH','GET']);
 assert.deepEqual(f.delays,[500,1000]);assert.deepEqual(f.deleted,[]);
});

test('lost successful PATCH response is verified without another PATCH',async t=>{
 const f=fixture(t,{status:null,lostAfterSave:true});
 assert.deepEqual((await f.run()).reversalJournalEntryIds,['reversal']);
 assert.deepEqual(methods(f),['GET','PATCH','GET']);assert.deepEqual(f.delays,[]);
});

test('a lost write response preserves the original, adjustment, and reversal references',async t=>{
 const f=fixture(t,{status:null,lostAfterSave:true,includeAdjustment:true});
 await f.run();
 const saved=JSON.parse(f.saved[fields.reference]);
 assert.deepEqual(saved.postedKeys,['main:PAY-08']);
 assert.deepEqual(saved.entries.map(({id,kind,reverses})=>[id,kind,reverses??null]),[
  ['original','journal',null],['reversal','reversal','original'],['adjustment','journal',null],
 ]);
 assert.deepEqual(methods(f),['GET','PATCH','GET']);
 assert.deepEqual(f.deleted,[]);
});

test('OPS writeback uses the owning base and preserves both journal IDs in one field',async()=>{
 const owner={tableId:'tblWJa1fBZ5N3Gr2R',recordId:source.recordId};
 const reference='fldRSf0UoCVwQEVYu';
 let saved={},reversed=false;
 const calls=[];
 const tx=async strings=>strings.join('?').includes('select o.rule_code')?[{
  rule:'STK-12A',key:'inventory-count',id:'original',datetime:'2026-12-12T18:00:00Z',
  entry_date:'2026-12-12',reversal_id:reversed?'reversal':null,reversal_date:reversed?'2026-12-13':null,
 }]:[];
 const fetcher=async(url,options)=>{
  assert.equal(url.split('?')[0], 'https://api.airtable.com/v0/appHRH3XsxSDnNc6u/tblWJa1fBZ5N3Gr2R');
  calls.push(options.method??'GET');
  if(options.method==='PATCH'){
   assert.equal(JSON.parse(options.body).records[0].id,owner.recordId);
   saved=JSON.parse(options.body).records[0].fields;
   assert.deepEqual(Object.keys(saved),[reference]);
  }
  return Response.json({records:[{id:owner.recordId,fields:saved}]});
 };
 const run=()=>syncLedgerLinks({begin:async run=>run(tx)},owner,'fixture-token',fetcher);
 assert.deepEqual((await run()).journalEntryIds,['original']);
 assert.equal(JSON.parse(saved[reference]).entries.length,1);
 reversed=true;
 assert.deepEqual((await run()).reversalJournalEntryIds,['reversal']);
 assert.deepEqual(JSON.parse(saved[reference]).entries.map(({id,kind,reverses})=>[id,kind,reverses??null]),[
  ['original','journal',null],['reversal','reversal','original'],
 ]);
 assert.deepEqual(calls,['GET','PATCH','GET','GET','PATCH','GET']);
});

test('three failed metadata PATCH attempts return exact safe diagnostics',async t=>{
 const f=fixture(t,{failures:Infinity});
 await assert.rejects(()=>f.run(),error=>{
  assert(error instanceof LedgerWritebackError);assert.equal(error.outcome,'unconfirmed');
  assert.deepEqual(error.details,{operation:'PATCH',status:503,attempt:3,reason:'http'});
  assert(error.message.includes('status=503'));assert(!error.message.includes('private'));return true;
 });
 assert.deepEqual(methods(f),['GET','PATCH','GET','PATCH','GET','PATCH','GET']);assert.deepEqual(f.delays,[500,1000]);
});

test('repeated 429 waits before each GET and stops within its 90-second budget',async t=>{
 const f=fixture(t,{status:429,failures:Infinity});
 await assert.rejects(()=>f.run(),error=>error.outcome==='unconfirmed'&&error.details.status===429&&error.details.attempt===2);
 assert.deepEqual(f.calls,[{method:'GET',at:0},{method:'PATCH',at:0},{method:'GET',at:30000},{method:'PATCH',at:30000},{method:'GET',at:60000}]);
 assert.deepEqual(f.delays,[30000,30000]);
});

for(const status of [403,422])test('permanent PATCH rejection does not retry: '+status,async t=>{
 const f=fixture(t,{status});
 await assert.rejects(()=>f.run(),error=>error.details.operation==='PATCH'&&error.details.status===status&&error.details.attempt===1);
 assert.deepEqual(methods(f),['GET','PATCH','GET']);assert.deepEqual(f.delays,[]);
});

test('insufficient rate-limit cooldown budget makes no immediate GET or unsafe rollback',async t=>{
 const f=fixture(t,{status:429});
 await assert.rejects(()=>f.run(45000,['original']),error=>error.outcome==='unconfirmed'&&error.details.status===429&&error.details.reason==='budget');
 assert.deepEqual(methods(f),['GET','PATCH']);assert.deepEqual(f.deleted,[]);assert.deepEqual(f.delays,[]);
});

test('persistent verification failure retains journals and identifies GET status/attempt',async t=>{
 const f=fixture(t,{failures:0,getStatus:503});
 await assert.rejects(()=>f.run(90000,['original']),error=>error.outcome==='unconfirmed'&&error.details.operation==='GET'&&error.details.status===503&&error.details.attempt===3);
 assert.deepEqual(methods(f),['GET','PATCH','GET','GET','GET']);assert.deepEqual(f.deleted,[]);
});

test('GET rate limiting waits between reads without repeating the saved PATCH',async t=>{
 const f=fixture(t,{failures:0,getStatus:429,getFailures:2});
 await f.run();
 assert.deepEqual(methods(f),['GET','PATCH','GET','GET','GET']);assert.deepEqual(f.delays,[30000,30000]);
 assert.deepEqual(f.calls.map(c=>c.at),[0,0,0,30000,60000]);
});

test('new-posting failure rolls back only after the final verified failed attempt',async t=>{
 const f=fixture(t,{failures:Infinity});
 await assert.rejects(()=>f.run(90000,['original']),error=>error.outcome==='rolled_back'&&error.details.status===503&&error.details.attempt===3);
 assert.deepEqual(methods(f),['GET','PATCH','GET','PATCH','GET','PATCH','GET']);assert.deepEqual(f.deleted,['original']);
});

test('acknowledged PATCH with stale readback does not retry an unexplained mismatch',async t=>{
 const f=fixture(t,{failures:0,stale:true});
 await assert.rejects(()=>f.run(),error=>error.details.operation==='GET'&&error.details.reason==='mismatch');
 assert.deepEqual(methods(f),['GET','PATCH','GET']);assert.deepEqual(f.delays,[]);
});

test('invalid verification response remains unconfirmed without another write',async t=>{
 const f=fixture(t,{failures:0,invalidRead:true});
 await assert.rejects(()=>f.run(90000,['original']),error=>error.outcome==='unconfirmed'&&error.details.reason==='invalid_response');
 assert.deepEqual(methods(f),['GET','PATCH','GET']);assert.deepEqual(f.deleted,[]);
});

test('metadata SQL failures retain a safe database code without pretending Airtable failed',async t=>{
 const f=fixture(t,{databaseCode:'57014'});
 await assert.rejects(()=>f.run(),error=>{
  assert.deepEqual(error.details,{operation:'DATABASE',status:null,attempt:1,reason:'database',databaseCode:'57014'});
  assert(error.message.includes('databaseCode=57014'));return true;
 });
 assert.deepEqual(f.calls,[]);assert(!JSON.stringify(f.logs).includes('private'));
});

for(const operation of ['PATCH','GET'])test('local '+operation+' budget exhaustion is not retried as a network error',async t=>{
 const f=fixture(t,operation==='PATCH'?{status:'budget'}:{failures:0,getStatus:'budget'});
 await assert.rejects(()=>f.run(90000,['original']),error=>error.outcome==='unconfirmed'&&error.details.operation===operation&&error.details.attempt===1&&error.details.reason==='budget');
 assert.deepEqual(methods(f),operation==='PATCH'?['GET','PATCH']:['GET','PATCH','GET']);
 assert.deepEqual(f.delays,[]);assert.deepEqual(f.deleted,[]);assert(!JSON.stringify(f.logs).includes('private'));
});

const bankLine = (rule, cents, account = '112.300') => ({rule, cents:String(cents),account,bank:true,card:false});
const invoiceLine = (rule, cents, account) => ({rule, cents:String(cents),account,bank:false,card:false});
const invoiceTable = 'tbldQXuqNEp8G5pfs', paymentTable = 'tblR61NG9i0giid28', lineTable = 'tblV26TC0f6CKDneL';
const testFields = {
  [invoiceTable]: ['fldm5nXoW7MrwjkhW','fldIQUSA3CtINvcs1'],
  [paymentTable]: ['fldhP2S68pT3XkZmX','fld4AFbT2TYCcP1Fn'],
  [lineTable]: ['fldkhhHCD2qKD71rI','fldnFlk1K93bUEkFz'],
};
for(const scenario of [
  {name:'a split stock bill verifies net FIN value against gross AP and discount',table:invoiceTable,
    lineRows:[invoiceLine('STK-04A',-8000,'211.100'),invoiceLine('STK-04B',-2000,'211.100')],amount:98,discount:-2,expected:98},
  {name:'a signed return credit matches the reduction of AP',table:invoiceTable,
    lineRows:[invoiceLine('STK-04A',5000,'211.100'),invoiceLine('STK-04A',-5000,'131.400')],amount:-50,discount:0,expected:-50},
  {name:'a negative product bill cannot match a positive payable',table:invoiceTable,
    lineRows:[invoiceLine('STK-04A',-5000,'211.100')],amount:-50,discount:0},
  {name:'an unproven discount on a signed credit cannot establish a snapshot',table:invoiceTable,
    lineRows:[invoiceLine('STK-04A',5000,'211.100')],amount:-50,discount:-1},
  {name:'a changed stock bill cannot establish a false snapshot',table:invoiceTable,
    lineRows:[invoiceLine('STK-04A',-10000,'211.100')],amount:99,discount:-2},
  {name:'a receipt clearing is separate from an undiscounted stock invoice',table:invoiceTable,
    lineRows:[invoiceLine('STK-03A',6000,'211.200'),invoiceLine('STK-04B',-6000,'211.100')],amount:60,discount:0,expected:60},
  {name:'partial payment leaves the snapshot unset',table:paymentTable,lineRows:[bankLine('EXP-19',-6000)],amount:100},
  {name:'fully posted split payment writes the snapshot',table:paymentTable,lineRows:[bankLine('EXP-19',-6000),bankLine('EXP-20',-4000)],amount:100,expected:100},
  {name:'the invoice snapshot uses its gross receivable before an applied credit',table:invoiceTable,
    lineRows:[invoiceLine('INV-15',46830,'121.100'),invoiceLine('PAY-28',-8000,'121.100')],amount:468.2964,expected:468.30},
  {name:'a zero-cash vendor credit payment writes a zero snapshot',table:paymentTable,
    lineRows:[invoiceLine('PAY-11',1200,'211.100'),invoiceLine('PAY-11',-1200,'211.100')],amount:0,expected:0},
  {name:'a signed discount snapshot matches the posted amount',table:lineTable,
    lineRows:[invoiceLine('PAY-10',1235,'211.100'),invoiceLine('PAY-10',-1235,'004.011')],amount:-12.35,expected:-12.35},
  {name:'an edit during posting keeps the evaluated amount as the snapshot',table:paymentTable,
    lineRows:[bankLine('EXP-14',-10000)],amount:125,sourceAmount:100,expected:100},
  {name:'normal writeback preserves an established snapshot',table:paymentTable,
    lineRows:[bankLine('EXP-14',-10000)],amount:100,previous:95,expected:95},
  {name:'pending review writes references without an amount snapshot',table:paymentTable,
    lineRows:[bankLine('EXP-14',-10000)],amount:100,status:'pending'},
])test(scenario.name,async()=>{
 const owner={tableId:scenario.table,recordId:source.recordId};
 const [amountField,snapshotField]=testFields[scenario.table];
 const reference=LINK_FIELDS[scenario.table].reference;
 const values={[amountField]:scenario.amount,fldsPglrh1E185nU4:scenario.discount};
 if(scenario.previous!==undefined)values[snapshotField]=scenario.previous;
 const rows=[...new Set(scenario.lineRows.map(line=>line.rule))].map((rule,i)=>({
  rule,key:'',id:'journal-'+i,datetime:'2026-12-04T00:00:00.000Z',status:scenario.status??'posted',reversal_id:null,
 }));
 const tx=async strings=>{
  const query=strings.join('?');
  if(query.includes('select o.rule_code'))return rows;
  if(query.includes('from public.journal_lines'))return scenario.lineRows;
  return [];
 };
 const patches=[];
 const fetcher=async(_url,options)=>{
  if(options.method==='PATCH'){
   const fields=JSON.parse(options.body).records[0].fields;
   patches.push(fields);
   Object.assign(values,fields);
  }
  return Response.json({records:[{id:owner.recordId,fields:values}]});
 };
 await syncLedgerLinks({begin:async run=>run(tx)},owner,'fixture-token',fetcher,undefined,[],undefined,false,scenario.sourceAmount??true);
 assert.equal(patches.length,1);
 assert.equal(values[snapshotField],scenario.expected);
 assert.equal(JSON.parse(patches[0][reference]).entries.length,rows.length);
 if(scenario.expected!==undefined&&scenario.previous===undefined)
  assert.equal(patches[0][snapshotField],scenario.expected);
 else assert(!Object.hasOwn(patches[0],snapshotField));
});

test('receipt cleanup clears only the exact removed receipt and verifies the saved blank', async () => {
 const {syncInventorySourceLinks} = await import('./ledger-links.ts');
 const {OPS_LINE} = await import('./ops-po-line.ts');
 const id = source.recordId, field = LINK_FIELDS[OPS_LINE].reference;
 const uuid = '11111111-2222-3333-4444-555555555555';
 const entry = {id:uuid,environment:'main',kind:'journal',rule:'STK-02',key:'receipt'};
 for (const mode of ['dry','unrelated','additional','exists','clear','legacy','retry']) {
   let value = mode==='retry'?undefined:JSON.stringify({version:1,postedKeys:['main:STK-02'],
     entries:mode==='additional'?[entry,entry]:[{...entry,key:mode==='legacy'?'':entry.key}]});
   let writes=0;
   const sql={begin:async run=>run(async strings=>strings.join('').includes('select id from public.journal_entries')&&mode==='exists'?[{}]:[])};
   const fetcher=async(url,opts)=>{
     if(opts.method==='PATCH'){
       writes++;
       assert.deepEqual(JSON.parse(opts.body).records,[{id,fields:{[field]:null}}]);
       value=undefined;
     }
     return Response.json({records:[{id,fields:{[field]:value}}]});
   };
   const result=await syncInventorySourceLinks(sql,OPS_LINE,[id],'fixture',fetcher,Date.now()+20000,mode==='dry',
     {[id]:mode==='unrelated'?'other':uuid});
   assert.equal(writes,['clear','legacy'].includes(mode)?1:0);
   assert.equal(result.verified,['clear','legacy','retry'].includes(mode)?1:0);
   assert.equal(result.changed,['clear','legacy','dry'].includes(mode)?1:0);
 }
});
