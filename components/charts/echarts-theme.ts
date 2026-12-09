"use client";

import { useSyncExternalStore } from "react";

// ECharts draws on a canvas and parses colours itself: it can't read CSS
// variables or oklch (05 §6.3, [CH-E13][CH-E15]). The theme tokens are
// resolved here to rgba() through the browser (a probe element computes the
// variable, a 1 × 1 canvas converts any colour space), and again whenever
// the theme class on <html> changes.

const cache = new Map<string, string>();
let canvas: CanvasRenderingContext2D | null = null;

/** Any CSS colour ("var(--chart-3)", an oklch() token, a hex) as rgba(), as the page shows it now. */
export function resolveColor(value: string): string {
  const hit = cache.get(value);
  if (hit) return hit;
  if (typeof document === "undefined") return "rgba(0,0,0,1)";
  const probe = document.createElement("span");
  probe.style.color = value;
  probe.style.display = "none";
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  canvas ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  let rgba = computed;
  if (canvas) {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = "#000";
    canvas.fillStyle = computed;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    rgba = `rgba(${r},${g},${b},${Math.round((a / 255) * 100) / 100})`;
  }
  cache.set(value, rgba);
  return rgba;
}

/** The same colour at another opacity. */
export function withAlpha(rgba: string, alpha: number): string {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgba);
  return m ? `rgba(${m[1]},${m[2]},${m[3]},${alpha})` : rgba;
}

export type ChartTheme = {
  grid: string;
  axis: string;
  context: string;
  muted: string;
  foreground: string;
  card: string;
  accent: string;
  /** Bumped on every theme change, so options are rebuilt. */
  version: number;
};

function read(version: number): ChartTheme {
  cache.clear();
  return {
    grid: resolveColor("var(--chart-grid)"),
    axis: resolveColor("var(--chart-axis)"),
    context: resolveColor("var(--chart-context)"),
    muted: resolveColor("var(--muted-foreground)"),
    foreground: resolveColor("var(--foreground)"),
    card: resolveColor("var(--card)"),
    accent: resolveColor("var(--accent-brand)"),
    version,
  };
}

// The theme as an external store: the class on <html> is the source of truth.
let themeVersion = 0;
let themeSnapshot: ChartTheme | null = null;

function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(() => {
    themeVersion++;
    themeSnapshot = null;
    onChange();
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
  return () => observer.disconnect();
}

/** The resolved chart tokens; re-read when <html>'s class (light / dark) changes. Null on the server. */
export function useChartTheme(): ChartTheme | null {
  return useSyncExternalStore(
    subscribeTheme,
    () => (themeSnapshot ??= read(themeVersion)),
    () => null,
  );
}

type Flags = { reducedMotion: boolean; forcedColors: boolean };
const NO_FLAGS: Flags = { reducedMotion: false, forcedColors: false };
let flagsSnapshot: Flags = NO_FLAGS;

function subscribeFlags(onChange: () => void) {
  const queries = [window.matchMedia("(prefers-reduced-motion: reduce)"), window.matchMedia("(forced-colors: active)")];
  queries.forEach((q) => q.addEventListener("change", onChange));
  return () => queries.forEach((q) => q.removeEventListener("change", onChange));
}

function readFlags(): Flags {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const forcedColors = window.matchMedia("(forced-colors: active)").matches;
  if (flagsSnapshot.reducedMotion !== reducedMotion || flagsSnapshot.forcedColors !== forcedColors) flagsSnapshot = { reducedMotion, forcedColors };
  return flagsSnapshot;
}

/** Reduced motion and forced colours (05 §6.3). */
export function useMediaFlags(): Flags {
  return useSyncExternalStore(subscribeFlags, readFlags, () => NO_FLAGS);
}
