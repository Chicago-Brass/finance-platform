"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { EMPTY_SIDEBAR_FILTERS, parseSidebarFilters, sidebarFiltered } from "@/lib/reports/sidebar-records";
import type { SidebarFilters, SidebarOptions, SidebarPage, SidebarSummary } from "@/lib/reports/sidebar-records";
import { useReportPeek, useReportRead, useReportRefresh, useReportRevision } from "./ReportData";
import { useDrawerUrl } from "./useDrawerUrl";

const drawerKeys = { query: "detailQuery", month: "detailMonth", account: "detailLineAccount", offset: "detailOffset", side: "detailSide", outcome: "detailOutcome" };
const emptyOptions: SidebarOptions = { months: [] };
const RENDER_STEP = 100;

function drawerFilters(params: Pick<URLSearchParams, "get">) {
  const query = new URLSearchParams();
  for (const [field, key] of Object.entries(drawerKeys)) {
    const value = params.get(key);
    if (value) query.set(field === "query" ? "q" : field === "account" ? "lineAccount" : field, value);
  }
  try { return parseSidebarFilters(query); }
  catch { return { ...EMPTY_SIDEBAR_FILTERS }; }
}

export function useSidebarFilters() {
  const { params, update } = useDrawerUrl();
  const filters = drawerFilters(params);
  const setFilters = (patch: Partial<SidebarFilters>) => {
    const next = { ...drawerFilters(new URL(window.location.href).searchParams), ...patch };
    update(Object.fromEntries(Object.entries(drawerKeys).map(([field, key]) => {
      const value = next[field as keyof SidebarFilters];
      return [key, value === "all" ? null : value];
    })), true);
  };
  return { filters, setFilters, filtered: sidebarFiltered(filters) };
}

type Load<T> = SidebarPage<T> & { key: string; shown: number; pending: boolean; error: boolean; loadingMore: boolean; moreError: boolean };
export type SidebarRecordsState<T> = SidebarPage<T> & {
  loadedCount: number; hasMore: boolean;
  pending: boolean; error: boolean; loadingMore: boolean; moreError: boolean;
  exporting: boolean; exportError: boolean;
  loadMore: () => Promise<void>; retry: () => void;
  scrollRef: RefObject<HTMLDivElement | null>; sentinelRef: RefObject<HTMLDivElement | null>;
  exportAll: () => Promise<T[]>;
  exportRecords: (download: (records: T[]) => void | Promise<void>) => Promise<void>;
};

function afterUrl(url: string, cursor: string) {
  const next = new URL(url, "https://finance.internal");
  next.searchParams.set("after", cursor);
  return next.pathname + next.search;
}

function checkedPage<T>(page: SidebarPage<T>, getId: (row: T) => string, seen: Set<string>, cursor: string | null) {
  if (!Array.isArray(page.records) || !Number.isSafeInteger(page.total) || page.total < 0
    || (page.next !== null && (typeof page.next !== "string" || !page.next || page.next === cursor || !page.records.length))) throw new Error("Invalid sidebar page.");
  for (const record of page.records) {
    const id = getId(record);
    if (!id || seen.has(id)) throw new Error("Sidebar records changed. Reload the list.");
    seen.add(id);
  }
  return page;
}

