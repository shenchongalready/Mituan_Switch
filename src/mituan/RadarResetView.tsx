import { useMemo } from "react";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import { HoverTip } from "@/components/ui/hover-tip";
import { cn } from "@/lib/utils";
import { RadarCardShell, RadarExternalLink } from "./RadarCardShell";
import {
  buildBeijingResetCalendar,
  computeBeijingHourlyDistribution,
  describeResetWaitDetail,
  formatBeijingHumanTime,
  formatPercentRange,
  formatRelativeUpdatedLabel,
  summarizeResetForecast,
  type RadarResetData,
  type RadarResetRange,
  type ResetCalendarDay,
} from "./radarModel";
import type { SectionQueryState } from "./useRadarQueries";

interface RadarResetViewProps {
  compact: boolean;
  resetState: SectionQueryState<RadarResetData>;
  onRetry: () => void;
  nowSeconds: number;
  sharedRelativeUpdate: string | null;
}

const WEEKDAY_HEADERS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function ProbabilityBandCard({
  windowLabel,
  roundedPct,
  range,
}: {
  windowLabel: string;
  roundedPct: number;
  range: RadarResetRange | null | undefined;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(roundedPct)));
  const rangeText = formatPercentRange(range);
  const lowerPct =
    range && Number.isFinite(range.lower)
      ? Math.max(0, Math.min(100, Math.round(range.lower * 100)))
      : null;
  const upperPct =
    range && Number.isFinite(range.upper)
      ? Math.max(0, Math.min(100, Math.round(range.upper * 100)))
      : null;

  return (
    <div className="flex flex-col gap-2.5 rounded-control border border-border bg-subtle p-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-body font-medium text-fg-1">{windowLabel}</span>
        {rangeText && (
          <span className="text-caption tabular-nums text-fg-2">
            区间 {rangeText}
          </span>
        )}
      </div>

      <div className="flex items-baseline gap-2">
        <span className="text-metric leading-7 tabular-nums text-fg-1">
          {clamped}%
        </span>
        <span className="text-caption text-fg-3">
          {rangeText
            ? `${windowLabel}重置概率 ${clamped}%（区间 ${rangeText}）`
            : `${windowLabel}重置概率 ${clamped}%`}
        </span>
      </div>

      <div
        aria-hidden="true"
        className="relative h-2.5 w-full overflow-hidden rounded-full bg-subtle"
      >
        {lowerPct != null && upperPct != null && upperPct >= lowerPct && (
          <span
            className="absolute inset-y-0 rounded-full opacity-30"
            style={{
              left: `${lowerPct}%`,
              width: `${Math.max(2, upperPct - lowerPct)}%`,
              backgroundColor: "var(--radar-c1)",
            }}
          />
        )}
        <span
          className="absolute inset-y-0 left-0 rounded-full"
          style={{
            width: `${Math.max(2, clamped)}%`,
            backgroundColor: "var(--radar-c1)",
          }}
        />
      </div>
    </div>
  );
}

function CalendarDayCell({
  cell,
  hasPerEventKind,
}: {
  cell: ResetCalendarDay;
  hasPerEventKind: boolean;
}) {
  if (cell.events.length === 0) {
    return (
      <span
        className={cn(
          "flex h-6 items-center justify-center rounded-[4px] text-badge tabular-nums",
          cell.beforeCoverageStart ? "text-fg-3 opacity-35" : "text-fg-3",
        )}
      >
        {cell.day}
      </span>
    );
  }

  const hasGlobal = cell.events.some((e) => e.kind === "global");
  const hasBanked = cell.events.some((e) => e.kind === "banked");
  const tipLines = cell.events.map((ev) => {
    const tag =
      ev.kind === "global"
        ? "（全局重置）"
        : ev.kind === "banked"
          ? "（备用重置）"
          : "";
    return `北京时间 ${ev.timeLabel}${tag}`;
  });

  const bgStyle =
    hasPerEventKind && hasBanked && !hasGlobal
      ? {
          backgroundColor:
            "color-mix(in srgb, var(--radar-c3) 22%, var(--bg-card))",
          borderColor: "var(--radar-c3)",
          color: "var(--text-1)",
        }
      : {
          backgroundColor:
            "color-mix(in srgb, var(--radar-c1) 24%, var(--bg-card))",
          borderColor: "var(--radar-c1)",
          color: "var(--text-1)",
        };

  return (
    <HoverTip content={tipLines.join(" / ")}>
      <span
        style={bgStyle}
        className="relative flex h-6 cursor-default items-center justify-center rounded-[4px] border font-semibold text-badge tabular-nums"
      >
        {cell.day}
        {cell.events.length > 1 && (
          <span
            aria-hidden="true"
            className="absolute -end-1 -top-1 rounded-full bg-fg-1 px-1 text-[9px] leading-3 text-surface"
          >
            {cell.events.length}
          </span>
        )}
      </span>
    </HoverTip>
  );
}

