import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { activeStockAssignments } from '../../supabase/functions/ledger-inventory/stock-intake.ts';
import { repeatedMtaLinks } from '../../supabase/functions/ledger-inventory/customer-allocations.ts';
import { checkObservation } from '../../supabase/functions/ledger-inventory/stock.ts';

const [root, mode = 'preview'] = process.argv.slice(2);
if (!root || !['preview','post'].includes(mode)) throw Error('Pass a fresh private Airtable snapshot and preview or post.');
const load = name => readFile(resolve(root, name + '.json'),'utf8').then(JSON.parse);
const scheduleMtas = await load('scheduleMtas').catch(error => { if (error.code !== 'ENOENT') throw error; });
const scheduleById = scheduleMtas && new Map(scheduleMtas.map(row => [row.id, row.fields]));
const [lines, orders, finOrders, assignments, inventory] = await Promise.all(
  ['opsLines','opsPos','finPos','assignments','inventory-plan'].map(load));
const repeated = scheduleById ? repeatedMtaLinks(lines) : undefined;
const orderById = new Map(orders.map(row => [row.id,row.fields]));
const finByOps = new Map(finOrders.map(row => [row.fields.fldSjPb6jFHcEFx0E,row.id]));
const assignmentById = new Map(assignments.map(row => [row.id,row.fields]));
const chicagoDay = new Intl.DateTimeFormat('sv-SE', { timeZone:'America/Chicago', year:'numeric', month:'2-digit', day:'2-digit' });
const date = chicagoDay.format(new Date());
const observations = [], cancellations = [], held = [];
const costByLine = new Map();
const bookedLines = new Map();
const plannedStockLines = new Set();
for (const { group, plan } of inventory.prepared) {
  for (const line of group.lines) bookedLines.set(line.id, line);
  for (const cost of plan.costs) if (cost.stock) plannedStockLines.add(cost.line);
  const dates = new Map(group.bills.map(bill => [bill.id, bill.date]));
  for (const cost of plan.costs.filter(row => !row.stock)) {
    const rows = costByLine.get(cost.line) ?? [];
    rows.push({ invoice: cost.bill, quantity: cost.quantity, date: dates.get(cost.bill) });
    costByLine.set(cost.line, rows);
  }
}
for (const { id, fields } of lines) {
  if (fields.fldPabsQCU720JJA8 || fields.fldLSM3z1FZcz2XJs || fields.fldRazqEU2g0dMr07 !== 'Standard Item') continue;
  const [po] = fields.fld7nm9bfocUuT8td ?? [];
  const order = orderById.get(po);
  if (order?.fldHPzffArRiUOPQq !== 'Standard PO' || order.fldyZuyA1aVuppuhW ||
      ['Cancelled','Inventory Adjustment'].includes(order.fld2Hl3xfBE8uEvgj)) continue;
  const booked = bookedLines.get(id);
  const line = { id, po, finPo: finByOps.get(po), branch: booked?.branch,
    name: booked?.name, vendorNames: booked?.vendorNames };
  const explicitStock = Boolean(fields.fldm3rV2NYqMkTa4P);
  if (!explicitStock && fields.fldUzdIRoms8NNaC3 && fields.fldRlZ44L2rxIIKVk && fields.fldY9T0Qxah7Kx9iF) {
    const returnedOn = chicagoDay.format(new Date(fields.fldRlZ44L2rxIIKVk));
    const costs = (costByLine.get(id) ?? []).filter(row => row.date <= returnedOn);
    const markers = [...new Set([...(fields.fldvzstom7nrfI7F7 ?? []), ...(fields.fldFqpyWo0yFpaaLV ?? [])])]
      .map(record => ({ record, assignment: assignmentById.get(record) }))
      .filter(({ assignment: a }) => a && a.fldVfOdtmRdNcb3ZF === 'Success' && a.fldbNdUePgPCsBhv5 &&
        a.fldbNdUePgPCsBhv5 <= returnedOn && a.fldLSLtphWsQ4lCea?.startsWith('Approved') &&
        (a.fldRSPfLfMi279MNk?.includes(id) || a.fldWSOGLwjNYdoRdT?.includes(id)));
    const quantity = Math.round((markers[0]?.assignment.fldrVecaSqvLq97NL ?? 0) * 10);
    if (costs.length === 1 && markers.length === 1 && quantity > 0 && quantity <= costs[0].quantity) {
      cancellations.push({ line, invoice: costs[0].invoice, cancellation: markers[0].record,
        date: returnedOn, quantity });
    } else {
      held.push(id);
      continue;
    }
  }
  if (scheduleById) {
    const plannedStock = plannedStockLines.has(id);
    if (mode === 'preview' && !explicitStock && !plannedStock) continue;
    try {
      const ordered = Math.round(fields.fldMSFjEYFAPyvdFm * 10);
      const { assigned } = activeStockAssignments({ id, fields }, scheduleById, repeated);
      const input = { line, date, ordered, available: ordered - assigned, assignmentQuantities: assigned ? [assigned] : [] };
      checkObservation(input);
      observations.push({ ...input, initialize: explicitStock || plannedStock });
    } catch {
      held.push(id);
    }
    continue;
  }
  if (!explicitStock) continue;
  const linked = (fields.fldvzstom7nrfI7F7 ?? []).map(rec => assignmentById.get(rec));
  if (linked.some(row => !row?.fldRSPfLfMi279MNk?.includes(id) || row.fldQmsTUmHpu9QGzW !== 'Standard Transaction')) {
    held.push(id);
    continue;
  }
  const input = {
    line, date,
    ordered:Math.round(fields.fldMSFjEYFAPyvdFm * 10), available:Math.round((fields.fldLUAp5MOfd1Zh3q ?? 0) * 10),
    assignmentQuantities:linked.map(row => Math.round(row.fldrVecaSqvLq97NL * 10)),
  };
  try {
    checkObservation(input);
    observations.push(input);
  } catch {
    held.push(id);
  }
}

