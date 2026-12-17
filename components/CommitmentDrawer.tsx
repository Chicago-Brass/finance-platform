"use client";

import { useId, useState } from "react";
import { formatReportAmount } from "@/lib/format";
import { formatDate } from "@/lib/reports/report-utils";
import { commitmentRows, matchesMemo, type CommitmentMemo, type CommitmentDetail } from "@/lib/reports/commitments";
import { downloadTableExcel } from "@/lib/reports/export-excel";
import { useReportQuery } from "./ReportData";
import { DrawerHeader, DetailDrawer, DrawerExportButton } from "./DetailDrawer";
import { SidebarTable } from "./SidebarTable";
import { SearchField } from "./FilterControls";
import { Button } from "./Button";
import "./commitment-drawer.css";

const money = (cents: number) => formatReportAmount(cents / 100);
const source = (id: string) => `https://airtable.com/appHRH3XsxSDnNc6u/tbluu8xLl2sH5K6Bl/${encodeURIComponent(id)}`;

export function CommitmentDrawer({ memo, onClose, children }: { memo: CommitmentMemo; onClose: () => void; children?: React.ReactNode }) {
  const id = useId();
  const { data, pending, error, retry } = useReportQuery<CommitmentDetail>("/api/reports/commitments");
  const [query, search] = useState("");
  const [all, showAll] = useState(false);
  const [failed, fail] = useState(false);
  const ready = !pending && !error && matchesMemo(memo, data);
  const orders = ready && data ? data.orders : [];
  const rows = commitmentRows(orders, all, query);
  const ordered = orders.reduce((v, row) => v + row.ordered, 0);
  const shipped = orders.reduce((v, row) => v + row.shipped, 0);
  const subtotal = rows.reduce((v, row) => v + row.remaining, 0);
  function exportRows() {
    fail(false);
    try {
      downloadTableExcel("Committed inventory", [`Consolidated as of ${memo.asOf} | USD`, all ? "All orders" : "Outstanding orders", query], [
        { label: "OPS PO ID", width: 24 }, { label: "Confirmed", width: 16, date: true },
        { label: "Ordered", width: 17, currency: true }, { label: "Shipped", width: 17, currency: true },
        { label: "Units left", width: 14 }, { label: "Outstanding", width: 17, currency: true },
        { label: "Source", width: 18, linkLabel: "Open Airtable" },
      ], rows.map(r => [r.id, r.date, r.ordered / 100, r.shipped / 100, r.units / 10, r.remaining / 100, source(r.id)]),
      [["Total outstanding", null, null, null, null, subtotal / 100]]);
    } catch { fail(true); }
  }
  return <DetailDrawer titleId={id} className="account-drawer" resize="account" onClose={onClose}>
    <DrawerHeader titleId={id} title="131.100 Inventory - Committed" eyebrow={<p className="drill-eyebrow">Consolidated · {formatDate(memo.asOf)}</p>}
      closeLabel="Close commitment details" onClose={onClose}>
      <DrawerExportButton disabled={!rows.length} onClick={exportRows} />
      {children}
    </DrawerHeader>
    <div className="drill-activity-scroll" tabIndex={0} role="region" aria-label="Purchase order commitments">
      {pending ? <p className="drill-state" role="status">Loading purchase orders...</p>
        : error ? <div className="drill-state" role="alert">Orders could not be loaded. <Button onClick={retry}>Try again</Button></div>
        : !ready ? <p className="drill-state" role="alert">The orders no longer match the displayed balance. Refresh the balance sheet to load the latest snapshot.</p>
        : <>
          <section className="drill-analytics" aria-label="All purchase orders">
            <div className="drill-tiles commitment-totals">
              <div className="drill-tile">Ordered<strong>{money(ordered)}</strong></div>
              <div className="drill-tile">Shipped<strong>{money(shipped)}</strong></div>
              <div className="drill-tile is-result">Outstanding<strong>{money(memo.cents)}</strong></div>
            </div>
            <p className="commitment-note">Ordered less shipped across all orders. Committed orders are excluded from Total inventory.</p>
          </section>
          <div className="commitment-controls">
            <SearchField label="Search orders" value={query} onChange={search} placeholder="OPS ID or YYYY-MM-DD" />
            <label><input type="checkbox" checked={all} onChange={e => showAll(e.target.checked)} /> Include zero balances</label>
          </div>
          {failed && <p role="alert">Export failed. Please retry.</p>}
          <p className="commitment-count" role="status">{rows.length.toLocaleString("en-US")} of {orders.length.toLocaleString("en-US")} orders · {money(subtotal)} outstanding in view</p>
          <div className="drill-lines commitment-lines">
            <SidebarTable aria-label="Commitment by purchase order">
              <thead><tr><th>OPS purchase order</th><th>Confirmed</th><th className="num">Ordered</th><th className="num">Shipped</th><th className="num">Units left</th><th className="num">Outstanding</th></tr></thead>
              <tbody>{rows.map(r => <tr key={r.id}>
                <td><a className="drill-entry-link" href={source(r.id)} target="_blank" rel="noopener noreferrer">{r.id}</a></td>
                <td>{formatDate(r.date)}</td><td className="num">{money(r.ordered)}</td><td className="num">{money(r.shipped)}</td>
                <td className="num">{r.units / 10}</td><td className="num"><strong>{money(r.remaining)}</strong></td>
              </tr>)}</tbody>
            </SidebarTable>
          </div>
        </>}
    </div>
  </DetailDrawer>;
}
