"use client";

import { useEffect, useRef } from "react";
import "./sidebar-scroll.css";

/** One overlay per sidebar, following whichever vertical region is scrolling. */
export function SidebarScrollThumb() {
  const thumb = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = thumb.current!;
    const panel = bar.parentElement!;
    let timer: number;
    let region: HTMLElement | undefined;
    let drag: { y: number; top: number; scale: number } | undefined;
    const fade = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!drag && !bar.matches(":hover")) bar.removeAttribute("data-visible");
      }, 750);
    };
    const update = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.scrollHeight <= target.clientHeight) return;
      region = target;
      const track = target.clientHeight - 8;
      const height = Math.max(24, track * target.clientHeight / target.scrollHeight);
      const offset = target.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop;
      bar.style.height = height + "px";
      bar.style.top = offset + 4 + (track - height) * target.scrollTop / (target.scrollHeight - target.clientHeight) + "px";
      bar.dataset.visible = "true";
      fade();
    };
    bar.onpointerdown = event => {
      if (!region || event.button !== 0) return;
      event.preventDefault();
      bar.setPointerCapture(event.pointerId);
      drag = { y: event.clientY, top: region.scrollTop, scale: (region.scrollHeight - region.clientHeight) / Math.max(1, region.clientHeight - 8 - bar.offsetHeight) };
    };
    bar.onpointermove = event => {
      if (drag && region) region.scrollTop = drag.top + (event.clientY - drag.y) * drag.scale;
    };
    bar.onlostpointercapture = () => { drag = undefined; fade(); };
    bar.onpointerleave = fade;
    panel.addEventListener("scroll", update, true);
    return () => {
      panel.removeEventListener("scroll", update, true);
      window.clearTimeout(timer);
      bar.onpointerdown = bar.onpointermove = bar.onlostpointercapture = bar.onpointerleave = null;
    };
  }, []);
  return <div className="sidebar-scroll-thumb" ref={thumb} aria-hidden="true" />;
}
