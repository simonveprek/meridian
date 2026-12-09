"use client";

import type { ReactNode } from "react";
import { FragmsTheme } from "@/fragms/theme";

const THEME = { accent: "#ffffff", glow: ["#ffffff", "#9a9a9a", "#d6d6d6", "#6e6e6e"] as [string, string, string, string] };

/** One Fragms theme for the whole site: white accent, the page's own font. */
export function Theme({ children }: { children: ReactNode }) {
  return <FragmsTheme theme={THEME}>{children}</FragmsTheme>;
}
