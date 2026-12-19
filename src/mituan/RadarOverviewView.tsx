import { useMemo, useState } from "react";
import { ArrowRight, Loader2, RefreshCw } from "lucide-react";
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
  buildSparklinePath,
  computeKnownEffortShares,
  EFFORT_CN_LABELS,
  EFFORT_LEVELS,
  formatRelativeUpdatedLabel,
  longestConsecutiveRun,
  RADAR_SITE_NAME,
  RADAR_SITE_URL,
  rankModelsByBestIq,
  RESET_SITE_NAME,
  RESET_SITE_URL,
  summarizeModelModes,
  summarizeResetForecast,
  type EffortLevel,
  type RadarEffortData,
  type RadarIqData,
  type RadarModeData,
  type RadarResetData,
  type RadarSectionName,
  type RadarSpeedData,
  type RadarTab,
} from "./radarModel";
import { RADAR_EFFORT_FILLS } from "./radarPalette";
import {
  RadarExternalLink,
  RadarFreshnessTag,
  RadarPanel,
  RadarSectionError,
  RadarSectionLoading,
} from "./RadarShared";
import type { SectionQueryState } from "./useRadarQueries";

interface RadarOverviewViewProps {
  allowedModels: ReadonlySet<string>;
  compact: boolean;
  iqState: SectionQueryState<RadarIqData>;
  speedState: SectionQueryState<RadarSpeedData>;
  effortState: SectionQueryState<RadarEffortData>;
  modeState: SectionQueryState<RadarModeData>;
  resetState: SectionQueryState<RadarResetData>;
  onRetrySection: (section: RadarSectionName) => void;
  onNavigate: (tab: RadarTab) => void;
  nowSeconds: number;
  sharedRelativeUpdate: string | null;
}

const OVERVIEW_IQ_MAX_ROWS = 5;
const OVERVIEW_SPEED_MAX_ROWS = 5;
const OVERVIEW_EFFORT_MAX_ROWS = 4;
const OVERVIEW_MODE_MAX_ROWS = 5;

function OverviewMetricCell({
  label,
  value,
  unit,
  detail,
  onClick,
}: {
  label: string;
  value: string;
  unit?: string;
  detail: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex min-w-0 cursor-pointer flex-col gap-0.5 px-4 pb-3.5 pt-2.5 text-start transition-colors hover:bg-sidebar focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span className="flex h-[18px] items-center justify-between gap-1 text-caption text-fg-2 group-hover:text-fg-1">
        <span className="truncate">{label}</span>
        <ArrowRight
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-fg-3 opacity-0 transition-opacity group-hover:opacity-100"
        />
      </span>
      <span className="flex max-w-full items-baseline gap-1.5 truncate">
        <span className="truncate text-metric leading-7 tabular-nums text-fg-1">
          {value}
        </span>
        {unit && (
          <span className="shrink-0 text-caption font-normal tabular-nums text-fg-3">
            {unit}
          </span>
        )}
      </span>
      <span className="w-full truncate font-mono text-caption tabular-nums text-fg-3">
        {detail}
      </span>
    </button>
  );
}

