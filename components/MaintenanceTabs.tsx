import { ReportLink } from "./ReportNavigation";
import "./maintenance.css";

export function MaintenanceTabs({ active }: { active: "progress" | "issues" }) {
  return <nav className="maintenance-tabs" aria-label="Maintenance views">
    <ReportLink href="/progress" aria-current={active === "progress" ? "page" : undefined}>Progress</ReportLink>
    <ReportLink href="/progress?tab=issues" aria-current={active === "issues" ? "page" : undefined}>Issues</ReportLink>
  </nav>;
}
