import type { ReactNode } from "react";

/** One-row heading shared by the Trial Balance, General Ledger and T-Chart pages. */
export function ReportPageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="report-header">
      <div className="report-heading"><h1 className="report-title">{title}</h1>{description && <p className="report-entity">{description}</p>}</div>
      {actions && <div className="report-header-actions">{actions}</div>}
    </header>
  );
}
