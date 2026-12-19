import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  CartesianGrid,
  Line,
  LineChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { longestConsecutiveRun } from "./radarModel";

const AXIS_TICK = { fill: "var(--text-3)", fontSize: 11 };

/**
 * 与 UsageTrendChart 同款的同步容器测宽：ResizeObserver 在绘制前用 flushSync 更新宽度，
 * 避免 ResponsiveContainer 慢一帧抖动；在 jsdom 测不到宽度时回退到 fallbackWidth 以保证测试可渲染。
 */
function useChartContainerWidth(fallbackWidth = 640) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const initial = Math.round(el.getBoundingClientRect().width);
    if (initial > 0) setWidth(initial);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width);
      if (next > 0) {
        flushSync(() => setWidth(next));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width || fallbackWidth] as const;
}

export interface RadarLineSeriesConfig {
  key: string;
  label: string;
  color: string;
  strokeDasharray?: string;
  hollowMarker?: boolean;
}

export interface RadarLineDataPoint {
  xKey: string;
  label: string;
  tooltipHeading?: string;
  isBreak?: boolean;
  hollowPoint?: boolean;
  meta?: Record<string, string>;
  values: Record<string, number | null | undefined>;
}

export interface RadarLineChartProps {
  ariaLabel: string;
  data: RadarLineDataPoint[];
  series: RadarLineSeriesConfig[];
  height?: number;
  curveType?: "linear" | "monotone";
  showDots?: boolean;
  xTicks?: string[];
  yDomain?: [number, number];
  formatYTick?: (value: number) => string;
  formatTooltipValue?: (value: number, seriesKey: string) => string;
}

/**
 * 雷达页共用的折线图组件（参照 UsageTrendChart 的 Recharts 坐标轴与悬浮卡片规范）：
 * 统一承载模型智商 15 天历史轮次趋势与模型速度 24 小时曲线。
 */
