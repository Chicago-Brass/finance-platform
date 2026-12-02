import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { todayChicago } from "@/lib/dates";
import { historyPageSize, type Session } from "@/lib/reconciliation/model";

export const dynamic = "force-dynamic";
const accountCode = /^[\d.]{1,20}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const date = /^\d{4}-\d{2}-\d{2}$/;
const summaryFields = "id,account_code,statement_start,statement_end,opening_cents,ending_cents,finished_at,reconciliation_basis";
const response = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request) {
  const client = await createClient();
  const params = new URL(request.url).searchParams;
  const code = params.get("account");
  const id = params.get("statement");
  const view = params.get("view");
  if ((code && !accountCode.test(code)) || (id && (!code || !uuid.test(id)))) {
    return response({ error: "Select a valid account and statement." }, 400);
  }
  if (view === "overview") {
    const filter = params.get("historyAccount");
    const page = Number(params.get("page") ?? 1);
    if ((filter && !accountCode.test(filter)) || !Number.isSafeInteger(page) || page < 1 || page > 1000000) {
      return response({ error: "Select a valid history filter." }, 400);
    }
    const offset = (page - 1) * historyPageSize;
    let historyQuery = client.from("bank_reconciliations").select(summaryFields, { count: "exact" })
      .not("finished_at", "is", null).order("finished_at", { ascending: false }).order("statement_end", { ascending: false }).order("id", { ascending: false })
      .range(offset, offset + historyPageSize - 1);
    if (filter) historyQuery = historyQuery.eq("account_code", filter);
    const [role, accounts, draft, history] = await Promise.all([
      client.rpc("current_app_role"),
      client.rpc("reconciliation_account_summaries", { p_as_of: todayChicago() }),
      client.from("bank_reconciliations").select(summaryFields).is("finished_at", null).maybeSingle(),
      historyQuery,
    ]);
    if (!role.data) return response({ error: "Sign in to access the reconciliation workspace." }, 403);
    if (accounts.error || draft.error || history.error) return response({ error: "Reconciliations could not be loaded. Please retry." }, 503);
    return response({ canManage: ["finance", "admin"].includes(role.data), accounts: accounts.data, draft: draft.data,
      history: history.data, historyCount: history.count ?? 0 });
  }
  if (view === "log") {
    if (!code || !id) return response({ error: "Select a completed statement." }, 400);
    const result = await client.from("bank_reconciliations").select(summaryFields + ",cleared")
      .eq("id", id).eq("account_code", code).not("finished_at", "is", null).maybeSingle();
    if (result.error) return response({ error: "The completed statement could not be loaded." }, 503);
    return result.data ? response({ session: result.data }) : response({ error: "Completed statement not found." }, 404);
  }

  const [role, accounts] = await Promise.all([
    client.rpc("current_app_role"),
    client.from("accounts").select("code,name,normal_balance").eq("active", true).eq("is_postable", true)
      .or("is_bank.eq.true,subtype.eq.credit_card").order("code"),
  ]);
  if (!role.data) return response({ error: "Sign in to access the reconciliation workspace." }, 403);
  if (accounts.error) return response({ error: "Accounts could not be loaded." }, 503);
  const canManage = ["finance", "admin"].includes(role.data);
  if (!code) return response({ canManage, accounts: accounts.data, session: null, lines: [], history: [] });

  let sessionQuery = client.from("bank_reconciliations").select(summaryFields + ",cleared").eq("account_code", code);
  sessionQuery = id ? sessionQuery.eq("id", id) : sessionQuery.is("finished_at", null);
  const [active, history] = await Promise.all([
    sessionQuery.maybeSingle(),
    view === "draft" ? Promise.resolve({ data: [], error: null })
      : client.from("bank_reconciliations").select(summaryFields).eq("account_code", code)
        .not("finished_at", "is", null).order("statement_end", { ascending: false }),
  ]);
  if (active.error || history.error) return response({ error: "Statements could not be loaded. Please retry." }, 503);
  const session = active.data as unknown as Session | null;
  if (id && !session) return response({ error: "Statement was not found for this account." }, 404);
  const result = session ? await client.rpc("reconciliation_activity", { p_id: session.id })
    : view === "draft" ? { data: [], error: null } : await client.rpc("reconciliation_preview", { p_account: code });
  if (result.error) return response({ error: "Ledger activity could not be loaded. Please retry." }, 503);
  return response({ canManage, accounts: accounts.data, session, lines: result.data, history: history.data });
}

export async function POST(request: Request) {
  const client = await createClient();
  const { data: role } = await client.rpc("current_app_role");
  if (!["finance", "admin"].includes(role)) return response({ error: "Finance access is required to reconcile an account." }, 403);
  const body = await request.json().catch(() => null);
  if (!body || !["start", "clear", "unclear", "clear_group", "unclear_group", "finish", "discard"].includes(body.action)) {
    return response({ error: "Invalid reconciliation action." }, 400);
  }
  if (body.action === "start") {
    if (typeof body.account !== "string" || !accountCode.test(body.account)
      || typeof body.start !== "string" || !date.test(body.start)
      || typeof body.end !== "string" || !date.test(body.end)
      || !Number.isSafeInteger(body.opening) || !Number.isSafeInteger(body.ending)) {
      return response({ error: "Enter valid statement dates and balances." }, 400);
    }
  } else if (typeof body.id !== "string" || !uuid.test(body.id)
    || (["clear", "unclear", "clear_group", "unclear_group"].includes(body.action) && (typeof body.line !== "string" || !/^\d{1,19}$/.test(body.line)))) {
    return response({ error: "Select a valid statement and ledger entry." }, 400);
  }

  const { data, error } = await client.rpc("change_bank_reconciliation", body.action === "start" ? {
    p_action: body.action, p_account: body.account, p_start: body.start, p_end: body.end,
    p_opening: body.opening, p_ending: body.ending,
  } : { p_action: body.action, p_id: body.id, p_line: typeof body.line === "string" ? body.line : null, p_confirmed: body.confirmed === true });
  if (error) {
    if (error.code === "23505" && error.message.includes("bank_reconciliations_single_draft")) {
      return response({ error: "A reconciliation is already in progress. Resume or cancel it before starting another." }, 409);
    }
    if (error.code === "P0001") return response({ error: error.message }, 409);
    return response({ error: "The reconciliation could not be saved. Please retry." }, 503);
  }
  return response({ session: data });
}
