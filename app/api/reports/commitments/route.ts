import { ledgerRead, reportUser } from "@/lib/reports/report-session";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET() {
  try { await reportUser(); }
  catch { return Response.json({ error: "Sign in to view commitments." }, { status: 401, headers }); }
  try {
    return await ledgerRead(async client => {
      const { data, error } = await client.rpc("get_inventory_commitment_details");
      if (error) throw error;
      return Response.json(data, { headers });
    });
  } catch {
    return Response.json({ error: "Unable to load commitments." }, { status: 503, headers });
  }
}
