import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getGeneralLedger, getLedgerAccounts, getLedgerCount } from "@/lib/reports/ledger";
import { PERIOD_PAGE_SIZE, periodQueryRange } from "@/lib/periods/ranges";

export const dynamic = "force-dynamic";
const reviewJournals = "journals:journal_entries!journal_entries_posting_request_id_fkey(id,entry_number,status,description,rule_code)";
export async function GET(request: Request) {
  const client = await createClient();
  const { data: auth, error: authError } = await client.auth.getClaims();
  if (authError || !auth?.claims?.email)
    return NextResponse.json(
      { error: "Sign in to view periods." },
      { status: 401 },
    );
  const params = new URL(request.url).searchParams;
  let selection: ReturnType<typeof periodQueryRange>;
  try { selection = periodQueryRange(params); }
  catch (error) { return NextResponse.json({error: error instanceof Error ? error.message : "Choose a valid date range."}, {status: 400}); }
  const {selected, overview} = selection;
  const page = Math.max(1, Math.min(10000, Math.floor(Number(params.get("page"))) || 1));
  const from = (page - 1) * PERIOD_PAGE_SIZE;
  const to = from + PERIOD_PAGE_SIZE - 1;
  const tab = params.get("tab") ?? "posted";
  try {
    const requestId = params.get("requestId");
    if (requestId) {
      if (!/^[0-9a-f-]{36}$/i.test(requestId))
        throw new Error("Invalid request");
      const { data: item, error } = await client
        .from("ledger_posting_requests")
        .select(`*,${reviewJournals}`)
        .eq("id", requestId)
        .single();
      if (error) throw error;
      const [accounts, lines] = await Promise.all([
        client.from("accounts").select("code,name,airtable_record_id"),
        item.kind === "reversal" && !item.journals?.length && item.target_journal_ids.length
          ? client
              .from("journal_lines")
              .select("entry_id,line_no,account_code,debit,credit")
              .in("entry_id", item.target_journal_ids)
              .order("line_no")
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (accounts.error || lines.error) throw new Error("Details unavailable");
      return NextResponse.json(
        { item, accounts: accounts.data, lines: lines.data },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const requests = tab === "pending"
      ? client.from("ledger_posting_requests")
          .select(
            `id,kind,source_table,source_record_id,event_type,accounting_date,approved_entry_date,status,created_at,reviewed_at,reviewed_by,review_reason,last_error,writeback_pending,payload,${reviewJournals}`,
            { count: "exact" },
          )
          .gte("accounting_date", selected.from).lte("accounting_date", selected.to)
          .neq("status", "superseded").order("created_at", { ascending: false }).range(from, to)
      : null;
    const detail = requests
      ? (params.get("status") === "all" ? requests : requests.or("status.eq.pending,writeback_pending.eq.true"))
      : tab === "amount-adjustments"
        ? client.from("ledger_amount_reviews")
            .select("source_table,source_record_id,rule_code,reason,updated_at", { count: "exact" })
            .order("updated_at", { ascending: false })
            .order("source_table").order("source_record_id").order("rule_code").range(from, to)
        : tab === "history"
          ? client.from("ledger_period_history").select("*", { count: "exact" })
              .gte("period_month", selected.from).lte("period_month", selected.to)
              .order("created_at", { ascending: false }).range(from, to)
          : Promise.all([
              getGeneralLedger(selected.from, selected.to, page, {}, PERIOD_PAGE_SIZE),
              getLedgerCount(selected.from, selected.to),
              getLedgerAccounts(),
            ]).then(([ledger, count, accounts]) => ({ data: ledger.rows, count, accounts, error: null }));
    const [membership, periods, rows] = await Promise.all([
      client
        .from("app_users")
        .select("active,can_manage_periods,can_approve_postings")
        .eq("email", String(auth.claims.email).toLowerCase())
        .single(),
      client
        .from("v_period_overview")
        .select("*")
        .gte("period_month", overview.from)
        .lte("period_month", overview.to)
        .order("period_month"),
      detail,
    ]);
    if (membership.error || periods.error || rows.error)
      throw new Error("Period query failed");
    return NextResponse.json(
      {
        canManage: membership.data.can_manage_periods,
        canApprove: Boolean(membership.data.active && membership.data.can_manage_periods && membership.data.can_approve_postings),
        periods: periods.data,
        rows: rows.data,
        total: rows.count,
        ...("accounts" in rows ? { accounts: rows.accounts } : {}),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Period data could not be loaded. Please retry." },
      { status: 503 },
    );
  }
}
