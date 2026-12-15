import type { ReactNode } from "react";

type HeaderProps = {
  title: string;
  description?: string;
  actions?: ReactNode;
  printLogo?: ReactNode;
  period?: string;
};

export function ReportPageHeader({ title, description, actions, printLogo, period }: HeaderProps) {
  return (
    <header className="report-header">
      {printLogo}
      <div className="report-heading">
        <h1 className="report-title">{title}</h1>
        {description && <p className="report-entity">{description}</p>}
        {period && <p className="report-period">{period}</p>}
      </div>
      {actions && <div className="report-header-actions no-print">{actions}</div>}
    </header>
  );
}
