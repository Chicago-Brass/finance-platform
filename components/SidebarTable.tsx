import { DataTable } from "./DataTable";
import type { ComponentPropsWithoutRef } from "react";
import "./sidebar-table.css";

export function SidebarTable({ className = "", ...props }: ComponentPropsWithoutRef<"table">) {
  return <DataTable {...props} className={`sidebar-table ${className}`.trim()} />;
}