export function RadarLineChart({
  ariaLabel,
  data,
  series,
  height = 184,
  curveType = "linear",
  showDots = true,
  xTicks,
  yDomain,
  formatYTick,
  formatTooltipValue,
}: RadarLineChartProps) {
  const [boxRef, chartWidth] = useChartContainerWidth(640);

  const flatRows = useMemo(
    () =>
      data.map((pt) => {
        const row: Record<string, unknown> = {
          xKey: pt.xKey,
          __label: pt.label,
          __heading: pt.tooltipHeading ?? pt.label,
          __isBreak: Boolean(pt.isBreak),
          __hollowPoint: Boolean(pt.hollowPoint),
          __meta: pt.meta ?? {},
        };
        for (const s of series) {
          row[s.key] = pt.isBreak ? null : (pt.values[s.key] ?? null);
        }
        return row;
      }),
    [data, series],
  );

  const labelByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const pt of data) {
      map.set(pt.xKey, pt.label);
    }
    return map;
  }, [data]);

  const renderTooltip = ({ active, payload }: any) => {
    if (!active || !payload || payload.length === 0) return null;
    const raw = payload[0]?.payload as Record<string, any> | undefined;
    if (!raw || raw.__isBreak) return null;
    const heading = String(raw.__heading ?? "");
    const meta = (raw.__meta ?? {}) as Record<string, string>;
    const items = series.flatMap((s) => {
      const val = raw[s.key];
      if (typeof val !== "number" || !Number.isFinite(val)) return [];
      const suffix = meta[s.key] ? ` (${meta[s.key]})` : "";
      const formatted = formatTooltipValue
        ? formatTooltipValue(val, s.key)
        : val.toFixed(1);
      return [
        { key: s.key, label: `${s.label}${suffix}`, color: s.color, formatted },
      ];
    });
    if (items.length === 0) return null;

    return (
      <div className="rounded-[8px] border border-border bg-surface px-3 py-2 text-caption text-fg-1 shadow-v7-md">
        <p className="m-0 mb-1 font-semibold tabular-nums">{heading}</p>
        <div className="flex flex-col gap-1 tabular-nums">
          {items.map((item) => (
            <div key={item.key} className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-[2px]"
                style={{ backgroundColor: item.color }}
              />
              <span className="font-mono text-fg-2">{item.label}</span>
              <span className="ms-auto ps-3 font-medium text-fg-1">
                {item.formatted}
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={boxRef}
      role="img"
      aria-label={ariaLabel}
      className="w-full"
      style={{ height }}
    >
      <LineChart
        width={chartWidth}
        height={height}
        data={flatRows}
        margin={{ top: 8, right: 24, left: 0, bottom: 0 }}
      >
        <CartesianGrid
          vertical={false}
          stroke="var(--chart-grid)"
          strokeWidth={1}
        />
        <XAxis
          dataKey="xKey"
          ticks={xTicks}
          interval={xTicks ? 0 : "preserveEnd"}
          padding={{ left: 6, right: 10 }}
          axisLine={false}
          tickLine={false}
          tick={AXIS_TICK}
          tickMargin={6}
          minTickGap={xTicks ? 0 : 16}
          tickFormatter={(val) => labelByKey.get(String(val)) ?? ""}
          allowDuplicatedCategory={false}
        />
        <YAxis
          width={36}
          axisLine={false}
          tickLine={false}
          tick={AXIS_TICK}
          tickCount={4}
          domain={yDomain ?? ["auto", "auto"]}
          tickFormatter={(val) =>
            formatYTick
              ? formatYTick(Number(val))
              : String(Math.round(Number(val)))
          }
        />
        <Tooltip
          content={renderTooltip}
          cursor={{ stroke: "var(--text-3)", strokeDasharray: "3 3" }}
        />
        {series.map((s) => (
          <Line
            key={s.key}
            type={curveType}
            dataKey={s.key}
            name={s.label}
            stroke={s.color}
            strokeWidth={2}
            strokeDasharray={s.strokeDasharray}
            connectNulls={false}
            isAnimationActive={false}
            dot={
              showDots
                ? (dotProps: any) => {
                    const { cx, cy, payload, value } = dotProps;
                    if (
                      typeof value !== "number" ||
                      !Number.isFinite(value) ||
                      cx == null ||
                      cy == null ||
                      payload?.__isBreak
                    ) {
                      return <g key={dotProps.key} />;
                    }
                    const hollow =
                      Boolean(s.hollowMarker) ||
                      Boolean(payload?.__hollowPoint);
                    return (
                      <circle
                        key={dotProps.key}
                        cx={cx}
                        cy={cy}
                        r={hollow ? 3.5 : 2.8}
                        fill={hollow ? "var(--bg-card)" : s.color}
                        stroke={s.color}
                        strokeWidth={1.8}
                      />
                    );
                  }
                : false
            }
            activeDot={{ r: 4, strokeWidth: 1.5, stroke: "var(--bg-card)" }}
          />
        ))}
      </LineChart>
    </div>
  );
}

/**
 * 速览与模型速度表格共用的行内迷你走势线（基于 Recharts LineChart，少于 4 个连续有效点时显示 —）。
 */
export function RadarSparkline({
  values,
  width = 72,
  height = 20,
}: {
  values: (number | null)[];
  width?: number;
  height?: number;
}) {
  if (longestConsecutiveRun(values) < 4) {
    return <span className="text-fg-3">—</span>;
  }
  const valid = values.filter(
    (v): v is number => v != null && Number.isFinite(v),
  );
  if (valid.length < 2) {
    return <span className="text-fg-3">—</span>;
  }
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  const pad = max === min ? 1 : (max - min) * 0.12;
  const data = values.map((v, idx) => ({ idx, v }));

  return (
    <div
      aria-hidden="true"
      className="inline-flex items-center"
      style={{ width, height }}
    >
      <LineChart
        width={width}
        height={height}
        data={data}
        margin={{ top: 2, right: 2, left: 2, bottom: 2 }}
      >
        <YAxis hide domain={[min - pad, max + pad]} />
        <Line
          type="monotone"
          dataKey="v"
          stroke="var(--chart-usage)"
          strokeWidth={1.6}
          dot={false}
          isAnimationActive={false}
          connectNulls={false}
        />
      </LineChart>
    </div>
  );
}
