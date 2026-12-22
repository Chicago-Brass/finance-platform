import assert from 'node:assert/strict';
import test from 'node:test';
import {postPayment} from './ledger.ts';
import {lockLedgerSource} from '../_shared/period-review.ts';
import {MANUAL_TABLE} from '../_shared/manual-journal.ts';

const LINES='tblV26TC0f6CKDneL', INVOICES='tbldQXuqNEp8G5pfs';
const id=n=>'rec'+String(n).padStart(14,'0');
const line={invoiceLineRecordId:id(1),eventType:'entry_requested',entryDate:'2026-11-01',categories:[]};

test('invoice-line identity rejects ambiguous events and mismatched sources before opening a transaction',async()=>{
 let calls=0;
 const sql={begin(){calls++;throw Error('Unexpected database access');}};
 const invalid=[
  {...line,eventType:'created'},
  {...line,eventType:'sent'},
  {...line,invoiceLineRecordId:'invalid'},
  {...line,paymentRecordId:id(2)},
  {...line,invoiceRecordId:id(2)},
  {...line,depreciationRecordId:id(2)},
  {...line,prepayLogRecordId:id(2)},
  {...line,source:{tableId:INVOICES,recordId:line.invoiceLineRecordId}},
  {...line,source:{tableId:LINES,recordId:id(2)}},
  {paymentRecordId:id(1),eventType:'sent',entryDate:line.entryDate,categories:[],source:{tableId:LINES,recordId:id(1)}},
 ];
 for(const value of invalid)await assert.rejects(()=>postPayment(sql,value),error=>error.name==='PostingError');
 assert.equal(calls,0);
});

test('an explicit or inferred invoice-line source reaches the same transaction path',async()=>{
 const sentinel=new Error('Transaction reached');let calls=0;
 const sql={begin(){calls++;throw sentinel;}};
 for(const value of [line,{...line,source:{tableId:LINES,recordId:line.invoiceLineRecordId}}]){
  await assert.rejects(()=>postPayment(sql,value),error=>error===sentinel);
 }
 assert.equal(calls,2);
});

test('all supported source kinds have distinct stable source-lock keys',async()=>{
 const seen=[];const tx=async(_strings,...values)=>seen.push(values[0]);
 const sourceId=id(5);
 for(const tableId of ['tblR61NG9i0giid28',INVOICES,LINES,'tblC0dbO5UMXzHma9','tbl1LgiUYt7Gc492d','tblrnXm1HN9y6HPxY',MANUAL_TABLE]){
  await lockLedgerSource(tx,{tableId,recordId:sourceId});
 }
 assert.deepEqual(seen,['FIN payment:','FIN invoice:','FIN invoice line:','FIN depreciation:','FIN prepay:','FIN shipping:','FIN manual journal:'].map(prefix=>prefix+sourceId));
 assert.equal(new Set(seen).size,7);
});

test('manual journals require one whole manual rule and cannot disguise another source',async()=>{
 const sentinel=new Error('Transaction reached'),sql={begin(){throw sentinel;}};
 const event={manualJournalRecordId:id(7),eventType:'entry_requested',entryDate:'2026-11-18',categories:[{ruleCode:'MAN-01',postings:[{}]}]};
 await assert.rejects(()=>postPayment(sql,event),e=>e===sentinel);
 for(const change of [e=>{e.eventType='created';},e=>{e.paymentRecordId=id(8);},e=>{e.invoiceRecordId=id(8);},e=>{e.invoiceLineRecordId=id(8);},e=>{e.manualJournalRecordId='invalid';},e=>{e.source={tableId:INVOICES,recordId:id(7)};},e=>{e.source={tableId:MANUAL_TABLE,recordId:id(8)};},e=>{e.categories=undefined;},e=>{e.categories=[];},e=>{e.categories[0].ruleCode='PAY-09';},e=>{e.categories[0].entryKey='line';},e=>{e.categories[0].postings=[];}]){
  const value=structuredClone(event);change(value);await assert.rejects(()=>postPayment(sql,value),e=>e.name==='PostingError');
 }
 await assert.rejects(()=>postPayment(sql,{...event,manualJournalRecordId:undefined,paymentRecordId:id(7),eventType:'sent'}),e=>e.name==='PostingError');
});