export function useSidebarRecords<T>({ url, getId, firstPage }: { url: string; firstPage?: SidebarPage<T>; getId: (row: T) => string }): SidebarRecordsState<T> {
  const peek = useReportPeek(), read = useReportRead(), revision = useReportRevision(), refresh = useReportRefresh();
  const key = `${revision}:${url}`, activeKey = useRef(key), generation = useRef(0);
  activeKey.current = key;
  const [state, setState] = useState<Load<T> | null>(null);
  const [exportState, setExportState] = useState<{ key: string; pending: boolean; error: boolean } | null>(null);
  const exportRequest = useRef<{ key: string; generation: number } | null>(null);
  const latest = useRef(state), inFlight = useRef<object | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null), sentinelRef = useRef<HTMLDivElement>(null);
  const commit = useCallback((value: Load<T>) => { latest.current = value; setState(value); }, []);

  const cachedPage = firstPage ?? peek<SidebarPage<T>>(url);
  const cached = useMemo(() => {
    if (!cachedPage) return null;
    try {
      return { ...checkedPage(cachedPage, getId, new Set(), null), key, shown: RENDER_STEP, pending: false, error: false, loadingMore: false, moreError: false };
    } catch { return null; }
  }, [cachedPage, getId, key]);

  useEffect(() => {
    const request = ++generation.current;
    let current = true;
    inFlight.current = null;
    scrollRef.current?.scrollTo({ top: 0 });
    const loading: Load<T> = { key, shown: RENDER_STEP, records: [], total: 0, next: null, summary: {}, options: emptyOptions, pending: true, error: false, loadingMore: false, moreError: false };
    if (!firstPage && !peek(url)) commit(loading);
    const initial = firstPage ? Promise.resolve(firstPage) : read<SidebarPage<T>>(url);
    initial.then(page => {
      if (!current || activeKey.current !== key || generation.current !== request) return;
      commit({ ...checkedPage(page, getId, new Set(), null), key, shown: RENDER_STEP, pending: false, error: false, loadingMore: false, moreError: false });
    }).catch(() => {
      if (current && activeKey.current === key && generation.current === request) commit({ ...loading, pending: false, error: true });
    });
    return () => { current = false; if (generation.current === request) generation.current++; };
  }, [key, url, read, getId, commit, peek, firstPage]);

  const loadMore = useCallback(async () => {
    const listed = latest.current;
    if (inFlight.current || activeKey.current !== key || listed?.key !== key || listed.pending || (listed.shown >= listed.records.length && !listed.next)) return;
    const token = {}, request = generation.current, cursor = listed.next;
    inFlight.current = token;
    try {
      // Keep the fetched batch in memory and add DOM rows only as the user approaches them.
      if (listed.shown < listed.records.length) {
        commit({ ...listed, shown: Math.min(listed.shown + RENDER_STEP, listed.records.length) });
        await Promise.resolve();
        return;
      }
      if (!cursor) return;
      commit({ ...listed, loadingMore: true, moreError: false });
      const page = await read<SidebarPage<T>>(afterUrl(url, cursor));
      if (activeKey.current !== key || generation.current !== request) return;
      if (page.total !== listed.total) throw new Error("Records changed while loading. Reload the list.");
      const seen = new Set(listed.records.map(getId));
      checkedPage(page, getId, seen, cursor);
      commit({ ...page, records: [...listed.records, ...page.records], key, shown: listed.shown + RENDER_STEP, pending: false, error: false, loadingMore: false, moreError: false });
    } catch {
      if (activeKey.current === key && generation.current === request) commit({ ...listed, loadingMore: false, moreError: true });
    } finally {
      if (inFlight.current === token) inFlight.current = null;
    }
  }, [key, url, read, getId, commit]);

  const current = state?.key === key ? state : cached;
  // Metadata can finish after the record page and mount its scroll root on a later render.
  useEffect(() => {
    if (!current || (current.shown >= current.records.length && !current.next) || current.moreError || !scrollRef.current || !sentinelRef.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void loadMore(); }, { root: scrollRef.current, rootMargin: "800px 0px" });
    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  });

  const exportAll = useCallback(async () => {
    const records: T[] = [], seen = new Set<string>(), cursors = new Set<string>();
    const request = generation.current;
    let cursor: string | null = null, total: number | null = null;
    do {
      if (activeKey.current !== key || generation.current !== request) throw new Error("The sidebar changed during export.");
      const page: SidebarPage<T> = checkedPage(await read<SidebarPage<T>>(cursor ? afterUrl(url, cursor) : url), getId, seen, cursor);
      if (activeKey.current !== key || generation.current !== request) throw new Error("The sidebar changed during export.");
      total ??= page.total;
      if (page.total !== total) throw new Error("Records changed during export. Refresh and try again.");
      records.push(...page.records);
      cursor = page.next;
      if (cursor && cursors.has(cursor)) throw new Error("The export cursor did not advance.");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    if (records.length !== total) throw new Error("The export was incomplete. Refresh and try again.");
    return records;
  }, [key, url, read, getId]);

  const exportRecords = useCallback(async (download: (records: T[]) => void | Promise<void>) => {
    if (exportRequest.current?.key === key && exportRequest.current.generation === generation.current) return;
    const request = { key, generation: generation.current };
    exportRequest.current = request;
    setExportState({ key, pending: true, error: false });
    try {
      const records = await exportAll();
      if (activeKey.current !== key || generation.current !== request.generation || exportRequest.current !== request) return;
      await download(records);
    } catch {
      if (activeKey.current === key && generation.current === request.generation && exportRequest.current === request) setExportState({ key, pending: false, error: true });
    } finally {
      if (exportRequest.current === request) {
        exportRequest.current = null;
        if (activeKey.current === key && generation.current === request.generation) setExportState(previous => previous?.key === key ? { ...previous, pending: false } : previous);
      }
    }
  }, [key, exportAll]);

  return { records: current?.records.slice(0, current.shown) ?? [], loadedCount: current?.records.length ?? 0,
    hasMore: !!current && (current.shown < current.records.length || current.next !== null), total: current?.total ?? 0, next: current?.next ?? null,
    accountCounts: current?.accountCounts, statement: current?.statement, summary: current?.summary ?? {} as SidebarSummary, options: current?.options ?? emptyOptions,
    pending: !current || current.pending, error: current?.error ?? false, loadingMore: current?.loadingMore ?? false, moreError: current?.moreError ?? false,
    exporting: exportState?.key === key && exportState.pending, exportError: exportState?.key === key && exportState.error,
    loadMore, retry: refresh, scrollRef, sentinelRef, exportAll, exportRecords };
}
