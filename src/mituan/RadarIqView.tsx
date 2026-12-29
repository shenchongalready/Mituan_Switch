import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy, Star } from "lucide-react";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import {
  TablePagination,
  useClientPagination,
} from "@/components/usage/TablePagination";
import {
  stickyCol,
  usageTable,
  useScrolledFromStart,
} from "@/components/usage/usageTable";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";
import { RadarCardShell } from "./RadarCardShell";
import {
  RadarLineChart,
  type RadarLineDataPoint,
  type RadarLineSeriesConfig,
} from "./RadarLineChart";
import {
  buildCodexEffortConfig,
  computeHeatLevel,
  computeLogTicks,
  computeParetoFrontier,
  computeParetoX,
  computePerTask,
  EFFORT_CN_LABELS,
  EFFORT_LEVELS,
  formatLocalMonthDay,
  formatLocalStamp,
  formatUsdEstimate,
  getIqMetricMax,
  getIqMetricValue,
  getTimeZoneLabel,
  IQ_METRICS,
  localDayKey,
  pickBestEffortRow,
  rankModelsByBestIq,
  type IqMetric,
  type ParetoAxis,
  type RadarIqData,
  type RadarIqRow,
} from "./radarModel";
import {
  DEFAULT_VISIBLE_SERIES_COUNT,
  resolveRadarSeriesVisual,
} from "./radarPalette";
import type { SectionQueryState } from "./useRadarQueries";

interface RadarIqViewProps {
  allowedModels: ReadonlySet<string>;
  iqState: SectionQueryState<RadarIqData>;
  onRetry: () => void;
  nowSeconds: number;
  sharedRelativeUpdate: string | null;
}

const HEAT_MIX_PCT: Record<1 | 2 | 3 | 4, number> = {
  1: 12,
  2: 22,
  3: 33,
  4: 44,
};

function useMeasuredWidth(fallback = 720, minWidth = 320) {
  const [width, setWidth] = useState(fallback);
  const observerRef = useRef<ResizeObserver | null>(null);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (!node) return;
      const update = () => {
        const w = Math.round(node.getBoundingClientRect().width);
        if (w > 0) setWidth(Math.max(minWidth, w));
      };
      update();
      if (typeof ResizeObserver !== "undefined") {
        observerRef.current = new ResizeObserver(update);
        observerRef.current.observe(node);
      }
    },
    [minWidth],
  );
  return { ref, width };
}

function buildRoundStatus(data: RadarIqData): {
  label: string;
  tone: "success" | "warning" | "outline";
} {
  const { round } = data;
  if (round.state === "published") {
    return {
      label: `本轮成绩已发布 · ${round.graded} / ${round.total}`,
      tone: "success",
    };
  }
  if (round.state === "running" || round.state === "in_progress") {
    if (round.current_id && round.current_id !== round.id) {
      return {
        label: `新一轮正在跑题（已判 ${round.graded} / ${round.total}），下方为上一轮成绩`,
        tone: "warning",
      };
    }
    return {
      label: `新一轮正在跑题 · 已判 ${round.graded} / ${round.total}`,
      tone: "warning",
    };
  }
  return {
    label: `轮次状态：${round.state}`,
    tone: "outline",
  };
}

// ── 历史轮次趋势面板（复用共用 Recharts 组件 RadarLineChart）───────────────────

