import { supabaseConfig } from "@/lib/supabase/config";

export const EXPENSE_ISSUES_URL = "/api/maintenance/issues";
export const ISSUE_NOTE_LIMIT = 4000;

export const ISSUE_CATEGORY_LABELS = {
  expense: "Expenses",
  invoice_entry: "Invoice Entry",
  payment: "Payments",
} as const;

export type IssueCategory = keyof typeof ISSUE_CATEGORY_LABELS;

export type MaintenanceIssue = {
  category: IssueCategory;
  id: string;
  rules: { code: string; trigger: string | null; source: string | null }[];
  title: string;
  context: string;
  finding: string;
  question: string | null;
  recommendation: string;
  examples: { label: string; detail: string; url: string }[];
  notes: string;
  resolved: boolean;
};

export function expenseMaintenanceEnabled() {
  const host = new URL(supabaseConfig().url).hostname;
  return host === "yiuzyntqddjriaflwgcc.supabase.co" || host === "inzobaubbikyiekcfarj.supabase.co";
}