if (mode === 'preview' || (!observations.length && !cancellations.length)) {
  console.log({ date, eligible:observations.length, cancellations:cancellations.length, held:held.length });
  process.exit(0);
}
const endpoint = process.env.DEVELOP_SUPABASE_URL?.replace(/\/$/, '');
const key = process.env.DEVELOP_SUPABASE_SECRET_KEY;
if (endpoint !== 'https://vaaykmqshkuunewjrxuy.supabase.co' || !key) throw Error('Explicit hosted develop credentials required.');
async function request(body) {
  const r = await fetch(endpoint + '/functions/v1/ledger-inventory?forceFunctionRegion=us-west-2', { method:'POST',
    headers:{ apikey:key, 'Content-Type':'application/json', 'x-region':'us-west-2' }, body:JSON.stringify(body), signal:AbortSignal.timeout(30_000) });
  const obj = await r.json();
  if (!r.ok) throw Error(obj.error || 'Develop stock update failed.');
  return obj;
}
const outcomes = {};
const failedReturns = new Set();
for (const cancellation of cancellations) {
  try {
    const outcome = await request({ mode:'return', cancellation });
    const key = 'return-' + outcome.status;
    outcomes[key] = (outcomes[key] ?? 0) + 1;
  } catch (error) {
    console.error(cancellation.line.id, error.message);
    held.push(cancellation.line.id);
    failedReturns.add(cancellation.line.id);
  }
}
for (let i = 0; i < observations.length; i += 100) {
  const batch = observations.slice(i,i+100).filter(input => !failedReturns.has(input.line.id));
  if (!batch.length) continue;
  const states = await request({ mode:'stock-state', lineIds:batch.map(input => input.line.id) });
  const versions = new Map(states.map(row => [row.id,row.version]));
  for (const { initialize, ...observation } of batch) {
    observation.expectedVersion = versions.get(observation.line.id);
    if (scheduleById && observation.expectedVersion === undefined && !initialize) continue;
    try {
      const outcome = await request({ mode:'observe', observation });
      outcomes[outcome.status] = (outcomes[outcome.status] ?? 0) + 1;
    } catch (error) {
      console.error(observation.line.id, error.message);
      held.push(observation.line.id);
    }
  }
}
console.log({ date, eligible:observations.length, cancellations:cancellations.length, held:held.length, outcomes });
