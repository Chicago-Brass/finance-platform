"use client";

import { useId } from "react";
import type { ComponentProps, ReactNode } from "react";

type Props = Omit<ComponentProps<"dialog">, "title"> & { title: string; description: ReactNode };

export function ReportDialog({ title, description, className = "", children, ...props }: Props) {
  const id = useId();
  return <dialog {...props} className={`report-dialog ${className}`} aria-labelledby={id} aria-describedby={`${id}-description`}>
    <h2 id={id}>{title}</h2>
    <p id={`${id}-description`}>{description}</p>
    {children}
  </dialog>;
}
