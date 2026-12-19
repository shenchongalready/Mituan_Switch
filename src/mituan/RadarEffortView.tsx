import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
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
import { cn } from "@/lib/utils";
import { RadarCardShell } from "./RadarCardShell";
import { StackedEffortBar } from "./RadarOverviewCards";
import {
  computeKnownEffortShares,
  EFFORT_CN_LABELS,
  EFFORT_LEVELS,
  formatRelativeUpdatedLabel,
  summarizeModelModes,
  type EffortLevel,
  type RadarEffortData,
  type RadarEffortModel,
  type RadarModeData,
} from "./radarModel";
import { RADAR_EFFORT_FILLS } from "./radarPalette";
import type { SectionQueryState } from "./useRadarQueries";

interface RadarEffortViewProps {
  allowedModels: ReadonlySet<string>;
  compact: boolean;
  effortState: SectionQueryState<RadarEffortData>;
  modeState: SectionQueryState<RadarModeData>;
  onRetrySection: (section: "effort" | "mode") => void;
  nowSeconds: number;
  sharedRelativeUpdate: string | null;
}

type EffortSortColumn = "requests" | "tok_s" | "model";

const DEFAULT_EFFORT_PAGE_SIZE = 5;
const DEFAULT_MODE_PAGE_SIZE = 5;

const MODEL_COLLATOR = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});
const SORT_BTN_CLASS =
  "inline-flex min-h-6 cursor-pointer items-center gap-1 font-medium text-fg-2 transition-colors hover:text-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const ROW_WITH_TH_BORDER =
  "[&:not(:last-child)>th]:border-b [&>th]:border-border";

