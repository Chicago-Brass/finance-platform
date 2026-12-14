export const REPORT_BRANCHES = ["Chicago", "Minneapolis", "Milwaukee", "Overhead"] as const;

export const NO_BRANCH = "no-branch";
export const OVERHEAD_BRANCHES = ["Overhead", "Corporate", "Operations", "Out of Market"];

export function branchParam(value: unknown): string | undefined {
  if (typeof value === "string" && OVERHEAD_BRANCHES.includes(value)) return "Overhead";
  return typeof value === "string" && (value === NO_BRANCH || REPORT_BRANCHES.some(branch => branch === value)) ? value : undefined;
}

export function branchLabel(value?: string) { return value === NO_BRANCH ? "No branch" : value || "Consolidated"; }
