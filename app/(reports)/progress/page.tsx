import { ExpenseIssues } from "@/components/ExpenseIssues";
import { MaintenanceMonitoring } from "@/components/MaintenanceMonitoring";
import { expenseMaintenanceEnabled } from "@/lib/progress/expense-issues";

export const metadata = { title: "Maintenance - Chicago Brass Finance" };

export default async function MaintenancePage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return tab === "issues" && expenseMaintenanceEnabled() ? <ExpenseIssues /> : <MaintenanceMonitoring />;
}
