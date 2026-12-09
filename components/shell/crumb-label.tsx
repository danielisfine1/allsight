"use client";

import { useEffect } from "react";
import { useShell } from "./shell-context";

/** Gives the current page's breadcrumb a name, from a server page: "/order" instead of "p_order". */
export function CrumbLabel({ href, label }: { href: string; label: string }) {
  const { setCrumbLabel } = useShell();
  useEffect(() => setCrumbLabel(href, label), [href, label, setCrumbLabel]);
  return null;
}
