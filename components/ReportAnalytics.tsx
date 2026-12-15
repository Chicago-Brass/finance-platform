"use client";

import { slidingSelection } from "./slidingSelection";
import { SidebarScrollThumb } from "./SidebarScrollThumb";
import { useId, useRef } from "react";
import type { KeyboardEvent } from "react";
import type { ReportAnalytics as AnalyticsData } from "@/lib/reports/analytics";
import { formatReportAmount } from "@/lib/format";
import { useDrawerUrl } from "./useDrawerUrl";
import { ReportIcon } from "./ReportIcons";
import { SidebarResizeHandle } from "./SidebarResizeHandle";
import "./report-analytics.css";

const COLORS = ["#f1f7fb", "#9bbfdc", "#c5dced", "#79a6c9", "#5787ad"];

export function changeFromPrevious(value: number, previous: number) {
  const difference = (Math.round(value * 100) - Math.round(previous * 100)) / 100;
  return { difference, percent: previous === 0 ? difference === 0 ? 0 : null : difference / Math.abs(previous) };
}

const percent = (value: number | null) => value == null ? "N/A" : `${(value * 100).toFixed(1)}%`;

export function compositionIsChartable(items: { value: number }[]) {
  return items.length > 0 && items.every(item => item.value >= 0) && items.some(item => item.value > 0);
}

function Composition({ data }: { data: AnalyticsData["composition"] }) {
  const total = data.items.reduce((sum, item) => sum + Math.round(item.value * 100), 0) / 100;
  const chartable = compositionIsChartable(data.items);
  let offset = 0;
  const circumference = 2 * Math.PI * 49;
  return (
    <section className="analytics-module analytics-composition" aria-label={data.title}>
      <div className="analytics-module-header">
        <h3>{data.title}</h3>
        <strong>{formatReportAmount(total)}</strong>
      </div>
      {!chartable && data.items.some(item => item.value < 0) && <p className="sr-only">Signed balances are shown below.</p>}
      <div className={`analytics-composition-layout${chartable ? " has-chart" : ""}`}>
      {chartable && (
        <svg className="analytics-donut" width="84" height="84" viewBox="0 0 142 142" role="img" aria-label={`${data.title}: ${data.items.map(item => `${item.label} ${formatReportAmount(item.value)}`).join(", ")}`}>
          {data.items.map((item, index) => {
            const length = item.value / total * circumference;
            const start = offset;
            offset += length;
            return <circle key={item.label} cx="71" cy="71" r="49" fill="none" stroke={COLORS[index % COLORS.length]} strokeWidth="17" strokeDasharray={`${length} ${circumference}`} strokeDashoffset={-start} transform="rotate(-90 71 71)" />;
          })}
        </svg>
      )}
      <ul className="analytics-legend">
        {data.items.map((item, index) => (
          <li key={item.label}>
            <span className="analytics-legend-label"><i style={{ background: COLORS[index % COLORS.length] }} aria-hidden="true" />{item.label}</span>
            <span className="analytics-legend-value"><strong>{formatReportAmount(item.value)}</strong>{chartable && <small>{percent(item.value / total)}</small>}</span>
          </li>
        ))}
      </ul>
      </div>
    </section>
  );
}

function Trend({ title, points }: { title: string; points: AnalyticsData["movement"]["trend"] }) {
  const values = points.map(point => point.value);
  const low = Math.min(...values), high = Math.max(...values);
  const span = high - low || Math.max(Math.abs(high) * 0.1, 1);
  const min = low - span * 0.15, max = high + span * 0.15;
  const coords = points.map((point, index) => ({ x: 16 + index * 268 / (points.length - 1), y: 18 + (max - point.value) / (max - min) * 64 }));
  return (
    <section className="analytics-module analytics-trend">
      <div className="analytics-module-header"><h3>{title}</h3><p className="analytics-trend-value"><small>{points[points.length - 1].label} </small>{formatReportAmount(points[points.length - 1].value)}</p></div>
      <svg className="analytics-chart" width="300" height="120" viewBox="0 0 300 120" role="img" aria-label={`${title}: ${points.map(point => `${point.label}: ${formatReportAmount(point.value)}`).join("; ")}`}>
        <title>{title}</title>
        {[24, 56, 88].map(y => <line key={y} x1="12" x2="288" y1={y} y2={y} className="analytics-gridline" />)}
        <polyline points={coords.map(point => `${point.x},${point.y}`).join(" ")} fill="none" className="analytics-trend-line" />
        {coords.map((point, index) => <circle key={points[index].label} cx={point.x} cy={point.y} r="2.5" className="analytics-trend-dot"><title>{`${points[index].label}: ${formatReportAmount(points[index].value)}`}</title></circle>)}
        <text x="12" y="112" className="analytics-axis">{points[0].label}</text>
        <text x="288" y="112" textAnchor="end" className="analytics-axis">{points[points.length - 1].label}</text>
      </svg>
    </section>
  );
}