function IqTrendPanel({
  data,
  models,
}: {
  data: RadarIqData;
  models: string[];
}) {
  const { trend } = data;
  const [hiddenModels, setHiddenModels] = useState<Set<string> | null>(null);

  const defaultHidden = useMemo(
    () => new Set(models.slice(DEFAULT_VISIBLE_SERIES_COUNT)),
    [models],
  );
  const hidden = hiddenModels ?? defaultHidden;

  const seriesList = useMemo(() => {
    return models
      .map((model, idx) => ({
        model,
        visual: resolveRadarSeriesVisual(idx),
        points: trend.map(
          (batch) => batch.best.find((p) => p.model === model) ?? null,
        ),
      }))
      .filter((s) => s.points.some((p) => p != null));
  }, [models, trend]);

  const visibleSeries = useMemo<RadarLineSeriesConfig[]>(
    () =>
      seriesList
        .filter((s) => !hidden.has(s.model))
        .map((s) => ({
          key: s.model,
          label: s.model,
          color: s.visual.color,
          strokeDasharray: s.visual.strokeDasharray,
          hollowMarker: s.visual.hollowMarker,
        })),
    [seriesList, hidden],
  );

  const { chartData, xTicks, yDomain } = useMemo(() => {
    const points: RadarLineDataPoint[] = [];
    const tickKeys: string[] = [];
    const maxLabels = 12;
    const step = Math.max(1, Math.ceil(trend.length / maxLabels));
    const tzLabel = getTimeZoneLabel();
    let prevDay: string | null = null;

    trend.forEach((batch, idx) => {
      const changed = idx > 0 && batch.key !== trend[idx - 1].key;
      if (changed) {
        points.push({
          xKey: `__break_${idx}`,
          label: "",
          isBreak: true,
          values: {},
        });
      }
      const xKey = `round_${idx}_${batch.id}`;
      const day = localDayKey(batch.started_at);
      if (day !== prevDay && (idx % step === 0 || tickKeys.length === 0)) {
        tickKeys.push(xKey);
        prevDay = day;
      }
      const values: Record<string, number | null> = {};
      const meta: Record<string, string> = {};
      for (const s of seriesList) {
        const pt = s.points[idx];
        values[s.model] = pt ? pt.score : null;
        if (pt) meta[s.model] = pt.effort;
      }
      points.push({
        xKey,
        label: formatLocalMonthDay(batch.started_at),
        tooltipHeading: `${batch.id} · ${tzLabel} ${formatLocalStamp(batch.started_at)}`,
        hollowPoint: changed,
        meta,
        values,
      });
    });

    const allScores = seriesList
      .filter((s) => !hidden.has(s.model))
      .flatMap((s) => s.points.flatMap((p) => (p ? [p.score] : [])));
    const rawMin = allScores.length > 0 ? Math.min(...allScores) : 0;
    const rawMax =
      allScores.length > 0 ? Math.max(...allScores) : data.score_max;
    const low = Math.max(0, Math.floor((rawMin - 4) / 10) * 10);
    const high = Math.max(low + 10, Math.ceil((rawMax + 4) / 10) * 10);

    return {
      chartData: points,
      xTicks: tickKeys,
      yDomain: [low, high] as [number, number],
    };
  }, [trend, seriesList, hidden, data.score_max]);

  return (
    <RadarCardShell
      titleId="radar-iq-trend-title"
      title="历史轮次趋势（近 15 天）"
      subtitle={
        trend.length > 0
          ? `共 ${trend.length} 轮 · 按轮次等距排列，空心点表示评分规则变更`
          : undefined
      }
      source="radar"
      bodyClassName="px-4 py-3.5"
    >
      {trend.length === 0 || seriesList.length === 0 ? (
        <p className="m-0 py-8 text-center text-body text-fg-3">
          当前暂无你所在号池模型的多轮历史趋势数据。
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <div
            role="group"
            aria-label="趋势图显示的模型"
            className="flex flex-wrap items-center gap-1.5"
          >
            {seriesList.map((series) => {
              const active = !hidden.has(series.model);
              return (
                <button
                  key={series.model}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    const next = new Set(hidden);
                    if (active) next.add(series.model);
                    else next.delete(series.model);
                    setHiddenModels(next);
                  }}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-control border px-2.5 font-mono text-caption font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "border-border-strong bg-surface text-fg-1 shadow-v7-sm"
                      : "border-border bg-subtle text-fg-3 hover:text-fg-2",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "h-2 w-2 rounded-full",
                      series.visual.hollowMarker && "border-[1.5px] bg-surface",
                    )}
                    style={{
                      backgroundColor: series.visual.hollowMarker
                        ? undefined
                        : series.visual.color,
                      borderColor: series.visual.hollowMarker
                        ? series.visual.color
                        : undefined,
                      opacity: active ? 1 : 0.4,
                    }}
                  />
                  {series.model}
                </button>
              );
            })}
            {seriesList.length > DEFAULT_VISIBLE_SERIES_COUNT && (
              <button
                type="button"
                onClick={() =>
                  setHiddenModels(
                    hidden.size > 0
                      ? new Set()
                      : new Set(
                          seriesList
                            .slice(DEFAULT_VISIBLE_SERIES_COUNT)
                            .map((s) => s.model),
                        ),
                  )
                }
                className="ms-1 cursor-pointer rounded-control px-2 py-1 text-caption font-medium text-action-text transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {hidden.size > 0
                  ? `显示全部 (${seriesList.length})`
                  : `仅看前 ${DEFAULT_VISIBLE_SERIES_COUNT}`}
              </button>
            )}
          </div>

          <RadarLineChart
            ariaLabel="各模型近 15 天最高分趋势"
            data={chartData}
            series={visibleSeries}
            height={164}
            curveType="linear"
            showDots
            xTicks={xTicks}
            yDomain={yDomain}
          />
        </div>
      )}
    </RadarCardShell>
  );
}

