"use client";

import { useLayoutEffect, useRef } from "react";
import type { ComponentPropsWithoutRef, PointerEvent } from "react";
import "./data-table.css";

const widthKey = "--column-size";
const tableKey = "--table-size";

function reset(table: HTMLTableElement) {
  table.style.removeProperty(tableKey);
  delete table.dataset.sized;
  table.querySelectorAll<HTMLElement>("col, thead th").forEach(el => el.style.removeProperty(widthKey));
}

// Drawers exchange space across the dragged boundary. Full reports can grow.
function beginResize(handle: HTMLElement) {
  const header = handle.closest("th")!;
  const table = header.closest("table")!;
  const headers = Array.from(table.tHead!.rows[0].cells);
  const cols = Array.from(table.querySelectorAll("col"));
  const targets = cols.length === headers.length ? cols : headers;
  const widths = headers.map(cell => cell.getBoundingClientRect().width);
  if (table.classList.contains("sidebar-table")) {
    const total = widths.reduce((sum, width) => sum + width, 0);
    const index = header.cellIndex;
    const next = widths.findIndex((width, i) => i > index && width > 0);
    if (next < 0 || !total) return () => {};
    const set = (i: number, width: number) => targets[i].style.setProperty(widthKey, (100 * width / total) + "%");
    table.dataset.sized = "true";
    widths.forEach((width, i) => { if (width) set(i, width); });
    // Share the adjustment across the remaining columns, preserving more
    // space for amounts. Each drag starts from the current proportions.
    const slack = widths.map((width, i) => {
      const floor = headers[i].matches(".num") ? Math.min(86, total * 0.105) : Math.min(48, total * 0.055);
      return Math.max(0, width - floor);
    });
    const available = slack.slice(next).reduce((sum, width) => sum + width, 0);
    if (!available) return () => {};
    return (delta: number) => {
      const shift = Math.max(-slack[index], Math.min(delta, available));
      set(index, widths[index] + shift);
      for (let i = next; i < widths.length; i++) {
        if (widths[i]) set(i, widths[i] - shift * slack[i] / available);
      }
    };
  }
  const initial = widths[header.cellIndex];
  const total = table.getBoundingClientRect().width;
  const minimum = Math.min(initial, header.matches(".num, .num-cell, .reconcile-amount") ? 112 : 64);
  const resize = (delta: number) => {
    const width = Math.max(minimum, Math.min(1200, initial + delta));
    table.style.setProperty(tableKey, total + width - initial + "px");
    targets[header.cellIndex].style.setProperty(widthKey, width + "px");
  };
  table.dataset.sized = "true";
  targets.forEach((target, index) => {
    if (widths[index]) target.style.setProperty(widthKey, widths[index] + "px");
  });
  resize(0);
  return resize;
}

export function ColumnHeader({ children, ...props }: ComponentPropsWithoutRef<"th">) {
  const drag = useRef<((x: number) => void) | null>(null);
  function start(event: PointerEvent<HTMLSpanElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const resize = beginResize(handle);
    const startX = event.clientX;
    drag.current = x => resize(x - startX);
    handle.dataset.dragging = "true";
  }
  const label = props["aria-label"] ?? (typeof children === "string" ? children : undefined);
  return <th {...props} aria-label={label}>
    <span className="column-grip" role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={`Resize ${label ?? "column"}`}
      title="Drag to resize. Double-click to reset all columns."
      onPointerDown={start}
      onPointerMove={event => drag.current?.(event.clientX)}
      onLostPointerCapture={event => { drag.current = null; delete event.currentTarget.dataset.dragging; }}
      onDoubleClick={event => reset(event.currentTarget.closest("table")!)}
      onKeyDown={event => {
        if (event.key === "Home") reset(event.currentTarget.closest("table")!);
        else if (event.key === "ArrowLeft" || event.key === "ArrowRight") beginResize(event.currentTarget)(event.key === "ArrowRight" ? 16 : -16);
        else return;
        event.preventDefault();
      }} />
    {children}
  </th>;
}

function clippedContent(target: Element) {
  const cell = target.closest("td, th");
  if (!cell || target.closest(".column-grip")) return;
  const candidates = [target, ...target.querySelectorAll("*")];
  for (let parent = target.parentElement; parent && cell.contains(parent); parent = parent.parentElement) {
    candidates.push(parent);
  }
  const clipped = candidates.find(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible");
  if (!clipped) return;
  const text = clipped.closest(".account-pill")?.getAttribute("title") || (clipped as HTMLElement).innerText?.trim() || clipped.textContent?.trim();
  if (text) return { anchor: clipped, text };
}

export function DataTable(props: ComponentPropsWithoutRef<"table">) {
  const ref = useRef<HTMLTableElement>(null);
  const signature = useRef("");
  useLayoutEffect(() => {
    const table = ref.current!;
    const headers = table.tHead?.rows[0];
    const key = headers ? Array.from(headers.cells, cell => cell.textContent).join("|") : "";
    if (key !== signature.current && table.dataset.sized) reset(table);
    signature.current = key;
  });

  useLayoutEffect(() => {
    const table = ref.current!;
    let tip: HTMLDivElement | undefined;
    let active: Element | undefined;
    function hide() {
      tip?.remove();
      tip = undefined;
      active = undefined;
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", hide);
      window.removeEventListener("resize", hide);
    }
    function show(event: Event) {
      if (!(event.target instanceof Element)) return;
      if (active?.contains(event.target) && !event.target.closest(".column-grip")) return;
      hide();
      const content = clippedContent(event.target);
      if (!content) return;
      active = content.anchor;
      tip = document.createElement("div");
      tip.className = "table-tooltip";
      tip.setAttribute("role", "tooltip");
      tip.textContent = content.text;
      document.body.append(tip);
      const rect = active.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - tip.offsetWidth - 8));
      const top = rect.bottom + tip.offsetHeight + 8 < window.innerHeight ? rect.bottom + 5 : rect.top - tip.offsetHeight - 5;
      tip.style.left = left + "px";
      tip.style.top = Math.max(8, top) + "px";
      document.addEventListener("scroll", hide, true);
      document.addEventListener("keydown", hide);
      window.addEventListener("resize", hide);
    }
    table.addEventListener("pointerover", show);
    table.addEventListener("focusin", show);
    table.addEventListener("pointerleave", hide);
    table.addEventListener("pointerdown", hide);
    table.addEventListener("focusout", hide);
    return () => {
      hide();
      table.removeEventListener("pointerover", show);
      table.removeEventListener("focusin", show);
      table.removeEventListener("pointerleave", hide);
      table.removeEventListener("pointerdown", hide);
      table.removeEventListener("focusout", hide);
    };
  }, []);
  return <table {...props} ref={ref} />;
}
