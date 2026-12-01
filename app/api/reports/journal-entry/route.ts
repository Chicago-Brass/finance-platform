import { todayChicago } from "@/lib/dates";
import { canReverseJournals, getJournalReversalTarget, journalCanShowReversal } from "@/lib/reports/journal-reversal";
import { supabaseConfig } from "@/lib/supabase/config";
import { getJournalEntry, journalEntryNumber } from "@/lib/reports/journal-entry";
import { reportUser } from "@/lib/reports/report-session";

export const maxDuration = 120;
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try { await reportUser(); }
  catch { return Response.json({ error: "Sign in to load journal entries." }, { status: 401, headers }); }
  try {
    const entryNumber = journalEntryNumber(new URL(request.url).searchParams.get("entry"));
    const entry = await getJournalEntry(entryNumber);
    if (!entry) return Response.json({ error: "Journal entry is not available." }, { status: 404, headers });
    return Response.json({ ...entry, canReverse: await journalCanShowReversal(entry).catch(() => false) }, { headers });
  } catch (error) {
    if (error instanceof RangeError) return Response.json({ error: error.message }, { status: 400, headers });
    return Response.json({ error: "Journal entry could not be loaded. Try again." }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const json = (body: object, status = 200) => Response.json(body, { status, headers });
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return json({ error: "Use this site's Reverse entry button." }, 403);
  try { await reportUser(); }
  catch { return json({ error: "Sign in to reverse a journal entry." }, 401); }

  try {
    if (!await canReverseJournals()) return json({ error: "You do not have permission to reverse journal entries." }, 403);
    const entryNumber = journalEntryNumber(new URL(request.url).searchParams.get("entry"));
    const target = await getJournalReversalTarget(entryNumber);
    if (!target) return json({ error: "This journal entry cannot be reversed." }, 409);

    const secret = process.env.LEDGER_WEBHOOK_SECRET;
    const { url } = supabaseConfig();
    if (!secret || new URL(url).hostname !== "inzobaubbikyiekcfarj.supabase.co")
      return json({ error: "Dashboard reversals are not configured here." }, 503);
    const response = await fetch(new URL("/functions/v1/ledger-reversal", url), {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "x-ledger-secret": secret, "x-region": "us-west-2" },
      body: JSON.stringify({ dashboard: {
        source: { tableId: target.source_table, recordId: target.source_record_id },
        journalEntryId: target.id,
        reversalDate: todayChicago(),
      } }),
      signal: AbortSignal.timeout(105_000),
    });
    const result = await response.json();
    if (!response.ok) {
      if (result.code === "airtable_writeback_failed")
        return json({ error: "The reversal may already exist. Retry to finish syncing its Airtable reference." }, 503);
      if ((response.status === 400 || response.status === 409) && typeof result.error === "string")
        return json({ error: result.error }, response.status);
      throw new Error("Reversal response could not be confirmed.");
    }
    if (result.status === "rejected") return json({ error: "This reversal was rejected in Periods." }, 409);
    if (result.status === "pending_review") return json({ status: "pending_review" });
    if (result.results?.some((row: { journalEntryId: string; reversalJournalEntryId?: string }) =>
      row.journalEntryId === target.id && row.reversalJournalEntryId)) return json({ status: "reversed" });
    throw new Error("Reversal response did not include this journal.");
  } catch (error) {
    if (error instanceof RangeError) return json({ error: error.message }, 400);
    return json({ error: "The reversal could not be confirmed. Check the ledger before trying again." }, 503);
  }
}
