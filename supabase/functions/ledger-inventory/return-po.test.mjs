import test from "node:test";
import assert from "node:assert/strict";
import { sameReturnClose, returnEvents, readReturnOrders } from "./return-po.ts";
const id = n => "rec"+String(n).padStart(14,"0");
const item = {id:id(2), original:id(3), line:id(4), quantity:10, shipped:20, cents:1234, branch:"Chicago"};
const order = {id:id(1), name:"PO-1",date:"2026-01-01", status:"Partially Received",items:[item]};
const pairs = events => events.map(e => {
  const c = e.categories[0],p = c.postings[0];
  assert.equal(e.inventoryReturnPoId,order.id);
  assert.equal(p.branch,"Chicago");
  assert.equal(p.amount,"12.34");
  return [c.ruleCode,p.debitAccount.number,p.creditAccount.number];
});
const start = ["STK-09A","131.400","004.010"];
test("partial receipt stays open; a full receipt closes at cost independent of credit",()=>{
  assert.deepEqual(pairs(returnEvents(order)),[start]);
  assert.deepEqual(pairs(returnEvents({...order,status:"Fully Received",endDate:"2026-03-01"})),[start,["STK-09B","004.014","131.400"]]);
});
test("dated cancellation restores COGS",()=>{
  assert.deepEqual(pairs(returnEvents({...order,status:"Cancelled",endDate:"2026-01-02"})),[start,["STK-09C","004.010","131.400"]]);
});
test("reject missing dates, adjustment POs, duplicate lines and excess returns",()=>{
  for (const patch of [{status:"Fully Received"},{status:"Cancelled"},{status:"Inventory Adjustment"},{items:[item,item]},{items:[{...item,quantity:30}]}])
    assert.throws(()=>returnEvents({...order,...patch}));
});
test("target and nightly use original cost, with receipt before creation capped and preserved",async()=>{
  const po = {id:id(1),fields:{fldwQapzS10261spQ:[item.line],fldmcZJHN9rU6Hx5w:order.date,fld2Hl3xfBE8uEvgj:"Fully Received",fldPXLBteXHuGgKha:"2025-12-31"}};
  const rows = [
    {id:item.line, fields:{fld7nm9bfocUuT8td:[order.id],fldLO5tEkjGPM9MT9:"Request Back to Vendor",fldMSFjEYFAPyvdFm:-1,fld4sfs4UIR8lVfy7:[item.id]}},
    {id:item.id,fields:{fld9Azgp37tOlRAGK:"Request Back to Vendor",fldmqQKV8BkRVqDcS:[item.original],fldHZ8qlXNldUYKLl:-1}},
    {id:item.original, fields:{fldH3SEODWucOHrmM:[item.id],fldHZ8qlXNldUYKLl:2,fldx28wU5LKDuLskf:12.34,fld9VswbI0f5FnIwR:["Chicago"],fldcnKoxVAiqvTF0r:"2025-09-01"}}
  ];
  for(const target of [undefined,order.id]){
    const client={sourceField:async()=>"{field}",querySourceRecords:async(b,t,f)=>{
      assert.equal(f.includes("RECORD_ID()"),!!target);
      return {records:[po,{...po,fields:{...po.fields,fldyZuyA1aVuppuhW:true}}]};
    },readSourceRecords: async(b,t,ids)=>rows.filter(r=>ids.includes(r.id))};
    const orders=await readReturnOrders(client,client,target);
    const stored = await readReturnOrders({...client,readSourceRecords:async(b,t,ids)=>{assert.deepEqual(ids,[]);return []}},client,target,new Set([po.id]));
    assert.deepEqual(stored,[{...orders[0],items:[]}]);
    assert.equal(orders.length,1);
    assert.equal(orders[0].rawReceivedDate,"2025-12-31");
    assert.equal(orders[0].endDate,order.date);
    assert.deepEqual(pairs(returnEvents(orders[0])),[start,["STK-09B","004.014","131.400"]]);
  }
});

test("a previously posted cancellation stays settled after its date leaves the lookup window",()=>{
  const closed = {...order,status:"Cancelled"};
  assert.equal(sameReturnClose(closed,"Cancelled","2026-01-03"),true);
  assert.equal(sameReturnClose({...closed,endDate:"2026-01-04"},"Cancelled","2026-01-03"),false);
  assert.equal(sameReturnClose(order,"Cancelled","2026-01-03"),false);
  assert.equal(sameReturnClose({...order,status:"Fully Received"},"Fully Received","2026-01-03"),false);
  assert.throws(()=>returnEvents(closed),/date/);
});
