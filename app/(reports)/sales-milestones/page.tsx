import { revalidatePath } from "next/cache";
import { Button } from "@/components/Button";
import { ColumnHeader, DataTable } from "@/components/DataTable";
import { todayChicago } from "@/lib/dates";
import { formatReportAmount } from "@/lib/format";
import { branchParam, NO_BRANCH, OVERHEAD_BRANCHES } from "@/lib/reports/branch";
import { ledgerRead } from "@/lib/reports/report-session";
import { isDeliveredCost, isSalesMilestone, salesMilestones, salesMilestoneSourceUrl } from "@/lib/reports/sales-milestones";
const dateValue = /^\d{4}-\d{2}-\d{2}$/;
const sourceId = /^rec[A-Za-z0-9]{14}$/;
const pageSize = 100;

async function changeReversal(form: FormData) {
  "use server";
  const id = String(form.get("record"));
  const milestone = String(form.get("milestone"));
  const action = form.get("action");
  if (action !== "reverse" && action !== "restore") throw new Error("Invalid reporting action.");
  if (!sourceId.test(id) || !isSalesMilestone(milestone) || isDeliveredCost(milestone)) throw new Error("Invalid sales record.");
  await ledgerRead(async client => {
    const { error } = await client.rpc("set_mta_sales_reversal", {
      p_record_id: id, p_milestone: milestone, p_reverse: action === "reverse",
    });
    if (error) throw new Error(error.message);
  });
  revalidatePath("/sales-milestones");
  revalidatePath("/income-statement");
}

export default async function SalesMilestonePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const today = todayChicago();
  const from = params.from && dateValue.test(params.from) ? params.from : `${today.slice(0, 4)}-01-01`;
  const to = params.to && dateValue.test(params.to) ? params.to : today;
  const milestone = isSalesMilestone(params.milestone) && !isDeliveredCost(params.milestone) ? params.milestone : "converted";
  const branch = branchParam(params.branch);
  const page = Math.max(1, Math.min(10000, Number.parseInt(params.page ?? "1", 10) || 1));
  const record = params.record && sourceId.test(params.record) ? params.record : undefined;

  const [result, role, history] = await ledgerRead(async client => {
    let query = client.from("mta_sales_milestones").select("*", { count: "exact" })
      .eq("milestone", milestone).gte("event_date", from).lte("event_date", to);
    if (branch === NO_BRANCH) query = query.is("branch", null);
    else if (branch === "Overhead") query = query.in("branch", OVERHEAD_BRANCHES);
    else if (branch) query = query.eq("branch", branch);
    return Promise.all([
      query.order("event_date", { ascending: false }).order("record_id").range((page - 1) * pageSize, page * pageSize - 1),
      client.rpc("current_app_role"),
      record ? client.from("mta_sales_history").select("id,recorded_at,current")
        .eq("milestone", milestone).eq("record_id", record).order("id", { ascending: false }).limit(100) : null,
    ]);
  });
  if (result.error || history?.error) throw new Error(result.error?.message ?? history?.error?.message);
  const canReverse = ["finance", "admin"].includes(role.data);
  const link = (pageNumber: number, recordId?: string) => `/sales-milestones?${new URLSearchParams({
    milestone, from, to, page: String(pageNumber), ...(branch ? { branch } : {}), ...(recordId ? { record: recordId } : {}),
  })}`;
  return (
    <section className="report-card">
      <header className="report-status">
        <a href="/income-statement">Income Statement</a>
        <h1>{salesMilestones[milestone].label}</h1>
        <p>{from} to {to} · {branch ?? "Consolidated"}</p>
      </header>
      <div className="table-wrap">
        <DataTable className="report-table">
          <thead><tr>{["Date", salesMilestones[milestone].recordLabel, "Branch", "Amount", "Status", "Action"].map(label => <ColumnHeader key={label}>{label}</ColumnHeader>)}</tr></thead>
          <tbody>{(result.data ?? []).map(row => <tr key={row.record_id}>
            <td>{row.event_date}</td>
            <td><a href={salesMilestoneSourceUrl(milestone, row.record_id)} target="_blank" rel="noreferrer">{row.record_id}</a></td>
            <td>{row.branch ?? "Unassigned"}</td>
            <td>{formatReportAmount(Number(row.amount))}</td>
            <td>{row.status}</td>
            <td><a href={link(page, row.record_id)}>History</a>
              {canReverse && row.status !== "ineligible" && <form action={changeReversal}>
                <input type="hidden" name="record" value={row.record_id} />
                <input type="hidden" name="milestone" value={milestone} />
                <Button type="submit" name="action" value={row.status === "active" ? "reverse" : "restore"}>
                  {row.status === "active" ? "Reverse" : "Allow resync"}
                </Button>
              </form>}
            </td>
          </tr>)}
          {result.data?.length === 0 && <tr><td colSpan={6}>No sales milestones in this period.</td></tr>}</tbody>
        </DataTable>
      </div>
      <footer className="report-status">
        {page > 1 && <a href={link(page - 1)}>Previous</a>}
        <span>{result.count ?? 0} records</span>
        {page * pageSize < (result.count ?? 0) && <a href={link(page + 1)}>Next</a>}
      </footer>
      {record && <section className="report-status"><h2>History for {record}</h2>
        <ul>{history?.data?.map(change => <li key={change.id}>
          {change.recorded_at} · {change.current.status} · {formatReportAmount(Number(change.current.amount))}
        </li>)}</ul>
      </section>}
    </section>
  );
}
