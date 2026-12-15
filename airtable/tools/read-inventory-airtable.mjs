import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadAirtableInventory } from '../../supabase/functions/ledger-inventory/airtable-source.mjs';

const [, , output, start, through] = process.argv;
if (!output || !/^\d{4}-\d\d-\d\d$/.test(start ?? '') || !/^\d{4}-\d\d-\d\d$/.test(through ?? '') || start > through) {
  throw Error('Pass a private output directory and a start and through date.');
}
const token = process.env.AIRTABLE_API;
if (!token) throw Error('Load the Airtable read token in the environment.');
const root = resolve(output);
await mkdir(root, { mode: 0o700, recursive: true });

const cachedSchemas={};
await Promise.all(['fin','ops','schedule'].map(async key=>{
  try { cachedSchemas[key]=JSON.parse(await readFile(resolve(root,key+'-schema.json'),'utf8')); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
}));
await loadAirtableInventory({
  start,through,token,cachedSchemas,
  log:value=>console.log(JSON.stringify(value)),
  savePart:(key,value)=>writeFile(resolve(root,key+'.json'),JSON.stringify(value),{mode:0o600}),
});
