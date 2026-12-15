"use client";

import { SidebarScrollThumb } from "./SidebarScrollThumb";
import { Button } from "./Button";
import { useEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { ReportIcon } from "./ReportIcons";
import { SidebarResizeHandle } from "./SidebarResizeHandle";
import type { SidebarWidthGroup } from "./SidebarResizeHandle";
import "./account-drawer.css";

const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex='-1'])";

/** Shared modal behavior for account activity and full journal entries. */
export function DetailDrawer({ titleId, descriptionId, className = "", resize = "detail", onClose, children }: {
  titleId: string; descriptionId?: string; className?: string; onClose: () => void; children: ReactNode;
  resize?: Exclude<SidebarWidthGroup, "analytics"> | false;
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>("[data-drawer-close]")?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") { event.stopPropagation(); onClose(); return; }
    if (event.key !== "Tab" || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(item => item.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  return <div className="drill-layer no-print">
    <div className="drill-scrim" aria-hidden="true" onPointerDown={onClose} />
    <aside ref={panel} id={`${titleId}-drawer`} className={`drill-drawer ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} onKeyDown={keyDown}>
      {resize && <SidebarResizeHandle group={resize} controls={`${titleId}-drawer`} />}
      {children}
      <SidebarScrollThumb />
    </aside>
  </div>;
}

export function DrawerExportButton({ disabled, exporting = false, onClick }: { disabled?: boolean; exporting?: boolean; onClick: () => void }) {
  return <Button className="drill-export" aria-label={exporting ? "Preparing export" : "Export Current View"} disabled={disabled} onClick={onClick}>
    <ReportIcon name="excel" />{exporting ? "Preparing export..." : "Export Current View"}
  </Button>;
}

type DrawerHeaderProps = {
  titleId: string;
  title: string;
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  children?: ReactNode;
  closeLabel: string;
  closeDisabled?: boolean;
  onClose: () => void;
};

export function DrawerHeader({ titleId, title, eyebrow, subtitle, children, closeLabel, closeDisabled, onClose }: DrawerHeaderProps) {
  return <header className="drill-header">
    <div className="drill-heading">
      {eyebrow}
      <h2 id={titleId} title={title}>{title}</h2>
      {subtitle}
    </div>
    {children}
    <button data-drawer-close type="button" className="drill-icon-button drill-close"
      aria-label={closeLabel} disabled={closeDisabled} onClick={onClose}>
      <svg className="drill-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
    </button>
  </header>;
}
