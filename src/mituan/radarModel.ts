import type { Pool } from "./types";
import {
  parseRadarCurve,
  parseRadarEffort,
  parseRadarIq,
  parseRadarMode,
  parseRadarReset,
  parseRadarSpeed,
  type RadarCurveData,
  type RadarCurvePoint,
  type RadarEffortData,
  type RadarEffortModel,
  type RadarIqData,
  type RadarIqRow,
  type RadarModeData,
  type RadarModeRow,
  type RadarResetData,
  type RadarResetRange,
  type RadarSpeedData,
  type RadarSpeedItem,
} from "./radarSchemas";

export {
  parseRadarCurve,
  parseRadarEffort,
  parseRadarIq,
  parseRadarMode,
  parseRadarReset,
  parseRadarSpeed,
  type RadarCurveData,
  type RadarCurvePoint,
  type RadarEffortData,
  type RadarEffortModel,
  type RadarIqData,
  type RadarIqRow,
  type RadarModeData,
  type RadarModeRow,
  type RadarResetData,
  type RadarResetRange,
  type RadarSpeedData,
  type RadarSpeedItem,
};

export const RADAR_SITE_NAME = "codexradar.com";
export const RADAR_SITE_URL = "https://codexradar.com/";
export const RESET_SITE_NAME = "codex-reset.com";
export const RESET_SITE_URL = "https://codex-reset.com/";

export type RadarTab = "overview" | "iq" | "speed" | "effort" | "reset";
export const RADAR_TABS: readonly RadarTab[] = [
  "overview",
  "iq",
  "speed",
  "effort",
  "reset",
];

export const RADAR_TAB_LABELS: Record<RadarTab, string> = {
  overview: "速览",
  iq: "模型智商",
  speed: "模型速度",
  effort: "档位选择",
  reset: "重置预告",
};

export type RadarSectionName = "iq" | "speed" | "effort" | "mode" | "reset";

export interface RadarSnapshot<T> {
  data: T;
  fetchedAt: number;
  stale: boolean;
}

export const RADAR_REFRESH_MS: Record<RadarSectionName | "curve", number> = {
  speed: 30_000,
  curve: 60_000,
  iq: 300_000,
  effort: 300_000,
  mode: 300_000,
  reset: 300_000,
};

export const EFFORT_LEVELS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export const EFFORT_CN_LABELS: Record<string, string> = {
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "极高",
  ultra: "极限",
};

export type IqMetric = "total" | "combined" | "pompeii" | "pelican" | "candy";

export const IQ_METRICS: readonly { value: IqMetric; label: string }[] = [
  { value: "total", label: "总分" },
  { value: "combined", label: "秦始皇" },
  { value: "pompeii", label: "庞贝" },
  { value: "pelican", label: "鹈鹕" },
  { value: "candy", label: "糖果" },
];

export type ParetoAxis = "minutes" | "cost" | "index";

export type ActivePoolScope =
  | { kind: "no_pools"; models: Set<string>; poolTitles: string[] }
  | { kind: "all_paused"; models: Set<string>; poolTitles: string[] }
  | { kind: "empty_models"; models: Set<string>; poolTitles: string[] }
  | { kind: "ready"; models: Set<string>; poolTitles: string[] };

const INACTIVE_POOL_STATUSES = new Set(["paused", "expired", "cancelled"]);

export function resolveActiveRadarModels(pools: Pool[]): ActivePoolScope {
  if (pools.length === 0) {
    return { kind: "no_pools", models: new Set(), poolTitles: [] };
  }
  const active = pools.filter(
    (pool) => !INACTIVE_POOL_STATUSES.has(pool.status ?? ""),
  );
  if (active.length === 0) {
    return { kind: "all_paused", models: new Set(), poolTitles: [] };
  }
  const models = new Set<string>();
  const poolTitles: string[] = [];
  for (const pool of active) {
    if (pool.title) poolTitles.push(pool.title);
    for (const model of pool.allowed_models ?? []) {
      const trimmed = model.trim();
      if (trimmed) models.add(trimmed);
    }
  }
  if (models.size === 0) {
    return { kind: "empty_models", models, poolTitles };
  }
  return { kind: "ready", models, poolTitles };
}

