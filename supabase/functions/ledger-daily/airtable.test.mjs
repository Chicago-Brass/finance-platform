import test from 'node:test';
import assert from 'node:assert/strict';
import {AirtableClient}from './airtable.ts';
import {BudgetExceeded}from './retry.ts';
const schema={tables:[{id:'payments',primaryFieldId:'name',fields:[{id:'name',name:'Payment Name',type:'singleLineText'},{id:'type',name:'Renamed Invoice Type',type:'singleSelect'},{id:'links',name:'Accounts',type:'multipleRecordLinks',options:{linkedTableId:'accounts'}}]},{id:'accounts',primaryFieldId:'label',fields:[{id:'label',name:'GL Account',type:'singleLineText'}]}]};
const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
test('REST reads resolve current field names, normalize selects/links and reuse a bounded cache',async()=>{
 const calls=[];const fetcher=async(url,options)=>{calls.push({url,options});if(url.includes('/meta/'))return json(schema);if(url.includes('/accounts?'))return json({records:[{id:'bank',fields:{label:'112.100: Bank'}}]});return json({records:[{id:'pay',fields:{name:'Test payment',type:'AP',links:['bank']}}]})};
 const client=new AirtableClient('test-only',Date.now()+60000,fetcher);await client.initialize();assert.equal(client.eq('payments','type','AP'),'{Renamed Invoice Type}="AP"');
 const record=await client.readRecord('payments','pay',['type','links']);assert.equal(record.name,'Test payment');assert.deepEqual(record.value('type'),{name:'AP'});await client.readRecord('payments','pay',['type']);assert.equal(calls.length,2);
 await client.loadLinkNames([record],['links']);assert.equal(record.value('links')[0].name,'112.100: Bank');assert.equal(calls.length,3);assert(calls[1].url.includes('fields%5B%5D=name'));
});
test('single-source invalidation refreshes source flags, retains linked records and full clear still flushes both',async()=>{
 const tables=structuredClone(schema);tables.tables[0].fields.push({id:'sent',name:'Sent',type:'checkbox'});
 let sourceReads=0,accountReads=0;
 const fetcher=async url=>{
  if(url.includes('/meta/'))return json(tables);
  if(url.includes('/accounts?')){accountReads++;return json({records:[{id:'bank',fields:{label:'112.100: Bank'}}]})}
  sourceReads++;return json({records:[{id:'pay',fields:{name:'Test payment',sent:sourceReads===1,links:['bank']}}]});
 };
 const client=new AirtableClient('test-only',Date.now()+60000,fetcher);
 await client.initialize();
 const first=await client.readRecord('payments','pay',['sent','links']);await client.loadLinkNames([first],['links']);
 assert.equal(first.value('sent'),true);assert.equal(accountReads,1);
 client.clearRecordCache({tableId:'payments',recordId:'pay'});
 const refreshed=await client.readRecord('payments','pay',['sent','links']);await client.loadLinkNames([refreshed],['links']);
 assert.equal(refreshed.value('sent'),false);assert.equal(sourceReads,2);assert.equal(accountReads,1);
 assert.deepEqual(refreshed.value('links'),first.value('links'));
 client.clearRecordCache();
 const cleared=await client.readRecord('payments','pay',['sent','links']);await client.loadLinkNames([cleared],['links']);
 assert.equal(sourceReads,3);assert.equal(accountReads,2);assert.deepEqual(cleared.value('links'),refreshed.value('links'));
});
test('Airtable 429 pauses for resume when its required delay does not fit the budget',async()=>{
 const client=new AirtableClient('test-only',Date.now()+25000,async()=>new Response('{}',{status:429}));await assert.rejects(()=>client.initialize(),BudgetExceeded);assert.equal(client.requests,1);
});
test('permanent API permission errors are not retried',async()=>{
 const client=new AirtableClient('test-only',Date.now()+60000,async()=>new Response('{"error":"permission"}',{status:403}));await assert.rejects(()=>client.initialize(),/403/);assert.equal(client.requests,1);
});
test('request batch budget pauses before another network call',async()=>{
 let fetched=false;const client=new AirtableClient('test-only',Date.now()+60000,async()=>{fetched=true;return json(schema)});client.requests=80;await assert.rejects(()=>client.initialize(),BudgetExceeded);assert.equal(fetched,false);
});