export function RadarResetView({
  compact,
  resetState,
  onRetry,
  nowSeconds,
  sharedRelativeUpdate,
}: RadarResetViewProps) {
  const { loading, snapshot, error } = resetState;

  const suppressDuplicateRel = useMemo(() => {
    if (!snapshot?.fetchedAt) return sharedRelativeUpdate;
    return (
      formatRelativeUpdatedLabel(snapshot.fetchedAt, nowSeconds) ||
      sharedRelativeUpdate
    );
  }, [snapshot, nowSeconds, sharedRelativeUpdate]);

  if (!snapshot) {
    return (
      <RadarCardShell
        titleId="radar-reset-unavailable-title"
        title="重置预告"
        subtitle="社区源站对下一次额度重置时间、概率与近期等待节奏的统计"
        source="reset"
        loading={loading}
        hasData={false}
        error={
          error ?? {
            title: "重置预告暂时取不到",
            detail: "网关上线预告板块后自动展示，本机 AI 工具使用不受影响。",
          }
        }
        onRetry={onRetry}
        loadingHeightClass="h-[220px]"
      />
    );
  }

  const data = snapshot.data;
  const summary = summarizeResetForecast(data, nowSeconds);
  const waitDetail = describeResetWaitDetail(data);
  const calendar = data.history
    ? buildBeijingResetCalendar(data.history, data.updated_at || nowSeconds)
    : null;
  const hourly = computeBeijingHourlyDistribution(
    data.history?.times ?? [],
    data.history?.coverage_start,
  );
  const maxHourlyCount = Math.max(1, ...hourly.hours);

  const startAt =
    data.alert?.window?.start_at != null && data.alert.window.start_at > 0
      ? data.alert.window.start_at
      : null;
  const endAt =
    data.alert?.window?.end_at != null && data.alert.window.end_at > 0
      ? data.alert.window.end_at
      : null;
  const commitmentFloor = data.probabilities.commitment_floor_percent;

  return (
    <div className="flex flex-col gap-4">
      {/* 1. 预告卡 */}
      <RadarCardShell
        titleId="radar-reset-alert-title"
        title="重置预告"
        subtitle="根据 Tibo 最新动态整理的重置时间窗口与原文记录（北京时间 24 小时制）"
        fetchedAt={snapshot.fetchedAt}
        stale={snapshot.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={sharedRelativeUpdate}
        source="reset"
      >
        <div className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <CardChipBadge
                chip={{
                  key: "reset-status",
                  label: summary.badgeLabel,
                  tone: summary.badgeTone,
                }}
              />
              <span className="text-section font-semibold tabular-nums text-fg-1">
                {summary.headline}
              </span>
              {summary.countdown && (
                <span className="rounded-control border border-border-strong bg-subtle px-2.5 py-0.5 text-caption font-semibold tabular-nums text-fg-1">
                  {summary.countdown}
                </span>
              )}
            </div>

            {summary.quote?.url && (
              <RadarExternalLink
                href={summary.quote.url}
                showIcon
                className="text-caption font-medium text-fg-2"
              >
                查看原帖
              </RadarExternalLink>
            )}
          </div>

          {(startAt != null || endAt != null) && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-caption tabular-nums text-fg-2">
              {startAt != null && (
                <span>
                  预告起点：北京时间 {formatBeijingHumanTime(startAt)}
                </span>
              )}
              {endAt != null && (
                <span>截止时间：北京时间 {formatBeijingHumanTime(endAt)}</span>
              )}
            </div>
          )}

          {summary.quote ? (
            <div className="rounded-control border border-border bg-subtle px-3.5 py-3">
              {summary.quote.zh ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-body text-fg-1">
                    <CardChipBadge
                      chip={{
                        key: "reset-mt",
                        label: "机器翻译",
                        tone: "outline",
                      }}
                    />
                    <span className="font-medium">{summary.quote.zh}</span>
                  </div>
                  <p className="m-0 text-caption leading-relaxed text-fg-3">
                    {summary.quote.en}
                  </p>
                </div>
              ) : (
                <p className="m-0 text-body leading-relaxed text-fg-1">
                  {summary.quote.en}
                </p>
              )}
            </div>
          ) : (
            <p className="m-0 text-body text-fg-2">
              当前源站没有正在跟踪的 Tibo
              重置帖子预告，下方概率与等待节奏按近期重置间隔持续估算。
            </p>
          )}
        </div>
      </RadarCardShell>

      {/* 2. 重置概率 */}
      <RadarCardShell
        titleId="radar-reset-prob-title"
        title="重置概率"
        subtitle="基于当前已等待时长与近期重置间隔分布推算的未来 24 小时 / 48 小时重置概率"
        fetchedAt={snapshot.fetchedAt}
        stale={snapshot.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={suppressDuplicateRel}
        source="reset"
      >
        <div className="flex flex-col gap-3 p-4">
          <div
            className={cn(
              "grid gap-3",
              compact ? "grid-cols-1" : "grid-cols-2",
            )}
          >
            <ProbabilityBandCard
              windowLabel="未来 24 小时"
              roundedPct={data.probabilities.rounded_24h}
              range={data.probabilities.range_24h}
            />
            <ProbabilityBandCard
              windowLabel="未来 48 小时"
              roundedPct={data.probabilities.rounded_48h}
              range={data.probabilities.range_48h}
            />
          </div>

          {commitmentFloor != null &&
            Number.isFinite(commitmentFloor) &&
            summary.statusKind !== "expired" && (
              <p className="m-0 rounded-control border border-border bg-subtle px-3 py-2 text-caption tabular-nums text-fg-2">
                Tibo 发帖承诺概率下限：
                <strong className="ms-1 font-semibold text-fg-1">
                  {Math.round(commitmentFloor)}%
                </strong>
                <span className="ms-1.5 text-fg-3">
                  （由源站根据公开承诺帖单独给出，不覆盖上方按等待间隔统计的 24h
                  / 48h 概率）
                </span>
              </p>
            )}
        </div>
      </RadarCardShell>

      {/* 3. 等待情况 */}
      <RadarCardShell
        titleId="radar-reset-wait-title"
        title="等待情况"
        subtitle="距离上次重置已等待时长、近期平均节奏，以及和最近几次重置间隔的对比"
        fetchedAt={snapshot.fetchedAt}
        stale={snapshot.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={suppressDuplicateRel}
        source="reset"
      >
        <div className="flex flex-col">
          <div
            className={cn(
              "grid divide-border border-b border-border",
              compact
                ? "grid-cols-2 [&>*:nth-child(-n+2)]:border-b [&>*:nth-child(odd)]:border-e"
                : "grid-cols-4 divide-x",
            )}
          >
            <div className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
              <span className="text-caption text-fg-2">上次重置</span>
              <span className="truncate text-body font-semibold tabular-nums text-fg-1">
                {waitDetail.lastResetText ?? "—"}
              </span>
              <span className="text-caption text-fg-3">北京时间 24 小时制</span>
            </div>

            <div className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
              <span className="text-caption text-fg-2">已等待</span>
              <span className="text-metric leading-7 tabular-nums text-fg-1">
                {waitDetail.waitingDaysText ?? "—"}
              </span>
              <span className="text-caption text-fg-3">距最近一次重置</span>
            </div>

            <div className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
              <span className="text-caption text-fg-2">近期节奏</span>
              <span className="text-body font-semibold tabular-nums text-fg-1">
                {waitDetail.paceDaysText ?? "—"}
              </span>
              <span className="text-caption text-fg-3">统计窗口平均周期</span>
            </div>

            <div className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
              <span className="text-caption text-fg-2">和最近几次相比</span>
              <span className="text-body font-semibold tabular-nums text-fg-1">
                {waitDetail.verdictLabel ?? "样本不足"}
              </span>
              <span className="truncate text-caption tabular-nums text-fg-3">
                {data.wait_comparison?.sample != null &&
                data.wait_comparison.median_days != null
                  ? `最近 ${data.wait_comparison.sample} 次中位数 ${data.wait_comparison.median_days.toFixed(1)} 天`
                  : "暂无近期间隔中位数"}
              </span>
            </div>
          </div>

          <p className="m-0 px-4 py-3 text-body leading-relaxed tabular-nums text-fg-2">
            {waitDetail.leadSentence}
            {waitDetail.comparisonSentence
              ? ` ${waitDetail.comparisonSentence}`
              : ""}
          </p>
        </div>
      </RadarCardShell>

      {/* 4. 重置日历 */}
      <RadarCardShell
        titleId="radar-reset-calendar-title"
        title="重置日历"
        subtitle={
          summary.historyCountText
            ? `${summary.historyCountText}（仅绘制统计起点以来的月份，悬停日期可看北京时间具体时刻）`
            : "统计起点以来的每次重置日期记录"
        }
        fetchedAt={snapshot.fetchedAt}
        stale={snapshot.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={suppressDuplicateRel}
        source="reset"
      >
        <div className="flex flex-col gap-3 p-4">
          {data.history && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-subtle px-3 py-2 text-caption tabular-nums text-fg-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-[3px]"
                    style={{ backgroundColor: "var(--radar-c1)" }}
                  />
                  <span>
                    全局重置{" "}
                    <strong className="font-semibold text-fg-1">
                      {data.history.global}
                    </strong>{" "}
                    次
                  </span>
                  <span className="text-fg-3">（刷新周额度周期）</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-[3px]"
                    style={{
                      backgroundColor: calendar?.hasPerEventKind
                        ? "var(--radar-c3)"
                        : "color-mix(in srgb, var(--radar-c1) 45%, var(--bg-subtle))",
                    }}
                  />
                  <span>
                    备用重置{" "}
                    <strong className="font-semibold text-fg-1">
                      {data.history.banked}
                    </strong>{" "}
                    次
                  </span>
                  <span className="text-fg-3">（额外备用恢复次数）</span>
                </span>
              </div>
              {!calendar?.hasPerEventKind && (
                <span className="text-fg-3">
                  源站按窗口汇总两类次数，高亮格为重置发生日
                </span>
              )}
            </div>
          )}

          {!calendar || calendar.months.length === 0 ? (
            <p className="m-0 py-6 text-center text-caption text-fg-3">
              统计期内暂无重置日期记录。
            </p>
          ) : (
            <div
              className={cn(
                "grid gap-3",
                compact
                  ? "grid-cols-2"
                  : calendar.months.length >= 4
                    ? "grid-cols-4"
                    : calendar.months.length === 3
                      ? "grid-cols-3"
                      : "grid-cols-2",
              )}
            >
              {calendar.months.map((month) => (
                <div
                  key={month.key}
                  aria-label={month.label}
                  className="flex flex-col gap-1.5 rounded-control border border-border bg-surface p-2.5"
                >
                  <div className="flex items-center justify-between text-caption font-semibold tabular-nums text-fg-1">
                    <span>{month.label}</span>
                    <span className="font-normal text-fg-3">
                      {month.days.reduce((acc, d) => acc + d.events.length, 0)}{" "}
                      次
                    </span>
                  </div>
                  <div className="grid grid-cols-7 gap-1 text-center text-[10px] text-fg-3">
                    {WEEKDAY_HEADERS.map((w) => (
                      <span key={w}>{w}</span>
                    ))}
                  </div>
                  <div className="grid grid-cols-7 gap-1">
                    {Array.from(
                      { length: month.firstWeekdayMonday0 },
                      (_, idx) => (
                        <span key={`pad-${idx}`} aria-hidden="true" />
                      ),
                    )}
                    {month.days.map((cell) => (
                      <CalendarDayCell
                        key={cell.dateKey}
                        cell={cell}
                        hasPerEventKind={calendar.hasPerEventKind}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </RadarCardShell>

      {/* 5. 一天里的时间分布 */}
      <RadarCardShell
        titleId="radar-reset-hourly-title"
        title="一天里的时间分布"
        subtitle={`按北京时间 00:00–23:59 分小时统计 · 样本 ${hourly.sampleCount} 次`}
        fetchedAt={snapshot.fetchedAt}
        stale={snapshot.stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={suppressDuplicateRel}
        source="reset"
      >
        {!hourly.sufficient ? (
          <p className="m-0 px-4 py-5 text-body text-fg-2">
            当前统计期内仅记录到 {hourly.sampleCount} 次重置（少于 10
            次），样本量较少，暂不绘制按小时分布图。
          </p>
        ) : (
          <div className="flex flex-col gap-3 p-4">
            <p className="m-0 text-caption tabular-nums text-fg-2">
              共统计 {hourly.sampleCount} 次重置时刻
              {hourly.peakHours.length > 0 && (
                <>
                  ，出现最多的北京时间时段为{" "}
                  <strong className="font-semibold text-fg-1">
                    {hourly.peakHours
                      .map((h) => `${String(h).padStart(2, "0")}:00`)
                      .join("、")}
                  </strong>
                </>
              )}
              。
            </p>
            <div
              role="img"
              aria-label={`按北京时间分小时重置次数分布，样本 ${hourly.sampleCount} 次`}
              className="grid grid-cols-12 gap-1.5 sm:grid-cols-24"
              style={{
                gridTemplateColumns: compact
                  ? "repeat(12, minmax(0, 1fr))"
                  : "repeat(24, minmax(0, 1fr))",
              }}
            >
              {hourly.hours.map((count, hr) => {
                const label = String(hr).padStart(2, "0");
                const heightPct =
                  count > 0
                    ? Math.max(16, Math.round((count / maxHourlyCount) * 100))
                    : 4;
                const sharePct = Math.round((count / hourly.sampleCount) * 100);
                return (
                  <HoverTip
                    key={hr}
                    content={`北京时间 ${label}:00–${label}:59 · ${count} 次（${sharePct}%）`}
                  >
                    <div className="flex cursor-default flex-col items-center gap-1">
                      <span className="flex h-3.5 items-center justify-center text-[10px] leading-none tabular-nums text-fg-3">
                        {count > 0 ? count : ""}
                      </span>
                      <div className="flex h-16 w-full items-end rounded-[3px] bg-subtle p-0.5">
                        <span
                          className="block w-full rounded-[2px] transition-all"
                          style={{
                            height: `${heightPct}%`,
                            backgroundColor:
                              count > 0 ? "var(--radar-c1)" : "transparent",
                          }}
                        />
                      </div>
                      <span className="font-mono text-[10px] leading-none tabular-nums text-fg-3">
                        {label}
                      </span>
                    </div>
                  </HoverTip>
                );
              })}
            </div>
          </div>
        )}
      </RadarCardShell>

      {/* 6. 重置对米团额度意味着什么 */}
      <RadarCardShell
        titleId="radar-reset-meaning-title"
        title="重置对米团额度意味着什么"
        source={null}
      >
        <div className="flex flex-col gap-1.5 px-4 py-3.5 text-body leading-relaxed text-fg-2">
          <p className="m-0">
            本页展示的是社区根据 Tibo 公开帖子整理的重置预告与历史规律，
            <strong className="font-semibold text-fg-1">
              这是预告，不一定发生
            </strong>
            ，也不代表你的米团周额度或 5 小时额度此刻已经恢复。
          </p>
          <p className="m-0">
            真的发生重置或备用重置并由米团系统确认后，米团会另行发送通知，并写明为你加回了多少额度；在此之前，请以米团账号页与账本显示的剩余周额度为准。
          </p>
        </div>
      </RadarCardShell>
    </div>
  );
}
