import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { planAirtableInventory } from '../../supabase/functions/ledger-inventory/airtable-plan.mjs';

const [directory, mode = 'local', ...options] = process.argv.slice(2);
const documentFile = options.find(arg => !arg.startsWith('--'));
const normalPurchases = options.includes('--normal-purchases');
if (!directory || !['local', 'preview', 'post'].includes(mode)) throw Error('Pass a private source directory and local, preview or post.');
const root = resolve(directory);
const names = ['scope', 'ap', 'bills', 'finPos', 'opsPos', 'opsLines', 'invoiceLines', 'inWindowReceipts', 'transactions', 'finVendors', 'opsVendors'];
const load = name => readFile(resolve(root, name + '.json'), 'utf8').then(JSON.parse);
const data = Object.fromEntries(await Promise.all(names.map(async name => [name, await load(name)])));
try { data.scheduleMtas = await load('scheduleMtas'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const documents = documentFile ? JSON.parse(await readFile(documentFile, 'utf8')).matched.flatMap(row => row.events) : [];
const { start } = data.scope;
const { result, prepared, mismatches, rejectedPlans, excludedBills } = planAirtableInventory(data, { documents, normalPurchases });
const write = (file, value) => writeFile(resolve(root, file + '.json'), JSON.stringify(value), { mode: 0o600 });
await write('inventory-plan', { result, prepared, mismatches, rejectedPlans, excludedBills });
console.log(JSON.stringify(result));
if (mode === 'local') process.exit(0);
if (mismatches.length) throw Error('AP totals differ from source bills.');
const url = process.env.DEVELOP_SUPABASE_URL?.replace(/\/$/, '');
const secret = process.env.DEVELOP_SUPABASE_SECRET_KEY;
if (url !== 'https://vaaykmqshkuunewjrxuy.supabase.co' || !secret) throw Error('Explicit hosted develop credentials are required.');
const endpoint = url + '/functions/v1/ledger-inventory?forceFunctionRegion=us-west-2';
const hosted = [], failures = [];
let processed = 0;
async function runGroup({ group, plan }) {
  if (mode === 'post' && !plan.events.length && !group.commitments.length) return;
  const identity = { po: group.lines[0]?.po ?? group.commitments[0]?.id, bills: group.bills.map(b => b.id) };
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: { apikey: secret, 'Content-Type': 'application/json', 'x-region': 'us-west-2' },
      body: JSON.stringify({ mode, ...group, ...(options.includes('--bounded') && { from: start }) }), signal: AbortSignal.timeout(120_000) });
    const value = await response.json();
    if (!response.ok) failures.push({ ...identity, status: response.status, error: value.error });
    else if (mode === 'preview' && JSON.stringify(value) !== JSON.stringify(plan)) failures.push({ ...identity, error: 'Hosted preview differs from local.' });
    else if (mode === 'post') hosted.push(...value.results);
  } catch (error) {
    failures.push({ ...identity, error: error.message });
  }
  processed++;
  if (processed % 100 === 0) console.log(JSON.stringify({ processed, failures: failures.length }));
}
for (let index = 0; index < prepared.length; index += 8) {
  await Promise.all(prepared.slice(index, index + 8).map(runGroup));
  if (failures.length >= 5 && failures.every(row => row.error === failures[0].error))
    break;
}
await write('inventory-' + mode, { result, hosted, failures });
console.log(JSON.stringify({ mode, failures: failures.length, posted: hosted.reduce((n, r) => n + r.postedCount, 0),
  duplicates: hosted.reduce((n, r) => n + r.duplicateCount, 0) }));
