import { NextResponse } from "next/server";
import { DISCREPANCY_PAGE_SIZE } from "@/lib/maintenance/discrepancy";
import type { DiscrepancyRecordPage, DiscrepancySnapshot } from "@/lib/maintenance/discrepancy";
import { ledgerRead } from "@/lib/reports/report-session";

const headers = { "Cache-Control": "private, no-store" };
const slug = /^[a-z0-9-]{1,64}$/;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const period = searchParams.get("period");
  const version = searchParams.get("version") ?? "";
  const section = searchParams.get("section") ?? "";
  const reason = searchParams.get("reason") ?? "";
  const page = searchParams.get("page") ?? "1";
  const report = searchParams.get("report");
  if (report && report !== "ledger" && report !== "old-vercel") return NextResponse.json({ error: "Invalid audit report." }, { status: 400, headers });
  const isDetail = searchParams.size > (report ? 1 : 0);
  if (report && period === "all") {
    return NextResponse.json({ error: "This comparison has a fixed period." }, { status: 400, headers });
  }
  if (isDetail && (
    (period !== "ytd" && period !== "all") || !slug.test(version) ||
    !slug.test(section) || !slug.test(reason) || !/^[1-9][0-9]{0,3}$/.test(page)
  )) {
    return NextResponse.json({ error: "Invalid audit selection." }, { status: 400, headers });
  }

  const ledgerPagesPerObject = 5;
  const ledgerDetail = report === "ledger" && isDetail;
  const file = ledgerDetail ? Math.ceil(Number(page) / ledgerPagesPerObject) : page;
  const path = isDetail ? `${version}/${period}/${section}/${reason}/${file}.json`
    : report === "old-vercel" ? "old-vercel-summary.json"
    : report === "ledger" ? "new-ledger-summary.json" : "summary.json";
  try {
    const { data, error } = await ledgerRead(client => client.storage.from("converted-discrepancy").download(path));
    if (error || !data) {
      const message = isDetail ? "These records could not be loaded." : "The audit snapshot is unavailable.";
      return NextResponse.json({ error: message }, { status: 503, headers });
    }
    const result = await new Response(data).json();
    if (report === "old-vercel" && isDetail) {
      return NextResponse.json({ references: result.records }, { headers });
    }
    if (ledgerDetail) {
      const start = (Number(page) - 1) % ledgerPagesPerObject * DISCREPANCY_PAGE_SIZE;
      const { records } = result as DiscrepancyRecordPage;
      return NextResponse.json({ records: records.slice(start, start + DISCREPANCY_PAGE_SIZE) }, { headers });
    }
    if (report === "ledger" && !isDetail) {
      const summary = result as DiscrepancySnapshot;
      return NextResponse.json({ ...summary, periods: { ytd: summary.periods.ytd } }, { headers });
    }
    return NextResponse.json(result, { headers });
  } catch {
    return NextResponse.json({ error: "The audit data could not be loaded." }, { status: 503, headers });
  }
}
