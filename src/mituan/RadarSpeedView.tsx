import { useEffect, useMemo, useState } from "react";
import { Activity, ArrowDown, ArrowUp } from "lucide-react";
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
import { SearchField } from "@/components/ui/search-field";
import { cn } from "@/lib/utils";
import { RadarCardShell } from "./RadarCardShell";
import {
  RadarLineChart,
  RadarSparkline,
  type RadarLineDataPoint,
} from "./RadarLineChart";
import {
  buildRecent24hCurveAxis,
  computeMedianSpeed,
  formatRelativeUpdatedLabel,
  splitClientRequests,
  type RadarSpeedData,
  type RadarSpeedItem,
} from "./radarModel";
import { resolveRadarSeriesVisual } from "./radarPalette";
import { useRadarCurveQuery, type SectionQueryState } from "./useRadarQueries";

interface RadarSpeedViewProps {
  allowedModels: ReadonlySet<string>;
  compact: boolean;
  online: boolean;
  speedState: SectionQueryState<RadarSpeedData>;
  onRetrySpeed: () => void;
  nowSeconds: number;
  sharedRelativeUpdate: string | null;
}

type SpeedSortColumn = "requests" | "tok_s" | "devices" | "model";

const DEFAULT_SPEED_PAGE_SIZE = 5;

const MODEL_COLLATOR = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});
const SORT_BTN_CLASS =
  "inline-flex min-h-6 cursor-pointer items-center gap-1 font-medium text-fg-2 transition-colors hover:text-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const ROW_WITH_TH_BORDER =
  "[&:not(:last-child)>th]:border-b [&>th]:border-border";

function formatSourcesCaption(item: RadarSpeedItem): string {
  const { codex, other } = splitClientRequests(item);
  if (codex > 0 && other > 0) {
    return `Codex ${codex.toLocaleString("zh-CN")} · 其他 ${other.toLocaleString("zh-CN")}`;
  }
  if (codex > 0) {
    return `Codex ${codex.toLocaleString("zh-CN")}`;
  }
  const named = (item.sources ?? []).filter((s) => s.requests > 0);
  if (named.length > 0) {
    return named
      .slice(0, 2)
      .map((s) => `${s.source} ${s.requests.toLocaleString("zh-CN")}`)
      .join(" · ");
  }
  return "—";
}

