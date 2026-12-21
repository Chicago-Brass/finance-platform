import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { formatPercent, formatReportAmount } from "../format";
import { exportTitle } from "./export-title";
import type { Report, ReportLine } from "./types";

const navy = "#183f60";
const margin = 28;

export function reportPdf(report: Report, rows: ReportLine[], context: string) {
  const count = report.columns.length;
  const doc = new jsPDF({
    unit: "pt", format: count > 6 ? "a3" : "a4",
    orientation: count > 3 ? "landscape" : "portrait", compress: true,
  });
  doc.setProperties({ title: report.title, subject: report.periodLabel });
  const width = doc.internal.pageSize.getWidth() - 2 * margin;
  const bottom = doc.internal.pageSize.getHeight() - margin;
  const text = (value: string, x: number, y: number, size: number, bold = false, right = false) => {
    doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size).setTextColor(navy);
    doc.text(value, x, y, { align: right ? "right" : "left" });
  };
  const accountRowsOnly = rows.every(row => row.kind === "account");
  const values = rows.map(row => report.columns.map(column => {
    const value = row.values[column.key];
    return row.kind === "section" ? "" : column.kind === "percent" ? formatPercent(value) : formatReportAmount(value);
  }));
  // Size bands from the widest formatted amount, including parentheses and currency.
  const fontSize = count >= 12 ? 8 : 9;
  doc.setFont("helvetica", "bold").setFontSize(fontSize);
  let minWidth = 68;
  for (const row of values) for (const amount of row) minWidth = Math.max(minWidth, doc.getTextWidth(amount) + 11);
  const bands = Math.ceil(count / Math.max(1, Math.floor((width - 225) / minWidth)));
  const perBand = Math.ceil(count / bands);
  doc.setFont("helvetica", "normal").setFontSize(10);
  const filterLines: string[] = doc.splitTextToSize(context, width);
  const top = 83 + filterLines.length * 12;
  const header = (band: number) => {
    text(report.title.replace(/ \(summary\)$/, ""), margin, 36, 17, true);
    text(report.entity, width + margin, 36, 10, true, true);
    text(report.periodLabel, margin, 55, 10);
    text(report.basis?.startsWith("Converted") ? "USD · Converted" : report.basis?.startsWith("Delivered") ? "USD · Delivered" : "USD · Accrual basis", width + margin, 55, 9, false, true);
    filterLines.forEach((line, i) => text(line, margin, 72 + i * 12, 10));
    if (bands > 1) text(`Column group ${band + 1} of ${bands}`, margin, bottom + 9, 9);
  };

  for (let band = 0; band < bands; band++) {
    if (band) doc.addPage();
    const start = band * perBand;
    const columns = report.columns.slice(start, start + perBand);
    const labelWidth = Math.min(width - minWidth * columns.length, Math.max(245, width * 0.31));
    const warnings = report.checks.filter(check => !check.ok);
    autoTable(doc, {
      theme: "plain", margin: { top, left: margin, right: margin, bottom: 38 },
      willDrawPage: () => header(band),
      head: [["Account", ...columns.map(c => [c.label, c.sublabel].filter(Boolean).join("\n"))]],
      body: rows.length ? rows.map((row, i) => [row.label, ...values[i].slice(start, start + columns.length)])
        : [[{ content: "No accounts match your search.", colSpan: columns.length + 1 }]],
      foot: band === bands - 1 ? warnings.map(check => [{ content: `${check.label}: ${check.detail}`, colSpan: columns.length + 1 }]) : [],
      showFoot: "lastPage", rowPageBreak: "avoid",
      styles: { fontSize, cellPadding: count >= 12 ? 3 : 4, halign: "right", valign: "middle", textColor: "#182e40" },
      columnStyles: { 0: { cellWidth: labelWidth, halign: "left" } },
      headStyles: { fillColor: navy, textColor: "#ffffff", fontStyle: "bold" },
      footStyles: { fillColor: "#fff8eb", textColor: "#834903", halign: "left", fontStyle: "normal" },
      didParseCell({ cell, column, row, section }) {
        if (section === "foot") return;
        if (!column.index) cell.styles.halign = "left";
        else cell.styles.cellWidth = (width - labelWidth) / columns.length;
        const line = rows[row.index];
        if (section !== "body" || !line) return;
        if (!column.index && line.depth && !accountRowsOnly) cell.styles.cellPadding = { top: 3, right: 4, bottom: 3, left: 4 + line.depth * 10 };
        if (line.kind !== "account") cell.styles.fontStyle = "bold";
        if (line.kind === "grandTotal") Object.assign(cell.styles, { fillColor: navy, textColor: "#ffffff" });
        else if (line.kind === "section") cell.styles.textColor = navy;
        else if (line.kind !== "account") cell.styles.fillColor = "#e8f1f6";
        else if (row.index % 2) cell.styles.fillColor = "#f6f9fb";
      },
    });
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    text(`Page ${i} of ${pages}`, width + margin, bottom + 9, 9, false, true);
  }
  return doc;
}

export function downloadPdf(report: Report, rows: ReportLine[], context: string) {
  const name = [report.entity, exportTitle(report), report.periodLabel].join(" ").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  reportPdf(report, rows, context).save(name + ".pdf");
}