export function RadarEffortView({
  allowedModels,
  compact,
  effortState,
  modeState,
  onRetrySection,
  nowSeconds,
  sharedRelativeUpdate,
}: RadarEffortViewProps) {
  const [sortCol, setSortCol] = useState<EffortSortColumn>("requests");
  const [sortDir, setSortDir] = useState<"ascending" | "descending">(
    "descending",
  );
  const [effortExpanded, setEffortExpanded] = useState(false);
  const [modeExpanded, setModeExpanded] = useState(false);
  const [effortScrollerRef, effortScrolled] =
    useScrolledFromStart<HTMLDivElement>();
  const [modeScrollerRef, modeScrolled] =
    useScrolledFromStart<HTMLDivElement>();

  const suppressModeRel = useMemo(() => {
    if (!effortState.snapshot?.fetchedAt) return sharedRelativeUpdate;
    const effortRel = formatRelativeUpdatedLabel(
      effortState.snapshot.fetchedAt,
      nowSeconds,
    );
    return effortRel || sharedRelativeUpdate;
  }, [effortState.snapshot, nowSeconds, sharedRelativeUpdate]);

  const effortRows = useMemo(() => {
    const models = effortState.snapshot?.data.models ?? [];
    const totalCommunity = effortState.snapshot?.data.requests ?? 0;
    return models
      .filter((m) => allowedModels.has(m.model))
      .map((m) => {
        const { identifiedRequests, shares } = computeKnownEffortShares(m);
        return {
          raw: m,
          identifiedRequests,
          shares,
          topEffort: shares[0] ?? null,
          communityShare:
            totalCommunity > 0 ? m.requests / totalCommunity : null,
        };
      });
  }, [effortState.snapshot, allowedModels]);

  const sortedEffortRows = useMemo(() => {
    const factor = sortDir === "ascending" ? 1 : -1;
    return [...effortRows].sort((a, b) => {
      if (sortCol === "model") {
        return factor * MODEL_COLLATOR.compare(a.raw.model, b.raw.model);
      }
      if (sortCol === "tok_s") {
        const av = a.raw.tok_s ?? -1;
        const bv = b.raw.tok_s ?? -1;
        return factor * (av - bv) || b.raw.requests - a.raw.requests;
      }
      return factor * (a.raw.requests - b.raw.requests);
    });
  }, [effortRows, sortCol, sortDir]);

  const effortPagination = useClientPagination(
    sortedEffortRows,
    `${sortCol}|${sortDir}`,
    effortExpanded
      ? Math.max(DEFAULT_EFFORT_PAGE_SIZE, sortedEffortRows.length)
      : DEFAULT_EFFORT_PAGE_SIZE,
  );

  const modeRows = useMemo(() => {
    const data = modeState.snapshot?.data;
    if (!data) return [];
    const modelNames = [...new Set(data.rows.map((r) => r.model))].filter((m) =>
      allowedModels.has(m),
    );
    return modelNames
      .map((model) => ({
        model,
        ...summarizeModelModes(data, model),
      }))
      .sort(
        (a, b) =>
          (b.fast?.ratio ?? 0) - (a.fast?.ratio ?? 0) ||
          MODEL_COLLATOR.compare(a.model, b.model),
      );
  }, [modeState.snapshot, allowedModels]);

  const modePagination = useClientPagination(
    modeRows,
    "mode",
    modeExpanded
      ? Math.max(DEFAULT_MODE_PAGE_SIZE, modeRows.length)
      : DEFAULT_MODE_PAGE_SIZE,
  );

  const summaryStats = useMemo(() => {
    const poolRequests = effortRows.reduce((s, r) => s + r.raw.requests, 0);
    const effortTotals = new Map<string, number>();
    let totalIdentified = 0;
    for (const r of effortRows) {
      totalIdentified += r.identifiedRequests;
      for (const sh of r.shares) {
        effortTotals.set(
          sh.effort,
          (effortTotals.get(sh.effort) ?? 0) + sh.requests,
        );
      }
    }
    let dominantEffort: { effort: string; pct: number } | null = null;
    for (const [effort, reqs] of effortTotals.entries()) {
      const pct =
        totalIdentified > 0 ? Math.round((reqs / totalIdentified) * 100) : 0;
      if (!dominantEffort || pct > dominantEffort.pct) {
        dominantEffort = { effort, pct };
      }
    }
    const topFast = [...modeRows]
      .filter((r) => r.fast?.available && r.fast.ratio != null)
      .sort((a, b) => (b.fast?.ratio ?? 0) - (a.fast?.ratio ?? 0))[0];
    const topUltra = [...modeRows]
      .filter((r) => r.ultrafast?.available && r.ultrafast.ratio != null)
      .sort((a, b) => (b.ultrafast?.ratio ?? 0) - (a.ultrafast?.ratio ?? 0))[0];

    return {
      poolRequests,
      totalIdentified,
      dominantEffort,
      topFast,
      topUltra,
    };
  }, [effortRows, modeRows]);

  const handleSort = (col: EffortSortColumn) => {
    if (sortCol === col) {
      setSortDir((prev) => (prev === "ascending" ? "descending" : "ascending"));
    } else {
      setSortCol(col);
      setSortDir(col === "model" ? "ascending" : "descending");
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 顶部概览指标 */}
      <section
        aria-label="档位与提速概览指标"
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
            <span className="truncate text-caption text-fg-2">
              最常选推理档位
            </span>
            <span className="flex items-baseline gap-1.5 truncate">
              <span className="font-mono text-metric leading-7 text-fg-1">
                {summaryStats.dominantEffort?.effort ?? "—"}
              </span>
              {summaryStats.dominantEffort && (
                <span className="text-caption tabular-nums text-fg-3">
                  {EFFORT_CN_LABELS[summaryStats.dominantEffort.effort]
                    ? `${EFFORT_CN_LABELS[summaryStats.dominantEffort.effort]} · `
                    : ""}
                  {summaryStats.dominantEffort.pct}%
                </span>
              )}
            </span>
            <span className="truncate text-caption tabular-nums text-fg-3">
              已识别 {summaryStats.totalIdentified.toLocaleString("zh-CN")}{" "}
              次请求
            </span>
          </div>

          <div className="flex min-w-0 flex-col gap-0.5 px-4 pb-3 pt-2.5">
            <span className="truncate text-caption text-fg-2">
              近 2 小时社区请求
            </span>
            <span className="flex items-baseline gap-1.5 truncate">
              <span className="text-metric leading-7 tabular-nums text-fg-1">
                {summaryStats.poolRequests.toLocaleString("zh-CN")}
              </span>
              <span className="text-caption text-fg-3">次</span>
            </span>
            <span className="truncate text-caption text-fg-3">
              覆盖 {effortRows.length} 个号池内模型
            </span>
          </div>

          <div className="flex min-w-0 flex-col gap-0.5 px-4 pb-3 pt-2.5">
            <span className="truncate text-caption text-fg-2">
              Fast 最高提速
            </span>
            <span className="flex items-baseline gap-1.5 overflow-hidden">
              <span className="shrink-0 text-metric leading-7 tabular-nums text-fg-1">
                {summaryStats.topFast?.fast?.ratio != null
                  ? `${summaryStats.topFast.fast.ratio.toFixed(2)}×`
                  : "—"}
              </span>
              {summaryStats.topFast?.fast?.tok_s != null && (
                <span className="truncate text-caption tabular-nums text-fg-3">
                  {summaryStats.topFast.fast.tok_s.toFixed(1)} tok/s
                </span>
              )}
            </span>
            <span
              className={cn(
                "truncate text-caption text-fg-3",
                summaryStats.topFast && "font-mono",
              )}
            >
              {summaryStats.topFast
                ? `${summaryStats.topFast.model} · 相对标准`
                : "近7天暂无配对样本"}
            </span>
          </div>

          <div className="flex min-w-0 flex-col gap-0.5 px-4 pb-3 pt-2.5">
            <span className="truncate text-caption text-fg-2">
              Ultrafast 最高提速
            </span>
            <span className="flex items-baseline gap-1.5 overflow-hidden">
              <span className="shrink-0 text-metric leading-7 tabular-nums text-fg-1">
                {summaryStats.topUltra?.ultrafast?.ratio != null
                  ? `${summaryStats.topUltra.ultrafast.ratio.toFixed(2)}×`
                  : "—"}
              </span>
              {summaryStats.topUltra?.ultrafast?.tok_s != null && (
                <span className="truncate text-caption tabular-nums text-fg-3">
                  {summaryStats.topUltra.ultrafast.tok_s.toFixed(1)} tok/s
                </span>
              )}
            </span>
            <span
              className={cn(
                "truncate text-caption text-fg-3",
                summaryStats.topUltra && "font-mono",
              )}
            >
              {summaryStats.topUltra
                ? `${summaryStats.topUltra.model} · 相对标准`
                : "近7天暂无可用样本"}
            </span>
          </div>
        </div>
      </section>

      {/* 1. 各模型推理档位占比（近 2 小时） */}
      <RadarCardShell
        titleId="radar-effort-share-title"
        title="各模型推理档位占比（近 2 小时）"
        subtitle={
          effortState.snapshot
            ? `社区近 2 小时共采样 ${effortState.snapshot.data.requests.toLocaleString("zh-CN")} 次请求（仅按已识别档位计算比例，速度含首字等待）`
            : "各模型近 2 小时推理强度选择比例与实测均速（速度含首字等待）"
        }
        headerActions={
          sortedEffortRows.length > DEFAULT_EFFORT_PAGE_SIZE ? (
            <Button
              type="button"
              variant="neutral"
              size="compact"
              onClick={() => setEffortExpanded((prev) => !prev)}
            >
              {effortExpanded
                ? `分页显示（每页 ${DEFAULT_EFFORT_PAGE_SIZE} 款）`
                : `展开全部 (${sortedEffortRows.length})`}
            </Button>
          ) : undefined
        }
        fetchedAt={effortState.snapshot?.fetchedAt}
        stale={effortState.snapshot?.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={sharedRelativeUpdate}
        source="radar"
        loading={effortState.loading}
        hasData={Boolean(effortState.snapshot)}
        error={effortState.error}
        onRetry={() => onRetrySection("effort")}
        loadingHeightClass="h-[180px]"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-subtle px-4 py-1.5 text-caption text-fg-2">
          <span className="text-fg-3">推理档位图例：</span>
          {EFFORT_LEVELS.map((lvl: EffortLevel) => (
            <span key={lvl} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-[2px]"
                style={{ backgroundColor: RADAR_EFFORT_FILLS[lvl] }}
              />
              <span className="font-mono">{lvl}</span>
              <span className="text-fg-3">({EFFORT_CN_LABELS[lvl]})</span>
            </span>
          ))}
        </div>

        {sortedEffortRows.length === 0 ? (
          <p className={usageTable.empty}>
            近 2 小时社区暂无你所在号池模型的推理档位采样。
          </p>
        ) : (
          <>
            <div
              ref={effortScrollerRef}
              role="region"
              aria-label="推理档位占比滚动表格"
              tabIndex={0}
              className={usageTable.scroller}
            >
              <table
                className={cn(usageTable.table, "w-full min-w-[600px]")}
                aria-label="各模型推理档位占比明细表"
              >
                <thead>
                  <tr className={usageTable.headRow}>
                    <th
                      scope="col"
                      aria-sort={sortCol === "model" ? sortDir : undefined}
                      className={cn(
                        usageTable.th,
                        "px-2.5 first:ps-4 last:pe-4",
                        stickyCol.start,
                        "left-0",
                        stickyCol.head,
                        effortScrolled && stickyCol.startEdge,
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
                    <th scope="col" className={cn(usageTable.th, "px-2.5")}>
                      最常用档位
                    </th>
                    <th
                      scope="col"
                      className={cn(usageTable.th, "min-w-[190px] px-2.5")}
                    >
                      各档位占比与实测均速
                    </th>
                    <th
                      scope="col"
                      aria-sort={sortCol === "requests" ? sortDir : undefined}
                      className={cn(usageTable.th, "px-2.5")}
                    >
                      <button
                        type="button"
                        onClick={() => handleSort("requests")}
                        className={SORT_BTN_CLASS}
                      >
                        采样请求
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
                      aria-sort={sortCol === "tok_s" ? sortDir : undefined}
                      className={cn(usageTable.th, "px-2.5 last:pe-4")}
                    >
                      <button
                        type="button"
                        onClick={() => handleSort("tok_s")}
                        className={SORT_BTN_CLASS}
                      >
                        整体均速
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
                  </tr>
                </thead>
                <tbody>
                  {effortPagination.pageRows.map(
                    ({
                      raw,
                      identifiedRequests,
                      shares,
                      topEffort,
                      communityShare,
                    }: {
                      raw: RadarEffortModel;
                      identifiedRequests: number;
                      shares: ReturnType<
                        typeof computeKnownEffortShares
                      >["shares"];
                      topEffort:
                        | ReturnType<
                            typeof computeKnownEffortShares
                          >["shares"][number]
                        | null;
                      communityShare: number | null;
                    }) => (
                      <tr
                        key={raw.model}
                        className={cn(usageTable.row, ROW_WITH_TH_BORDER)}
                      >
                        <th
                          scope="row"
                          className={cn(
                            usageTable.td,
                            "whitespace-normal px-2.5 py-2 align-top text-start font-medium text-fg-1 first:ps-4",
                            stickyCol.start,
                            "left-0",
                            stickyCol.body,
                            effortScrolled && stickyCol.startEdge,
                          )}
                        >
                          <div className="flex flex-wrap items-center gap-1">
                            <code className="whitespace-nowrap font-mono text-caption font-medium text-fg-1">
                              {raw.model}
                            </code>
                            {raw.low_sample && (
                              <CardChipBadge
                                chip={{
                                  key: "effort-low",
                                  label: "样本少",
                                  tone: "outline",
                                }}
                              />
                            )}
                          </div>
                        </th>
                        <td
                          className={cn(usageTable.td, "px-2.5 py-2 align-top")}
                        >
                          {topEffort ? (
                            <div className="flex flex-col gap-0.5">
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  aria-hidden="true"
                                  className="h-2 w-2 rounded-[2px]"
                                  style={{
                                    backgroundColor:
                                      RADAR_EFFORT_FILLS[
                                        topEffort.effort as EffortLevel
                                      ] ?? "var(--chart-usage)",
                                  }}
                                />
                                <code className="font-mono font-semibold text-fg-1">
                                  {topEffort.effort}
                                </code>
                                {EFFORT_CN_LABELS[topEffort.effort] && (
                                  <span className="text-caption text-fg-3">
                                    ({EFFORT_CN_LABELS[topEffort.effort]})
                                  </span>
                                )}
                              </span>
                              <span className="text-caption text-fg-2">
                                占已识别{" "}
                                <strong className="font-semibold text-fg-1">
                                  {Math.round(topEffort.share * 100)}%
                                </strong>
                              </span>
                            </div>
                          ) : (
                            <span className="text-fg-3">—</span>
                          )}
                        </td>
                        <td
                          className={cn(
                            usageTable.td,
                            "min-w-[190px] whitespace-normal px-2.5 py-2 align-top",
                          )}
                        >
                          {shares.length > 0 ? (
                            <div className="flex flex-col gap-1">
                              <StackedEffortBar shares={shares} />
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-caption tabular-nums text-fg-2">
                                {shares.map((sh) => (
                                  <span
                                    key={sh.effort}
                                    className="inline-flex items-center gap-1 whitespace-nowrap"
                                  >
                                    <span
                                      aria-hidden="true"
                                      className="h-2 w-2 shrink-0 rounded-[2px]"
                                      style={{
                                        backgroundColor:
                                          RADAR_EFFORT_FILLS[
                                            sh.effort as EffortLevel
                                          ] ?? "var(--chart-usage)",
                                      }}
                                    />
                                    <span className="font-mono font-medium text-fg-1">
                                      {sh.effort}
                                    </span>
                                    <span>{Math.round(sh.share * 100)}%</span>
                                    {sh.tok_s != null && (
                                      <span className="text-fg-3">
                                        ({sh.tok_s.toFixed(1)} tok/s)
                                      </span>
                                    )}
                                  </span>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <span className="text-caption text-fg-3">—</span>
                          )}
                        </td>
                        <td
                          className={cn(usageTable.td, "px-2.5 py-2 align-top")}
                        >
                          <div className="flex flex-col">
                            <span className="font-medium text-fg-1">
                              {raw.requests.toLocaleString("zh-CN")} 次
                              {communityShare != null && (
                                <span className="ms-1 text-caption font-normal text-fg-3">
                                  全站 {(communityShare * 100).toFixed(1)}%
                                </span>
                              )}
                            </span>
                            <span className="text-caption text-fg-3">
                              已识别{" "}
                              {identifiedRequests.toLocaleString("zh-CN")} 次
                            </span>
                          </div>
                        </td>
                        <td
                          className={cn(
                            usageTable.td,
                            "px-2.5 py-2 align-top last:pe-4",
                          )}
                        >
                          {raw.tok_s != null ? (
                            <span className="font-semibold text-fg-1">
                              {raw.tok_s.toFixed(1)}{" "}
                              <span className="text-badge font-normal text-fg-3">
                                tok/s
                              </span>
                            </span>
                          ) : (
                            <span className="text-fg-3">—</span>
                          )}
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>

            {!effortExpanded && (
              <TablePagination
                page={effortPagination.page}
                totalPages={effortPagination.totalPages}
                total={effortPagination.total}
                onPageChange={effortPagination.setPage}
              />
            )}
          </>
        )}

        <details className="border-t border-border px-4 py-2 text-caption text-fg-3">
          <summary className="cursor-pointer select-none font-medium text-fg-2 hover:text-fg-1">
            推理档位占比统计规则
          </summary>
          <p className="m-0 mt-1.5 leading-relaxed">
            部分客户端版本在上报测速时未附带推理强度字段（归为未识别档位）。为真实反映成员主动选择的推理档位分布，条形图百分比仅以「已明确上报档位的请求数」为分母计算；总采样请求数仍完整展示在「采样请求」列中。
          </p>
        </details>
      </RadarCardShell>

      {/* 2. 付费模式提速对比（近 7 天） */}
      <RadarCardShell
        titleId="radar-effort-mode-title"
        title="付费模式提速对比（近 7 天）"
        subtitle="同一设备近 7 天内相对标准模式（Standard 1.00× 基准）的实测加速倍率（均速含首字等待）"
        headerActions={
          modeRows.length > DEFAULT_MODE_PAGE_SIZE ? (
            <Button
              type="button"
              variant="neutral"
              size="compact"
              onClick={() => setModeExpanded((prev) => !prev)}
            >
              {modeExpanded
                ? `分页显示（每页 ${DEFAULT_MODE_PAGE_SIZE} 款）`
                : `展开全部 (${modeRows.length})`}
            </Button>
          ) : undefined
        }
        fetchedAt={modeState.snapshot?.fetchedAt}
        stale={modeState.snapshot?.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={suppressModeRel}
        source="radar"
        loading={modeState.loading}
        hasData={Boolean(modeState.snapshot)}
        error={modeState.error}
        onRetry={() => onRetrySection("mode")}
        loadingHeightClass="h-[160px]"
      >
        {modeRows.length === 0 ? (
          <p className={usageTable.empty}>
            近 7 天暂无你所在号池模型的付费模式提速对比样本。
          </p>
        ) : (
          <>
            <div
              ref={modeScrollerRef}
              role="region"
              aria-label="付费模式提速对比滚动表格"
              tabIndex={0}
              className={usageTable.scroller}
            >
              <table
                className={cn(usageTable.table, "min-w-[600px]")}
                aria-label="付费模式近 7 天实测提速对比表"
              >
                <thead>
                  <tr className={usageTable.headRow}>
                    <th
                      scope="col"
                      className={cn(
                        usageTable.th,
                        stickyCol.start,
                        "left-0",
                        stickyCol.head,
                        modeScrolled && stickyCol.startEdge,
                      )}
                    >
                      模型
                    </th>
                    <th scope="col" className={usageTable.th}>
                      Standard（1.00× 基准）
                    </th>
                    <th scope="col" className={usageTable.th}>
                      Fast 模式提速
                    </th>
                    <th scope="col" className={usageTable.th}>
                      Ultrafast 模式提速
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {modePagination.pageRows.map(
                    ({ model, standard, fast, ultrafast }) => (
                      <tr
                        key={model}
                        className={cn(usageTable.row, ROW_WITH_TH_BORDER)}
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
                            modeScrolled && stickyCol.startEdge,
                          )}
                        >
                          {model}
                        </th>
                        <td className={usageTable.td}>
                          {standard?.available && standard.tok_s != null ? (
                            <div className="flex flex-col">
                              <span className="font-medium text-fg-1">
                                1.00×{" "}
                                <span className="ms-1 font-normal text-fg-2">
                                  {standard.tok_s.toFixed(1)} tok/s
                                </span>
                              </span>
                              <span className="text-caption text-fg-3">
                                {standard.devices != null
                                  ? `${standard.devices.toLocaleString("zh-CN")} 台设备`
                                  : "—"}
                              </span>
                            </div>
                          ) : (
                            <span className="text-fg-3">—</span>
                          )}
                        </td>
                        <td className={usageTable.td}>
                          {fast?.available &&
                          (fast.ratio != null || fast.tok_s != null) ? (
                            <div className="flex flex-col">
                              <span className="inline-flex items-center gap-1.5">
                                {fast.ratio != null && (
                                  <strong className="font-semibold text-fg-1">
                                    {fast.ratio.toFixed(2)}×
                                  </strong>
                                )}
                                {fast.tok_s != null && (
                                  <span className="text-fg-2">
                                    {fast.tok_s.toFixed(1)} tok/s
                                  </span>
                                )}
                              </span>
                              <span className="text-caption text-fg-3">
                                {fast.devices != null
                                  ? `${fast.devices.toLocaleString("zh-CN")} 台设备配对`
                                  : "—"}
                              </span>
                            </div>
                          ) : (
                            <span className="text-fg-3">—</span>
                          )}
                        </td>
                        <td className={usageTable.td}>
                          {ultrafast?.available &&
                          (ultrafast.ratio != null ||
                            ultrafast.tok_s != null) ? (
                            <div className="flex flex-col">
                              <span className="inline-flex items-center gap-1.5">
                                {ultrafast.ratio != null && (
                                  <strong className="font-semibold text-fg-1">
                                    {ultrafast.ratio.toFixed(2)}×
                                  </strong>
                                )}
                                {ultrafast.tok_s != null && (
                                  <span className="text-fg-2">
                                    {ultrafast.tok_s.toFixed(1)} tok/s
                                  </span>
                                )}
                              </span>
                              <span className="text-caption text-fg-3">
                                {ultrafast.devices != null
                                  ? `${ultrafast.devices.toLocaleString("zh-CN")} 台设备配对`
                                  : "—"}
                              </span>
                            </div>
                          ) : (
                            <span className="text-fg-3">—</span>
                          )}
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>

            {!modeExpanded && (
              <TablePagination
                page={modePagination.page}
                totalPages={modePagination.totalPages}
                total={modePagination.total}
                onPageChange={modePagination.setPage}
              />
            )}
          </>
        )}

        <details className="border-t border-border px-4 py-2 text-caption text-fg-3">
          <summary className="cursor-pointer select-none font-medium text-fg-2 hover:text-fg-1">
            付费模式加速倍率测算说明
          </summary>
          <p className="m-0 mt-1.5 leading-relaxed">
            为避免不同地区网络延迟与机器性能造成偏差，加速倍率仅在同一台设备近 7
            天内同时使用过标准模式（Standard）与对应加速模式时配对计算；所有{" "}
            <code className="font-mono">tok/s</code>{" "}
            均包含首字等待耗时。客户端首版暂不提供本地切换 Fast 档位开关。
          </p>
        </details>
      </RadarCardShell>
    </div>
  );
}
