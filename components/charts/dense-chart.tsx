"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";

// The ECharts engine, loaded on demand (D14: ECharts only where a chart asks
// for density, the Explorer; 05 §7 "Bundle"). Until its chunk arrives, a
// skeleton holds the chart's height, so nothing shifts.

export const DenseChart = dynamic(() => import("./echarts-chart"), {
  ssr: false,
  loading: () => <Skeleton className="h-60 w-full" />,
});

export type { DenseChartProps, PointAction, PointTarget } from "./echarts-chart";