function SpeedMetricStrip({
  compact,
  items,
  windowMinutes,
}: {
  compact: boolean;
  items: RadarSpeedItem[];
  windowMinutes: number;
}) {
  const validSpeedItems = useMemo(
    () =>
      [...items]
        .filter((i) => i.tok_s != null)
        .sort((a, b) => (b.tok_s ?? 0) - (a.tok_s ?? 0)),
    [items],
  );
  const fastest = validSpeedItems[0];
  const slowest = validSpeedItems[validSpeedItems.length - 1];
  const medianSpeed = useMemo(() => computeMedianSpeed(items), [items]);
  const totalRequests = useMemo(
    () => items.reduce((sum, i) => sum + i.requests, 0),
    [items],
  );
  const totalDevices = useMemo(
    () => items.reduce((sum, i) => sum + i.devices, 0),
    [items],
  );
  const lowSampleCount = useMemo(
    () => items.filter((i) => i.low_sample).length,
    [items],
  );

  return (
    <section
      aria-label="实时速度概览指标"
      className="overflow-hidden rounded-panel border border-border bg-surface"
    >
      <div
        className={cn(
          "grid divide-border",
          compact
            ? "grid-cols-2 [&>*:nth-child(-n+2)]:border-b [&>*:nth-child(odd)]:border-e"
            : "grid-cols-4 divide-x",
        )}
      >
        <div className="flex min-w-0 flex-col gap-0.5 px-4 pb-3 pt-2.5">
          <span className="text-caption text-fg-2">最快实时均速</span>
          <span className="flex items-baseline gap-1.5 truncate">
            <span className="text-metric leading-7 tabular-nums text-fg-1">
              {fastest?.tok_s != null ? fastest.tok_s.toFixed(1) : "—"}
            </span>
            {fastest?.tok_s != null && (
              <span className="text-caption tabular-nums text-fg-3">tok/s</span>
            )}
          </span>
          <span className="truncate font-mono text-caption text-fg-3">
            {fastest ? fastest.model : "—"}
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-0.5 px-4 pb-3 pt-2.5">
          <span className="text-caption text-fg-2">中位实时均速</span>
          <span className="flex items-baseline gap-1.5 truncate">
            <span className="text-metric leading-7 tabular-nums text-fg-1">
              {medianSpeed != null ? medianSpeed.toFixed(1) : "—"}
            </span>
            {medianSpeed != null && (
              <span className="text-caption tabular-nums text-fg-3">tok/s</span>
            )}
          </span>
          <span className="truncate text-caption tabular-nums text-fg-3">
            {slowest?.tok_s != null && fastest?.tok_s != null
              ? `最慢 ${slowest.tok_s.toFixed(1)} – 最快 ${fastest.tok_s.toFixed(1)}`
              : "—"}
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-0.5 px-4 pb-3 pt-2.5">
          <span className="text-caption text-fg-2">
            近 {windowMinutes} 分钟请求量
          </span>
          <span className="flex items-baseline gap-1.5 truncate">
            <span className="text-metric leading-7 tabular-nums text-fg-1">
              {totalRequests.toLocaleString("zh-CN")}
            </span>
            <span className="text-caption text-fg-3">次</span>
          </span>
          <span className="truncate text-caption text-fg-3">
            覆盖 {items.length} 个号池内模型
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-0.5 px-4 pb-3 pt-2.5">
          <span className="text-caption text-fg-2">活跃上报设备</span>
          <span className="flex items-baseline gap-1.5 truncate">
            <span className="text-metric leading-7 tabular-nums text-fg-1">
              {totalDevices.toLocaleString("zh-CN")}
            </span>
            <span className="text-caption text-fg-3">台</span>
          </span>
          <span className="truncate text-caption text-fg-3">
            {lowSampleCount > 0
              ? `其中 ${lowSampleCount} 个模型样本较少`
              : "各模型样本充足"}
          </span>
        </div>
      </div>
    </section>
  );
}

