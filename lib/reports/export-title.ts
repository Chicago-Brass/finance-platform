import type { Report } from "./types";

export function exportTitle({ title, basis }: Pick<Report, "title" | "basis">) {
  if (!title.startsWith("Income Statement")) return title;
  return `${title} ${basis.startsWith("Converted") ? "Converted" : basis.startsWith("Delivered") ? "Delivered" : "Original"}`;
}
