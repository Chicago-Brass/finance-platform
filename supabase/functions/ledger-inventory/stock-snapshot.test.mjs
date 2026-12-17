import test from 'node:test';
import assert from 'node:assert/strict';
import {mirrorStockSnapshot} from '../_shared/ledger-links.ts';
import {stockDelta} from './stock.ts';

const id='rec00000000000001', field='fldBs1gT2XyYW4DED';
function ops(changes={},save=true){
 const fields={fldMSFjEYFAPyvdFm:10,fld5soCSIpMIASRIx:8,...changes};
 const writes=[];
 async function fetcher(url,options){
  assert.match(url,/appHRH3XsxSDnNc6u\/tblWJa1fBZ5N3Gr2R/);
  if(options.method==='PATCH'){
   const {records}=JSON.parse(options.body);
   writes.push(...records);
   if(save)Object.assign(fields,records[0].fields);
   return Response.json({});
  }
  return Response.json({records:[{id,fields}]});
 }
 return {fields,writes,sync:available=>mirrorStockSnapshot(id,100,available,'test',Date.now()+60000,fetcher)};
}
test('issue, replay, partial return and zero mirror only the latest available stock',async()=>{
 const x=ops(),date='2026-12-17';
 const issue=stockDelta({available:80,ordered:100,date,expectedVersion:0},{ordered:100,available:100,version:0,date},{quantity:100,cents:1000},[]);
 assert.equal(issue.cents,200);
 assert.equal(await x.sync(80),'updated');
 assert.equal(await x.sync(80),'unchanged');
 x.fields.fld5soCSIpMIASRIx=9.5;
 assert.equal(await x.sync(95),'updated');
 x.fields.fld5soCSIpMIASRIx=0;
 assert.equal(await x.sync(0),'updated');
 assert.deepEqual(x.writes,[8,9.5,0].map(v=>({id,fields:{[field]:v}})));
});
test('disposal, reverse, missing, negative, changed quantity and concurrent assignment never advance the mirror',async()=>{
 for(const change of [{fldPabsQCU720JJA8:true},{fldXO0mOsft92BcAA:true},{fldMSFjEYFAPyvdFm:11},
  ...[undefined,-1,7].map(fld5soCSIpMIASRIx=>({fld5soCSIpMIASRIx}))]){
  const x=ops(change);
  assert.equal(await x.sync(80),'skipped');
  assert.equal(x.writes.length,0);
 }
});
test('reject unsaved mirror and allow a later retry without a posting',async()=>{
 const x=ops({},false);
 await assert.rejects(x.sync(80),/unconfirmed/);
 assert.equal(await ops().sync(80),'updated');
});
