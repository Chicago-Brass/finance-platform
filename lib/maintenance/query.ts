import { todayChicago } from "@/lib/dates";

export type MonitoringRange = { from: string; to: string };
export type MonitoringView = "runs" | "failures" | "rules";

export function monitoringDayOffset(day: string, delta: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function monitoringScope(params: Pick<URLSearchParams,"get">, today = todayChicago()) {
  const requested = params.get("view");
  const view: MonitoringView = requested === "failures" || requested === "rules" ? requested : "runs";
  return { view, range: { from: params.get("from") ?? monitoringDayOffset(today,-6), to: params.get("to") ?? today } };
}

export function monitoringRequest(view: string, range: MonitoringRange, key = "", offset = 0, filter = "") {
  return "/api/maintenance?" + new URLSearchParams({ view, ...range, key, offset: String(offset), filter });
}
