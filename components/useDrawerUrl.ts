"use client";

import { useCallback } from "react";
import { useSearchParams } from "next/navigation";

export function useDrawerUrl() {
  const params = useSearchParams() ?? new URLSearchParams();
  const update = useCallback((changes: Record<string, string | number | null | undefined>, replace = false) => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(changes)) {
      if (value == null || value === "") url.searchParams.delete(key);
      else url.searchParams.set(key, String(value));
    }
    if (url.href === window.location.href) return;
    const href = url.pathname + url.search + url.hash;
    if (replace) window.history.replaceState(null, "", href);
    else window.history.pushState(null, "", href);
  }, []);
  return { params, update };
}