export function ReportAnalytics({ analytics }: { analytics: AnalyticsData }) {
  const { params, update } = useDrawerUrl();
  const tab = params.get("analytics") === "movement" ? "movement" : "position";
  const collapsed = params.get("analyticsHidden") === "1";
  const setTab = (value: "position" | "movement") => update({ analytics: value === "position" ? null : value }, true);
  const setCollapsed = (value: boolean) => update({ analyticsHidden: value ? 1 : null }, true);
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const tabNames = ["position", "movement"] as const;
  const positionTitle = analytics.kind === "balance" ? "Financial position" : "Financial overview";
  const selectWithKeyboard = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % 2;
    else if (event.key === "ArrowLeft") next = (index + 1) % 2;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = 1;
    else return;
    event.preventDefault(); setTab(tabNames[next]); tabs.current[next]?.focus();
  };
  return (
    <aside id={`${id}-analytics`} className={`report-analytics no-print${collapsed ? " is-collapsed" : ""}`} aria-label="Report analytics">
      {!collapsed && <SidebarResizeHandle group="analytics" controls={`${id}-analytics`} />}
      <button className="analytics-toggle" type="button" aria-label={collapsed ? "Expand analytics" : "Hide analytics"} title={collapsed ? "Expand analytics" : "Hide analytics"} aria-expanded={!collapsed} aria-controls={`${id}-content`} onClick={() => setCollapsed(!collapsed)}>
        <ReportIcon name="chevronRight" />
      </button>
      <div className="analytics-content" id={`${id}-content`} hidden={collapsed}>
        <div ref={slidingSelection} className="analytics-tabs" role="tablist" aria-label="Report analytics views">
          {tabNames.map((name, index) => <button key={name} ref={element => { tabs.current[index] = element; }} type="button" role="tab" id={`${id}-${name}-tab`} aria-selected={tab === name} aria-controls={`${id}-${name}-panel`} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)} onKeyDown={event => selectWithKeyboard(event, index)}>{name === "position" ? "Position" : "Movement"}</button>)}
        </div>
        <section className="analytics-panel" id={`${id}-position-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-position-tab`} hidden={tab !== "position"}>
          <div className="analytics-heading"><h2>{positionTitle}</h2><p>{analytics.asOf}</p></div>
          <section className="analytics-headline"><span>{analytics.headline.label}</span><strong className="analytics-value">{formatReportAmount(analytics.headline.value)}</strong></section>
          <div className="analytics-breakdown">
            {analytics.breakdown.map(item => <div key={item.label} className="analytics-secondary-amount">
              <span>{item.label}</span><strong>{formatReportAmount(item.value)}</strong>
            </div>)}
          </div>
          <Composition data={analytics.composition} />
          <section className="analytics-module analytics-secondary">
            <div className="analytics-module-header">
              <h3>{analytics.secondary.label}</h3>
              <strong className="analytics-value">{formatReportAmount(analytics.secondary.value)}</strong>
            </div>
            {analytics.secondary.share != null && <div className="analytics-secondary-amount">
              <span>{analytics.kind === "balance" ? "Cash as % of assets" : "Net margin"}</span>
              <strong>{percent(analytics.secondary.share)}</strong>
            </div>}
          </section>
        </section>
        <section className="analytics-panel" id={`${id}-movement-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-movement-tab`} hidden={tab !== "movement"}>
          <div className="analytics-heading"><h2>{analytics.kind === "balance" ? "Movement since quarter-end" : "Period movement"}</h2><p>{analytics.movement.comparisonLabel}</p></div>
          <div className="analytics-movements">
            {analytics.movement.metrics.map(metric => {
              const change = changeFromPrevious(metric.value, metric.previous);
              return <section className="analytics-movement" key={metric.label}><div className="analytics-movement-top"><span>{metric.label}</span><strong>{formatReportAmount(metric.value)}</strong></div><div className="analytics-movement-bottom"><small className="analytics-previous">Previous: {formatReportAmount(metric.previous)}</small><div className="analytics-change"><ReportIcon name={change.difference > 0 ? "arrowUp" : change.difference < 0 ? "arrowDown" : "minus"} /><span>{change.difference > 0 ? "+" : ""}{formatReportAmount(change.difference)} <small title={metric.previous < 0 ? "Change divided by the absolute previous balance." : undefined}>({change.percent != null && change.percent > 0 ? "+" : ""}{percent(change.percent)})</small></span></div></div></section>;
            })}
          </div>
          {analytics.movement.trend?.length > 1 && <Trend title={analytics.movement.trendTitle} points={analytics.movement.trend} />}
        </section>
      </div>
      <SidebarScrollThumb />
    </aside>
  );
}
