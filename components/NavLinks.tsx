"use client";

import { useEffect, useRef } from "react";
import { reportRequests } from "@/lib/reports/report-requests";
import { useReportRead } from "./ReportData";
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
  const read = useReportRead();
  const timer = useRef<number | undefined>(undefined);
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => cancel, [path]);
  function warm(href: string) {
    cancel();
    if (href === path) return;
    for (const url of reportRequests(href, maintenance)) void read(url).catch(() => {});
  }
  return (
    <nav ref={slidingSelection} className="nav" aria-label="Reports">
      {LINKS.filter(link => canViewMaintenance || link.href !== "/progress").map((l) => (
        <ReportLink key={l.href} href={l.href}
          onPointerEnter={event => {
            cancel();
            if (event.pointerType === "mouse") timer.current = window.setTimeout(() => warm(l.href), 150);
          }}
          onPointerLeave={cancel} onPointerDown={() => warm(l.href)}
          onFocus={event => { if (event.currentTarget.matches(":focus-visible")) warm(l.href); }}
          className={path === l.href ? "nav-link active" : "nav-link"} aria-current={path === l.href ? "page" : undefined}>
          <span className="nav-link-width" aria-hidden="true">{maintenance && l.href === "/progress" ? "Maintenance" : l.label}</span>
          <span>{maintenance && l.href === "/progress" ? "Maintenance" : l.label}</span>
        </ReportLink>
      ))}
    </nav>
  );
}
