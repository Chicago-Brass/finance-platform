import postgres from "npm:postgres@3.4.9";
import { base, fields, salesMilestones, table } from "./rules.mjs";

const dbUrl = Deno.env.get("SUPABASE_DB_URL");
const sql = dbUrl ? postgres(dbUrl, { prepare: false, max: 1, idle_timeout: 10, ssl: { rejectUnauthorized: true } }) : null;
const secret = Deno.env.get("LEDGER_WEBHOOK_SECRET");
const airtableToken = Deno.env.get("LEDGER_AIRTABLE_READ_PAT") ?? Deno.env.get("AIRTABLE_PAT");
const chicagoDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" });

Deno.serve(async request => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!secret || request.headers.get("x-ledger-secret") !== secret) return new Response(null, { status: 401 });
  if (!sql || !airtableToken) return Response.json({ error: "Sales sync is not configured." }, { status: 503 });

  try {
    const body = await request.json();
    const today = chicagoDate.format(new Date());
    const from = `${today.slice(0, 4)}-01-01`;
    const result = await sql.begin(async tx => {
      await tx`set local role service_role`;
      const [{ locked }] = await tx`select pg_try_advisory_xact_lock(970041) as locked`;
      if (!locked) return { done: false, busy: true };
      let [scan] = await tx`
        select id, date_from::text, date_to::text, cursor
        from ledger_private.mta_sales_scans where completed_at is null
      `;
      if (!scan) {
        const [{ exists: ranToday }] = await tx`
          select exists (select 1 from ledger_private.mta_sales_scans
            where completed_at is not null and date_to = ${today}::date)
        `;
        if (body.resumeOnly || (body.nightly && ranToday)) return { done: true, skipped: true };
        [scan] = await tx`
          insert into ledger_private.mta_sales_scans(date_from, date_to) values (${from}::date, ${today}::date)
          returning id, date_from::text, date_to::text, cursor
        `;
      }

      let cursor = scan.cursor;
      for (let page = 0; page < 12; page++) {
        const url = new URL(`https://api.airtable.com/v0/${base}/${table}`);
        url.searchParams.set("returnFieldsByFieldId", "true");
        url.searchParams.set("pageSize", "100");
        for (const field of Object.values(fields)) url.searchParams.append("fields[]", field);
        url.searchParams.set("filterByFormula", `OR({Converted Date (Rollup)}>=DATETIME_PARSE('${scan.date_from}'),{Delivered Date}>=DATETIME_PARSE('${scan.date_from}'))`);
        if (cursor) url.searchParams.set("offset", cursor);
        const response = await fetch(url, { headers: { Authorization: `Bearer ${airtableToken}` }, signal: AbortSignal.timeout(15_000) });
        if (!response.ok) {
          const error = await response.json().catch(() => ({}));
          if (cursor && error.error?.type === "LIST_RECORDS_ITERATOR_NOT_AVAILABLE") {
            await tx`delete from ledger_private.mta_sales_scan_items where scan_id = ${scan.id}`;
            await tx`update ledger_private.mta_sales_scans set cursor = null where id = ${scan.id}`;
            return { done: false, restarted: true };
          }
          throw new Error(`Airtable MTA read failed (${response.status}).`);
        }
        const data = await response.json();
        const items = data.records.flatMap((record: Parameters<typeof salesMilestones>[0]) => salesMilestones(record, scan.date_from, scan.date_to));
        if (items.length) await tx`
          insert into ledger_private.mta_sales_scan_items(scan_id, record_id, milestone, event_date, branch, amount)
          select ${scan.id}, record_id, milestone, event_date, branch, amount
          from jsonb_to_recordset(${tx.json(items)}) as item(record_id text, milestone text, event_date date, branch text, amount numeric)
          on conflict (scan_id, record_id, milestone) do update set
            event_date = excluded.event_date, branch = excluded.branch, amount = excluded.amount
        `;
        cursor = data.offset ?? null;
        if (!cursor) {
          await tx`select ledger_private.publish_mta_sales_scan(${scan.id})`;
          return { done: true, scanId: scan.id };
        }
      }
      await tx`update ledger_private.mta_sales_scans set cursor = ${cursor} where id = ${scan.id}`;
      return { done: false, scanId: scan.id };
    });
    return Response.json(result);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Sales sync failed.");
    return Response.json({ error: "Sales sync failed. The last completed scan remains available." }, { status: 502 });
  }
});
