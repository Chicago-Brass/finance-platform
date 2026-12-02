import type { ComponentProps } from "react";

type Props = ComponentProps<"button"> & { variant?: "primary" | "quiet" | "link" };

export function Button({ variant = "quiet", className = "", type = "button", ...props }: Props) {
  return <button {...props} type={type} className={`btn btn-${variant}${className ? ` ${className}` : ""}`} />;
}