// ── 性价比对比（帕累托前沿散点图 + 可排序明细表）─────────────────────────────

type ParetoSortKey = "total" | "minutes" | "cost" | "index" | "model";

function IqParetoPanel({
  rows,
  models,
  scoreMax,
}: {
  rows: RadarIqRow[];
  models: string[];
  scoreMax: number;
}) {
  const [axis, setAxis] = useState<ParetoAxis>("minutes");
  const [tableScope, setTableScope] = useState<"highlights" | "all">(
    rows.length > 10 ? "highlights" : "all",
  );
  const [tableExpanded, setTableExpanded] = useState(false);
  const [hoveredRow, setHoveredRow] = useState<RadarIqRow | null>(null);
  const [sort, setSort] = useState<{
    key: ParetoSortKey;
    dir: "asc" | "desc";
  }>({ key: "total", dir: "desc" });
  const [tableScrollerRef, tableScrolled] =
    useScrolledFromStart<HTMLDivElement>();

  const box = useMeasuredWidth(720, 320);
  const W = box.width;
  const HEIGHT = 172;
  const PAD = { left: 36, right: 18, top: 14, bottom: 38 };

  const frontier = useMemo(
    () =>
      computeParetoFrontier(rows, axis).sort(
        (a, b) => computeParetoX(a, axis) - computeParetoX(b, axis),
      ),
    [rows, axis],
  );
  const frontierSet = useMemo(() => new Set(frontier), [frontier]);

  const modelBestSet = useMemo(() => {
    const set = new Set<RadarIqRow>();
    for (const m of models) {
      const b = pickBestEffortRow(rows, m, "total");
      if (b) set.add(b);
    }
    return set;
  }, [rows, models]);

  const scopedRows = useMemo(() => {
    if (rows.length <= 10 || tableScope === "all") return rows;
    return rows.filter((r) => frontierSet.has(r) || modelBestSet.has(r));
  }, [rows, tableScope, frontierSet, modelBestSet]);

  const logs = rows.map((r) =>
    Math.log10(Math.max(computeParetoX(r, axis), 1e-6)),
  );
  const minLog = Math.min(...logs);
  const maxLog = Math.max(...logs);
  const spanLog = maxLog - minLog;
  const padLog = spanLog === 0 ? 0.3 : spanLog * 0.06;
  const domainMinLog = minLog - padLog;
  const domainMaxLog = maxLog + padLog;

  const totals = rows.map((r) => r.total);
  const low = Math.max(0, Math.floor((Math.min(...totals) - 4) / 10) * 10);
  const high = Math.max(
    low + 10,
    Math.ceil((Math.max(...totals) + 4) / 10) * 10,
  );

  const xOfVal = (v: number) =>
    PAD.left +
    ((Math.log10(Math.max(v, 1e-6)) - domainMinLog) /
      (domainMaxLog - domainMinLog || 1)) *
      (W - PAD.left - PAD.right);
  const xOfRow = (r: RadarIqRow) => xOfVal(computeParetoX(r, axis));
  const yOfScore = (score: number) =>
    PAD.top +
    ((high - score) / (high - low || 1)) * (HEIGHT - PAD.top - PAD.bottom);

  const yTicks = [0, 1, 2, 3].map((step) => low + ((high - low) * step) / 3);
  const xTicks = computeLogTicks(10 ** minLog, 10 ** maxLog);

  const axisLabels: Record<ParetoAxis, string> = {
    minutes: "每题耗时（分）",
    cost: "每题费用（美元）",
    index: "综合成本",
  };

  const formatXTick = (val: number) => {
    const digits = val >= 10 ? 0 : val >= 1 ? 1 : val >= 0.1 ? 2 : 3;
    const txt = Number(val.toFixed(digits)).toString();
    if (axis === "minutes") return `${txt} 分`;
    if (axis === "cost") return `$${txt}`;
    return txt;
  };

  const toggleSort = (key: ParetoSortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key, dir: key === "total" ? "desc" : "asc" },
    );
  };

  const sortedRows = useMemo(() => {
    const collator = new Intl.Collator("zh-CN", {
      numeric: true,
      sensitivity: "base",
    });
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...scopedRows].sort((a, b) => {
      if (sort.key === "model") {
        return (
          factor *
          (collator.compare(a.model, b.model) ||
            EFFORT_LEVELS.indexOf(a.effort as any) -
              EFFORT_LEVELS.indexOf(b.effort as any))
        );
      }
      if (sort.key === "total") return factor * (a.total - b.total);
      return (
        factor * (computeParetoX(a, sort.key) - computeParetoX(b, sort.key))
      );
    });
  }, [scopedRows, sort]);

  const paretoPageSize = 6;
  const paretoPagination = useClientPagination(
    sortedRows,
    `${axis}|${tableScope}|${sort.key}|${sort.dir}`,
    tableExpanded
      ? Math.max(paretoPageSize, sortedRows.length)
      : paretoPageSize,
  );

  const renderSortTh = (
    key: ParetoSortKey,
    label: string,
    extraClass?: string,
  ) => {
    const active = sort.key === key;
    const Icon = sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th
        scope="col"
        className={cn(usageTable.th, extraClass)}
        aria-sort={
          active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined
        }
      >
        <button
          type="button"
          onClick={() => toggleSort(key)}
          className="-mx-1 inline-flex cursor-pointer items-center gap-1 rounded-[4px] px-1 font-medium transition-colors hover:text-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
          {active && (
            <Icon
              aria-hidden="true"
              className="h-3 w-3 text-fg-3"
              strokeWidth={2}
            />
          )}
        </button>
      </th>
    );
  };

  return (
    <RadarCardShell
      titleId="radar-iq-pareto-title"
      title="性价比对比（帕累托前沿）"
      subtitle="综合成本 = 每题费用 × (每题分钟 ÷ 10)² · 费用按公开标准 API 价格估算，非米团实际扣费"
      headerActions={
        <>
          {sortedRows.length > paretoPageSize && (
            <Button
              type="button"
              variant="neutral"
              size="compact"
              onClick={() => setTableExpanded((prev) => !prev)}
            >
              {tableExpanded
                ? `分页显示（每页 ${paretoPageSize} 条）`
                : `展开全部 (${sortedRows.length})`}
            </Button>
          )}
          {rows.length > 10 && (
            <SegmentedControl<"highlights" | "all">
              size="sm"
              aria-label="明细表范围"
              value={tableScope}
              onValueChange={setTableScope}
              items={[
                { value: "highlights", label: "前沿与最佳档" },
                { value: "all", label: `全部 (${rows.length})` },
              ]}
            />
          )}
          <SegmentedControl<ParetoAxis>
            size="sm"
            aria-label="成本对比维度"
            value={axis}
            onValueChange={setAxis}
            items={[
              { value: "minutes", label: "每题耗时" },
              { value: "cost", label: "每题费用" },
              { value: "index", label: "综合成本" },
            ]}
          />
        </>
      }
      source="radar"
    >
      <div className="px-4 py-3.5">
        <div
          ref={box.ref}
          className="relative w-full"
          onMouseLeave={() => setHoveredRow(null)}
        >
          <svg
            viewBox={`0 0 ${W} ${HEIGHT}`}
            role="img"
            aria-label={`总分对比${axisLabels[axis]}散点图`}
            className="h-[172px] w-full overflow-visible"
          >
            {yTicks.map((tick) => (
              <g key={tick}>
                <line
                  x1={PAD.left}
                  x2={W - PAD.right}
                  y1={yOfScore(tick)}
                  y2={yOfScore(tick)}
                  stroke="var(--chart-grid)"
                  strokeWidth={1}
                />
                <text
                  x={0}
                  y={yOfScore(tick) + 3.5}
                  fontSize={11}
                  fill="var(--text-3)"
                >
                  {Math.round(tick)}
                </text>
              </g>
            ))}

            {xTicks.map((tick) => (
              <g key={tick}>
                <line
                  x1={xOfVal(tick)}
                  x2={xOfVal(tick)}
                  y1={PAD.top}
                  y2={HEIGHT - PAD.bottom}
                  stroke="var(--chart-grid)"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <text
                  x={xOfVal(tick)}
                  y={HEIGHT - PAD.bottom + 15}
                  textAnchor="middle"
                  fontSize={11}
                  fill="var(--text-3)"
                >
                  {formatXTick(tick)}
                </text>
              </g>
            ))}

            {frontier.length > 1 && (
              <polyline
                points={frontier
                  .map(
                    (r) =>
                      `${xOfRow(r).toFixed(1)},${yOfScore(r.total).toFixed(1)}`,
                  )
                  .join(" ")}
                fill="none"
                stroke="var(--chart-usage)"
                strokeWidth={1.6}
                strokeDasharray="4 3"
              />
            )}

            {rows.map((row) => {
              const onFrontier = frontierSet.has(row);
              const colorIdx = Math.max(0, models.indexOf(row.model));
              const visual = resolveRadarSeriesVisual(colorIdx);
              const isHover = hoveredRow === row;
              return (
                <circle
                  key={`${row.model}:${row.effort}`}
                  cx={xOfRow(row)}
                  cy={yOfScore(row.total)}
                  r={isHover ? 6 : onFrontier ? 5 : 3.3}
                  fill={visual.hollowMarker ? "var(--bg-card)" : visual.color}
                  fillOpacity={onFrontier ? 1 : 0.38}
                  stroke={visual.hollowMarker ? visual.color : "var(--bg-card)"}
                  strokeWidth={visual.hollowMarker ? 1.8 : 1.4}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredRow(row)}
                />
              );
            })}

            <text
              x={W - PAD.right}
              y={HEIGHT - 4}
              textAnchor="end"
              fontSize={11}
              fill="var(--text-3)"
            >
              {axisLabels[axis]}（对数刻度）→
            </text>
          </svg>

          {hoveredRow && (
            <div
              className="pointer-events-none absolute top-2 z-20"
              style={{
                left:
                  xOfRow(hoveredRow) > W * 0.58
                    ? undefined
                    : `${Math.round(xOfRow(hoveredRow) + 12)}px`,
                right:
                  xOfRow(hoveredRow) > W * 0.58
                    ? `${Math.round(W - xOfRow(hoveredRow) + 12)}px`
                    : undefined,
              }}
            >
              {(() => {
                const each = computePerTask(hoveredRow);
                return (
                  <div className="rounded-[8px] border border-border bg-surface px-3 py-2 text-caption text-fg-1 shadow-v7-md">
                    <p className="m-0 mb-1 font-mono font-semibold">
                      {hoveredRow.model} · {hoveredRow.effort}
                    </p>
                    <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 tabular-nums">
                      <span className="text-fg-2">总分</span>
                      <span className="text-end font-medium">
                        {hoveredRow.total.toFixed(1)} / {scoreMax}
                      </span>
                      <span className="text-fg-2">每题耗时</span>
                      <span className="text-end font-medium">
                        {each.minutes.toFixed(1)} 分钟
                      </span>
                      <span className="text-fg-2">每题费用</span>
                      <span className="text-end font-medium">
                        ${formatUsdEstimate(each.costUsd)}
                      </span>
                      <span className="text-fg-2">综合成本</span>
                      <span className="text-end font-medium">
                        {computeParetoX(hoveredRow, "index").toFixed(3)}
                      </span>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      </div>

      <div
        ref={tableScrollerRef}
        role="region"
        aria-label="性价比明细表"
        tabIndex={0}
        className={cn(usageTable.scroller, "border-t border-border")}
      >
        <table
          className={cn(usageTable.table, "min-w-[620px]")}
          aria-label="模型各档位性价比明细"
        >
          <thead>
            <tr className={usageTable.headRow}>
              {renderSortTh(
                "model",
                "模型",
                cn(
                  stickyCol.start,
                  "left-0",
                  stickyCol.head,
                  tableScrolled && stickyCol.startEdge,
                ),
              )}
              <th scope="col" className={usageTable.th}>
                推理档位
              </th>
              {renderSortTh("total", "总分")}
              {renderSortTh("minutes", "每题耗时")}
              {renderSortTh("cost", "每题费用")}
              {renderSortTh("index", "综合成本")}
              <th scope="col" className={usageTable.th}>
                性价比状态
              </th>
            </tr>
          </thead>
          <tbody>
            {paretoPagination.pageRows.map((row) => {
              const each = computePerTask(row);
              const onFrontier = frontierSet.has(row);
              const colorIdx = Math.max(0, models.indexOf(row.model));
              const visual = resolveRadarSeriesVisual(colorIdx);
              return (
                <tr
                  key={`${row.model}:${row.effort}`}
                  className={usageTable.row}
                >
                  <th
                    scope="row"
                    className={cn(
                      usageTable.td,
                      usageTable.mono,
                      "text-start font-medium text-fg-1",
                      stickyCol.start,
                      "left-0",
                      stickyCol.body,
                      tableScrolled && stickyCol.startEdge,
                    )}
                  >
                    <span className="inline-flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full",
                          visual.hollowMarker && "border-[1.5px] bg-surface",
                        )}
                        style={{
                          backgroundColor: visual.hollowMarker
                            ? undefined
                            : visual.color,
                          borderColor: visual.hollowMarker
                            ? visual.color
                            : undefined,
                        }}
                      />
                      {row.model}
                    </span>
                  </th>
                  <td className={cn(usageTable.td, usageTable.mono)}>
                    {row.effort}
                    {EFFORT_CN_LABELS[row.effort] && (
                      <span className="ms-1 font-sans text-caption text-fg-3">
                        ({EFFORT_CN_LABELS[row.effort]})
                      </span>
                    )}
                  </td>
                  <td className={cn(usageTable.td, "font-semibold text-fg-1")}>
                    {row.total.toFixed(1)}
                    <span className="ms-0.5 text-caption font-normal text-fg-3">
                      /{scoreMax}
                    </span>
                  </td>
                  <td className={usageTable.td}>
                    {each.minutes.toFixed(1)} 分钟
                  </td>
                  <td className={usageTable.td}>
                    ${formatUsdEstimate(each.costUsd)}
                  </td>
                  <td className={cn(usageTable.td, "text-fg-2")}>
                    {computeParetoX(row, "index").toFixed(3)}
                  </td>
                  <td className={usageTable.td}>
                    {onFrontier ? (
                      <CardChipBadge
                        chip={{
                          key: "frontier",
                          label: "前沿最优",
                          tone: "success",
                        }}
                      />
                    ) : (
                      <span className="text-caption text-fg-3">次优组合</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!tableExpanded && (
        <TablePagination
          page={paretoPagination.page}
          totalPages={paretoPagination.totalPages}
          total={paretoPagination.total}
          onPageChange={paretoPagination.setPage}
        />
      )}
    </RadarCardShell>
  );
}

// ── 模型智商主视图 ────────────────────────────────────────────────────────────

export function RadarIqView({
  allowedModels,
  iqState,
  onRetry,
  nowSeconds,
  sharedRelativeUpdate,
}: RadarIqViewProps) {
  const [metric, setMetric] = useState<IqMetric>("total");
  const [chosenCell, setChosenCell] = useState<{
    model: string;
    effort: string;
  } | null>(null);
  const [matrixExpanded, setMatrixExpanded] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [matrixScrollerRef, matrixScrolled] =
    useScrolledFromStart<HTMLDivElement>();

  useEffect(() => {
    if (!copiedKey) return;
    const timer = window.setTimeout(() => setCopiedKey(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedKey]);

  const data = iqState.snapshot?.data;

  const { orderedModels, filteredRows } = useMemo(() => {
    if (!data) return { orderedModels: [], filteredRows: [] };
    const rows = data.rows.filter((r) => allowedModels.has(r.model));
    const listed = data.models
      .filter((m) => allowedModels.has(m.id))
      .map((m) => m.id);
    const ranked = rankModelsByBestIq(rows, listed).map((r) => r.model);
    const models = [...ranked, ...listed.filter((id) => !ranked.includes(id))];
    return { orderedModels: models, filteredRows: rows };
  }, [data, allowedModels]);

  if (!data || filteredRows.length === 0) {
    return (
      <RadarCardShell
        title="模型智商"
        source="radar"
        loading={iqState.loading}
        hasData={Boolean(data)}
        error={iqState.error}
        onRetry={onRetry}
        loadingHeightClass="h-[260px]"
      >
        <p className={usageTable.empty}>
          本轮社区评测尚未覆盖你当前所在号池里的模型。
        </p>
      </RadarCardShell>
    );
  }

  const metricValues = filteredRows.map((r) => getIqMetricValue(r, metric));
  const minVal = Math.min(...metricValues);
  const maxVal = Math.max(...metricValues);
  const metricMax = getIqMetricMax(data, metric);
  const metricLabel =
    IQ_METRICS.find((m) => m.value === metric)?.label ?? "总分";

  const findRow = (model: string, effort: string) =>
    filteredRows.find((r) => r.model === model && r.effort === effort);

  const defaultSelected =
    orderedModels
      .map((m) => pickBestEffortRow(filteredRows, m, "total"))
      .find((r) => r != null) ?? filteredRows[0];

  const selectedRow =
    (chosenCell && findRow(chosenCell.model, chosenCell.effort)) ??
    defaultSelected;
  const selectedEach = computePerTask(selectedRow);
  const roundStatus = buildRoundStatus(data);
  const tzLabel = getTimeZoneLabel();
  const completedStamp = data.round.completed_at
    ? formatLocalStamp(data.round.completed_at)
    : null;

  const copySelectedConfig = async () => {
    const snippet = buildCodexEffortConfig(
      selectedRow.model,
      selectedRow.effort,
    );
    try {
      await navigator.clipboard?.writeText(snippet);
      setCopiedKey(`${selectedRow.model}:${selectedRow.effort}`);
    } catch {
      // 剪贴板权限受限时静默降级
    }
  };

  const DEFAULT_MATRIX_MODELS = 6;
  const visibleMatrixModels =
    matrixExpanded || orderedModels.length <= DEFAULT_MATRIX_MODELS
      ? orderedModels
      : orderedModels.slice(0, DEFAULT_MATRIX_MODELS);

  return (
    <div className="flex flex-col gap-3">
      <RadarCardShell
        titleId="radar-iq-matrix-title"
        title="评分矩阵（模型 × 推理强度）"
        subtitle={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <CardChipBadge
              chip={{
                key: "round-state",
                label: roundStatus.label,
                tone: roundStatus.tone,
              }}
            />
            <code className="font-mono text-caption text-fg-2">
              {data.round.id}
            </code>
            {completedStamp && (
              <span>
                · 完成于{tzLabel} {completedStamp}
              </span>
            )}
          </span>
        }
        headerActions={
          <div className="flex flex-wrap items-center gap-2">
            {orderedModels.length > DEFAULT_MATRIX_MODELS && (
              <Button
                type="button"
                variant="neutral"
                size="compact"
                onClick={() => setMatrixExpanded((prev) => !prev)}
              >
                {matrixExpanded
                  ? `收起至前 ${DEFAULT_MATRIX_MODELS} 款`
                  : `展开全部 (${orderedModels.length} 款)`}
              </Button>
            )}
            <SegmentedControl<IqMetric>
              size="sm"
              aria-label="切换评分题目"
              value={metric}
              onValueChange={setMetric}
              items={IQ_METRICS.map((m) => ({
                value: m.value,
                label: m.label,
              }))}
            />
          </div>
        }
        fetchedAt={iqState.snapshot?.fetchedAt}
        stale={iqState.snapshot?.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={sharedRelativeUpdate}
        source="radar"
      >
        <div
          ref={matrixScrollerRef}
          role="region"
          aria-label="模型与推理强度评分矩阵"
          tabIndex={0}
          className="w-full overflow-x-auto"
        >
          <table className="w-full min-w-[640px] table-fixed border-separate border-spacing-0 text-body tabular-nums">
            <caption className="sr-only">
              各模型在不同推理强度下的{metricLabel}（满分 {metricMax}）
            </caption>
            <thead>
              <tr className="h-9 bg-subtle text-caption text-fg-2">
                <th
                  scope="col"
                  className={cn(
                    "sticky left-0 z-10 w-[164px] border-b border-border bg-subtle pe-3 ps-4 text-start font-medium",
                    matrixScrolled && stickyCol.startEdge,
                  )}
                >
                  模型
                </th>
                {EFFORT_LEVELS.map((effort) => (
                  <th
                    key={effort}
                    scope="col"
                    className="border-b border-border px-1.5 text-center font-medium whitespace-nowrap last:pe-4"
                  >
                    <span className="font-semibold text-fg-1">
                      {EFFORT_CN_LABELS[effort]}
                    </span>{" "}
                    <span className="font-mono text-fg-3">{effort}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleMatrixModels.map((model, rowIdx) => {
                const bestForModel = pickBestEffortRow(
                  filteredRows,
                  model,
                  metric,
                );
                const isLastRow = rowIdx === visibleMatrixModels.length - 1;
                return (
                  <tr key={model}>
                    <th
                      scope="row"
                      className={cn(
                        "sticky left-0 z-10 bg-surface py-1 pe-3 ps-4 text-start align-middle whitespace-nowrap",
                        !isLastRow && "border-b border-border",
                        matrixScrolled && stickyCol.startEdge,
                      )}
                    >
                      <code
                        title={model}
                        className="block max-w-[144px] truncate font-mono text-caption font-semibold text-fg-1"
                      >
                        {model}
                      </code>
                    </th>
                    {EFFORT_LEVELS.map((effort) => {
                      const row = findRow(model, effort);
                      if (!row) {
                        return (
                          <td
                            key={effort}
                            className={cn(
                              "px-1 py-1 last:pe-4",
                              !isLastRow && "border-b border-border",
                            )}
                          >
                            <span className="flex h-8 items-center justify-center rounded-control bg-subtle text-caption text-fg-3">
                              —
                            </span>
                          </td>
                        );
                      }

                      const val = getIqMetricValue(row, metric);
                      const isBest = bestForModel === row && metric !== "candy";
                      const isSelected = selectedRow === row;
                      const display =
                        metric === "candy"
                          ? row.candy
                            ? "通过"
                            : "未过"
                          : val.toFixed(1);
                      const heatLevel = computeHeatLevel(val, minVal, maxVal);
                      const cellBg =
                        metric === "candy"
                          ? undefined
                          : {
                              backgroundColor: `color-mix(in srgb, var(--chart-usage) ${HEAT_MIX_PCT[heatLevel]}%, var(--bg-card))`,
                            };

                      return (
                        <td
                          key={effort}
                          className={cn(
                            "px-1 py-1 last:pe-4",
                            !isLastRow && "border-b border-border",
                          )}
                        >
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            aria-label={`${model} 的 ${effort} 档：${display}`}
                            onClick={() => setChosenCell({ model, effort })}
                            style={cellBg}
                            className={cn(
                              "relative flex h-8 w-full cursor-pointer items-center justify-center rounded-control border text-body font-semibold transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              metric === "candy"
                                ? row.candy
                                  ? "border-border bg-success-soft text-success-text"
                                  : "border-border bg-subtle text-fg-3"
                                : isBest
                                  ? "border-chart-usage text-fg-1"
                                  : "border-border/70 text-fg-1 hover:border-border-strong",
                              isSelected && "ring-2 ring-inset ring-fg-1",
                            )}
                          >
                            {isBest && (
                              <span
                                aria-hidden="true"
                                className="absolute end-1 top-0.5 inline-flex items-center gap-0.5 text-[10px] leading-none font-semibold text-fg-2"
                              >
                                <Star className="h-2.5 w-2.5 fill-current" />
                              </span>
                            )}
                            {display}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-border px-4 py-2 text-caption tabular-nums text-fg-3">
          {metric !== "candy" ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <span>{minVal.toFixed(1)} 偏弱</span>
                {([1, 2, 3, 4] as const).map((lvl) => (
                  <span
                    key={lvl}
                    aria-hidden="true"
                    className="h-3 w-4 rounded-[3px] border border-border/70"
                    style={{
                      backgroundColor: `color-mix(in srgb, var(--chart-usage) ${HEAT_MIX_PCT[lvl]}%, var(--bg-card))`,
                    }}
                  />
                ))}
                <span>更强 {maxVal.toFixed(1)}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Star
                  aria-hidden="true"
                  className="h-3 w-3 fill-current text-fg-2"
                />
                各模型最佳档位（同分优先更省成本）
              </span>
            </div>
          ) : (
            <span>糖果题为单题通过性测试（通过 / 未过）</span>
          )}
          <span>源站说明：当前题库对头部模型区分度有限，新题库正在迭代</span>
        </div>

        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border bg-subtle/40 px-4 py-2.5 text-caption"
        >
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 tabular-nums text-fg-2">
            <code className="font-mono text-body font-semibold text-fg-1">
              {selectedRow.model} · {selectedRow.effort}
            </code>
            <span>
              总分{" "}
              <strong className="font-semibold text-fg-1">
                {selectedRow.total.toFixed(1)}
              </strong>
              /{data.score_max}
            </span>
            <span>
              秦始皇{" "}
              <strong className="font-semibold text-fg-1">
                {selectedRow.combined.toFixed(1)}
              </strong>
              /100
            </span>
            <span>
              庞贝{" "}
              <strong className="font-semibold text-fg-1">
                {selectedRow.pompeii.toFixed(1)}
              </strong>
              /100
            </span>
            <span>
              鹈鹕{" "}
              <strong className="font-semibold text-fg-1">
                {selectedRow.pelican.toFixed(1)}
              </strong>
              /100
            </span>
            <span>
              糖果{" "}
              <strong className="font-semibold text-fg-1">
                {selectedRow.candy ? "通过" : "未过"}
              </strong>
            </span>
            <span className="text-fg-3">
              每题 ${formatUsdEstimate(selectedEach.costUsd)} ·{" "}
              {selectedEach.minutes.toFixed(1)} 分钟
            </span>
          </div>

          <Button
            type="button"
            variant="neutral"
            size="compact"
            aria-label={`复制 ${selectedRow.model} 的 ${selectedRow.effort} 档配置`}
            onClick={() => void copySelectedConfig()}
          >
            {copiedKey === `${selectedRow.model}:${selectedRow.effort}` ? (
              <>
                <Check className="h-3.5 w-3.5 text-success-text" />
                已复制配置
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                复制此档配置
              </>
            )}
          </Button>
        </div>
      </RadarCardShell>

      <IqTrendPanel data={data} models={orderedModels} />

      <IqParetoPanel
        rows={filteredRows}
        models={orderedModels}
        scoreMax={data.score_max}
      />
    </div>
  );
}
