import { NextResponse } from "next/server";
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
  const isDetail = searchParams.size > 0;
  if (isDetail && (
    (period !== "ytd" && period !== "all") || !slug.test(version) ||
    !slug.test(section) || !slug.test(reason) || !/^[1-9][0-9]{0,3}$/.test(page)
  )) {
    return NextResponse.json({ error: "Invalid audit selection." }, { status: 400, headers });
  }

  const path = isDetail ? `${version}/${period}/${section}/${reason}/${page}.json` : "summary.json";
  try {
    const { data, error } = await ledgerRead(client => client.storage.from("converted-discrepancy").download(path));
    if (error || !data) {
      const message = isDetail ? "These records could not be loaded." : "The audit snapshot is unavailable.";
      return NextResponse.json({ error: message }, { status: 503, headers });
    }
    return NextResponse.json(await new Response(data).json(), { headers });
  } catch {
    return NextResponse.json({ error: "The audit data could not be loaded." }, { status: 503, headers });
  }
}
