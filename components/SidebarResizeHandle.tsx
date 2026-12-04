"use client";

import { useLayoutEffect, useRef } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import "./sidebar-resize.css";

const widths = {
  account: { min: 640, stops: [768, 960, 1200, 1440] },
  detail: { min: 480, stops: [640, 768, 960, 1200] },
  analytics: { min: 260, stops: [296, 320, 400, 480, 560] },
};

export type SidebarWidthGroup = keyof typeof widths;

function bounds(group: SidebarWidthGroup) {
  const max = group === "analytics" ? Math.min(640, Math.floor(window.innerWidth * 0.48)) : window.innerWidth;
  return { min: Math.min(widths[group].min, max), max };
}

function fitWidth(group: SidebarWidthGroup, width: number, snap = false) {
  const { min, max } = bounds(group);
  const clamped = Math.round(Math.min(max, Math.max(min, width)));
  if (!snap) return clamped;
  let nearest = clamped, distance = 25;
  for (const stop of [min, ...widths[group].stops, max]) {
    if (stop < min || stop > max || Math.abs(stop - clamped) >= distance) continue;
    nearest = stop;
    distance = Math.abs(stop - clamped);
  }
  return nearest;
}

const property = "--sidebar-width";

export function SidebarResizeHandle({ group, controls }: {
  group: SidebarWidthGroup;
  controls: string;
}) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; width: number; original: string; latest?: number } | null>(null);
  const key = `finance:sidebar-width:${group}`;
  const panel = () => handle.current?.parentElement;
  const host = () => group === "analytics" ? panel()?.parentElement : panel();
  const announce = (width: number) => {
    const { min, max } = bounds(group);
    const element = handle.current;
    const current = fitWidth(group, width);
    element?.setAttribute("aria-valuemin", String(min));
    element?.setAttribute("aria-valuemax", String(max));
    element?.setAttribute("aria-valuenow", String(current));
    element?.setAttribute("aria-valuetext", `${current} pixels`);
  };
  const showWidth = (width: number) => {
    host()?.style.setProperty(property, `${width}px`);
    announce(width);
  };
  const save = (width: number | null) => {
    try {
      if (width === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, String(width));
    } catch { /* Resizing still works when browser storage is unavailable. */ }
  };

  useLayoutEffect(() => {
    const target = host();
    const updateValue = () => announce(panel()?.offsetWidth ?? 0);
    try {
      const width = Number(window.localStorage.getItem(key));
      if (Number.isSafeInteger(width) && width >= widths[group].min) target?.style.setProperty(property, `${width}px`);
    } catch { /* Keep the default width if browser storage is unavailable. */ }
    updateValue();
    window.addEventListener("resize", updateValue);
    return () => {
      window.removeEventListener("resize", updateValue);
      target?.style.removeProperty(property);
    };
  }, [group, key]);

  const reset = () => {
    host()?.style.removeProperty(property);
    announce(panel()?.offsetWidth ?? 0);
    save(null);
  };
  const cancel = () => {
    if (!drag.current) return;
    const { original } = drag.current;
    drag.current = null;
    if (original) host()?.style.setProperty(property, original);
    else host()?.style.removeProperty(property);
    announce(panel()?.offsetWidth ?? 0);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = drag.current;
    if (!gesture || gesture.id !== event.pointerId || (event.clientX === gesture.x && gesture.latest === undefined)) return;
    const width = fitWidth(group, gesture.width + gesture.x - event.clientX, true);
    if (width !== gesture.latest) showWidth(width);
    gesture.latest = width;
  };
  const resizeWithKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const element = panel();
    if (!element) return;
    const { min, max } = bounds(group);
    const current = element.offsetWidth;
    let width: number;
    switch (event.key) {
      case "ArrowLeft": width = current + 24; break;
      case "ArrowRight": width = current - 24; break;
      case "Home": width = min; break;
      case "End": width = max; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    width = fitWidth(group, width);
    showWidth(width);
    save(width);
  };
  return <div ref={handle} className="sidebar-resize-handle" role="separator" tabIndex={0}
    aria-label={group === "analytics" ? "Resize analytics sidebar" : "Resize detail sidebar"}
    aria-orientation="vertical" aria-controls={controls}
    title="Drag to resize. Double-click to reset."
    onPointerDown={event => {
      const element = panel();
      if (drag.current || event.button !== 0 || !element) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        id: event.pointerId,
        x: event.clientX,
        width: element.offsetWidth,
        original: host()?.style.getPropertyValue(property) ?? "",
      };
    }}
    onPointerMove={move}
    onPointerUp={event => {
      if (drag.current?.id !== event.pointerId) return;
      move(event);
      if (drag.current.latest !== undefined) save(drag.current.latest);
      drag.current = null;
    }}
    onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) cancel(); }}
    onDoubleClick={reset}
    onKeyDown={resizeWithKeys}
  />;
}
