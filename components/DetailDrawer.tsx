"use client";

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
    </aside>
  </div>;
}

export function DrawerExportButton({ disabled, exporting = false, onClick }: { disabled?: boolean; exporting?: boolean; onClick: () => void }) {
  return <button type="button" className="btn btn-quiet drill-export" disabled={disabled} onClick={onClick}>
    <ReportIcon name="excel" />{exporting ? "Preparing export..." : "Export Current View"}
  </button>;
}