test('shipping events use their own identity and reject ambiguous or disguised sources',async()=>{
 const sentinel=new Error('Transaction reached');const sql={begin(){throw sentinel;}};
 const deposit=id(9);
 const event={shippingRecordId:id(7),eventType:'created',entryDate:'2026-11-01',categories:[{
  ruleCode:'INV-14',entryKey:JSON.stringify([deposit,100,'airtable-history']),
  postings:[{debitAccount:{number:'221.100'},creditAccount:{number:'004.001'},invoiceRecordId:deposit,invoiceRecordIds:[deposit],amount:'1.00'}],
 }]};
 await assert.rejects(()=>postPayment(sql,event),error=>error===sentinel);
 for(const bad of [{...event,eventType:'sent'},{...event,paymentRecordId:id(1)},{...event,invoiceLineRecordId:id(1)},{...event,source:{tableId:INVOICES,recordId:id(7)}},{paymentRecordId:id(7),eventType:'sent',entryDate:event.entryDate,categories:[],source:{tableId:'tblrnXm1HN9y6HPxY',recordId:id(7)}}])await assert.rejects(()=>postPayment(sql,bad),error=>error.name==='PostingError');
});

test('return PO transitions require one protected PO identity and reject legacy MTA routing',async()=>{
  const po={inventoryReturnPoId:id(5),eventType:'created',entryDate:'2026-12-01',
    categories:[{ruleCode:'STK-09A',transactionType:'Open return',postings:[]}]};
  const reached=new Error('Transaction reached');
  const sql={begin(){throw reached;}};
  await assert.rejects(()=>postPayment(sql,po),/Return PO/);
  for(const ruleCode of ['STK-09A','STK-09B','STK-09C']){
    const event={...po,categories:[{...po.categories[0],ruleCode}]};
    await assert.rejects(()=>postPayment(sql,event,{inventory:true}),err=>err===reached);
    await assert.rejects(()=>postPayment(sql,{...event,inventoryReturnPoId:undefined,invoiceRecordId:id(6)},{inventory:true}),/Return PO/);
    await assert.rejects(()=>postPayment(sql,{...event,inventoryReturnRecordId:id(6)},{inventory:true}),/only one source/);
    await assert.rejects(()=>postPayment(sql,{...event,categories:[{...event.categories[0],entryKey:'another'}]},{inventory:true}),/Return PO/);
  }
  await assert.rejects(()=>postPayment(sql,{...po,inventoryReturnPoId:undefined,inventoryReturnRecordId:id(1),categories:[{ruleCode:'STK-09'}]},{inventory:true}),/Return PO/);
});

test('closing a Return PO requires the opening branch and cost and excludes a second outcome',async()=>{
  const po=id(1);
  const opening={id:'opened',entry_date:'2026-10-12',source_event_type:'created',source_system:'airtable',
    source_table:'tbluu8xLl2sH5K6Bl',source_record_id:po,rule_code:'STK-09A',status:'posted',source_entry_key:''};
  const headers=[opening];
  const tx=async strings=>{
    const query=strings.join('?');
    if(query.includes('from public.accounts'))return ['004.014','131.400','004.010'].map(code=>({code,is_postable:true}));
    if(query.includes('from public.ledger_rules'))return [{rule_code:'STK-09B',enabled:true}];
    if(query.includes('from public.journal_entries'))return headers;
    if(query.includes('from public.journal_lines'))return [{account_code:'131.400',debit:'10.00',credit:'0.00',branch:'Chicago'}];
    if(query.includes('ledger_source_cancellations'))throw Error('Ready to post');
    return [];
  };
  const close=(amount,branch)=>postPayment({},{
    inventoryReturnPoId:po,entryDate:'2026-11-01',eventType:'created',
    categories:[{ruleCode:'STK-09B',transactionType:'Close return',postings:[
      {debitAccount:{number:'004.014'},creditAccount:{number:'131.400'},amount,branch}
    ]}]
  },{inventory:true,allowAdditionalCategories:true,transaction:tx});
  await assert.rejects(()=>close('10.01','Chicago'),/Closing cost/);
  await assert.rejects(()=>close('10.00','Milwaukee'),/Closing cost/);
  await assert.rejects(()=>close('10.00','Chicago'),/Ready to post/);
  headers.push({...opening,id:'cancelled',rule_code:'STK-09C'});
  await assert.rejects(()=>close('10.00','Chicago'),/open vendor return/);
  headers.length=0;
  await assert.rejects(()=>close('10.00','Chicago'),/open vendor return/);
});

