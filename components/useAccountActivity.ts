"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { cachedAccountActivity, readAccountActivity } from "@/lib/reports/account-activity-client";
import type { AccountActivityCache } from "@/lib/reports/account-activity-client";
import type { AccountActivityLines, AccountActivitySummary, ActivityFilters, DrillRange } from "@/lib/reports/account-activity";

type Scope = DrillRange & { account: string };
type ReadState<T> = { key?: string; cache?: AccountActivityCache; value?: T; error?: boolean; pending?: boolean };

export function useAccountActivity(cache: AccountActivityCache, scope: Scope, filters: ActivityFilters) {
  const [summary, setSummary] = useState<ReadState<AccountActivitySummary>>({});
  const [state, setState] = useState<ReadState<AccountActivityLines>>({});
  const scopeKey = JSON.stringify(scope);
  const key = JSON.stringify([scopeKey, filters]);
  const request = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [attempt, retrySummary] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const stateKey = { key: scopeKey, cache };
    setSummary(stateKey);
    readAccountActivity(cache, scope, "summary", controller.signal)
      .then(value => { if (!controller.signal.aborted) setSummary({ ...stateKey, value }); })
      .catch(() => { if (!controller.signal.aborted) setSummary({ ...stateKey, error: true }); });
    return () => controller.abort();
  }, [cache, scope, scopeKey, attempt]);

  const loadPage = useCallback((previous?: AccountActivityLines) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const stateKey = { key, cache };
    setState({ ...stateKey, value: previous, pending: true });
    readAccountActivity(cache, scope, "lines", controller.signal, { filters, cursor: previous?.nextCursor })
      .then(page => {
        if (!controller.signal.aborted) setState({
          ...stateKey, value: { lines: [...(previous?.lines ?? []), ...page.lines], nextCursor: page.nextCursor },
        });
      })
      .catch(() => { if (!controller.signal.aborted) setState({ ...stateKey, value: previous, error: true }); })
      .finally(() => { if (request.current === controller) request.current = null; });
  }, [cache, scope, filters, key]);

  useEffect(() => {
    const drawer = scrollRef.current?.closest<HTMLElement>(".drill-drawer");
    if (drawer) {
      drawer.scrollTop = 0;
      const scroll = drawer.querySelector<HTMLElement>(".drill-activity-scroll, .drill-lines");
      if (scroll) scroll.scrollTop = 0;
    }
    let cached = cachedAccountActivity(cache, scope, "lines", { filters });
    if (cached) {
      const lines = [...cached.lines];
      const seen = new Set<string>();
      while (cached.nextCursor && !seen.has(cached.nextCursor)) {
        seen.add(cached.nextCursor);
        const next = cachedAccountActivity(cache, scope, "lines", { filters, cursor: cached.nextCursor });
        if (!next) break;
        lines.push(...next.lines);
        cached = next;
      }
      setState({ key, cache, value: { lines, nextCursor: cached.nextCursor } });
    } else loadPage();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [cache, scope, filters, key, loadPage]);

  const current = state.key === key && state.cache === cache ? state : {};
  const page = current.value;
  const loadMore = useCallback(() => loadPage(page), [loadPage, page]);
  useEffect(() => {
    if (!page?.nextCursor || current.error || request.current || !sentinelRef.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMore();
    }, { rootMargin: "0px 0px 240px 0px" });
    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, [page, current.error, loadMore]);

  return {
    summary: summary.key === scopeKey && summary.cache === cache ? summary : {},
    retrySummary: () => retrySummary(value => value + 1),
    page, error: current.error, pending: current.pending ?? (!page && !current.error),
    loadMore, scrollRef, sentinelRef,
  };
}