function ResetForecastStrip({
  state,
  nowSeconds,
  sharedRelativeUpdate,
  onRetry,
  onOpenResetTab,
}: {
  state: SectionQueryState<RadarResetData>;
  nowSeconds: number;
  sharedRelativeUpdate: string | null;
  onRetry: () => void;
  onOpenResetTab: () => void;
}) {
  const { loading, snapshot, error } = state;

  if (!snapshot && loading) {
    return (
      <section
        aria-label="重置预告速览"
        className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-border bg-surface px-4 py-2.5 text-caption text-fg-3"
      >
        <span className="inline-flex items-center gap-2">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          正在读取重置预告…
        </span>
        <span>
          数据来源：
          <RadarExternalLink href={RESET_SITE_URL}>
            {RESET_SITE_NAME}
          </RadarExternalLink>
        </span>
      </section>
    );
  }

  if (!snapshot) {
    return (
      <section
        aria-label="重置预告速览"
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-panel border border-border bg-surface px-4 py-2.5"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-body">
          <CardChipBadge
            chip={{ key: "reset-unavail", label: "重置预告", tone: "outline" }}
          />
          <span className="font-medium text-fg-1">
            {error?.title ?? "重置预告暂时取不到"}
          </span>
          <span className="text-caption text-fg-3">
            网关开放预告板块后自动显示（数据来源{" "}
            <RadarExternalLink href={RESET_SITE_URL}>
              {RESET_SITE_NAME}
            </RadarExternalLink>
            ）
          </span>
        </div>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          disabled={loading}
          onClick={onRetry}
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          重试
        </Button>
      </section>
    );
  }

  const summary = summarizeResetForecast(snapshot.data, nowSeconds);

  return (
    <section
      aria-label="重置预告速览"
      className="flex flex-col gap-2 rounded-panel border border-border bg-surface px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CardChipBadge
            chip={{
              key: "reset-kind",
              label: summary.badgeLabel,
              tone: summary.badgeTone,
            }}
          />
          <span className="text-body font-semibold tabular-nums text-fg-1">
            {summary.headline}
          </span>
          {summary.countdown && (
            <span className="rounded-control bg-subtle px-2 py-0.5 text-caption font-medium tabular-nums text-fg-1">
              {summary.countdown}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-caption text-fg-3">
          <RadarFreshnessTag
            fetchedAt={snapshot.fetchedAt}
            stale={snapshot.stale}
            nowSeconds={nowSeconds}
            suppressIfRelativeEquals={sharedRelativeUpdate}
          />
          <span>
            来源：
            <RadarExternalLink href={RESET_SITE_URL}>
              {RESET_SITE_NAME}
            </RadarExternalLink>
          </span>
          <button
            type="button"
            onClick={onOpenResetTab}
            className="inline-flex cursor-pointer items-center gap-1 rounded-control px-1.5 py-0.5 text-caption font-medium text-action-text transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            预告详情
            <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 不用独立分隔点 span，避免窄窗折行时行首或行尾挂出孤立圆点 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption tabular-nums text-fg-2">
        <span>{summary.probabilityText}</span>
        {summary.waitingText && <span>{summary.waitingText}</span>}
        {summary.historyCountText && (
          <span className="text-fg-3">{summary.historyCountText}</span>
        )}
      </div>

      {summary.quote && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-border pt-2 text-caption">
          <div className="min-w-0 flex-1 space-y-0.5">
            {summary.quote.zh ? (
              <>
                <div className="flex flex-wrap items-center gap-1.5 text-fg-1">
                  <CardChipBadge
                    chip={{ key: "mt", label: "机器翻译", tone: "outline" }}
                  />
                  <span>{summary.quote.zh}</span>
                </div>
                <p className="m-0 truncate text-fg-3" title={summary.quote.en}>
                  {summary.quote.en}
                </p>
              </>
            ) : (
              <p className="m-0 text-fg-2">{summary.quote.en}</p>
            )}
          </div>
          {summary.quote.url && (
            <RadarExternalLink
              href={summary.quote.url}
              showIcon
              className="shrink-0 text-fg-2"
            >
              原帖
            </RadarExternalLink>
          )}
        </div>
      )}
    </section>
  );
}

function MiniSparkline({ values }: { values: (number | null)[] }) {
  if (longestConsecutiveRun(values) < 4) {
    return <span className="text-fg-3">—</span>;
  }
  const d = buildSparklinePath(values, 72, 18);
  if (!d) return <span className="text-fg-3">—</span>;
  return (
    <svg
      width={72}
      height={18}
      viewBox="0 0 72 18"
      aria-hidden="true"
      className="overflow-visible text-chart-usage"
    >
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function StackedEffortBar({
  shares,
}: {
  shares: { effort: string; share: number }[];
}) {
  const ordered = [...shares].sort(
    (a, b) =>
      EFFORT_LEVELS.indexOf(a.effort as EffortLevel) -
      EFFORT_LEVELS.indexOf(b.effort as EffortLevel),
  );
  return (
    <div
      aria-hidden="true"
      className="flex h-2 w-full overflow-hidden rounded-full bg-subtle"
    >
      {ordered.map((item) => (
        <span
          key={item.effort}
          style={{
            width: `${(item.share * 100).toFixed(2)}%`,
            backgroundColor:
              RADAR_EFFORT_FILLS[item.effort as EffortLevel] ??
              "var(--chart-usage)",
          }}
        />
      ))}
    </div>
  );
}

export function RadarOverviewView({
  allowedModels,
  compact,
  iqState,
  speedState,
  effortState,
  modeState,
  resetState,
  onRetrySection,
  onNavigate,
  nowSeconds,
  sharedRelativeUpdate,
}: RadarOverviewViewProps) {
  const [speedSort, setSpeedSort] = useState<"requests" | "speed">("requests");
  const [speedScrollerRef, speedScrolled] =
    useScrolledFromStart<HTMLDivElement>();
  const [modeScrollerRef, modeScrolled] =
    useScrolledFromStart<HTMLDivElement>();

  // 同屏去重：除页头已展示的主时间外，同屏内若有多个非旧数据板块算出同一个相对时间，也只在首处显示一次
  const suppressBySection = useMemo(() => {
    const seen = new Set<string>();
    if (sharedRelativeUpdate) seen.add(sharedRelativeUpdate);
    const map: Partial<Record<RadarSectionName, string | null>> = {};
    const order: [RadarSectionName, SectionQueryState<unknown>][] = [
      ["reset", resetState],
      ["iq", iqState],
      ["speed", speedState],
      ["effort", effortState],
      ["mode", modeState],
    ];
    for (const [sec, st] of order) {
      const snap = st.snapshot;
      if (!snap || !snap.fetchedAt) {
        map[sec] = sharedRelativeUpdate;
        continue;
      }
      const rel = formatRelativeUpdatedLabel(snap.fetchedAt, nowSeconds);
      if (rel && seen.has(rel)) {
        map[sec] = rel;
      } else {
        if (rel) seen.add(rel);
        map[sec] = sharedRelativeUpdate;
      }
    }
    return map;
  }, [
    sharedRelativeUpdate,
    nowSeconds,
    resetState,
    iqState,
    speedState,
    effortState,
    modeState,
  ]);

  const iqRanked = useMemo(() => {
    const data = iqState.snapshot?.data;
    if (!data) return [];
    const listed = data.models
      .map((m) => m.id)
      .filter((id) => allowedModels.has(id));
    return rankModelsByBestIq(data.rows, listed);
  }, [iqState.snapshot, allowedModels]);

  const speedItems = useMemo(() => {
    const data = speedState.snapshot?.data;
    if (!data) return [];
    return data.items
      .filter((item) => allowedModels.has(item.model))
      .sort((a, b) =>
        speedSort === "speed"
          ? (b.tok_s ?? 0) - (a.tok_s ?? 0)
          : b.requests - a.requests,
      );
  }, [speedState.snapshot, allowedModels, speedSort]);

  const effortModels = useMemo(() => {
    const data = effortState.snapshot?.data;
    if (!data) return [];
    return data.models.filter((m) => allowedModels.has(m.model));
  }, [effortState.snapshot, allowedModels]);

  const modeModels = useMemo(() => {
    const data = modeState.snapshot?.data;
    if (!data) return [];
    const names = [...new Set(data.rows.map((r) => r.model))].filter((m) =>
      allowedModels.has(m),
    );
    return names.map((model) => ({
      model,
      ...summarizeModelModes(data, model),
    }));
  }, [modeState.snapshot, allowedModels]);

  // ── 顶部 4 格核心指标（对齐 UsageHero 排版密度）─────────────────────────────
  const topIq = iqRanked[0];
  const fastestItem = useMemo(() => {
    const data = speedState.snapshot?.data;
    if (!data) return undefined;
    return data.items
      .filter((item) => allowedModels.has(item.model) && item.tok_s != null)
      .sort((a, b) => (b.tok_s ?? 0) - (a.tok_s ?? 0))[0];
  }, [speedState.snapshot, allowedModels]);

  const topEffortSummary = useMemo(() => {
    const lead = effortModels[0];
    if (!lead) return undefined;
    const { identifiedRequests, shares } = computeKnownEffortShares(lead);
    if (!shares[0]) return undefined;
    return {
      model: lead.model,
      effort: shares[0].effort,
      pct: Math.round(shares[0].share * 100),
      identifiedRequests,
    };
  }, [effortModels]);

  const topFastMode = useMemo(() => {
    return modeModels
      .filter((m) => m.fast?.available && m.fast.ratio != null)
      .sort((a, b) => (b.fast?.ratio ?? 0) - (a.fast?.ratio ?? 0))[0];
  }, [modeModels]);

  const radarSourceCredit = (
    <span>
      数据来源：
      <RadarExternalLink href={RADAR_SITE_URL}>
        {RADAR_SITE_NAME}
      </RadarExternalLink>
    </span>
  );

  return (
    <div className="flex flex-col gap-4">
      <ResetForecastStrip
        state={resetState}
        nowSeconds={nowSeconds}
        sharedRelativeUpdate={suppressBySection.reset ?? null}
        onRetry={() => onRetrySection("reset")}
        onOpenResetTab={() => onNavigate("reset")}
      />

      {/* 核心指标条：与用量统计页 UsageHero 同款的四宫格 / 窄窗双列面板 */}
      <section
        aria-label="雷达核心指标"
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
          <OverviewMetricCell
            label="本轮最高总分"
            value={
              iqState.loading && !iqState.snapshot
                ? "…"
                : topIq
                  ? topIq.bestRow.total.toFixed(1)
                  : "—"
            }
            unit={
              topIq && iqState.snapshot
                ? `/ ${iqState.snapshot.data.score_max}`
                : undefined
            }
            detail={
              topIq
                ? `${topIq.model} · ${topIq.bestRow.effort}`
                : iqState.error
                  ? "暂不可用"
                  : "尚无评测成绩"
            }
            onClick={() => onNavigate("iq")}
          />
          <OverviewMetricCell
            label="实时最快均速"
            value={
              speedState.loading && !speedState.snapshot
                ? "…"
                : fastestItem?.tok_s != null
                  ? fastestItem.tok_s.toFixed(1)
                  : "—"
            }
            unit={fastestItem?.tok_s != null ? "tok/s" : undefined}
            detail={
              fastestItem
                ? `${fastestItem.model} · ${fastestItem.requests.toLocaleString("zh-CN")} 次`
                : speedState.error
                  ? "暂不可用"
                  : "近 5 分钟无采样"
            }
            onClick={() => onNavigate("speed")}
          />
          <OverviewMetricCell
            label="主流推理档位"
            value={
              effortState.loading && !effortState.snapshot
                ? "…"
                : topEffortSummary
                  ? topEffortSummary.effort
                  : "—"
            }
            unit={topEffortSummary ? `${topEffortSummary.pct}%` : undefined}
            detail={
              topEffortSummary
                ? `${topEffortSummary.model} · ${topEffortSummary.identifiedRequests.toLocaleString("zh-CN")} 次`
                : effortState.error
                  ? "暂不可用"
                  : "近 2 小时无采样"
            }
            onClick={() => onNavigate("effort")}
          />
          <OverviewMetricCell
            label="Fast 最高提速"
            value={
              modeState.loading && !modeState.snapshot
                ? "…"
                : topFastMode?.fast?.ratio != null
                  ? `${topFastMode.fast.ratio.toFixed(2)}×`
                  : "—"
            }
            unit={
              topFastMode?.fast?.tok_s != null
                ? `${topFastMode.fast.tok_s.toFixed(1)} tok/s`
                : undefined
            }
            detail={
              topFastMode
                ? `${topFastMode.model} · 相对标准模式`
                : modeState.error
                  ? "暂不可用"
                  : "暂无加速比样本"
            }
            onClick={() => onNavigate("speed")}
          />
        </div>
      </section>

      {/* 第一排双栏：模型智商排行 + 近 5 分钟实时响应速度 */}
      <div
        className={cn(
          "grid gap-4",
          compact ? "grid-cols-1" : "grid-cols-12 items-stretch",
        )}
      >
        <RadarPanel
          titleId="radar-overview-iq-title"
          title="模型智商排行"
          subtitle={
            iqState.snapshot
              ? `四道题满分 ${iqState.snapshot.data.score_max} · 轮次 ${iqState.snapshot.data.round.id}`
              : "四道题综合推理评测各模型最高分"
          }
          headerRight={
            <RadarFreshnessTag
              fetchedAt={iqState.snapshot?.fetchedAt}
              stale={iqState.snapshot?.stale}
              nowSeconds={nowSeconds}
              suppressIfRelativeEquals={suppressBySection.iq}
            />
          }
          footerLeft={
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {radarSourceCredit}
              {iqRanked.length > OVERVIEW_IQ_MAX_ROWS && (
                <span>
                  显示前 {OVERVIEW_IQ_MAX_ROWS} / 共 {iqRanked.length} 个模型
                </span>
              )}
            </span>
          }
          footerAction={{
            label: "评分矩阵与历史趋势",
            onClick: () => onNavigate("iq"),
          }}
          className={compact ? undefined : "col-span-6"}
        >
          {!iqState.snapshot && iqState.loading ? (
            <RadarSectionLoading />
          ) : !iqState.snapshot && iqState.error ? (
            <RadarSectionError
              error={iqState.error}
              loading={iqState.loading}
              onRetry={() => onRetrySection("iq")}
            />
          ) : iqRanked.length === 0 ? (
            <p className={usageTable.empty}>
              本轮评测暂未覆盖你所在号池的模型。
            </p>
          ) : (
            <ol className="m-0 list-none divide-y divide-border p-0">
              {iqRanked.slice(0, OVERVIEW_IQ_MAX_ROWS).map((entry, idx) => {
                const maxScore = iqState.snapshot?.data.score_max || 150;
                const pct = Math.max(
                  4,
                  Math.min(100, (entry.bestRow.total / maxScore) * 100),
                );
                return (
                  <li
                    key={entry.model}
                    className="grid h-10 grid-cols-[1.25rem_minmax(0,9.5rem)_3.5rem_minmax(3rem,1fr)_auto] items-center gap-2.5 px-4 text-body tabular-nums"
                  >
                    <span className="text-caption font-medium text-fg-3">
                      {idx + 1}
                    </span>
                    <code
                      title={entry.model}
                      className="truncate font-mono text-caption font-medium text-fg-1"
                    >
                      {entry.model}
                    </code>
                    <span className="inline-flex justify-center rounded-control bg-subtle px-1.5 py-0.5 font-mono text-badge font-medium text-fg-2">
                      {entry.bestRow.effort}
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-1.5 overflow-hidden rounded-full bg-subtle"
                    >
                      <span
                        className="block h-full rounded-full bg-chart-usage"
                        style={{ width: `${pct.toFixed(1)}%` }}
                      />
                    </span>
                    <span className="whitespace-nowrap text-end">
                      <strong className="font-semibold text-fg-1">
                        {entry.bestRow.total.toFixed(1)}
                      </strong>
                      <span className="ms-1.5 text-caption text-fg-3">
                        {Math.round(entry.bestRow.minutes)} 分钟
                      </span>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </RadarPanel>

        <RadarPanel
          titleId="radar-overview-speed-title"
          title="实时响应速度（近 5 分钟）"
          subtitle={
            speedState.snapshot
              ? `窗口内共 ${speedItems.reduce((s, i) => s + i.requests, 0).toLocaleString("zh-CN")} 次请求`
              : "社区近 5 分钟实测生成速度"
          }
          headerRight={
            <>
              <SegmentedControl<"requests" | "speed">
                size="sm"
                aria-label="速度排序方式"
                value={speedSort}
                onValueChange={setSpeedSort}
                items={[
                  { value: "requests", label: "按请求量" },
                  { value: "speed", label: "按均速" },
                ]}
              />
              <RadarFreshnessTag
                fetchedAt={speedState.snapshot?.fetchedAt}
                stale={speedState.snapshot?.stale}
                nowSeconds={nowSeconds}
                suppressIfRelativeEquals={suppressBySection.speed}
              />
            </>
          }
          footerLeft={
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {radarSourceCredit}
              {speedItems.length > OVERVIEW_SPEED_MAX_ROWS && (
                <span>
                  显示前 {OVERVIEW_SPEED_MAX_ROWS} / 共 {speedItems.length}{" "}
                  个模型
                </span>
              )}
            </span>
          }
          footerAction={{
            label: "24 小时曲线与完整表",
            onClick: () => onNavigate("speed"),
          }}
          className={compact ? undefined : "col-span-6"}
        >
          {!speedState.snapshot && speedState.loading ? (
            <RadarSectionLoading />
          ) : !speedState.snapshot && speedState.error ? (
            <RadarSectionError
              error={speedState.error}
              loading={speedState.loading}
              onRetry={() => onRetrySection("speed")}
            />
          ) : speedItems.length === 0 ? (
            <p className={usageTable.empty}>
              最近 5 分钟社区暂无你所在号池模型的采样。
            </p>
          ) : (
            <div ref={speedScrollerRef} className={usageTable.scroller}>
              <table
                className={cn(usageTable.table, "min-w-[420px]")}
                aria-label="近 5 分钟各模型实时均速"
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
                        speedScrolled && stickyCol.startEdge,
                      )}
                    >
                      模型
                    </th>
                    <th scope="col" className={usageTable.th}>
                      实时均速
                    </th>
                    <th scope="col" className={usageTable.th}>
                      走势
                    </th>
                    <th scope="col" className={usageTable.th}>
                      采样数
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {speedItems.slice(0, OVERVIEW_SPEED_MAX_ROWS).map((item) => (
                    <tr key={item.model} className={usageTable.row}>
                      <th
                        scope="row"
                        className={cn(
                          usageTable.td,
                          usageTable.mono,
                          "text-start font-medium text-fg-1",
                          stickyCol.start,
                          "left-0",
                          stickyCol.body,
                          speedScrolled && stickyCol.startEdge,
                        )}
                      >
                        {item.model}
                      </th>
                      <td className={usageTable.td}>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="font-semibold text-fg-1">
                            {item.tok_s == null ? "—" : item.tok_s.toFixed(1)}
                          </span>
                          {item.tok_s != null && (
                            <span className="text-badge text-fg-3">tok/s</span>
                          )}
                          {item.low_sample && (
                            <CardChipBadge
                              chip={{
                                key: "low",
                                label: "样本少",
                                tone: "outline",
                              }}
                            />
                          )}
                        </span>
                      </td>
                      <td className={usageTable.td}>
                        <MiniSparkline values={item.spark ?? []} />
                      </td>
                      <td className={cn(usageTable.td, "text-fg-2")}>
                        {item.requests.toLocaleString("zh-CN")} 次
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </RadarPanel>
      </div>

      {/* 第二排双栏：近 2 小时推理档位分布 + 近 7 天付费模式提速对比 */}
      <div
        className={cn(
          "grid gap-4",
          compact ? "grid-cols-1" : "grid-cols-12 items-stretch",
        )}
      >
        <RadarPanel
          titleId="radar-overview-effort-title"
          title="推理档位分布（近 2 小时）"
          subtitle={
            effortState.snapshot
              ? `社区共 ${effortState.snapshot.data.requests.toLocaleString("zh-CN")} 次 Codex 请求（仅按已识别档位计算占比）`
              : "近 2 小时各模型推理强度选择比例"
          }
          headerRight={
            <RadarFreshnessTag
              fetchedAt={effortState.snapshot?.fetchedAt}
              stale={effortState.snapshot?.stale}
              nowSeconds={nowSeconds}
              suppressIfRelativeEquals={suppressBySection.effort}
            />
          }
          footerLeft={
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {radarSourceCredit}
              {effortModels.length > OVERVIEW_EFFORT_MAX_ROWS && (
                <span>
                  显示前 {OVERVIEW_EFFORT_MAX_ROWS} / 共 {effortModels.length}{" "}
                  个模型
                </span>
              )}
            </span>
          }
          footerAction={{
            label: "全部模型与档位明细",
            onClick: () => onNavigate("effort"),
          }}
          className={compact ? undefined : "col-span-5"}
        >
          {!effortState.snapshot && effortState.loading ? (
            <RadarSectionLoading heightClass="h-[140px]" />
          ) : !effortState.snapshot && effortState.error ? (
            <RadarSectionError
              error={effortState.error}
              loading={effortState.loading}
              onRetry={() => onRetrySection("effort")}
            />
          ) : effortModels.length === 0 ? (
            <p className={usageTable.empty}>
              近 2 小时暂无你所在号池模型的档位数据。
            </p>
          ) : (
            <ul className="m-0 list-none divide-y divide-border p-0">
              {effortModels.slice(0, 4).map((m) => {
                const { identifiedRequests, shares } =
                  computeKnownEffortShares(m);
                const top = shares[0];
                return (
                  <li key={m.model} className="space-y-2 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-body tabular-nums">
                      <code className="font-mono text-caption font-medium text-fg-1">
                        {m.model}
                      </code>
                      {top ? (
                        <span className="text-caption text-fg-2">
                          最常选{" "}
                          <strong className="font-mono font-semibold text-fg-1">
                            {top.effort} ({Math.round(top.share * 100)}%)
                          </strong>
                        </span>
                      ) : (
                        <span className="text-caption text-fg-3">
                          无已识别档位
                        </span>
                      )}
                    </div>
                    <StackedEffortBar shares={shares} />
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption tabular-nums text-fg-3">
                      {shares.map((s) => (
                        <span
                          key={s.effort}
                          className="inline-flex items-center gap-1"
                        >
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 rounded-[2px]"
                            style={{
                              backgroundColor:
                                RADAR_EFFORT_FILLS[s.effort as EffortLevel] ??
                                "var(--chart-usage)",
                            }}
                          />
                          <span className="font-mono">{s.effort}</span>
                          <span>
                            {EFFORT_CN_LABELS[s.effort]
                              ? `(${EFFORT_CN_LABELS[s.effort]})`
                              : ""}{" "}
                            {Math.round(s.share * 100)}%
                          </span>
                        </span>
                      ))}
                      <span className="ms-auto">
                        已识别 {identifiedRequests.toLocaleString("zh-CN")} 次
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </RadarPanel>

        <RadarPanel
          titleId="radar-overview-mode-title"
          title="付费模式提速对比（近 7 天）"
          subtitle="同一设备 7 天内相对标准模式（Standard 1.00×）的实测加速倍率（含首字等待）"
          headerRight={
            <RadarFreshnessTag
              fetchedAt={modeState.snapshot?.fetchedAt}
              stale={modeState.snapshot?.stale}
              nowSeconds={nowSeconds}
              suppressIfRelativeEquals={suppressBySection.mode}
            />
          }
          footerLeft={
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {radarSourceCredit}
              {modeModels.length > OVERVIEW_MODE_MAX_ROWS && (
                <span>
                  显示前 {OVERVIEW_MODE_MAX_ROWS} / 共 {modeModels.length}{" "}
                  个模型
                </span>
              )}
            </span>
          }
          footerAction={{
            label: "模式速度详情",
            onClick: () => onNavigate("speed"),
          }}
          className={compact ? undefined : "col-span-7"}
        >
          {!modeState.snapshot && modeState.loading ? (
            <RadarSectionLoading heightClass="h-[140px]" />
          ) : !modeState.snapshot && modeState.error ? (
            <RadarSectionError
              error={modeState.error}
              loading={modeState.loading}
              onRetry={() => onRetrySection("mode")}
            />
          ) : modeModels.length === 0 ? (
            <p className={usageTable.empty}>
              暂无你所在号池模型的模式对比数据。
            </p>
          ) : (
            <div ref={modeScrollerRef} className={usageTable.scroller}>
              <table
                className={cn(usageTable.table, "min-w-[430px]")}
                aria-label="近 7 天各模式提速对比"
              >
                <thead>
                  <tr className={usageTable.headRow}>
                    <th
                      scope="col"
                      className={cn(
                        usageTable.th,
                        usageTable.denseCell,
                        stickyCol.start,
                        "left-0",
                        stickyCol.head,
                        modeScrolled && stickyCol.startEdge,
                      )}
                    >
                      模型
                    </th>
                    <th
                      scope="col"
                      className={cn(usageTable.th, usageTable.denseCell)}
                    >
                      Standard（基准）
                    </th>
                    <th
                      scope="col"
                      className={cn(usageTable.th, usageTable.denseCell)}
                    >
                      Fast 加速
                    </th>
                    <th
                      scope="col"
                      className={cn(usageTable.th, usageTable.denseCell)}
                    >
                      Ultrafast 加速
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {modeModels
                    .slice(0, OVERVIEW_MODE_MAX_ROWS)
                    .map(({ model, standard, fast, ultrafast }) => (
                      <tr key={model} className={usageTable.row}>
                        <th
                          scope="row"
                          className={cn(
                            usageTable.td,
                            usageTable.denseCell,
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
                        <td
                          className={cn(
                            usageTable.td,
                            usageTable.denseCell,
                            "text-fg-2",
                          )}
                        >
                          {standard?.available && standard.tok_s != null ? (
                            <span>
                              {standard.tok_s.toFixed(1)}{" "}
                              <span className="text-badge text-fg-3">
                                tok/s
                              </span>
                              <span className="ms-1 text-caption text-fg-3">
                                ({standard.devices} 台)
                              </span>
                            </span>
                          ) : (
                            <span className="text-fg-3">暂无数据</span>
                          )}
                        </td>
                        <td className={cn(usageTable.td, usageTable.denseCell)}>
                          {fast?.available && fast.ratio != null ? (
                            <span>
                              <strong className="font-semibold text-fg-1">
                                {fast.ratio.toFixed(2)}×
                              </strong>
                              {fast.tok_s != null && (
                                <span className="ms-1 text-caption text-fg-2">
                                  {fast.tok_s.toFixed(1)} tok/s
                                </span>
                              )}
                              <span className="ms-1 text-caption text-fg-3">
                                ({fast.devices} 台)
                              </span>
                            </span>
                          ) : (
                            <span className="text-fg-3">暂无数据</span>
                          )}
                        </td>
                        <td className={cn(usageTable.td, usageTable.denseCell)}>
                          {ultrafast?.available && ultrafast.ratio != null ? (
                            <span>
                              <strong className="font-semibold text-fg-1">
                                {ultrafast.ratio.toFixed(2)}×
                              </strong>
                              {ultrafast.tok_s != null && (
                                <span className="ms-1 text-caption text-fg-2">
                                  {ultrafast.tok_s.toFixed(1)} tok/s
                                </span>
                              )}
                              <span className="ms-1 text-caption text-fg-3">
                                ({ultrafast.devices} 台)
                              </span>
                            </span>
                          ) : (
                            <span className="text-fg-3">暂无数据</span>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </RadarPanel>
      </div>
    </div>
  );
}
