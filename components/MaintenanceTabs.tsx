import { slidingSelection } from "./slidingSelection";
import { ReportLink } from "./ReportNavigation";
import { ReportIcon } from "./ReportIcons";
import "./maintenance.css";

// Monitoring and Issues mount separate page trees. Carry the previous
// underline through that React commit only, never across a fresh page visit.
let departing: string | undefined;
function maintenanceSlider(group: HTMLElement | null) {
  if (!group) return;
  const active = group.querySelector('[aria-current="page"]')?.getAttribute("href");
  if (departing && departing !== active) {
    const previous = Array.from(group.querySelectorAll("a")).find(link => link.getAttribute("href") === departing);
    if (previous) {
      group.style.setProperty("--slider-x", previous.offsetLeft + "px");
      group.style.setProperty("--slider-width", previous.offsetWidth + "px");
      group.setAttribute("data-slider", "");
    }
  }
  const disconnect = slidingSelection(group);
  return () => {
    disconnect?.();
    departing = active ?? undefined;
    queueMicrotask(() => { departing = undefined; });
  };
}

export function MaintenanceTabs({ active }: { active: "progress" | "issues" }) {
  return <nav ref={maintenanceSlider} className="maintenance-tabs" aria-label="Maintenance views">
    <ReportLink href="/progress" aria-current={active === "progress" ? "page" : undefined}>Monitoring</ReportLink>
    <ReportLink href="/progress?tab=issues" aria-current={active === "issues" ? "page" : undefined}>Issues</ReportLink>
    <a href="/documentation" target="_blank" rel="noopener noreferrer" aria-label="Documentation (opens in a new tab)">
      Documentation <ReportIcon name="externalLink" />
    </a>
    <a href="/discrepancy-reports" target="_blank" rel="noopener noreferrer">
      Airtable Discrepancy Report <ReportIcon name="externalLink" />
    </a>
    <a href="/discrepancy-reports?tab=ledger" target="_blank" rel="noopener noreferrer">
      Ledger Discrepancy Report <ReportIcon name="externalLink" />
    </a>
    <a href="/discrepancy-reports?tab=old-vercel" target="_blank" rel="noopener noreferrer">
      AT Old vs Vercel <ReportIcon name="externalLink" />
    </a>
  </nav>;
}
