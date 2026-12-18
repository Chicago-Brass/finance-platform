import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";

const [directory, environment] = process.argv.slice(2);
if (!directory || !["develop", "production"].includes(environment)) {
  throw new Error("Usage: node scripts/publish-converted-discrepancy.mjs SNAPSHOT_DIRECTORY develop|production");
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
const summary = JSON.parse(await readFile(join(directory, "summary.json"), "utf8"));
if (!safeSlug.test(summary.version)) throw new Error("Invalid snapshot version.");

const files = [];
let recordCount = 0;
for (const period of ["ytd", "all"]) {
  for (const section of summary.periods[period]) {
    if (!safeSlug.test(section.id)) throw new Error("Invalid section identifier.");
    const expectedAmount = section.differenceCents ?? section.newCents ?? section.oldCents;
    const reasonAmount = section.reasons.reduce((sum, reason) => sum + reason.cents, 0);
    if (expectedAmount !== null && reasonAmount !== expectedAmount) throw new Error(`Unbalanced section: ${section.id}`);
    for (const reason of section.reasons) {
      if (!safeSlug.test(reason.id)) throw new Error("Invalid reason identifier.");
      let cents = 0, count = 0;
      for (let page = 1; page <= Math.ceil(reason.count / 50); page++) {
        const path = `${summary.version}/${period}/${section.id}/${reason.id}/${page}.json`;
        const { records } = JSON.parse(await readFile(join(directory, path), "utf8"));
        if (records.length > 50) throw new Error(`Oversized audit page: ${path}`);
        for (const record of records) {
          if (!airtableId.test(record.id) || !airtableId.test(record.table) || !Number.isSafeInteger(record.cents)
            || (record.counterpart && (!airtableId.test(record.counterpart.id) || !airtableId.test(record.counterpart.table)))) {
            throw new Error(`Invalid record in ${path}`);
          }
          cents += record.cents;
          count++;
        }
        files.push(path);
      }
      if (reason.count && (cents !== reason.cents || count !== reason.count)) throw new Error(`Unbalanced records: ${section.id}/${reason.id}`);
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
  const result = await storage.upload(path, await readFile(join(directory, path)), {
    upsert, contentType: "application/json", cacheControl: "0",
  });
  if (result.error) throw new Error(`Upload failed for ${path}: ${result.error.message}`);
}

for (let i = 0; i < files.length; i += 12) await Promise.all(files.slice(i, i + 12).map(path => upload(path, true)));
await upload("summary.json", true);
const saved = await storage.download("summary.json");
if (saved.error || JSON.parse(await saved.data.text()).version !== summary.version) throw new Error("Snapshot readback failed.");
const sample = files[0];
if (sample) {
  const detail = await storage.download(sample);
  if (detail.error || detail.data.size !== (await stat(join(directory, sample))).size) throw new Error("Record readback failed.");
}
const anonResponse = await fetch(`${url}/storage/v1/object/public/${bucket}/summary.json`);
if (anonResponse.ok) throw new Error("The snapshot was accessible via a public URL.");
console.log(`Published ${summary.version} to ${environment}. Verified ${files.length} record pages and ${recordCount} linked record appearances.`);