export function RadarSpeedView({
  allowedModels,
  compact,
  online,
  speedState,
  onRetrySpeed,
  nowSeconds,
  sharedRelativeUpdate,
}: RadarSpeedViewProps) {
  const [search, setSearch] = useState("");
  const [sortCol, setSortCol] = useState<SpeedSortColumn>("requests");
  const [sortDir, setSortDir] = useState<"ascending" | "descending">(
    "descending",
  );
  const [expandedAll, setExpandedAll] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [scrollerRef, scrolled] = useScrolledFromStart<HTMLDivElement>();

  const allAllowedItems = useMemo(() => {
    const items = speedState.snapshot?.data.items ?? [];
    return items
      .filter((item) => allowedModels.has(item.model))
      .sort((a, b) => b.requests - a.requests);
  }, [speedState.snapshot, allowedModels]);

  useEffect(() => {
    if (allAllowedItems.length === 0) {
      setSelectedModel(null);
      return;
    }
    if (
      !selectedModel ||
      !allAllowedItems.some((item) => item.model === selectedModel)
    ) {
      setSelectedModel(allAllowedItems[0].model);
    }
  }, [allAllowedItems, selectedModel]);

  const activeCurveModel =
    selectedModel &&
    allAllowedItems.some((item) => item.model === selectedModel)
      ? selectedModel
      : (allAllowedItems[0]?.model ?? null);

  const curveQuery = useRadarCurveQuery(activeCurveModel, online);

  const curveSuppressRel = useMemo(() => {
    if (!speedState.snapshot?.fetchedAt) return sharedRelativeUpdate;
    const speedRel = formatRelativeUpdatedLabel(
      speedState.snapshot.fetchedAt,
      nowSeconds,
    );
    return speedRel || sharedRelativeUpdate;
  }, [speedState.snapshot, nowSeconds, sharedRelativeUpdate]);

  const windowMinutes = useMemo(() => {
    const data = speedState.snapshot?.data;
    if (!data || data.to <= data.from) return 5;
    return Math.max(1, Math.round((data.to - data.from) / 60));
  }, [speedState.snapshot]);

  const maxSpeed = useMemo(() => {
    let m = 0;
    for (const item of allAllowedItems) {
      if (item.tok_s != null && item.tok_s > m) m = item.tok_s;
    }
    return m || 100;
  }, [allAllowedItems]);

  const filteredSortedItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? allAllowedItems.filter((item) => item.model.toLowerCase().includes(q))
      : allAllowedItems;
    const factor = sortDir === "ascending" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sortCol === "model") {
        return factor * MODEL_COLLATOR.compare(a.model, b.model);
      }
      if (sortCol === "tok_s") {
        const av = a.tok_s ?? -1;
        const bv = b.tok_s ?? -1;
        return factor * (av - bv) || b.requests - a.requests;
      }
      if (sortCol === "devices") {
        return factor * (a.devices - b.devices) || b.requests - a.requests;
      }
      return factor * (a.requests - b.requests);
    });
  }, [allAllowedItems, search, sortCol, sortDir]);

  const pagination = useClientPagination(
    filteredSortedItems,
    `${search}|${sortCol}|${sortDir}`,
    expandedAll
      ? Math.max(DEFAULT_SPEED_PAGE_SIZE, filteredSortedItems.length)
      : DEFAULT_SPEED_PAGE_SIZE,
  );

  const handleSort = (col: SpeedSortColumn) => {
    if (sortCol === col) {
      setSortDir((prev) => (prev === "ascending" ? "descending" : "ascending"));
    } else {
      setSortCol(col);
      setSortDir(col === "model" ? "ascending" : "descending");
    }
  };

  const curveModelIndex = Math.max(
    0,
    allAllowedItems.findIndex((i) => i.model === activeCurveModel),
  );
  const curveVisual = resolveRadarSeriesVisual(curveModelIndex);

  const curveChart = useMemo(() => {
    const rawPoints = curveQuery.snapshot?.data.points ?? [];
    if (rawPoints.length === 0 || !activeCurveModel) {
      return {
        data: [] as RadarLineDataPoint[],
        xTicks: [] as string[],
        stats: null,
      };
    }
    const { points, xTicks } = buildRecent24hCurveAxis(
      rawPoints,
      curveQuery.snapshot?.fetchedAt,
    );
    const validVals: number[] = [];
    const data: RadarLineDataPoint[] = points.map((pt) => {
      if (pt.tok_s != null && Number.isFinite(pt.tok_s)) {
        validVals.push(pt.tok_s);
      }
      return {
        xKey: pt.xKey,
        label: pt.label,
        tooltipHeading: pt.tooltipHeading,
        values: {
          [activeCurveModel]: pt.tok_s,
        },
      };
    });
    if (validVals.length === 0) {
      return { data, xTicks, stats: null };
    }
    const min = Math.min(...validVals);
    const max = Math.max(...validVals);
    const avg = validVals.reduce((s, v) => s + v, 0) / validVals.length;
    const latest = validVals[validVals.length - 1];
    const bucketSec = curveQuery.snapshot?.data.bucket_seconds;
    return {
      data,
      xTicks,
      stats: {
        min,
        max,
        avg,
        latest,
        validBuckets: validVals.length,
        bucketMinutes:
          bucketSec != null ? Math.max(1, Math.round(bucketSec / 60)) : null,
      },
    };
  }, [curveQuery.snapshot, activeCurveModel]);

  if (!speedState.snapshot && (speedState.loading || speedState.error)) {
    return (
      <RadarCardShell
        titleId="radar-speed-initial-title"
        title="模型速度"
        subtitle="各模型实时响应均速（速度含首字等待）、最近 24 小时曲线与采样明细"
        source="radar"
        loading={speedState.loading}
        hasData={false}
        error={speedState.error}
        onRetry={onRetrySpeed}
        loadingHeightClass="h-[220px]"
      />
    );
  }

  const sparkSec = speedState.snapshot?.data.spark_seconds;

  return (
    <div className="flex flex-col gap-3">
      <SpeedMetricStrip
        compact={compact}
        items={allAllowedItems}
        windowMinutes={windowMinutes}
      />

      {/* 1. 最近 24 小时速度曲线（60 秒自动刷新） */}
      <RadarCardShell
        titleId="radar-speed-curve-title"
        title="24 小时速度曲线"
        subtitle={
          activeCurveModel
            ? `${activeCurveModel} 最近 24 小时实测速度波动（北京时间，速度含首字等待，每 60 秒刷新）`
            : "选择模型查看最近 24 小时实测速度波动（速度含首字等待）"
        }
        fetchedAt={curveQuery.snapshot?.fetchedAt}
        stale={curveQuery.snapshot?.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={curveSuppressRel}
        source="radar"
        footerNote={
          curveChart.stats
            ? `${curveChart.stats.bucketMinutes != null ? `每 ${curveChart.stats.bucketMinutes} 分钟一格 · ` : ""}最近 24h 有效采样 ${curveChart.stats.validBuckets} 格`
            : undefined
        }
        loading={curveQuery.loading}
        hasData={Boolean(curveQuery.snapshot) || allAllowedItems.length === 0}
        error={curveQuery.error}
        onRetry={() => void curveQuery.refetch()}
        loadingHeightClass="h-[190px]"
      >
        {allAllowedItems.length === 0 ? (
          <p className={usageTable.empty}>
            近 {windowMinutes} 分钟社区暂无你所在号池模型的测速数据。
          </p>
        ) : (
          <div className="flex flex-col gap-2.5 px-4 py-3">
            <div
              role="group"
              aria-label="切换 24 小时曲线模型"
              className="flex flex-wrap items-center gap-1.5"
            >
              {allAllowedItems.map((item, idx) => {
                const active = item.model === activeCurveModel;
                const vis = resolveRadarSeriesVisual(idx);
                return (
                  <button
                    key={item.model}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedModel(item.model)}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-control border px-2.5 py-1 font-mono text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "border-border-strong bg-subtle font-semibold text-fg-1"
                        : "border-border bg-surface text-fg-2 hover:bg-subtle hover:text-fg-1",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: vis.color }}
                    />
                    <span>{item.model}</span>
                    {item.tok_s != null && (
                      <span className="font-sans tabular-nums text-fg-3">
                        {item.tok_s.toFixed(1)}
                      </span>
                    )}
                    {item.low_sample && (
                      <span className="font-sans text-badge text-fg-3">
                        (样本少)
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {curveChart.stats && activeCurveModel ? (
              <>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-control bg-subtle px-3 py-1.5 text-caption tabular-nums text-fg-2">
                  <span>
                    最新采样：
                    <strong className="font-semibold text-fg-1">
                      {curveChart.stats.latest.toFixed(1)} tok/s
                    </strong>
                  </span>
                  <span>
                    24h 均速：
                    <strong className="font-semibold text-fg-1">
                      {curveChart.stats.avg.toFixed(1)} tok/s
                    </strong>
                  </span>
                  <span>
                    波动范围：
                    <strong className="font-semibold text-fg-1">
                      {curveChart.stats.min.toFixed(1)}–
                      {curveChart.stats.max.toFixed(1)} tok/s
                    </strong>
                  </span>
                </div>

                {curveChart.stats.validBuckets >= 2 ? (
                  <RadarLineChart
                    ariaLabel={`${activeCurveModel} 近 24 小时速度曲线`}
                    data={curveChart.data}
                    series={[
                      {
                        key: activeCurveModel,
                        label: activeCurveModel,
                        color: curveVisual.color,
                        strokeDasharray: curveVisual.strokeDasharray,
                      },
                    ]}
                    height={164}
                    curveType="monotone"
                    showDots={false}
                    xTicks={curveChart.xTicks}
                    formatYTick={(val) => `${Math.round(val)}`}
                    formatTooltipValue={(val) =>
                      `${val.toFixed(1)} tok/s（含首字等待）`
                    }
                  />
                ) : (
                  <p className="m-0 py-6 text-center text-caption text-fg-3">
                    该模型最近 24 小时仅 {curveChart.stats.validBuckets}{" "}
                    个有效采样点，暂不足以绘制连续趋势曲线。
                  </p>
                )}
              </>
            ) : (
              <p className="m-0 py-6 text-center text-caption text-fg-3">
                该模型最近 24 小时暂无有效速度采样点。
              </p>
            )}
          </div>
        )}
      </RadarCardShell>

      {/* 2. 各模型实时速度完整明细表（30 秒自动刷新） */}
      <RadarCardShell
        titleId="radar-speed-table-title"
        title={`各模型实时速度明细（近 ${windowMinutes} 分钟）`}
        subtitle="社区实测流式响应速度（速度均含首字等待耗时，每 30 秒刷新；样本偏少的模型已单独标注）"
        headerActions={
          <div className="flex flex-wrap items-center gap-2">
            {filteredSortedItems.length > DEFAULT_SPEED_PAGE_SIZE && (
              <Button
                type="button"
                variant="neutral"
                size="compact"
                onClick={() => setExpandedAll((prev) => !prev)}
              >
                {expandedAll
                  ? `分页显示（每页 ${DEFAULT_SPEED_PAGE_SIZE} 款）`
                  : `展开全部 (${filteredSortedItems.length})`}
              </Button>
            )}
            {allAllowedItems.length > 0 && (
              <SearchField
                value={search}
                onValueChange={setSearch}
                placeholder="搜索模型…"
                clearLabel="清除模型搜索"
                aria-label="搜索模型"
                containerClassName="w-40"
              />
            )}
          </div>
        }
        fetchedAt={speedState.snapshot?.fetchedAt}
        stale={speedState.snapshot?.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={sharedRelativeUpdate}
        source="radar"
        footerNote={
          sparkSec != null ? `迷你走势每 ${sparkSec} 秒一格` : undefined
        }
      >
        {filteredSortedItems.length === 0 ? (
          <p className={usageTable.empty}>
            {search.trim()
              ? `未找到匹配「${search.trim()}」的号池内模型。`
              : `最近 ${windowMinutes} 分钟暂无你所在号池模型的测速记录。`}
          </p>
        ) : (
          <>
            <div
              ref={scrollerRef}
              role="region"
              aria-label="各模型实时速度滚动表格"
              tabIndex={0}
              className={usageTable.scroller}
            >
              <table
                className={cn(usageTable.table, "min-w-[640px]")}
                aria-label="各模型实时速度完整明细表"
              >
                <thead>
                  <tr className={usageTable.headRow}>
                    <th
                      scope="col"
                      aria-sort={sortCol === "model" ? sortDir : undefined}
                      className={cn(
                        usageTable.th,
                        stickyCol.start,
                        "left-0",
                        stickyCol.head,
                        scrolled && stickyCol.startEdge,
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => handleSort("model")}
                        className={SORT_BTN_CLASS}
                      >
                        模型
                        {sortCol === "model" &&
                          (sortDir === "ascending" ? (
                            <ArrowUp
                              aria-hidden="true"
                              className="h-3 w-3 shrink-0"
                            />
                          ) : (
                            <ArrowDown
                              aria-hidden="true"
                              className="h-3 w-3 shrink-0"
                            />
                          ))}
                      </button>
                    </th>
                    <th
                      scope="col"
                      aria-sort={sortCol === "tok_s" ? sortDir : undefined}
                      className={usageTable.th}
                    >
                      <button
                        type="button"
                        onClick={() => handleSort("tok_s")}
                        className={SORT_BTN_CLASS}
                      >
                        实时均速
                        {sortCol === "tok_s" &&
                          (sortDir === "ascending" ? (
                            <ArrowUp
                              aria-hidden="true"
                              className="h-3 w-3 shrink-0"
                            />
                          ) : (
                            <ArrowDown
                              aria-hidden="true"
                              className="h-3 w-3 shrink-0"
                            />
                          ))}
                      </button>
                    </th>
                    <th scope="col" className={usageTable.th}>
                      近 {windowMinutes} 分钟走势
                    </th>
                    <th
                      scope="col"
                      aria-sort={sortCol === "requests" ? sortDir : undefined}
                      className={usageTable.th}
                    >
                      <button
                        type="button"
                        onClick={() => handleSort("requests")}
                        className={SORT_BTN_CLASS}
                      >
                        请求数与客户端
                        {sortCol === "requests" &&
                          (sortDir === "ascending" ? (
                            <ArrowUp
                              aria-hidden="true"
                              className="h-3 w-3 shrink-0"
                            />
                          ) : (
                            <ArrowDown
                              aria-hidden="true"
                              className="h-3 w-3 shrink-0"
                            />
                          ))}
                      </button>
                    </th>
                    <th
                      scope="col"
                      aria-sort={sortCol === "devices" ? sortDir : undefined}
                      className={usageTable.th}
                    >
                      <button
                        type="button"
                        onClick={() => handleSort("devices")}
                        className={SORT_BTN_CLASS}
                      >
                        上报设备
                        {sortCol === "devices" &&
                          (sortDir === "ascending" ? (
                            <ArrowUp
                              aria-hidden="true"
                              className="h-3 w-3 shrink-0"
                            />
                          ) : (
                            <ArrowDown
                              aria-hidden="true"
                              className="h-3 w-3 shrink-0"
                            />
                          ))}
                      </button>
                    </th>
                    <th scope="col" className={cn(usageTable.th, "text-end")}>
                      24h 曲线
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pagination.pageRows.map((item) => {
                    const isSelected = item.model === activeCurveModel;
                    const barPct =
                      item.tok_s != null
                        ? Math.max(
                            4,
                            Math.min(100, (item.tok_s / maxSpeed) * 100),
                          )
                        : 0;
                    return (
                      <tr
                        key={item.model}
                        className={cn(usageTable.row, ROW_WITH_TH_BORDER)}
                      >
                        <th
                          scope="row"
                          className={cn(
                            usageTable.td,
                            "text-start font-medium text-fg-1",
                            stickyCol.start,
                            "left-0",
                            stickyCol.body,
                            scrolled && stickyCol.startEdge,
                          )}
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="font-mono text-caption font-medium text-fg-1">
                              {item.model}
                            </code>
                            {item.low_sample && (
                              <CardChipBadge
                                chip={{
                                  key: "low-sample",
                                  label: "样本少",
                                  tone: "outline",
                                }}
                              />
                            )}
                          </div>
                        </th>
                        <td className={usageTable.td}>
                          {item.tok_s != null ? (
                            <div className="flex min-w-[124px] flex-col gap-1">
                              <div className="flex items-baseline gap-1.5">
                                <strong className="font-semibold text-fg-1">
                                  {item.tok_s.toFixed(1)}
                                </strong>
                                <span className="text-badge text-fg-3">
                                  tok/s
                                </span>
                              </div>
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-24 overflow-hidden rounded-full bg-subtle"
                              >
                                <span
                                  className="block h-full rounded-full bg-chart-usage"
                                  style={{ width: `${barPct.toFixed(1)}%` }}
                                />
                              </span>
                            </div>
                          ) : (
                            <span className="text-fg-3">—</span>
                          )}
                        </td>
                        <td className={usageTable.td}>
                          <RadarSparkline
                            values={item.spark ?? []}
                            width={80}
                          />
                        </td>
                        <td className={usageTable.td}>
                          <div className="flex flex-col">
                            <span className="font-medium text-fg-1">
                              {item.requests.toLocaleString("zh-CN")} 次
                            </span>
                            <span className="text-caption text-fg-3">
                              {formatSourcesCaption(item)}
                            </span>
                          </div>
                        </td>
                        <td className={cn(usageTable.td, "text-fg-2")}>
                          {item.devices.toLocaleString("zh-CN")} 台
                        </td>
                        <td className={cn(usageTable.td, "text-end")}>
                          <Button
                            type="button"
                            variant="neutral"
                            size="compact"
                            aria-pressed={isSelected}
                            onClick={() => setSelectedModel(item.model)}
                          >
                            <Activity
                              aria-hidden="true"
                              className="h-3.5 w-3.5"
                            />
                            {isSelected ? "当前曲线" : "查看曲线"}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {!expandedAll && (
              <TablePagination
                page={pagination.page}
                totalPages={pagination.totalPages}
                total={pagination.total}
                onPageChange={pagination.setPage}
              />
            )}
          </>
        )}

        <details className="border-t border-border px-4 py-2 text-caption text-fg-3">
          <summary className="cursor-pointer select-none font-medium text-fg-2 hover:text-fg-1">
            首字等待与「样本少」标记说明
          </summary>
          <p className="m-0 mt-1.5 leading-relaxed">
            社区实时速度按请求发出到响应结束的端到端耗时计算（输出 token ÷
            含首字等待总耗时），因此模型推理思考期的首字等待越长，折算出的{" "}
            <code className="font-mono">tok/s</code>{" "}
            越低，不宜与不含首字等待的纯吐字速率直接横向对比。窗口内请求数或上报设备数偏低的行会标注「样本少」，仅供趋势参考。
          </p>
        </details>
      </RadarCardShell>
    </div>
  );
}
