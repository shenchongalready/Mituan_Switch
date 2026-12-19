import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy, Star } from "lucide-react";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import {
  stickyCol,
  usageTable,
  useScrolledFromStart,
} from "@/components/usage/usageTable";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";
import {
  beijingDayKey,
  buildCodexEffortConfig,
  computeHeatLevel,
  computeLogTicks,
  computeParetoFrontier,
  computeParetoX,
  computePerTask,
  EFFORT_CN_LABELS,
  EFFORT_LEVELS,
  formatBeijingMonthDay,
  formatBeijingStamp,
  formatUsdEstimate,
  getIqMetricMax,
  getIqMetricValue,
  IQ_METRICS,
  pickBestEffortRow,
  RADAR_SITE_NAME,
  RADAR_SITE_URL,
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
import {
  RadarExternalLink,
  RadarFreshnessTag,
  RadarPanel,
  RadarSectionError,
  RadarSectionLoading,
} from "./RadarShared";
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
  tone: "success" | "warning";
} {
  const { round } = data;
  if (round.state === "published") {
    return {
      label: `本轮成绩已发布 · ${round.graded} / ${round.total}`,
      tone: "success",
    };
  }
  if (round.current_id && round.current_id !== round.id) {
    return {
      label: `新一轮正在跑题（已判 ${round.graded} / ${round.total}），下方为上一轮已发布成绩`,
      tone: "warning",
    };
  }
  return {
    label: `新一轮正在跑题 · 已判 ${round.graded} / ${round.total}`,
    tone: "warning",
  };
}