test('a partial refresh clears a field omitted by Airtable while retaining other cached fields', async () => {
 let reads = 0;
 const client = new AirtableClient('test-only',Date.now()+60000,async url => String(url).includes('/meta/')
  ? json(schema)
  : json({records:[{id:'pay',fields:++reads===1?{name:'Payment',type:'AP',links:['bank']}:{name:'Payment'}}]}));
 await client.initialize();
 const record = await client.readRecord('payments','pay',['type','links']);
 await client.queryRecords('payments','TRUE()',['type']);
 assert.equal(record.value('type'),null);
 assert.equal(record.value('links')[0].id,'bank');
});

test('an isolated history client rejects Airtable writes even if its caller attempts one', async () => {
 let calls=0;
 const client=new AirtableClient('test-token',Date.now()+60000,async()=>{calls++;return json({});},
  {ignorePostingMarkers:true});
 await assert.rejects(()=>client.fetch('https://api.airtable.com/v0/test',{method:'PATCH'}),/forbids Airtable writes/);
 assert.equal(calls,0);
});

test('candidate pages can sort by the current Airtable field name', async () => {
  let params;
  const client = new AirtableClient('test-only', Date.now() + 60_000, async url => {
    if (String(url).includes('/meta/')) return json(schema);
    params = new URL(String(url)).searchParams;
    return json({records: [{id: 'older'}, {id: 'newer'}]});
  });
  await client.initialize();
  const page = await client.queryIds('payments', 'TRUE()', 'next', undefined, 'type');
  assert.deepEqual(page.ids, ['older', 'newer']);
  assert.equal(params.get('sort[0][field]'), 'Renamed Invoice Type');
  assert.equal(params.get('sort[0][direction]'), 'asc');
  assert.equal(params.get('offset'), 'next');
});

test("snapshot writeback requires Airtable to confirm the exact saved value", async () => {
  const tables = structuredClone(schema);
  tables.tables[0].fields.push({id:"snapshot",name:"Ledger Amount Snapshot",type:"currency"});
  const responses = [{records:[{id:"pay",fields:{"Ledger Amount Snapshot":0}}]},
    {records:[{id:"pay",fields:{snapshot:12.34}}]},
    {records:[{id:"pay",fields:{"Ledger Amount Snapshot":12.34}}]}];
  const client = new AirtableClient("test-only",Date.now()+60000,async (url,options) => {
    if (url.includes("/meta/")) return json(tables);
    assert.equal(options.method,"PATCH");
    return json(responses.shift());
  });
  await client.initialize();
  await client.update("payments",[{id:"pay",fields:{snapshot:0}}]);
  await client.update("payments",[{id:"pay",fields:{snapshot:12.34}}]);
  await assert.rejects(()=>client.update("payments",[{id:"pay",fields:{snapshot:13.34}}]),/did not confirm/);
});

test('the alternate credential is confined to linked-source reads outside FIN', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push([options.method, options.headers.Authorization]);
    if (url.includes('/meta/')) return json(schema);
    const records = [{ id: 'pay', fields: { name: 'Test payment' } }];
    return json({ records });
  };
  const client = new AirtableClient('primary', Date.now() + 60_000, fetcher, { linkedSourceReadToken: 'linked-read' });
  await client.initialize();
  await client.readRecord('payments', 'pay', []);
  await client.readSourceRecords('other-base', 'purchasing', ['pay'], ['name']);
  await client.readSourceRecords('other-base', 'purchasing', ['pay'], ['name']);
  await client.update('payments', [{ id: 'pay', fields: { name: 'Test payment' } }]);
  assert.deepEqual(calls, [
    ['GET', 'Bearer primary'], ['GET', 'Bearer primary'],
    ['GET', 'Bearer linked-read'], ['PATCH', 'Bearer primary'],
  ]);
  const defaultClient = new AirtableClient('primary', Date.now() + 60_000, fetcher);
  await defaultClient.readSourceRecords('other-base', 'purchasing', ['pay'], ['name']);
  assert.deepEqual(calls.at(-1), ['GET', 'Bearer primary']);
});
