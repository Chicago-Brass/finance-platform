"use client";

import { useEffect, useRef } from "react";
import "./report-scrollbars.css";

const scrollBodies = [
  ".table-wrap", ".period-list", ".period-tabs", ".period-table-wrap", ".period-review-body",
  ".period-table details ul", ".reconcile-table-scroll", ".reconcile-accounts", ".reconcile-history-split ul",
  ".monitor-plot", ".monitor-scroll", ".maintenance-issues", ".commitment-lines", ".journal-content",
  ".sidebar-record-scroll", ".drill-activity-scroll", ".analytics-panel", ".date-presets", ".nav",
  ".report-status", ".report-alerts", ".period-picker-panel", ".report-filter-popover",
].join(",");

const idleDelay = 2000;
const edgeHoverWidth = 18;

/** Overlay native scroll bodies without changing their sticky headers, sizing or paging. */
export function ReportScrollbars() {
  const overlay = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = overlay.current!;
    const vertical = host.querySelector("span")!;
    const horizontal = new Map<HTMLElement, HTMLElement>();
    let active: HTMLElement | null = null;
    let hoveredEdge: HTMLElement | null = null;
    let drag: { bar: HTMLElement; region: HTMLElement; start: number; offset: number; scale: number } | null = null;
    let timer = 0, frame = 0;

    function hide() {
      vertical.removeAttribute("data-visible");
      active = null;
    }
    function fade() {
      window.clearTimeout(timer);
      if (!drag && !hoveredEdge && !vertical.matches(":hover")) timer = window.setTimeout(hide, idleDelay);
    }
    function position(region: HTMLElement, bar: HTMLElement) {
      const y = bar === vertical;
      const size = y ? region.clientHeight : region.clientWidth;
      const total = y ? region.scrollHeight : region.scrollWidth;
      if (size >= total || size < 16 || !region.checkVisibility() ||
          !/auto|scroll/.test(y ? getComputedStyle(region).overflowY : getComputedStyle(region).overflowX)) {
        if (!bar.hidden) bar.hidden = true;
        return;
      }
      const rect = region.getBoundingClientRect();
      const bottom = rect.top + region.clientTop + region.clientHeight;
      const right = rect.left + region.clientLeft + region.clientWidth;
      const track = size - 14;
      const length = Math.min(track, Math.max(24, track * size / total));
      const offset = y ? region.scrollTop : region.scrollLeft;
      const progress = Math.min(1, Math.max(0, offset / (total - size)));
      const start = 7 + progress * (track - length);
      if (bar.hidden) bar.hidden = false;
      bar.classList.toggle("on-dark", !!region.closest(".report-analytics, .topbar"));
      bar.classList.toggle("in-drawer", !!region.closest(".drill-drawer"));
      bar.classList.toggle("in-menu", !!region.closest(".searchable-select-popup, .period-picker-panel, .report-filter-popover"));
      bar.style.setProperty("--length", length + "px");
      bar.style.left = (y ? right - 14 : right - size + start) + "px";
      bar.style.top = (y ? bottom - size + start : bottom - 14) + "px";
      bar.dataset.scale = String((total - size) / Math.max(1, track - length));
    }
    function paint() {
      frame = 0;
      if (active) position(active, vertical);
      for (const [region, bar] of horizontal) position(region, bar);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function show(region: HTMLElement) {
      active = region;
      vertical.dataset.visible = "true";
      fade();
      schedule();
    }
    function leaveEdge() {
      if (!hoveredEdge) return;
      hoveredEdge = null;
      fade();
    }
    function hoverEdge(event: PointerEvent) {
      if (event.pointerType !== "mouse" || drag || event.target === vertical) return;
      const target = event.target;
      if (target instanceof Element &&
          target.closest(".reports-shell, .searchable-select-popup") &&
          !target.closest("dialog, input, textarea, select")) {
        for (let region: Element | null = target; region && region !== host.parentElement; region = region.parentElement) {
          if (!(region instanceof HTMLElement) || region.clientHeight >= region.scrollHeight) continue;
          const rect = region.getBoundingClientRect();
          const right = rect.left + region.clientLeft + region.clientWidth;
          if (event.clientX < right - edgeHoverWidth || event.clientX > right ||
              event.clientY < rect.top + region.clientTop ||
              event.clientY >= rect.top + region.clientTop + region.clientHeight ||
              !/auto|scroll/.test(getComputedStyle(region).overflowY)) continue;
          if (hoveredEdge !== region) {
            hoveredEdge = region;
            show(region);
          }
          return;
        }
      }
      leaveEdge();
    }
    function scroll(event: Event) {
      const region = event.target;
      if (!(region instanceof HTMLElement) || region.closest("dialog, input, textarea, select")) return;
      if (!region.closest(".reports-shell, .searchable-select-popup")) return;
      if (region.scrollHeight > region.clientHeight && (region === active || (!drag && !hoveredEdge && !vertical.matches(":hover")))) {
        show(region);
      }
      schedule();
    }
    function bind(bar: HTMLElement, target: () => HTMLElement | null) {
      const y = bar === vertical;
      if (y) {
        bar.onpointerenter = () => window.clearTimeout(timer);
        bar.onpointerleave = fade;
      }
      bar.onpointerdown = event => {
        const region = target();
        if (!region || event.button !== 0) return;
        event.preventDefault();
        bar.setPointerCapture(event.pointerId);
        drag = { bar, region, start: y ? event.clientY : event.clientX,
          offset: y ? region.scrollTop : region.scrollLeft, scale: Number(bar.dataset.scale) };
        hoveredEdge = null;
        window.clearTimeout(timer);
      };
      bar.onpointermove = event => {
        if (drag?.bar !== bar) return;
        const offset = drag.offset + ((y ? event.clientY : event.clientX) - drag.start) * drag.scale;
        if (y) drag.region.scrollTop = offset;
        else drag.region.scrollLeft = offset;
      };
      bar.onlostpointercapture = () => { drag = null; fade(); };
      bar.onwheel = event => {
        const region = target();
        if (!region || event.ctrlKey) return;
        event.preventDefault();
        region.scrollBy(event.deltaX, event.deltaY);
      };
    }

    const resize = new ResizeObserver(schedule);
    function sync() {
      const regions = document.querySelectorAll<HTMLElement>(`.reports-shell :is(${scrollBodies}):not(dialog *)`);
      resize.disconnect();
      if (hoveredEdge && !hoveredEdge.isConnected) leaveEdge();
      if (active && !active.isConnected) hide();
      for (const [region, bar] of horizontal) {
        if (!region.isConnected) {
          bar.remove();
          horizontal.delete(region);
          if (drag?.region === region) drag = null;
        }
      }
      for (const region of regions) {
        resize.observe(region);
        if (region.firstElementChild) resize.observe(region.firstElementChild);
        if (horizontal.has(region)) continue;
        const bar = document.createElement("span");
        bar.className = "scroll-x";
        bar.hidden = true;
        bind(bar, () => region);
        horizontal.set(region, bar);
        host.append(bar);
      }
      schedule();
    }
    bind(vertical, () => active);
    const changes = new MutationObserver(records => {
      if (records.some(record => record.target !== host)) sync();
    });
    changes.observe(host.parentElement!, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    document.addEventListener("scroll", scroll, true);
    document.addEventListener("pointermove", hoverEdge, { capture: true, passive: true });
    document.documentElement.addEventListener("pointerleave", leaveEdge);
    window.addEventListener("resize", schedule);
    sync();
    return () => {
      changes.disconnect();
      resize.disconnect();
      horizontal.forEach(bar => bar.remove());
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("pointermove", hoverEdge, true);
      document.documentElement.removeEventListener("pointerleave", leaveEdge);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      vertical.onpointerenter = vertical.onpointerleave = vertical.onpointerdown = vertical.onpointermove = vertical.onlostpointercapture = vertical.onwheel = null;
    };
  }, []);
  return <div className="report-scrollbars no-print" ref={overlay} aria-hidden="true">
    <span className="scroll-y" hidden />
  </div>;
}