/** 与 UsageTooltipCard 同款的悬浮详情卡 */
function RadarFloatCard({
  heading,
  rows,
}: {
  heading: string;
  rows: { label: string; value: string; color?: string }[];
}) {
  return (
    <div className="pointer-events-none min-w-[188px] rounded-[10px] border border-border bg-surface px-3.5 py-2.5 text-caption shadow-v7-lg">
      <p className="m-0 mb-1.5 whitespace-nowrap font-mono font-semibold text-fg-1">
        {heading}
      </p>
      <div className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-fg-2">
              {row.color && (
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-[2px]"
                  style={{ backgroundColor: row.color }}
                />
              )}
              {row.label}
            </span>
            <span className="whitespace-nowrap text-end font-medium tabular-nums text-fg-1">
              {row.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── 历史轮次趋势图（对齐 UsageTrendChart 视觉语言）──────────────────────────

function IqTrendPanel({
  data,
  models,
}: {
  data: RadarIqData;
  models: string[];
}) {
  const { trend } = data;
  const box = useMeasuredWidth(720, 320);
  const [hiddenModels, setHiddenModels] = useState<Set<string> | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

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

  const visibleSeries = seriesList.filter((s) => !hidden.has(s.model));

  const HEIGHT = 184;
  const PAD = { left: 36, right: 16, top: 14, bottom: 26 };
  const W = box.width;

  const allScores = visibleSeries.flatMap((s) =>
    s.points.flatMap((p) => (p ? [p.score] : [])),
  );
  const rawMin = allScores.length > 0 ? Math.min(...allScores) : 0;
  const rawMax = allScores.length > 0 ? Math.max(...allScores) : data.score_max;
  const low = Math.max(0, Math.floor((rawMin - 4) / 10) * 10);
  const high = Math.max(low + 10, Math.ceil((rawMax + 4) / 10) * 10);

  const xOf = (idx: number) =>
    PAD.left +
    (trend.length > 1
      ? (idx * (W - PAD.left - PAD.right)) / (trend.length - 1)
      : (W - PAD.left - PAD.right) / 2);
  const yOf = (score: number) =>
    PAD.top +
    ((high - score) / (high - low || 1)) * (HEIGHT - PAD.top - PAD.bottom);

  const yTicks = [0, 1, 2, 3].map((step) => low + ((high - low) * step) / 3);
  const ruleChanged = (idx: number) =>
    idx > 0 && trend[idx].key !== trend[idx - 1].key;

  // 按北京时间自然日去重横轴日期标签，同一天多轮只标第一轮
  const datedIndices = useMemo(() => {
    const maxLabels = Math.max(2, Math.floor((W - PAD.left - PAD.right) / 56));
    const step = Math.max(1, Math.ceil(trend.length / maxLabels));
    const indices = new Set<number>();
    let prevDay: string | null = null;
    trend.forEach((batch, idx) => {
      const day = beijingDayKey(batch.started_at);
      if (day === prevDay) return;
      if (idx % step === 0 || indices.size === 0) {
        indices.add(idx);
        prevDay = day;
      }
    });
    return indices;
  }, [trend, W, PAD.left, PAD.right]);

  const hoveredBatch = hoverIndex != null ? trend[hoverIndex] : null;

  return (
    <RadarPanel
      titleId="radar-iq-trend-title"
      title="历史轮次趋势（近 15 天）"
      subtitle={
        trend.length > 0
          ? `共 ${trend.length} 轮评测，按轮次等距排列；默认显示前 ${Math.min(DEFAULT_VISIBLE_SERIES_COUNT, seriesList.length)} 个模型（可点选切换），空心点代表评分规则变更`
          : "近 15 天各轮评测最高分走势"
      }
      footerLeft={
        <span>
          数据来源：
          <RadarExternalLink href={RADAR_SITE_URL}>
            {RADAR_SITE_NAME}
          </RadarExternalLink>
        </span>
      }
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

          <div
            ref={box.ref}
            className="relative w-full"
            onMouseLeave={() => setHoverIndex(null)}
          >
            <svg
              viewBox={`0 0 ${W} ${HEIGHT}`}
              role="img"
              aria-label="各模型近 15 天最高分趋势"
              className="h-[184px] w-full overflow-visible"
            >
              {yTicks.map((tick) => (
                <g key={tick}>
                  <line
                    x1={PAD.left}
                    x2={W - PAD.right}
                    y1={yOf(tick)}
                    y2={yOf(tick)}
                    stroke="var(--chart-grid)"
                    strokeWidth={1}
                  />
                  <text
                    x={0}
                    y={yOf(tick) + 3.5}
                    fontSize={11}
                    fill="var(--text-3)"
                  >
                    {Math.round(tick)}
                  </text>
                </g>
              ))}

              {hoverIndex != null && trend[hoverIndex] && (
                <line
                  x1={xOf(hoverIndex)}
                  x2={xOf(hoverIndex)}
                  y1={PAD.top}
                  y2={HEIGHT - PAD.bottom}
                  stroke="var(--text-3)"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
              )}

              {trend.map(
                (batch, idx) =>
                  datedIndices.has(idx) && (
                    <text
                      key={batch.id}
                      x={xOf(idx)}
                      y={HEIGHT - 6}
                      textAnchor="middle"
                      fontSize={11}
                      fill="var(--text-3)"
                    >
                      {formatBeijingMonthDay(batch.started_at)}
                    </text>
                  ),
              )}

              {visibleSeries.map((series) => (
                <g key={series.model}>
                  {series.points.map((pt, idx) => {
                    const next = series.points[idx + 1];
                    if (!pt || !next || ruleChanged(idx + 1)) return null;
                    return (
                      <line
                        key={`${series.model}-${trend[idx].id}`}
                        x1={xOf(idx)}
                        y1={yOf(pt.score)}
                        x2={xOf(idx + 1)}
                        y2={yOf(next.score)}
                        stroke={series.visual.color}
                        strokeDasharray={series.visual.strokeDasharray}
                        strokeWidth={2}
                        strokeLinecap="round"
                      />
                    );
                  })}
                  {series.points.map(
                    (pt, idx) =>
                      pt && (
                        <circle
                          key={`${series.model}-pt-${trend[idx].id}`}
                          cx={xOf(idx)}
                          cy={yOf(pt.score)}
                          r={
                            hoverIndex === idx
                              ? 4.4
                              : ruleChanged(idx) || series.visual.hollowMarker
                                ? 3.5
                                : 2.8
                          }
                          fill={
                            ruleChanged(idx) || series.visual.hollowMarker
                              ? "var(--bg-card)"
                              : series.visual.color
                          }
                          stroke={series.visual.color}
                          strokeWidth={1.8}
                        />
                      ),
                  )}
                </g>
              ))}

              {/* 隐形悬停热区：鼠标移到任意轮次上方时弹出 UsageTooltipCard 风格浮层 */}
              {trend.map((batch, idx) => {
                const colW =
                  trend.length > 1
                    ? (W - PAD.left - PAD.right) / (trend.length - 1)
                    : W - PAD.left - PAD.right;
                return (
                  <rect
                    key={`hit-${batch.id}`}
                    x={Math.max(PAD.left, xOf(idx) - colW / 2)}
                    y={PAD.top}
                    width={colW}
                    height={HEIGHT - PAD.top - PAD.bottom}
                    fill="transparent"
                    onMouseEnter={() => setHoverIndex(idx)}
                  />
                );
              })}
            </svg>

            {hoveredBatch && hoverIndex != null && (
              <div
                className="pointer-events-none absolute top-2 z-20"
                style={{
                  left:
                    xOf(hoverIndex) > W * 0.62
                      ? undefined
                      : `${Math.round(xOf(hoverIndex) + 12)}px`,
                  right:
                    xOf(hoverIndex) > W * 0.62
                      ? `${Math.round(W - xOf(hoverIndex) + 12)}px`
                      : undefined,
                }}
              >
                <RadarFloatCard
                  heading={`${hoveredBatch.id} · 北京时间 ${formatBeijingStamp(hoveredBatch.started_at)}`}
                  rows={visibleSeries.flatMap((s) => {
                    const pt = s.points[hoverIndex];
                    if (!pt) return [];
                    return [
                      {
                        label: `${s.model} (${pt.effort})`,
                        value: pt.score.toFixed(1),
                        color: s.visual.color,
                      },
                    ];
                  })}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </RadarPanel>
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
  const [hoveredRow, setHoveredRow] = useState<RadarIqRow | null>(null);
  const [sort, setSort] = useState<{
    key: ParetoSortKey;
    dir: "asc" | "desc";
  }>({ key: "total", dir: "desc" });
  const [tableScrollerRef, tableScrolled] =
    useScrolledFromStart<HTMLDivElement>();

  const box = useMeasuredWidth(720, 320);
  const W = box.width;
  const HEIGHT = 196;
  const PAD = { left: 36, right: 18, top: 14, bottom: 38 };

  const frontier = useMemo(
    () =>
      computeParetoFrontier(rows, axis).sort(
        (a, b) => computeParetoX(a, axis) - computeParetoX(b, axis),
      ),
    [rows, axis],
  );
  const frontierSet = useMemo(() => new Set(frontier), [frontier]);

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
        : {
            key,
            dir: key === "total" ? "desc" : "asc",
          },
    );
  };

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
      if (sort.key === "total") {
        return factor * (a.total - b.total);
      }
      return (
        factor * (computeParetoX(a, sort.key) - computeParetoX(b, sort.key))
      );
    });
  }, [scopedRows, sort]);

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
    <RadarPanel
      titleId="radar-iq-pareto-title"
      title="性价比对比（帕累托前沿）"
      subtitle="越靠左上性价比越高。综合成本 = 每题费用 × (每题分钟 ÷ 10)²；费用按公开标准 API 价格估算，非米团实际扣费"
      headerRight={
        <>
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
      footerLeft={
        <span>
          数据来源：
          <RadarExternalLink href={RADAR_SITE_URL}>
            {RADAR_SITE_NAME}
          </RadarExternalLink>
        </span>
      }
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
            className="h-[196px] w-full overflow-visible"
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
                  <RadarFloatCard
                    heading={`${hoveredRow.model} · ${hoveredRow.effort}`}
                    rows={[
                      {
                        label: "总分",
                        value: `${hoveredRow.total.toFixed(1)} / ${scoreMax}`,
                      },
                      {
                        label: "每题耗时",
                        value: `${each.minutes.toFixed(1)} 分钟`,
                      },
                      {
                        label: "每题费用",
                        value: `$${formatUsdEstimate(each.costUsd)}`,
                      },
                      {
                        label: "综合成本",
                        value: computeParetoX(hoveredRow, "index").toFixed(3),
                      },
                    ]}
                  />
                );
              })()}
            </div>
          )}
        </div>
      </div>

      {/* 可排序明细表：与 ModelStatsTable 共用 usageTable 规范，窄窗口下横向滚动且首列不透明固定 */}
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
            {sortedRows.map((row) => {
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
    </RadarPanel>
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

  if (!data && iqState.loading) {
    return (
      <RadarPanel title="模型智商" subtitle="正在读取社区四题评测数据">
        <RadarSectionLoading heightClass="h-[260px]" />
      </RadarPanel>
    );
  }

  if (!data && iqState.error) {
    return (
      <RadarPanel title="模型智商" subtitle="四道综合推理题社区评测">
        <RadarSectionError
          error={iqState.error}
          loading={iqState.loading}
          onRetry={onRetry}
        />
      </RadarPanel>
    );
  }

  if (!data || filteredRows.length === 0) {
    return (
      <RadarPanel
        title="模型智商"
        subtitle="四道综合推理题社区评测"
        footerLeft={
          <span>
            数据来源：
            <RadarExternalLink href={RADAR_SITE_URL}>
              {RADAR_SITE_NAME}
            </RadarExternalLink>
          </span>
        }
      >
        <p className={usageTable.empty}>
          本轮社区评测尚未覆盖你当前所在号池里的模型。
        </p>
      </RadarPanel>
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
  const completedStamp = data.round.completed_at
    ? formatBeijingStamp(data.round.completed_at)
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

  return (
    <div className="flex flex-col gap-4">
      {/* 1. 评分矩阵（模型 × 推理强度） */}
      <RadarPanel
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
            {completedStamp && <span>· 完成于北京时间 {completedStamp}</span>}
          </span>
        }
        headerRight={
          <>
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
            <RadarFreshnessTag
              fetchedAt={iqState.snapshot?.fetchedAt}
              stale={iqState.snapshot?.stale}
              nowSeconds={nowSeconds}
              suppressIfRelativeEquals={sharedRelativeUpdate}
            />
          </>
        }
        footerLeft={
          <span>
            数据来源：
            <RadarExternalLink href={RADAR_SITE_URL}>
              {RADAR_SITE_NAME}
            </RadarExternalLink>
          </span>
        }
      >
        {/* 横向滚动容器：固定首列采用实心不透明卡片底色 bg-subtle / bg-surface，窄窗口滚动绝不透字 */}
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
              {orderedModels.map((model, rowIdx) => {
                const bestForModel = pickBestEffortRow(
                  filteredRows,
                  model,
                  metric,
                );
                const isLastRow = rowIdx === orderedModels.length - 1;
                return (
                  <tr key={model}>
                    <th
                      scope="row"
                      className={cn(
                        "sticky left-0 z-10 bg-surface py-1.5 pe-3 ps-4 text-start align-middle whitespace-nowrap",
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
                              "px-1 py-1.5 last:pe-4",
                              !isLastRow && "border-b border-border",
                            )}
                          >
                            <span className="flex h-9 items-center justify-center rounded-control bg-subtle/75 text-caption text-fg-3">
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
                            "px-1 py-1.5 last:pe-4",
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
                              "relative flex h-9 w-full cursor-pointer items-center justify-center rounded-control border text-body font-semibold transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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

        {/* 色阶图例与源站题库说明 */}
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

        {/* 选中单元格明细栏 + 一键复制 Codex 配置 */}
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
      </RadarPanel>

      {/* 2. 历史轮次趋势 */}
      <IqTrendPanel data={data} models={orderedModels} />

      {/* 3. 性价比对比（帕累托前沿 + 可排序表格） */}
      <IqParetoPanel
        rows={filteredRows}
        models={orderedModels}
        scoreMax={data.score_max}
      />
    </div>
  );
}
