import { ReportScrollbars } from "@/components/ReportScrollbars";
import "@/components/mobile-reports.css";
import { canReadOriginal, ledgerRead, reportUser } from "@/lib/reports/report-session";
import { DismissibleMenu } from "@/components/DismissibleMenu";
import { ReportMenu } from "@/components/NavLinks";
import { ReportContent, ReportNavigationProvider, SyncLedgerButton } from "@/components/ReportNavigation";
import { LOGO_HEIGHT, LOGO_WIDTH } from "@/lib/reports/logo";
import { ReportDataProvider } from "@/components/ReportData";
import { ReportApplication } from "@/components/ReportApplication";
import { expenseMaintenanceEnabled } from "@/lib/progress/expense-issues";
import { supabaseConfig } from "@/lib/supabase/config";
import { headers } from "next/headers";
import { initialReportReads } from "@/lib/reports/initial-reads";

export const dynamic = "force-dynamic";

export default async function ReportsLayout({ children }: { children: React.ReactNode }) {
  // Shares the page's Auth check. A failure here is left for the page's error boundary to report.
  const user = await reportUser().catch(() => null);
  const maintenance = expenseMaintenanceEnabled();
  const path = (await headers()).get("x-finance-request");
  // Ordinary reports are already authorized. Overlap their data with the nav permission read.
  const isMaintenance = path?.startsWith("/progress");
  const initial = user && path && !isMaintenance ? initialReportReads(path, maintenance) : [];
  const [canViewMaintenance, canViewOriginal] = await Promise.all([
    !!user && ledgerRead(async client => {
      const { data } = await client.rpc("can_view_maintenance");
      return data === true;
    }).catch(() => false),
    !!user && canReadOriginal(),
  ]);
  if (path && isMaintenance && canViewMaintenance) initial.push(...initialReportReads(path, maintenance));
  const initials = user?.email?.split("@")[0].split(/[._-]/).map(part => part[0]).join("").slice(0, 2).toUpperCase() || "CB";

  return (
    <ReportDataProvider key={user?.id} userId={user?.id} initial={initial}><ReportNavigationProvider><div className="app-shell reports-shell">
      <a className="report-skip-link no-print" href="#report-content">Skip to report</a>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="brand-logo" src="/images/chicago-brass-white.png" width={LOGO_WIDTH} height={LOGO_HEIGHT} alt="Chicago Brass" />
          </div>
          <ReportMenu maintenance={maintenance} canViewMaintenance={canViewMaintenance} />
          <div className="ledger-actions">
            {user && process.env.LEDGER_WEBHOOK_SECRET && new URL(supabaseConfig().url).hostname === "inzobaubbikyiekcfarj.supabase.co" && <SyncLedgerButton />}
          </div>
          <DismissibleMenu className="account-menu">
            <summary className="account-trigger" aria-label="Account menu"><span className="account-avatar" aria-hidden="true">{initials}</span><span aria-hidden="true">▾</span></summary>
            <div className="account-menu-panel">
              <p className="account-email">{user?.email}</p>
              <a href="/account">Change password</a>
              <form action="/auth/signout" method="post"><button type="submit">Sign out</button></form>
            </div>
          </DismissibleMenu>
        </div>
      </header>
      <ReportContent><ReportApplication canViewOriginal={canViewOriginal} maintenance={maintenance} canViewMaintenance={canViewMaintenance}>{children}</ReportApplication></ReportContent>
      <ReportScrollbars />
    </div></ReportNavigationProvider></ReportDataProvider>
  );
}
