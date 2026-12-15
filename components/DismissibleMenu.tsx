"use client";

import { useEffect, useRef } from "react";
import type { ComponentPropsWithoutRef } from "react";

/** Native menus keep keyboard behavior and dismiss when interaction moves outside. */
export function DismissibleMenu({ onKeyDown, ...props }: ComponentPropsWithoutRef<"details">) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: Event) => {
      const details = menu.current, target = event.target as Node | null;
      if (!details?.open || !target || details.contains(target)) return;
      // Clicking blank space can focus the report container around the menu.
      if (event.type === "focusin" && target.contains(details)) return;
      details.open = false;
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
    };
  }, []);
  return <details {...props} ref={menu} onKeyDown={event => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary")?.focus();
  }} />;
}

export function FilterMenu({ title, count, className = "", children }: {
  title: string;
  count: number;
  className?: string;
  children: React.ReactNode;
}) {
  return <DismissibleMenu className={`report-filter-menu${className ? " " + className : ""}`}>
    <summary className="btn btn-quiet">Filters{count > 0 && <span className="report-filter-count">{count}</span>}</summary>
    <div className="report-filter-popover">
      <h2>{title}</h2>
      {children}
    </div>
  </DismissibleMenu>;
}
