import type { ComponentPropsWithoutRef } from "react";
import "./sidebar-table.css";

export function SidebarTable({ className = "", ...props }: ComponentPropsWithoutRef<"table">) {
  return <table {...props} className={`sidebar-table ${className}`.trim()} />;
}
