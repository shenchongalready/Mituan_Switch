import { useState } from "react";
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
  RadarCardShell,
  RadarExternalLink,
  RadarFreshnessTag,
} from "./RadarCardShell";
import { RadarSparkline } from "./RadarLineChart";
import {
  computeKnownEffortShares,
  EFFORT_LEVELS,
  RESET_SITE_NAME,
  RESET_SITE_URL,
  summarizeResetForecast,
  type EffortLevel,
  type RadarEffortData,
  type RadarEffortModel,
  type RadarIqData,
  type RadarModeData,
  type RadarModeRow,
  type RadarResetData,
  type RadarSpeedData,
  type RadarSpeedItem,
  type RadarTab,
  type RankedModelIq,
} from "./radarModel";
import { RADAR_EFFORT_FILLS } from "./radarPalette";
import type { SectionQueryState } from "./useRadarQueries";

const OVERVIEW_IQ_MAX_ROWS = 5;
const OVERVIEW_SPEED_MAX_ROWS = 4;
const OVERVIEW_EFFORT_MAX_ROWS = 3;
const OVERVIEW_MODE_MAX_ROWS = 4;

export function StackedEffortBar({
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

export function ResetForecastStrip({
  state,
  nowSeconds,
  suppressIfRelativeEquals,
  onRetry,
  onOpenResetTab,
}: {
  state: SectionQueryState<RadarResetData>;
  nowSeconds: number;
  suppressIfRelativeEquals: string | null;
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
            suppressIfRelativeEquals={suppressIfRelativeEquals}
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

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption tabular-nums text-fg-2">
        {summary.commitmentText ? (
          <>
            <strong className="font-semibold text-fg-1">
              {summary.commitmentText}
            </strong>
            <span className="text-fg-3">{summary.probabilityText}</span>
          </>
        ) : (
          <span>{summary.probabilityText}</span>
        )}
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

function MetricCell({
  label,
  value,
  unit,
  unitSecondary,
  detailPrimary,
  detailSecondary,
  detailMono = true,
  onClick,
}: {
  label: string;
  value: string;
  unit?: string;
  unitSecondary?: string;
  detailPrimary: string;
  detailSecondary?: string;
  detailMono?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex min-w-0 cursor-pointer flex-col gap-0.5 px-3.5 pb-3 pt-2.5 text-start transition-colors hover:bg-sidebar focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span className="flex h-[18px] items-center justify-between gap-1 text-caption text-fg-2 group-hover:text-fg-1">
        <span className="truncate">{label}</span>
        <ArrowRight
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-fg-3 opacity-0 transition-opacity group-hover:opacity-100"
        />
      </span>
      <span className="flex max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-0">
        <span className="inline-flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
          <span className="text-metric leading-7 tabular-nums text-fg-1">
            {value}
          </span>
          {unit && (
            <span className="text-caption font-normal tabular-nums text-fg-3">
              {unit}
            </span>
          )}
        </span>
        {unitSecondary && (
          <span className="whitespace-nowrap text-caption font-normal tabular-nums text-fg-3">
            {unitSecondary}
          </span>
        )}
      </span>
      <span className="flex w-full flex-wrap items-center gap-x-1.5 gap-y-0 text-caption leading-4 tabular-nums text-fg-3">
        <span className={cn("break-all", detailMono && "font-mono")}>
          {detailPrimary}
        </span>
        {detailSecondary && <span>{detailSecondary}</span>}
      </span>
    </button>
  );
}

export function OverviewHeroGrid({
  compact,
  iqState,
  speedState,
  effortState,
  modeState,
  topIq,
  fastestItem,
  topEffortSummary,
  topFastMode,
  onNavigate,
}: {
  compact: boolean;
  iqState: SectionQueryState<RadarIqData>;
  speedState: SectionQueryState<RadarSpeedData>;
  effortState: SectionQueryState<RadarEffortData>;
  modeState: SectionQueryState<RadarModeData>;
  topIq?: RankedModelIq;
  fastestItem?: RadarSpeedItem;
  topEffortSummary?: {
    model: string;
    effort: string;
    pct: number;
    identifiedRequests: number;
  };
  topFastMode?: { model: string; fast?: RadarModeRow };
  onNavigate: (tab: RadarTab) => void;
}) {
  return (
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
        <MetricCell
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
          unitSecondary={topIq ? `· ${topIq.bestRow.effort}` : undefined}
          detailPrimary={
            topIq ? topIq.model : iqState.error ? "暂不可用" : "尚无评测成绩"
          }
          detailMono={Boolean(topIq)}
          onClick={() => onNavigate("iq")}
        />
        <MetricCell
          label="实时最快均速"
          value={
            speedState.loading && !speedState.snapshot
              ? "…"
              : fastestItem?.tok_s != null
                ? fastestItem.tok_s.toFixed(1)
                : "—"
          }
          unit={fastestItem?.tok_s != null ? "tok/s" : undefined}
          unitSecondary={
            fastestItem?.tok_s != null
              ? `· ${fastestItem.requests.toLocaleString("zh-CN")} 次`
              : undefined
          }
          detailPrimary={
            fastestItem
              ? fastestItem.model
              : speedState.error
                ? "暂不可用"
                : "近 5 分钟无采样"
          }
          detailMono={Boolean(fastestItem)}
          onClick={() => onNavigate("speed")}
        />
        <MetricCell
          label="主流推理档位"
          value={
            effortState.loading && !effortState.snapshot
              ? "…"
              : topEffortSummary
                ? topEffortSummary.effort
                : "—"
          }
          unit={topEffortSummary ? `${topEffortSummary.pct}%` : undefined}
          unitSecondary={
            topEffortSummary
              ? `· ${topEffortSummary.identifiedRequests.toLocaleString("zh-CN")} 次`
              : undefined
          }
          detailPrimary={
            topEffortSummary
              ? topEffortSummary.model
              : effortState.error
                ? "暂不可用"
                : "近 2 小时无采样"
          }
          detailMono={Boolean(topEffortSummary)}
          onClick={() => onNavigate("effort")}
        />
        <MetricCell
          label="Fast 最高提速"
          value={
            modeState.loading && !modeState.snapshot
              ? "…"
              : topFastMode?.fast?.ratio != null
                ? `${topFastMode.fast.ratio.toFixed(2)}×`
                : "—"
          }
          unitSecondary={
            topFastMode?.fast?.tok_s != null
              ? `${topFastMode.fast.tok_s.toFixed(1)} tok/s`
              : undefined
          }
          detailPrimary={
            topFastMode
              ? topFastMode.model
              : modeState.error
                ? "暂不可用"
                : "暂无加速比样本"
          }
          detailMono={Boolean(topFastMode)}
          onClick={() => onNavigate("effort")}
        />
      </div>
    </section>
  );
}

export function OverviewIqCard({
  iqState,
  iqRanked,
  nowSeconds,
  suppressIfRelativeEquals,
  onRetry,
  onOpenIq,
  className,
}: {
  iqState: SectionQueryState<RadarIqData>;
  iqRanked: RankedModelIq[];
  nowSeconds: number;
  suppressIfRelativeEquals?: string | null;
  onRetry: () => void;
  onOpenIq: () => void;
  className?: string;
}) {
  return (
    <RadarCardShell
      titleId="radar-overview-iq-title"
      title="模型智商排行"
      subtitle={
        iqState.snapshot
          ? `四道题满分 ${iqState.snapshot.data.score_max} · 轮次 ${iqState.snapshot.data.round.id}`
          : "四道题综合推理评测各模型最高分"
      }
      fetchedAt={iqState.snapshot?.fetchedAt}
      stale={iqState.snapshot?.stale}
      nowSeconds={nowSeconds}
      suppressIfRelativeEquals={suppressIfRelativeEquals}
      source="radar"
      footerNote={
        iqRanked.length > OVERVIEW_IQ_MAX_ROWS
          ? `显示前 ${OVERVIEW_IQ_MAX_ROWS} / 共 ${iqRanked.length} 个模型`
          : undefined
      }
      detailLink={{ label: "评分矩阵与历史趋势", onClick: onOpenIq }}
      loading={iqState.loading}
      hasData={Boolean(iqState.snapshot)}
      error={iqState.error}
      onRetry={onRetry}
      className={className}
    >
      {iqRanked.length === 0 ? (
        <p className={usageTable.empty}>本轮评测暂未覆盖你所在号池的模型。</p>
      ) : (
        <ol
          style={{ containerType: "inline-size" }}
          className="mituan-overview-iq-list m-0 list-none divide-y divide-border p-0"
        >
          {iqRanked.slice(0, OVERVIEW_IQ_MAX_ROWS).map((entry, idx) => {
            const maxScore = iqState.snapshot?.data.score_max || 150;
            const pct = Math.max(
              4,
              Math.min(100, (entry.bestRow.total / maxScore) * 100),
            );
            return (
              <li
                key={entry.model}
                className="grid h-9 grid-cols-[1rem_minmax(0,1.4fr)_2.85rem_minmax(1.25rem,0.75fr)_auto] items-center gap-1.5 px-3.5 text-body tabular-nums"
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
                <span className="inline-flex justify-center rounded-control bg-subtle px-1 py-0.5 font-mono text-badge font-medium text-fg-2">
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
                  <span className="mituan-overview-iq-duration ms-1.5 text-caption text-fg-3">
                    {Math.round(entry.bestRow.minutes)} 分钟
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </RadarCardShell>
  );
}

export function OverviewSpeedCard({
  speedState,
  allowedModels,
  nowSeconds,
  suppressIfRelativeEquals,
  onRetry,
  onOpenSpeed,
  className,
}: {
  speedState: SectionQueryState<RadarSpeedData>;
  allowedModels: ReadonlySet<string>;
  nowSeconds: number;
  suppressIfRelativeEquals?: string | null;
  onRetry: () => void;
  onOpenSpeed: () => void;
  className?: string;
}) {
  const [speedSort, setSpeedSort] = useState<"requests" | "speed">("requests");
  const [scrollerRef, scrolled] = useScrolledFromStart<HTMLDivElement>();

  const items = (speedState.snapshot?.data.items ?? [])
    .filter((i) => allowedModels.has(i.model))
    .sort((a, b) =>
      speedSort === "speed"
        ? (b.tok_s ?? 0) - (a.tok_s ?? 0)
        : b.requests - a.requests,
    );

  return (
    <RadarCardShell
      titleId="radar-overview-speed-title"
      title="实时响应速度（近 5 分钟）"
      subtitle={
        speedState.snapshot
          ? `窗口内共 ${items.reduce((s, i) => s + i.requests, 0).toLocaleString("zh-CN")} 次请求`
          : "社区近 5 分钟实测生成速度"
      }
      headerActions={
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
      }
      fetchedAt={speedState.snapshot?.fetchedAt}
      stale={speedState.snapshot?.stale}
      nowSeconds={nowSeconds}
      suppressIfRelativeEquals={suppressIfRelativeEquals}
      source="radar"
      footerNote={
        items.length > OVERVIEW_SPEED_MAX_ROWS
          ? `显示前 ${OVERVIEW_SPEED_MAX_ROWS} / 共 ${items.length} 个模型`
          : undefined
      }
      detailLink={{ label: "24 小时曲线与完整表", onClick: onOpenSpeed }}
      loading={speedState.loading}
      hasData={Boolean(speedState.snapshot)}
      error={speedState.error}
      onRetry={onRetry}
      className={className}
    >
      {items.length === 0 ? (
        <p className={usageTable.empty}>
          最近 5 分钟社区暂无你所在号池模型的采样。
        </p>
      ) : (
        <div ref={scrollerRef} className={usageTable.scroller}>
          <table
            className={cn(usageTable.table, "w-full")}
            aria-label="近 5 分钟各模型实时均速"
          >
            <thead>
              <tr className={usageTable.headRow}>
                <th
                  scope="col"
                  className={cn(
                    "whitespace-nowrap px-1.5 text-start font-medium first:ps-3.5",
                    stickyCol.start,
                    "left-0",
                    stickyCol.head,
                    scrolled && stickyCol.startEdge,
                  )}
                >
                  模型
                </th>
                <th
                  scope="col"
                  className="whitespace-nowrap px-1.5 text-start font-medium first:ps-3.5 last:pe-3.5"
                >
                  均速 (tok/s)
                </th>
                <th
                  scope="col"
                  className="whitespace-nowrap px-1.5 text-start font-medium first:ps-3.5 last:pe-3.5"
                >
                  走势
                </th>
                <th
                  scope="col"
                  className="whitespace-nowrap px-1.5 text-end font-medium first:ps-3.5 last:pe-3.5"
                >
                  采样
                </th>
              </tr>
            </thead>
            <tbody>
              {items.slice(0, OVERVIEW_SPEED_MAX_ROWS).map((item) => (
                <tr
                  key={item.model}
                  className="h-9 [&:not(:last-child)>td]:border-b [&:not(:last-child)>th]:border-b [&>td]:border-border [&>th]:border-border"
                >
                  <th
                    scope="row"
                    className={cn(
                      usageTable.mono,
                      "max-w-[120px] truncate px-1.5 text-start font-medium text-fg-1 first:ps-3.5",
                      stickyCol.start,
                      "left-0",
                      stickyCol.body,
                      scrolled && stickyCol.startEdge,
                    )}
                    title={item.model}
                  >
                    {item.model}
                  </th>
                  <td className="whitespace-nowrap px-1.5">
                    <span className="inline-flex items-center gap-1">
                      <span className="font-semibold text-fg-1">
                        {item.tok_s == null ? "—" : item.tok_s.toFixed(1)}
                      </span>
                      {item.low_sample && (
                        <span className="rounded-[4px] border border-border px-1 text-[10px] leading-4 text-fg-3">
                          样本少
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-1.5">
                    <RadarSparkline values={item.spark ?? []} width={46} />
                  </td>
                  <td className="whitespace-nowrap px-1.5 pe-3.5 text-end text-fg-2">
                    {item.requests.toLocaleString("zh-CN")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </RadarCardShell>
  );
}

export function OverviewEffortCard({
  effortState,
  effortModels,
  nowSeconds,
  suppressIfRelativeEquals,
  onRetry,
  onOpenEffort,
  className,
}: {
  effortState: SectionQueryState<RadarEffortData>;
  effortModels: RadarEffortModel[];
  nowSeconds: number;
  suppressIfRelativeEquals?: string | null;
  onRetry: () => void;
  onOpenEffort: () => void;
  className?: string;
}) {
  return (
    <RadarCardShell
      titleId="radar-overview-effort-title"
      title="推理档位分布（近 2 小时）"
      subtitle={
        effortState.snapshot
          ? `社区共 ${effortState.snapshot.data.requests.toLocaleString("zh-CN")} 次 Codex 请求（仅按已识别档位计算占比）`
          : "近 2 小时各模型推理强度选择比例"
      }
      fetchedAt={effortState.snapshot?.fetchedAt}
      stale={effortState.snapshot?.stale}
      nowSeconds={nowSeconds}
      suppressIfRelativeEquals={suppressIfRelativeEquals}
      source="radar"
      footerNote={
        effortModels.length > OVERVIEW_EFFORT_MAX_ROWS
          ? `显示前 ${OVERVIEW_EFFORT_MAX_ROWS} / 共 ${effortModels.length} 个模型`
          : undefined
      }
      detailLink={{ label: "全部模型与档位明细", onClick: onOpenEffort }}
      loading={effortState.loading}
      hasData={Boolean(effortState.snapshot)}
      error={effortState.error}
      onRetry={onRetry}
      loadingHeightClass="h-[140px]"
      className={className}
    >
      {effortModels.length === 0 ? (
        <p className={usageTable.empty}>
          近 2 小时暂无你所在号池模型的档位数据。
        </p>
      ) : (
        <ul className="m-0 list-none divide-y divide-border p-0">
          {effortModels.slice(0, OVERVIEW_EFFORT_MAX_ROWS).map((m) => {
            const { identifiedRequests, shares } = computeKnownEffortShares(m);
            const top = shares[0];
            const maxLegendCount = shares.length > 3 ? 2 : 3;
            const visibleLegend = shares.slice(0, maxLegendCount);
            const hiddenCount = Math.max(
              0,
              shares.length - visibleLegend.length,
            );
            return (
              <li key={m.model} className="space-y-1.5 px-4 py-2.5">
                <div className="flex items-center justify-between gap-2 text-body tabular-nums">
                  <code className="truncate font-mono text-caption font-medium text-fg-1">
                    {m.model}
                  </code>
                  {top ? (
                    <span className="shrink-0 text-caption text-fg-2">
                      最常选{" "}
                      <strong className="font-mono font-semibold text-fg-1">
                        {top.effort} ({Math.round(top.share * 100)}%)
                      </strong>
                    </span>
                  ) : (
                    <span className="shrink-0 text-caption text-fg-3">
                      无已识别档位
                    </span>
                  )}
                </div>
                <StackedEffortBar shares={shares} />
                <div className="flex items-center justify-between gap-2 overflow-hidden whitespace-nowrap text-caption tabular-nums text-fg-3">
                  <div className="flex min-w-0 items-center gap-2.5 overflow-hidden">
                    {visibleLegend.map((s) => (
                      <span
                        key={s.effort}
                        className="inline-flex shrink-0 items-center gap-1"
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
                        <span>{Math.round(s.share * 100)}%</span>
                      </span>
                    ))}
                    {hiddenCount > 0 && (
                      <span className="shrink-0 text-fg-3">
                        +{hiddenCount} 档
                      </span>
                    )}
                  </div>
                  <span className="shrink-0">
                    {identifiedRequests.toLocaleString("zh-CN")} 次
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </RadarCardShell>
  );
}

export function OverviewModeCard({
  modeState,
  modeModels,
  nowSeconds,
  suppressIfRelativeEquals,
  onRetry,
  onOpenMode,
  className,
}: {
  modeState: SectionQueryState<RadarModeData>;
  modeModels: {
    model: string;
    standard?: RadarModeRow;
    fast?: RadarModeRow;
    ultrafast?: RadarModeRow;
  }[];
  nowSeconds: number;
  suppressIfRelativeEquals?: string | null;
  onRetry: () => void;
  onOpenMode: () => void;
  className?: string;
}) {
  const [scrollerRef, scrolled] = useScrolledFromStart<HTMLDivElement>();

  return (
    <RadarCardShell
      titleId="radar-overview-mode-title"
      title="付费模式提速对比（近 7 天）"
      subtitle="同设备相对 Standard（1.00×）的加速倍率，均速单位 tok/s（含首字等待）"
      fetchedAt={modeState.snapshot?.fetchedAt}
      stale={modeState.snapshot?.stale}
      nowSeconds={nowSeconds}
      suppressIfRelativeEquals={suppressIfRelativeEquals}
      source="radar"
      footerNote={
        modeModels.length > OVERVIEW_MODE_MAX_ROWS
          ? `显示前 ${OVERVIEW_MODE_MAX_ROWS} / 共 ${modeModels.length} 个模型`
          : undefined
      }
      detailLink={{ label: "档位与提速详情", onClick: onOpenMode }}
      loading={modeState.loading}
      hasData={Boolean(modeState.snapshot)}
      error={modeState.error}
      onRetry={onRetry}
      loadingHeightClass="h-[140px]"
      className={className}
    >
      {modeModels.length === 0 ? (
        <p className={usageTable.empty}>暂无你所在号池模型的模式对比数据。</p>
      ) : (
        <div ref={scrollerRef} className={usageTable.scroller}>
          <table
            className={cn(usageTable.table, "w-full")}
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
                    scrolled && stickyCol.startEdge,
                  )}
                >
                  模型
                </th>
                <th
                  scope="col"
                  className={cn(usageTable.th, usageTable.denseCell)}
                >
                  Standard
                </th>
                <th
                  scope="col"
                  className={cn(usageTable.th, usageTable.denseCell)}
                >
                  Fast
                </th>
                <th
                  scope="col"
                  className={cn(usageTable.th, usageTable.denseCell)}
                >
                  Ultrafast
                </th>
              </tr>
            </thead>
            <tbody>
              {modeModels
                .slice(0, OVERVIEW_MODE_MAX_ROWS)
                .map(({ model, standard, fast, ultrafast }) => (
                  <tr
                    key={model}
                    className="h-9 [&:not(:last-child)>td]:border-b [&:not(:last-child)>th]:border-b [&>td]:border-border [&>th]:border-border"
                  >
                    <th
                      scope="row"
                      title={model}
                      className={cn(
                        usageTable.td,
                        usageTable.denseCell,
                        usageTable.mono,
                        "max-w-[116px] truncate text-start font-medium text-fg-1",
                        stickyCol.start,
                        "left-0",
                        stickyCol.body,
                        scrolled && stickyCol.startEdge,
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
                        <span>{standard.tok_s.toFixed(1)}</span>
                      ) : (
                        <span className="text-fg-3">—</span>
                      )}
                    </td>
                    <td className={cn(usageTable.td, usageTable.denseCell)}>
                      {fast?.available && fast.ratio != null ? (
                        <strong
                          title={
                            fast.tok_s != null
                              ? `${fast.tok_s.toFixed(1)} tok/s`
                              : undefined
                          }
                          className="font-semibold text-fg-1"
                        >
                          {fast.ratio.toFixed(2)}×
                        </strong>
                      ) : (
                        <span className="text-fg-3">—</span>
                      )}
                    </td>
                    <td className={cn(usageTable.td, usageTable.denseCell)}>
                      {ultrafast?.available && ultrafast.ratio != null ? (
                        <strong
                          title={
                            ultrafast.tok_s != null
                              ? `${ultrafast.tok_s.toFixed(1)} tok/s`
                              : undefined
                          }
                          className="font-semibold text-fg-1"
                        >
                          {ultrafast.ratio.toFixed(2)}×
                        </strong>
                      ) : (
                        <span className="text-fg-3">—</span>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </RadarCardShell>
  );
}
