import { ReconciliationWorkspace } from "@/components/ReconciliationWorkspace";
import { createClient } from "@/lib/supabase/server";
import { parseReconciliationHistory, readReconciliationOverview } from "@/lib/reconciliation/overview";

export const metadata = { title: "Reconciliation - Chicago Brass Finance" };

export default async function ReconciliationPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  if (params.account) return <ReconciliationWorkspace />;
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;
  const filter = parseReconciliationHistory(first(params.historyAccount), first(params.historyPage));
  if (!filter) return <ReconciliationWorkspace />;
  const { data } = await readReconciliationOverview(await createClient(), filter, true);
  return <ReconciliationWorkspace initialOverview={data ?? undefined} />;
}