test('all bill applications on one payment share one remaining vendor credit',async()=>{
  const tx=async strings=>{
    const query=strings.join('?');
    if(query.includes('from public.accounts'))return [{code:'211.100',is_postable:true}];
    if(query.includes('from public.ledger_rules'))return [{rule_code:'PAY-11',enabled:true}];
    if(query.includes('as remaining'))return [{remaining:'12.00'}];
    if(query.includes('ledger_source_cancellations'))throw Error('Ready to post');
    return [];
  };
  const use=amount=>postPayment({},{
    paymentRecordId:id(5),entryDate:'2026-11-01',eventType:'sent',
    categories:[1,2].map(n=>({ruleCode:'PAY-11',transactionType:'Apply credit',entryKey:id(n),postings:[
      {debitAccount:{number:'211.100'},creditAccount:{number:'211.100'},amount,
       debitInvoiceRecordId:id(n),creditInvoiceRecordId:id(3)}
    ]}))
  },{transaction:tx});
  await assert.rejects(()=>use('6.01'),/exceeds the unused/);
  await assert.rejects(()=>use('6.00'),/Ready to post/);
});

test('stale shipment payloads cannot release state or deferred tax', async () => {
  const invoice = id(1);
  const sql = { begin() { throw Error('Unexpected database access'); } };
  for (const number of ['212.100','212.200','212.300','212.900']) {
    const event = {
      shippingRecordId:id(7),eventType:'created',entryDate:'2026-11-01',
      categories:[{
        ruleCode:'INV-14',entryKey:JSON.stringify([invoice,100,'airtable-history']),
        postings:[{debitAccount:{number:'221.100'},creditAccount:{number},invoiceRecordId:invoice,
          invoiceRecordIds:[invoice],amount:'1.00'}],
      }]
    };
    await assert.rejects(() => postPayment(sql,event), /deposit-linked release split/);
  }
});

test('customer billing cannot credit state tax directly through resolved Airtable account IDs', async () => {
  const sql = {begin:fn=>fn(parts=>{
    const q=parts.join('?');
    if (/insert into|update public|delete from/i.test(q)) throw Error('Unexpected write');
    if (q.includes('from public.accounts')) return [
      {code:'121.100',is_postable:true},
      {code:'212.100',airtable_record_id:id(8),is_postable:true},
    ];
    if (q.includes('from public.ledger_rules')) return ['INV-12','INV-15'].map(rule_code=>({rule_code,enabled:true}));
    return [];
  })};
  for (const ruleCode of ['INV-12','INV-15']) {
    const event = {
      invoiceRecordId:id(1),eventType:'created',entryDate:'2026-11-01',
      categories:[{ruleCode,transactionType:'Invoice',postings:[{
        debitAccount:{number:'121.100'},creditAccount:{number:'212.900',recordId:id(8)},amount:'5.00'
      }]}]
    };
    await assert.rejects(() => postPayment(sql,event), /Customer invoices defer tax/);
  }
});
