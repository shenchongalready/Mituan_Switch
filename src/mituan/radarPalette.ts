import type { EffortLevel } from "./radarModel";

/**
 * 雷达页图表专用配色：
 * - 完全独立于连接模式色（direct / route / stack）与语义警告色（warning / danger）
 * - 提供 8 组在浅色（#ffffff）与深色（#2e2e33）面板底色上均清晰可辨的专用色变量
 * - 超过 8 条序列时：第 9–16 条循环复用色相并自动切换为长虚线（5 3）+ 空心节点，
 *   第 17 条起切换为点线（2 3），同时趋势图默认只勾选前 4 个模型，避免高密度线条缠绕。
 */
export const RADAR_PALETTE_STYLE_CSS = `
.mituan-radar-scope {
  --radar-c1: var(--chart-1);
  --radar-c2: var(--chart-2);
  --radar-c3: #4f46e5;
  --radar-c4: #059669;
  --radar-c5: #9a3412;
  --radar-c6: #9333ea;
  --radar-c7: #2563eb;
  --radar-c8: #4d7c0f;
  --radar-effort-low: #94a3b8;
  --radar-effort-medium: #38bdf8;
  --radar-effort-high: var(--chart-1);
  --radar-effort-xhigh: #4f46e5;
  --radar-effort-max: #9333ea;
  --radar-effort-ultra: var(--chart-2);
}
.dark .mituan-radar-scope {
  --radar-c1: var(--chart-1);
  --radar-c2: var(--chart-2);
  --radar-c3: #818cf8;
  --radar-c4: #34d399;
  --radar-c5: #e09f5a;
  --radar-c6: #c084fc;
  --radar-c7: #60a5fa;
  --radar-c8: #a3e635;
  --radar-effort-low: #64748b;
  --radar-effort-medium: #7dd3fc;
  --radar-effort-high: var(--chart-1);
  --radar-effort-xhigh: #818cf8;
  --radar-effort-max: #c084fc;
  --radar-effort-ultra: var(--chart-2);
}
@container (max-width: 336px) {
  .mituan-overview-iq-duration {
    display: none;
  }
}
`;

export const RADAR_CHART_COLORS = [
  "var(--radar-c1)",
  "var(--radar-c2)",
  "var(--radar-c3)",
  "var(--radar-c4)",
  "var(--radar-c5)",
  "var(--radar-c6)",
  "var(--radar-c7)",
  "var(--radar-c8)",
] as const;

export const DEFAULT_VISIBLE_SERIES_COUNT = 4;

export interface RadarSeriesVisual {
  color: string;
  strokeDasharray?: string;
  hollowMarker: boolean;
}

export function resolveRadarSeriesVisual(index: number): RadarSeriesVisual {
  const safeIndex = Math.max(0, index);
  const color = RADAR_CHART_COLORS[safeIndex % RADAR_CHART_COLORS.length];
  const cycle = Math.floor(safeIndex / RADAR_CHART_COLORS.length);
  if (cycle === 0) {
    return { color, strokeDasharray: undefined, hollowMarker: false };
  }
  if (cycle === 1) {
    return { color, strokeDasharray: "5 3", hollowMarker: true };
  }
  return { color, strokeDasharray: "2 3", hollowMarker: true };
}

export const RADAR_EFFORT_FILLS: Record<EffortLevel, string> = {
  low: "var(--radar-effort-low)",
  medium: "var(--radar-effort-medium)",
  high: "var(--radar-effort-high)",
  xhigh: "var(--radar-effort-xhigh)",
  max: "var(--radar-effort-max)",
  ultra: "var(--radar-effort-ultra)",
};
