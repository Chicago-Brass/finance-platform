import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";

const [directory, environment, report] = process.argv.slice(2);
if (!directory || !["develop", "production"].includes(environment) || (report && report !== "ledger" && report !== "old-vercel")) {
  throw new Error("Usage: node scripts/publish-converted-discrepancy.mjs SNAPSHOT_DIRECTORY develop|production [ledger|old-vercel]");
}
const develop = environment === "develop";
const url = develop ? process.env.DEVELOP_SUPABASE_URL : process.env.SUPABASE_URL;
const key = develop ? process.env.DEVELOP_SUPABASE_SECRET_KEY : process.env.SUPABASE_SECRET_KEY;
const project = develop ? "vaaykmqshkuunewjrxuy" : "inzobaubbikyiekcfarj";
if (!url || !key || new URL(url).hostname !== `${project}.supabase.co`) {
  throw new Error("The Supabase URL and credential must target the selected environment.");
}

const bucket = "converted-discrepancy";
const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const safeSlug = /^[a-z0-9-]{1,64}$/;
const airtableId = /^(?:rec|tbl)[A-Za-z0-9]{14}$/;
const audit = report === "old-vercel";
const manifest = audit ? "old-vercel-summary.json" : report === "ledger" ? "new-ledger-summary.json" : "summary.json";
const summary = JSON.parse(await readFile(join(directory, manifest), "utf8"));
if (!safeSlug.test(summary.version)) throw new Error("Invalid snapshot version.");

const files = [];
const pageSize = report === "ledger" ? 250 : 50;
let recordCount = 0;
for (const period of report ? ["ytd"] : ["ytd", "all"]) {
  for (const section of summary.periods[period]) {
    if (!safeSlug.test(section.id)) throw new Error("Invalid section identifier.");
    const expectedAmount = section.differenceCents ?? section.newCents ?? section.oldCents;
    const roundingCents = section.roundingCents === undefined ? 0 : section.roundingCents;
    if (!Number.isSafeInteger(roundingCents)) throw new Error(`Invalid section rounding: ${section.id}`);
    const excluded = audit ? section.excludedCents ?? 0 : 0;
    if (audit && (!section.id.startsWith("old-") || !Number.isSafeInteger(excluded) || (excluded && !section.note)
      || section.oldCents - section.newCents !== section.differenceCents)) throw new Error("Invalid workbook section.");
    const explainedAmount = section.reasons.reduce((sum, reason) => reason.resolved ? sum : sum + reason.cents, roundingCents + excluded);
    if (expectedAmount !== null && explainedAmount !== expectedAmount) throw new Error(`Unbalanced section: ${section.id}`);
    for (const reason of section.reasons) {
      if (!safeSlug.test(reason.id)) throw new Error("Invalid reason identifier.");
      let cents = 0, count = 0;
      for (let page = 1; page <= Math.ceil(reason.count / pageSize); page++) {
        const path = `${summary.version}/${period}/${section.id}/${reason.id}/${page}.json`;
        const { records } = JSON.parse(await readFile(join(directory, path), "utf8"));
        if (records.length > pageSize) throw new Error(`Oversized audit page: ${path}`);
        for (const record of records) {
          const isAirtable = airtableId.test(record.id) && airtableId.test(record.table);
          // Workbook references can show gross charges or candidate matches, not additive differences.
          if (audit) {
            if (!isAirtable || !record.id.startsWith("rec") || !record.table.startsWith("tbl")
              || !Array.isArray(record.values) || record.values.length !== reason.columns.length
              || !record.values.every(value => typeof value === "string")) throw new Error(`Invalid reference in ${path}`);
            count++;
            continue;
          }
          const isJournal = report === "ledger" && record.side === "Ledger"
            && /^[a-z0-9-]+$/i.test(record.id) && Number.isSafeInteger(record.entry) && record.entry > 0;
          if ((!isAirtable && !isJournal) || !Number.isSafeInteger(record.cents)
            || (record.counterpart && (!airtableId.test(record.counterpart.id) || !airtableId.test(record.counterpart.table)))) {
            throw new Error(`Invalid record in ${path}`);
          }
          cents += record.cents;
          count++;
        }
        files.push(path);
      }
      if (count !== reason.count || (!audit && reason.count && cents !== reason.cents)) throw new Error(`Unbalanced records: ${section.id}/${reason.id}`);
      recordCount += count;
    }
  }
}

const current = await client.storage.getBucket(bucket);
if (current.error) {
  const { error } = await client.storage.createBucket(bucket, { public: false, allowedMimeTypes: ["application/json"] });
  if (error) throw error;
} else if (current.data.public) {
  throw new Error("Private audit files cannot be uploaded to a public bucket.");
}
const storage = client.storage.from(bucket);

async function upload(path, upsert) {
  const body = await readFile(join(directory, path));
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await storage.upload(path, body, {
      upsert, contentType: "application/json", cacheControl: "0",
    });
    if (!result.error) return;
    const retryable = /429|500|502|503|504|timeout|network|gateway/i.test(
      `${result.error.statusCode ?? ""} ${result.error.message}`
    );
    if (!retryable || attempt === 3) throw new Error(`Upload failed for ${path}: ${result.error.message}`);
    await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
  }
}

for (let i = 0; i < files.length; i += 8) await Promise.all(files.slice(i, i + 8).map(path => upload(path, true)));
await upload(manifest, true);
const saved = await storage.download(manifest);
if (saved.error || JSON.parse(await saved.data.text()).version !== summary.version) throw new Error("Snapshot readback failed.");
const sample = files[0];
if (sample) {
  const detail = await storage.download(sample);
  if (detail.error || detail.data.size !== (await stat(join(directory, sample))).size) throw new Error("Record readback failed.");
}
const anonResponse = await fetch(`${url}/storage/v1/object/public/${bucket}/${manifest}`);
if (anonResponse.ok) throw new Error("The snapshot was accessible via a public URL.");
console.log(`Published ${summary.version} to ${environment}. Verified ${files.length} record pages and ${recordCount} linked record appearances.`);
