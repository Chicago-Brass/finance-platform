"use client";

import { slidingSelection } from "./slidingSelection";
import { ReportLink, useReportPath } from "./ReportNavigation";

const LINKS = [
  { href: "/income-statement", label: "Income Statement" },
  { href: "/balance-sheet", label: "Balance Sheet" },
  { href: "/general-ledger", label: "General Ledger" },
  { href: "/reconciliation", label: "Reconciliation" },
  { href: "/periods", label: "Periods" },
  { href: "/progress", label: "Progress" },
];

export function NavLinks({ maintenance = false, canViewMaintenance = true }: { maintenance?: boolean; canViewMaintenance?: boolean } = {}) {
  const path = useReportPath();
  return (
    <nav ref={slidingSelection} className="nav" aria-label="Reports">
      {LINKS.filter(link => canViewMaintenance || link.href !== "/progress").map((l) => (
        <ReportLink key={l.href} href={l.href} className={path === l.href ? "nav-link active" : "nav-link"} aria-current={path === l.href ? "page" : undefined}>
          <span className="nav-link-width" aria-hidden="true">{maintenance && l.href === "/progress" ? "Maintenance" : l.label}</span>
          <span>{maintenance && l.href === "/progress" ? "Maintenance" : l.label}</span>
        </ReportLink>
      ))}
    </nav>
  );
}