// ── 北京时间（Asia/Shanghai，24 小时制）与相对时间 ────────────────────────────

const BEIJING_PARTS_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function getBeijingParts(unixSeconds: number): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} | null {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return null;
  const parts = BEIJING_PARTS_FORMATTER.formatToParts(
    new Date(unixSeconds * 1000),
  );
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  if (!map.year || !map.month || !map.day || !map.hour || !map.minute) {
    return null;
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour,
    minute: map.minute,
    second: map.second ?? "00",
  };
}

export function formatBeijingFullDateTime(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function formatRelativeUpdatedLabel(
  fetchedAtSeconds: number,
  nowSeconds: number,
): string {
  if (!Number.isFinite(fetchedAtSeconds) || fetchedAtSeconds <= 0) return "";
  const diffMinutes = Math.max(
    0,
    Math.floor((nowSeconds - fetchedAtSeconds) / 60),
  );
  if (diffMinutes < 1) return "刚刚更新";
  if (diffMinutes < 60) return `${diffMinutes} 分钟前更新`;
  const hours = Math.floor(diffMinutes / 60);
  if (hours < 24) return `${hours} 小时前更新`;
  return `${Math.floor(hours / 24)} 天前更新`;
}

export function formatBeijingHumanTime(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  return `${Number(parts.month)} 月 ${Number(parts.day)} 日 ${parts.hour}:${parts.minute}`;
}

export function formatBeijingStamp(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function formatBeijingHourMinute(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  return `${parts.hour}:${parts.minute}`;
}

export function formatBeijingMonthDay(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  return `${Number(parts.month)}/${Number(parts.day)}`;
}

export function beijingDayKey(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return String(unixSeconds);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function formatCountdownText(
  endAtSeconds: number,
  nowSeconds: number,
): string {
  const remain = Math.floor(endAtSeconds - nowSeconds);
  if (remain <= 0) return "已到截止时间";
  if (remain < 60) return "还有不到 1 分钟";
  const totalMinutes = Math.floor(remain / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `还有 ${minutes} 分`;
  if (minutes === 0) return `还有 ${hours} 小时`;
  return `还有 ${hours} 小时 ${minutes} 分`;
}

export function formatDays(days: number): string {
  const rounded = Math.round(days * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

export function formatPercentRange(range?: RadarResetRange | null): string {
  if (
    !range ||
    !Number.isFinite(range.lower) ||
    !Number.isFinite(range.upper)
  ) {
    return "";
  }
  return `${Math.round(range.lower * 100)}%–${Math.round(range.upper * 100)}%`;
}

export function formatBeijingMonthDayCn(
  unixSeconds: number,
  referenceNowSeconds?: number,
): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  const refParts =
    referenceNowSeconds != null ? getBeijingParts(referenceNowSeconds) : null;
  const month = Number(parts.month);
  const day = Number(parts.day);
  if (refParts && refParts.year !== parts.year) {
    return `${parts.year} 年 ${month} 月 ${day} 日`;
  }
  return `${month} 月 ${day} 日`;
}

export type ResetAlertStatusKind =
  | "none"
  | "active"
  | "expired"
  | "confirmed"
  | "unknown";

export interface ResetStripSummary {
  statusKind: ResetAlertStatusKind;
  badgeLabel: string;
  badgeTone: "warning" | "success" | "outline";
  headline: string;
  countdown: string | null;
  commitmentFloorPercent: number | null;
  commitmentText: string | null;
  probabilityText: string;
  waitingText: string | null;
  comparisonText: string | null;
  historyCountText: string | null;
  quote: {
    zh: string | null;
    en: string;
    url: string;
  } | null;
}

export function summarizeResetForecast(
  reset: RadarResetData,
  nowSeconds: number,
): ResetStripSummary {
  const alert = reset.alert;
  const endAt =
    alert?.window?.end_at != null && alert.window.end_at > 0
      ? alert.window.end_at
      : null;
  const rawCommitment = reset.probabilities.commitment_floor_percent;
  const hasCommitmentValue =
    rawCommitment != null && Number.isFinite(rawCommitment);

  let statusKind: ResetAlertStatusKind = "none";
  let badgeLabel = "暂无预告";
  let badgeTone: ResetStripSummary["badgeTone"] = "outline";
  let headline = "暂无预告";
  let countdown: string | null = null;

  if (alert != null) {
    if (alert.kind === "watch" && alert.state === "active") {
      if (endAt != null && endAt <= nowSeconds) {
        statusKind = "expired";
        badgeLabel = "预告已过期";
        badgeTone = "outline";
        headline = `预告已过期 · 原截止时间 北京时间 ${formatBeijingHumanTime(endAt)}`;
      } else {
        statusKind = "active";
        badgeLabel = "预告进行中";
        badgeTone = "warning";
        const verb = hasCommitmentValue ? "Tibo 承诺重置" : "Tibo 预告重置";
        if (endAt != null) {
          headline = `${verb} · 北京时间 ${formatBeijingHumanTime(endAt)} 前`;
          countdown = formatCountdownText(endAt, nowSeconds);
        } else {
          headline = verb;
        }
      }
    } else if (alert.kind === "watch" && alert.state === "expired") {
      statusKind = "expired";
      badgeLabel = "预告已过期";
      badgeTone = "outline";
      headline =
        endAt != null
          ? `预告已过期 · 原截止时间 北京时间 ${formatBeijingHumanTime(endAt)}`
          : "预告已过期";
    } else if (alert.kind === "reset" && alert.state === "confirmed") {
      statusKind = "confirmed";
      badgeLabel = "源站已确认重置";
      badgeTone = "success";
      headline =
        "源站已确认重置（社区重置记录，米团额度以本机账本与重置通知为准）";
    } else {
      statusKind = "unknown";
      badgeLabel = "状态待确认";
      badgeTone = "outline";
      headline = "状态待确认";
      countdown = null;
    }
  }

  const p24 = Math.round(reset.probabilities.rounded_24h);
  const r24 = formatPercentRange(reset.probabilities.range_24h);
  const p48 = Math.round(reset.probabilities.rounded_48h);
  const r48 = formatPercentRange(reset.probabilities.range_48h);

  const commitmentFloorPercent =
    hasCommitmentValue && statusKind === "active"
      ? Math.round(rawCommitment!)
      : null;
  const commitmentText =
    commitmentFloorPercent != null
      ? `按这次承诺，截止时间前重置的概率不低于 ${commitmentFloorPercent}%`
      : null;

  let probabilityText: string;
  if (commitmentText != null) {
    probabilityText = `只按历史间隔估算，不考虑这次预告：24 小时 ${p24}%，48 小时 ${p48}%`;
  } else {
    const part24 = r24
      ? `未来 24 小时重置概率 ${p24}%（区间 ${r24}）`
      : `未来 24 小时重置概率 ${p24}%`;
    const part48 = r48 ? `48 小时 ${p48}%（区间 ${r48}）` : `48 小时 ${p48}%`;
    probabilityText = `${part24}，${part48}`;
  }

  let waitingText: string | null = null;
  if (
    reset.waiting_days != null &&
    Number.isFinite(reset.waiting_days) &&
    reset.pace_days != null &&
    Number.isFinite(reset.pace_days)
  ) {
    waitingText = `已经等了 ${formatDays(reset.waiting_days)} 天，近期大约每 ${formatDays(reset.pace_days)} 天重置一次`;
  } else if (
    reset.waiting_days != null &&
    Number.isFinite(reset.waiting_days)
  ) {
    waitingText = `距离上次重置已经等了 ${formatDays(reset.waiting_days)} 天`;
  }

  let comparisonText: string | null = null;
  const cmp = reset.wait_comparison;
  if (
    cmp &&
    cmp.sample != null &&
    cmp.sample > 0 &&
    cmp.median_days != null &&
    Number.isFinite(cmp.median_days)
  ) {
    comparisonText = `和最近几次相比：最近 ${cmp.sample} 次间隔的中位数是 ${formatDays(cmp.median_days)} 天`;
  } else if (
    cmp &&
    cmp.median_days != null &&
    Number.isFinite(cmp.median_days)
  ) {
    comparisonText = `近期样本间隔中位数是 ${formatDays(cmp.median_days)} 天`;
  }

  let historyCountText: string | null = null;
  if (reset.history) {
    const { coverage_start, global, banked, times } = reset.history;
    const total = global + banked || times.length;
    if (total > 0) {
      if (coverage_start != null && coverage_start > 0) {
        const startLabel = formatBeijingMonthDayCn(coverage_start, nowSeconds);
        historyCountText = `${startLabel}以来 ${total} 次（全局 ${global}、备用 ${banked}）`;
      } else {
        historyCountText = `统计期内 ${total} 次（全局 ${global}、备用 ${banked}）`;
      }
    }
  }

  let quote: ResetStripSummary["quote"] = null;
  if (alert && alert.summary.trim()) {
    const zh =
      alert.translation_status === "translated" &&
      alert.localized_summary &&
      alert.localized_summary.trim().length > 0
        ? alert.localized_summary.trim()
        : null;
    quote = { zh, en: alert.summary.trim(), url: alert.url };
  }

  return {
    statusKind,
    badgeLabel,
    badgeTone,
    headline,
    countdown,
    commitmentFloorPercent,
    commitmentText,
    probabilityText,
    waitingText,
    comparisonText,
    historyCountText,
    quote,
  };
}

export const RESET_HOURLY_MIN_SAMPLE = 10;

export function computeBeijingHourlyDistribution(
  times: readonly number[],
  coverageStart?: number | null,
): {
  sampleCount: number;
  sufficient: boolean;
  hours: number[];
  peakHours: number[];
} {
  const hours = Array.from({ length: 24 }, () => 0);
  const minTs =
    coverageStart != null && Number.isFinite(coverageStart) && coverageStart > 0
      ? coverageStart
      : null;
  let valid = 0;
  for (const ts of times) {
    if (minTs != null && ts < minTs) continue;
    const parts = getBeijingParts(ts);
    if (!parts) continue;
    const h = Number(parts.hour);
    if (h >= 0 && h < 24) {
      hours[h] += 1;
      valid += 1;
    }
  }
  const maxCount = Math.max(0, ...hours);
  const peakHours =
    maxCount > 0
      ? hours.flatMap((count, hr) => (count === maxCount ? [hr] : []))
      : [];
  return {
    sampleCount: valid,
    sufficient: valid >= RESET_HOURLY_MIN_SAMPLE,
    hours,
    peakHours,
  };
}

export interface ResetWaitDetail {
  lastResetText: string | null;
  waitingDaysText: string | null;
  paceDaysText: string | null;
  paceScopeText: string;
  verdictLabel: "偏长" | "偏短" | "接近中位数" | null;
  comparisonSentence: string | null;
  leadSentence: string;
}

export function describeResetWaitDetail(
  reset: RadarResetData,
  referenceNowSeconds?: number,
): ResetWaitDetail {
  const lastResetText =
    reset.last_reset_at != null && reset.last_reset_at > 0
      ? `北京时间 ${formatBeijingHumanTime(reset.last_reset_at)}`
      : null;
  const waitingDaysText =
    reset.waiting_days != null && Number.isFinite(reset.waiting_days)
      ? `${formatDays(reset.waiting_days)} 天`
      : null;
  const paceDaysText =
    reset.pace_days != null && Number.isFinite(reset.pace_days)
      ? `约每 ${formatDays(reset.pace_days)} 天一次`
      : null;

  const coverageStart = reset.history?.coverage_start;
  const paceScopeText =
    coverageStart != null && coverageStart > 0
      ? `${formatBeijingMonthDayCn(coverageStart, referenceNowSeconds)}以来的平均间隔`
      : "近期记录的平均间隔";

  const cmp = reset.wait_comparison;
  let verdictLabel: ResetWaitDetail["verdictLabel"] = null;
  if (
    reset.waiting_days != null &&
    Number.isFinite(reset.waiting_days) &&
    cmp?.median_days != null &&
    Number.isFinite(cmp.median_days)
  ) {
    const diff = reset.waiting_days - cmp.median_days;
    if (diff > 0.35) verdictLabel = "偏长";
    else if (diff < -0.35) verdictLabel = "偏短";
    else verdictLabel = "接近中位数";
  } else if (cmp?.shorter_share != null && Number.isFinite(cmp.shorter_share)) {
    if (cmp.shorter_share >= 0.6) verdictLabel = "偏长";
    else if (cmp.shorter_share <= 0.4) verdictLabel = "偏短";
    else verdictLabel = "接近中位数";
  }

  let comparisonSentence: string | null = null;
  if (
    cmp &&
    cmp.sample != null &&
    cmp.sample > 0 &&
    cmp.median_days != null &&
    Number.isFinite(cmp.median_days)
  ) {
    const extras: string[] = [];
    if (cmp.mean_days != null && Number.isFinite(cmp.mean_days)) {
      extras.push(`平均 ${formatDays(cmp.mean_days)} 天`);
    }
    if (cmp.longest_days != null && Number.isFinite(cmp.longest_days)) {
      extras.push(`最长 ${formatDays(cmp.longest_days)} 天`);
    }
    const extraClause = extras.length > 0 ? `（${extras.join("，")}）` : "";
    const verdictClause =
      verdictLabel === "偏长"
        ? "，和最近几次相比当前等待偏长"
        : verdictLabel === "偏短"
          ? "，和最近几次相比当前等待偏短"
          : verdictLabel === "接近中位数"
            ? "，和最近几次相比当前等待接近中位数"
            : "";
    comparisonSentence = `最近 ${cmp.sample} 次间隔的中位数是 ${formatDays(cmp.median_days)} 天${extraClause}${verdictClause}。`;
  }

  const leadParts: string[] = [];
  if (lastResetText) leadParts.push(`上次重置在${lastResetText}`);
  if (waitingDaysText) leadParts.push(`至今已经等了 ${waitingDaysText}`);
  if (paceDaysText)
    leadParts.push(`近期大约每 ${formatDays(reset.pace_days!)} 天重置一次`);
  const leadSentence =
    leadParts.length > 0
      ? `${leadParts.join("，")}。`
      : "当前暂无上次重置时间与等待天数统计。";

  return {
    lastResetText,
    waitingDaysText,
    paceDaysText,
    paceScopeText,
    verdictLabel,
    comparisonSentence,
    leadSentence,
  };
}

export interface ResetCalendarEvent {
  at: number;
  timeLabel: string;
}

export interface ResetCalendarDay {
  day: number;
  dateKey: string;
  beforeCoverageStart: boolean;
  events: ResetCalendarEvent[];
}

export interface ResetCalendarMonth {
  key: string;
  label: string;
  year: number;
  month: number;
  firstWeekdayMonday0: number;
  days: ResetCalendarDay[];
}

export function buildBeijingResetCalendar(
  history: NonNullable<RadarResetData["history"]>,
  referenceEndSeconds?: number,
): {
  months: ResetCalendarMonth[];
  coverageStartDateKey: string | null;
} {
  const startTs =
    history.coverage_start != null && history.coverage_start > 0
      ? history.coverage_start
      : null;
  const startParts = startTs != null ? getBeijingParts(startTs) : null;
  const coverageStartDateKey = startParts
    ? `${startParts.year}-${startParts.month}-${startParts.day}`
    : null;

  const eventsByDate = new Map<string, ResetCalendarEvent[]>();
  const validTimestamps: number[] = [];
  for (const at of history.times) {
    if (startTs != null && at < startTs) continue;
    const parts = getBeijingParts(at);
    if (!parts) continue;
    validTimestamps.push(at);
    const dateKey = `${parts.year}-${parts.month}-${parts.day}`;
    const list = eventsByDate.get(dateKey) ?? [];
    list.push({
      at,
      timeLabel: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`,
    });
    eventsByDate.set(dateKey, list);
  }

  const buildSingleMonth = (
    year: number,
    month: number,
  ): ResetCalendarMonth => {
    const monthStr = String(month).padStart(2, "0");
    const key = `${year}-${monthStr}`;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const firstWeekdayMonday0 =
      (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
    const days: ResetCalendarDay[] = [];
    for (let d = 1; d <= daysInMonth; d += 1) {
      const dayStr = String(d).padStart(2, "0");
      const dateKey = `${year}-${monthStr}-${dayStr}`;
      days.push({
        day: d,
        dateKey,
        beforeCoverageStart:
          coverageStartDateKey != null && dateKey < coverageStartDateKey,
        events: eventsByDate.get(dateKey) ?? [],
      });
    }
    return {
      key,
      label: `${year} 年 ${month} 月`,
      year,
      month,
      firstWeekdayMonday0,
      days,
    };
  };

  if (startParts) {
    const startYear = Number(startParts.year);
    const startMonth = Number(startParts.month);
    const maxTs = Math.max(
      startTs!,
      ...validTimestamps,
      referenceEndSeconds && referenceEndSeconds > startTs!
        ? referenceEndSeconds
        : startTs!,
    );
    const endParts = getBeijingParts(maxTs) ?? startParts;
    const endYear = Number(endParts.year);
    const endMonth = Number(endParts.month);
    const months: ResetCalendarMonth[] = [];
    let y = startYear;
    let m = startMonth;
    while (
      (y < endYear || (y === endYear && m <= endMonth)) &&
      months.length < 18
    ) {
      months.push(buildSingleMonth(y, m));
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }
    return { months, coverageStartDateKey };
  }

  // 未提供统计起点时，绝不用第一条记录冒充起点，仅渲染实际含记录的月份
  const distinctMonths = [
    ...new Set([...eventsByDate.keys()].map((dateKey) => dateKey.slice(0, 7))),
  ].sort();
  const months = distinctMonths.map((ym) => {
    const [yStr, mStr] = ym.split("-");
    return buildSingleMonth(Number(yStr), Number(mStr));
  });
  return { months, coverageStartDateKey: null };
}

// ── 智商矩阵、帕累托与统计换算 ───────────────────────────────────────────────

export function getIqMetricValue(row: RadarIqRow, metric: IqMetric): number {
  switch (metric) {
    case "combined":
      return row.combined;
    case "pompeii":
      return row.pompeii;
    case "pelican":
      return row.pelican;
    case "candy":
      return row.candy ? 1 : 0;
    default:
      return row.total;
  }
}

export function getIqMetricMax(data: RadarIqData, metric: IqMetric): number {
  if (metric === "total") return data.score_max;
  if (metric === "candy") return 1;
  return 100;
}

export function pickBestEffortRow(
  rows: RadarIqRow[],
  model: string,
  metric: IqMetric = "total",
): RadarIqRow | undefined {
  let best: RadarIqRow | undefined;
  for (const candidate of rows) {
    if (candidate.model !== model) continue;
    if (!best) {
      best = candidate;
      continue;
    }
    const val = getIqMetricValue(candidate, metric);
    const bestVal = getIqMetricValue(best, metric);
    if (
      val > bestVal ||
      (val === bestVal && candidate.cost_usd < best.cost_usd) ||
      (val === bestVal &&
        candidate.cost_usd === best.cost_usd &&
        candidate.minutes < best.minutes)
    ) {
      best = candidate;
    }
  }
  return best;
}

export interface RankedModelIq {
  model: string;
  bestRow: RadarIqRow;
  averageTotal: number;
}

export function rankModelsByBestIq(
  rows: RadarIqRow[],
  allowedModels: Iterable<string>,
): RankedModelIq[] {
  const result: RankedModelIq[] = [];
  for (const model of allowedModels) {
    const modelRows = rows.filter((r) => r.model === model);
    if (modelRows.length === 0) continue;
    const bestRow = pickBestEffortRow(modelRows, model, "total");
    if (!bestRow) continue;
    const sum = modelRows.reduce((acc, r) => acc + r.total, 0);
    result.push({ model, bestRow, averageTotal: sum / modelRows.length });
  }
  return result.sort(
    (a, b) =>
      b.bestRow.total - a.bestRow.total ||
      b.averageTotal - a.averageTotal ||
      a.bestRow.cost_usd - b.bestRow.cost_usd,
  );
}

export function computeHeatLevel(
  value: number,
  min: number,
  max: number,
): 1 | 2 | 3 | 4 {
  if (max <= min) return 4;
  const ratio = Math.max(0, Math.min(1, (value - min) / (max - min)));
  if (ratio < 0.25) return 1;
  if (ratio < 0.5) return 2;
  if (ratio < 0.78) return 3;
  return 4;
}

export function buildCodexEffortConfig(model: string, effort: string): string {
  return `model = "${model}"\nmodel_reasoning_effort = "${effort}"`;
}

export function computePerTask(row: RadarIqRow): {
  costUsd: number;
  minutes: number;
} {
  return { costUsd: row.cost_usd / 4, minutes: row.minutes / 4 };
}

export function computeParetoX(row: RadarIqRow, axis: ParetoAxis): number {
  const each = computePerTask(row);
  if (axis === "minutes") return each.minutes;
  if (axis === "cost") return each.costUsd;
  return each.costUsd * (each.minutes / 10) ** 2;
}

export function computeParetoFrontier(
  rows: RadarIqRow[],
  axis: ParetoAxis,
): RadarIqRow[] {
  return rows.filter((candidate) => {
    const cx = computeParetoX(candidate, axis);
    return !rows.some((other) => {
      if (other === candidate) return false;
      const ox = computeParetoX(other, axis);
      return (
        ox <= cx &&
        other.total >= candidate.total &&
        (ox < cx || other.total > candidate.total)
      );
    });
  });
}

export function computeLogTicks(min: number, max: number): number[] {
  if (
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    min <= 0 ||
    max <= min
  ) {
    return [];
  }
  const lowExp = Math.floor(Math.log10(min));
  const highExp = Math.ceil(Math.log10(max));
  const multipliers = highExp - lowExp >= 4 ? [1] : [1, 2, 5];
  const ticks: number[] = [];
  for (let exp = lowExp; exp <= highExp; exp++) {
    const base = 10 ** exp;
    for (const m of multipliers) {
      const val = Number((m * base).toPrecision(10));
      if (val >= min && val <= max) ticks.push(val);
    }
  }
  if (ticks.length >= 2) return ticks;
  for (let digits = 2; digits <= 5; digits++) {
    const scale = 10 ** (digits - 1 - Math.floor(Math.log10(min)));
    const start = Math.ceil(min * scale - 1e-9) / scale;
    const end = Math.floor(max * scale + 1e-9) / scale;
    if (end > start) {
      return [
        Number(start.toPrecision(digits)),
        Number(end.toPrecision(digits)),
      ];
    }
  }
  return [];
}

export function formatUsdEstimate(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "0.00";
  if (usd >= 0.01) return usd.toFixed(2);
  const digits = Math.min(6, Math.max(2, -Math.floor(Math.log10(usd)) + 1));
  return usd.toFixed(digits);
}

export interface KnownEffortShare {
  effort: string;
  requests: number;
  share: number;
  tok_s: number | null;
}

export function computeKnownEffortShares(model: RadarEffortModel): {
  identifiedRequests: number;
  shares: KnownEffortShare[];
} {
  const known = model.efforts.filter(
    (e) => EFFORT_LEVELS.includes(e.effort as EffortLevel) && e.requests > 0,
  );
  const identifiedRequests = known.reduce((sum, e) => sum + e.requests, 0);
  const shares = [...known]
    .sort((a, b) => b.requests - a.requests)
    .map((e) => ({
      effort: e.effort,
      requests: e.requests,
      share: identifiedRequests > 0 ? e.requests / identifiedRequests : 0,
      tok_s: e.tok_s,
    }));
  return { identifiedRequests, shares };
}

export function summarizeModelModes(
  modeData: RadarModeData,
  model: string,
): {
  standard?: RadarModeRow;
  fast?: RadarModeRow;
  ultrafast?: RadarModeRow;
} {
  const pick = (name: string) =>
    modeData.rows.find((r) => r.model === model && r.mode === name);
  return {
    standard: pick("standard"),
    fast: pick("fast"),
    ultrafast: pick("ultrafast"),
  };
}

export function splitClientRequests(item: RadarSpeedItem): {
  codex: number;
  other: number;
} {
  const codex = (item.sources ?? [])
    .filter((s) => s.source.toLowerCase() === "codex")
    .reduce((sum, s) => sum + s.requests, 0);
  const totalFromSources = (item.sources ?? []).reduce(
    (sum, s) => sum + s.requests,
    0,
  );
  if (totalFromSources === 0) return { codex: 0, other: 0 };
  return { codex, other: Math.max(0, totalFromSources - codex) };
}

export function longestConsecutiveRun(values: (number | null)[]): number {
  let longest = 0;
  let current = 0;
  for (const v of values) {
    if (v != null && Number.isFinite(v)) {
      current += 1;
      if (current > longest) longest = current;
    } else {
      current = 0;
    }
  }
  return longest;
}

export function computeMedianSpeed(
  items: readonly RadarSpeedItem[],
): number | null {
  const speeds = items
    .map((i) => i.tok_s)
    .filter((v): v is number => v != null && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (speeds.length === 0) return null;
  const mid = Math.floor(speeds.length / 2);
  return speeds.length % 2 === 1
    ? speeds[mid]
    : (speeds[mid - 1] + speeds[mid]) / 2;
}

export interface FormattedCurveAxisData {
  points: {
    xKey: string;
    at: number;
    tok_s: number | null;
    label: string;
    tooltipHeading: string;
    isDayChange: boolean;
  }[];
  xTicks: string[];
}

/**
 * 速度曲线仅保留最近 24 小时的数据点；当窗口跨北京时间自然日时，
 * 在换日首个采样点标出 `M/D HH:mm` 并确保换日刻度进入横轴 ticks。
 */
export function buildRecent24hCurveAxis(
  rawPoints: readonly RadarCurvePoint[],
  referenceEndSeconds?: number | null,
): FormattedCurveAxisData {
  if (rawPoints.length === 0) {
    return { points: [], xTicks: [] };
  }
  const sorted = [...rawPoints].sort((a, b) => a.at - b.at);
  const latestPointAt = sorted[sorted.length - 1].at;
  const anchorEnd =
    referenceEndSeconds != null &&
    Number.isFinite(referenceEndSeconds) &&
    referenceEndSeconds >= latestPointAt &&
    referenceEndSeconds - latestPointAt <= 86_400
      ? referenceEndSeconds
      : latestPointAt;
  const cutoff = anchorEnd - 86_400;
  const recent = sorted.filter((pt) => pt.at >= cutoff && pt.at <= anchorEnd);
  if (recent.length === 0) {
    return { points: [], xTicks: [] };
  }

  const firstDay = beijingDayKey(recent[0].at);
  const lastDay = beijingDayKey(recent[recent.length - 1].at);
  const spansMultipleDays = firstDay !== lastDay;

  let prevDay: string | null = null;
  const dayChangeIndices = new Set<number>();
  const points = recent.map((pt, idx) => {
    const day = beijingDayKey(pt.at);
    const isDayChange = prevDay !== null && day !== prevDay;
    if (isDayChange) {
      dayChangeIndices.add(idx);
    }
    prevDay = day;
    const hm = formatBeijingHourMinute(pt.at);
    const md = formatBeijingMonthDay(pt.at);
    const label =
      isDayChange || (spansMultipleDays && idx === 0) ? `${md} ${hm}` : hm;
    return {
      xKey: `${pt.at}-${idx}`,
      at: pt.at,
      tok_s: pt.tok_s,
      label,
      tooltipHeading: `北京时间 ${formatBeijingStamp(pt.at)}`,
      isDayChange,
    };
  });

  const targetTickCount = 6;
  const step = Math.max(1, Math.round((points.length - 1) / targetTickCount));
  const minNeighborDist = Math.max(2, Math.floor(step * 0.72));
  const chosenIndices = new Set<number>();
  for (const dcIdx of dayChangeIndices) {
    chosenIndices.add(dcIdx);
  }
  if (![...chosenIndices].some((idx) => idx < minNeighborDist)) {
    chosenIndices.add(0);
  }
  if (
    ![...chosenIndices].some(
      (idx) => Math.abs(points.length - 1 - idx) < minNeighborDist,
    )
  ) {
    chosenIndices.add(points.length - 1);
  }
  for (let idx = step; idx < points.length - 1; idx += step) {
    const tooClose = [...chosenIndices].some(
      (existing) => Math.abs(existing - idx) < minNeighborDist,
    );
    if (!tooClose) {
      chosenIndices.add(idx);
    }
  }
  const xTicks = [...chosenIndices]
    .sort((a, b) => a - b)
    .map((idx) => points[idx].xKey);

  return { points, xTicks };
}
