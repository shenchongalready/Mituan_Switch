import type { Pool } from "./types";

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

export interface RadarEnvelope<T = unknown> {
  data: T;
  fetched_at: number;
  stale: boolean;
}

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

export interface RadarIqRound {
  id: string;
  current_id?: string | null;
  state: string;
  total: number;
  answered: number;
  graded: number;
  started_at: number;
  completed_at?: number | null;
}

export interface RadarIqModelMeta {
  id: string;
  name: string;
  efforts: string[];
}

export interface RadarIqRow {
  model: string;
  effort: string;
  total: number;
  combined: number;
  pompeii: number;
  pelican: number;
  candy: boolean;
  cost_usd: number;
  minutes: number;
}

export interface RadarIqTrendPoint {
  model: string;
  effort: string;
  score: number;
}

export interface RadarIqTrendBatch {
  id: string;
  started_at: number;
  completed_at?: number | null;
  key: string;
  best: RadarIqTrendPoint[];
}

export interface RadarIqData {
  round: RadarIqRound;
  score_max: number;
  models: RadarIqModelMeta[];
  rows: RadarIqRow[];
  trend: RadarIqTrendBatch[];
}

export interface RadarSpeedSource {
  source: string;
  requests: number;
}

export interface RadarSpeedItem {
  model: string;
  requests: number;
  devices: number;
  low_sample: boolean;
  tok_s: number | null;
  spark?: (number | null)[];
  sources?: RadarSpeedSource[];
}

export interface RadarSpeedData {
  from: number;
  to: number;
  spark_seconds: number;
  items: RadarSpeedItem[];
}

export interface RadarEffortItem {
  effort: string;
  requests: number;
  tok_s: number | null;
}

export interface RadarEffortModel {
  model: string;
  requests: number;
  low_sample: boolean;
  tok_s: number | null;
  efforts: RadarEffortItem[];
}

export interface RadarEffortData {
  from: number;
  to: number;
  requests: number;
  models: RadarEffortModel[];
}

export interface RadarModeRow {
  model: string;
  mode: string;
  available: boolean;
  tok_s: number | null;
  ratio: number | null;
  devices: number;
}

export interface RadarModeData {
  from: number;
  to: number;
  rows: RadarModeRow[];
}

export interface RadarResetRange {
  lower: number;
  upper: number;
}

export interface RadarResetAlert {
  kind: string;
  state: string;
  url: string;
  translation_status: string;
  summary: string;
  localized_summary?: string;
  window?: {
    start_at?: number | null;
    end_at?: number | null;
  } | null;
}

export interface RadarResetData {
  updated_at: number;
  alert: RadarResetAlert | null;
  probabilities: {
    rounded_24h: number;
    range_24h?: RadarResetRange | null;
    rounded_48h: number;
    range_48h?: RadarResetRange | null;
    commitment_floor_percent?: number | null;
  };
  last_reset_at?: number | null;
  waiting_days?: number | null;
  pace_days?: number | null;
  wait_comparison?: {
    sample?: number | null;
    median_days?: number | null;
    mean_days?: number | null;
    longest_days?: number | null;
    shorter_share?: number | null;
  } | null;
  history?: {
    coverage_start?: number | null;
    times: number[];
    global: number;
    banked: number;
  } | null;
}

export type ParetoAxis = "minutes" | "cost" | "index";

export type ActivePoolScope =
  | { kind: "no_pools"; models: Set<string>; poolTitles: string[] }
  | { kind: "all_paused"; models: Set<string>; poolTitles: string[] }
  | { kind: "empty_models"; models: Set<string>; poolTitles: string[] }
  | { kind: "ready"; models: Set<string>; poolTitles: string[] };

const INACTIVE_POOL_STATUSES = new Set(["paused", "expired", "cancelled"]);

/**
 * 只保留成员有效号池白名单里的模型；暂停、已过期、已取消的号池不计入。
 */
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

// ── 北京时间（Asia/Shanghai，24 小时制）──────────────────────────────────────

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

function getBeijingParts(unixSeconds: number): {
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

/** 例："2026-12-19 15:14:51"（悬停提示里的完整北京时间 24 小时制） */
export function formatBeijingFullDateTime(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

/** 与用量统计页一致的相对更新时间文案：刚刚更新 / N 分钟前更新 / N 小时前更新 / N 天前更新 */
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

/** 例："12 月 20 日 08:00"（北京时间 24 小时制） */
export function formatBeijingHumanTime(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  const month = Number(parts.month);
  const day = Number(parts.day);
  return `${month} 月 ${day} 日 ${parts.hour}:${parts.minute}`;
}

/** 例："11-22 18:05"（卡片取数时间与轮次完成时间） */
export function formatBeijingStamp(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** 例："11/20"（趋势图横轴按北京时间标月/日） */
export function formatBeijingMonthDay(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return "—";
  return `${Number(parts.month)}/${Number(parts.day)}`;
}

/** 北京时间自然日唯一键（用于同一天多轮评测只标一次日期） */
export function beijingDayKey(unixSeconds: number): string {
  const parts = getBeijingParts(unixSeconds);
  if (!parts) return String(unixSeconds);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** 例："还有 16 小时 45 分" */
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
  const low = Math.round(range.lower * 100);
  const high = Math.round(range.upper * 100);
  return `${low}%–${high}%`;
}

/** 例："9 月 29 日"（北京时间自然日，跨年时附带年份） */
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

/**
 * 将后端 reset 快照拼成自然中文：
 * - alert 为 null 时才显示"暂无预告"
 * - 严格按后端约定的三种 (kind, state) 组合写文案：
 *   1) watch + active（且截止时间未到或无截止时间）：预告进行中；
 *      仅当 commitment_floor_percent 有值时写"Tibo 承诺重置"，否则写"Tibo 预告重置"
 *   2) watch + expired，或 watch + active 但截止时间已到/已过：预告已过期，停止倒计时，不推断是否已重置
 *   3) reset + confirmed：源站已确认重置，作为重置记录展示，不推断米团额度已到账
 * - 缺失值、未知值或不在表内的组合：显示"状态待确认"，保留原话和链接，不显示倒计时，不写"承诺"
 */
export function summarizeResetForecast(
  reset: RadarResetData,
  nowSeconds: number,
): ResetStripSummary {
  const alert = reset.alert;
  const endAt =
    alert?.window?.end_at != null && alert.window.end_at > 0
      ? alert.window.end_at
      : null;
  const hasCommitment =
    reset.probabilities.commitment_floor_percent != null &&
    Number.isFinite(reset.probabilities.commitment_floor_percent);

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
        const verb = hasCommitment ? "Tibo 承诺重置" : "Tibo 预告重置";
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
  const part24 = r24
    ? `未来 24 小时重置概率 ${p24}%（区间 ${r24}）`
    : `未来 24 小时重置概率 ${p24}%`;
  const part48 = r48 ? `48 小时 ${p48}%（区间 ${r48}）` : `48 小时 ${p48}%`;
  const probabilityText = `${part24}，${part48}`;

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
    quote = {
      zh,
      en: alert.summary.trim(),
      url: alert.url,
    };
  }

  return {
    statusKind,
    badgeLabel,
    badgeTone,
    headline,
    countdown,
    probabilityText,
    waitingText,
    comparisonText,
    historyCountText,
    quote,
  };
}

export const RESET_HOURLY_MIN_SAMPLE = 10;

export function computeBeijingHourlyDistribution(times: readonly number[]): {
  sampleCount: number;
  sufficient: boolean;
  hours: number[];
} {
  const hours = Array.from({ length: 24 }, () => 0);
  let valid = 0;
  for (const ts of times) {
    const parts = getBeijingParts(ts);
    if (!parts) continue;
    const h = Number(parts.hour);
    if (h >= 0 && h < 24) {
      hours[h] += 1;
      valid += 1;
    }
  }
  return {
    sampleCount: valid,
    sufficient: valid >= RESET_HOURLY_MIN_SAMPLE,
    hours,
  };
}

// ── 智商矩阵、帕累托与折线计算 ───────────────────────────────────────────────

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

/**
 * 选出某个模型在指定指标下的最佳档位：分数更高优先；同分取费用更低、耗时更短的一档。
 */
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

/**
 * 按各模型的最高总分从高到低排序（同分时按档位均分与成本决定）。
 */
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
    result.push({
      model,
      bestRow,
      averageTotal: sum / modelRows.length,
    });
  }
  return result.sort(
    (a, b) =>
      b.bestRow.total - a.bestRow.total ||
      b.averageTotal - a.averageTotal ||
      a.bestRow.cost_usd - b.bestRow.cost_usd,
  );
}

/**
 * 映射到设计系统热力图 1..4 档色阶（--heat-1 … --heat-4）。
 */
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

/** 四道题合计费用与耗时换算为单题均摊 */
export function computePerTask(row: RadarIqRow): {
  costUsd: number;
  minutes: number;
} {
  return {
    costUsd: row.cost_usd / 4,
    minutes: row.minutes / 4,
  };
}

export function computeParetoX(row: RadarIqRow, axis: ParetoAxis): number {
  const each = computePerTask(row);
  if (axis === "minutes") return each.minutes;
  if (axis === "cost") return each.costUsd;
  return each.costUsd * (each.minutes / 10) ** 2;
}

/**
 * 帕累托前沿：没有任何其他点在「分数不低于它、成本不高于它且至少一项更优」上压过它。
 */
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

/** 连续非空采样点的最长段长度（至少 4 个连续点才画迷你趋势线，避免散点连成假趋势） */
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

export function buildSparklinePath(
  values: (number | null)[],
  width: number,
  height: number,
): string {
  const valid = values.filter(
    (v): v is number => v != null && Number.isFinite(v),
  );
  if (valid.length === 0 || values.length < 2) return "";
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  const span = max - min;
  const commands: string[] = [];
  let penDown = false;
  values.forEach((v, idx) => {
    if (v == null || !Number.isFinite(v)) {
      penDown = false;
      return;
    }
    const x = (idx / (values.length - 1)) * width;
    const y = span === 0 ? height / 2 : height - ((v - min) / span) * height;
    commands.push(`${penDown ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`);
    penDown = true;
  });
  return commands.join(" ");
}

// ── 运行时数据校验（后端只验外层 envelope，UI 负责校验各板块结构）─────────────

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export function parseRadarIq(raw: unknown): RadarIqData | null {
  if (!isRecord(raw) || !isRecord(raw.round)) return null;
  if (
    typeof raw.score_max !== "number" ||
    !Array.isArray(raw.models) ||
    !Array.isArray(raw.rows)
  ) {
    return null;
  }
  return {
    round: {
      id: String(raw.round.id ?? ""),
      current_id:
        typeof raw.round.current_id === "string" ? raw.round.current_id : null,
      state: String(raw.round.state ?? "published"),
      total: Number(raw.round.total ?? 0),
      answered: Number(raw.round.answered ?? 0),
      graded: Number(raw.round.graded ?? 0),
      started_at: Number(raw.round.started_at ?? 0),
      completed_at:
        typeof raw.round.completed_at === "number"
          ? raw.round.completed_at
          : null,
    },
    score_max: raw.score_max,
    models: raw.models.filter(isRecord).map((m) => ({
      id: String(m.id ?? ""),
      name: String(m.name ?? m.id ?? ""),
      efforts: Array.isArray(m.efforts) ? m.efforts.map(String) : [],
    })),
    rows: raw.rows.filter(isRecord).map((r) => ({
      model: String(r.model ?? ""),
      effort: String(r.effort ?? ""),
      total: Number(r.total ?? 0),
      combined: Number(r.combined ?? 0),
      pompeii: Number(r.pompeii ?? 0),
      pelican: Number(r.pelican ?? 0),
      candy: Boolean(r.candy),
      cost_usd: Number(r.cost_usd ?? 0),
      minutes: Number(r.minutes ?? 0),
    })),
    trend: Array.isArray(raw.trend)
      ? raw.trend.filter(isRecord).map((b) => ({
          id: String(b.id ?? ""),
          started_at: Number(b.started_at ?? 0),
          completed_at:
            typeof b.completed_at === "number" ? b.completed_at : null,
          key: String(b.key ?? ""),
          best: Array.isArray(b.best)
            ? b.best.filter(isRecord).map((p) => ({
                model: String(p.model ?? ""),
                effort: String(p.effort ?? ""),
                score: Number(p.score ?? 0),
              }))
            : [],
        }))
      : [],
  };
}

export function parseRadarSpeed(raw: unknown): RadarSpeedData | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  return {
    from: Number(raw.from ?? 0),
    to: Number(raw.to ?? 0),
    spark_seconds: Number(raw.spark_seconds ?? 60),
    items: raw.items.filter(isRecord).map((item) => ({
      model: String(item.model ?? ""),
      requests: Number(item.requests ?? 0),
      devices: Number(item.devices ?? 0),
      low_sample: Boolean(item.low_sample),
      tok_s: typeof item.tok_s === "number" ? item.tok_s : null,
      spark: Array.isArray(item.spark)
        ? item.spark.map((v) => (typeof v === "number" ? v : null))
        : [],
      sources: Array.isArray(item.sources)
        ? item.sources.filter(isRecord).map((s) => ({
            source: String(s.source ?? ""),
            requests: Number(s.requests ?? 0),
          }))
        : [],
    })),
  };
}

export function parseRadarEffort(raw: unknown): RadarEffortData | null {
  if (!isRecord(raw) || !Array.isArray(raw.models)) return null;
  return {
    from: Number(raw.from ?? 0),
    to: Number(raw.to ?? 0),
    requests: Number(raw.requests ?? 0),
    models: raw.models.filter(isRecord).map((m) => ({
      model: String(m.model ?? ""),
      requests: Number(m.requests ?? 0),
      low_sample: Boolean(m.low_sample),
      tok_s: typeof m.tok_s === "number" ? m.tok_s : null,
      efforts: Array.isArray(m.efforts)
        ? m.efforts.filter(isRecord).map((e) => ({
            effort: String(e.effort ?? ""),
            requests: Number(e.requests ?? 0),
            tok_s: typeof e.tok_s === "number" ? e.tok_s : null,
          }))
        : [],
    })),
  };
}

export function parseRadarMode(raw: unknown): RadarModeData | null {
  if (!isRecord(raw) || !Array.isArray(raw.rows)) return null;
  return {
    from: Number(raw.from ?? 0),
    to: Number(raw.to ?? 0),
    rows: raw.rows.filter(isRecord).map((r) => ({
      model: String(r.model ?? ""),
      mode: String(r.mode ?? ""),
      available: Boolean(r.available),
      tok_s: typeof r.tok_s === "number" ? r.tok_s : null,
      ratio: typeof r.ratio === "number" ? r.ratio : null,
      devices: Number(r.devices ?? 0),
    })),
  };
}

const KNOWN_RESET_ALERT_KINDS = new Set(["watch", "reset"]);
const KNOWN_RESET_ALERT_STATES = new Set(["active", "expired", "confirmed"]);

export function parseRadarReset(raw: unknown): RadarResetData | null {
  if (!isRecord(raw) || !isRecord(raw.probabilities)) return null;
  const probs = raw.probabilities;
  if (
    typeof probs.rounded_24h !== "number" ||
    typeof probs.rounded_48h !== "number"
  ) {
    return null;
  }
  const parseRange = (val: unknown): RadarResetRange | null => {
    if (!isRecord(val)) return null;
    if (typeof val.lower !== "number" || typeof val.upper !== "number") {
      return null;
    }
    return { lower: val.lower, upper: val.upper };
  };
  let alert: RadarResetAlert | null = null;
  if (isRecord(raw.alert)) {
    const win = isRecord(raw.alert.window)
      ? {
          start_at:
            typeof raw.alert.window.start_at === "number"
              ? raw.alert.window.start_at
              : null,
          end_at:
            typeof raw.alert.window.end_at === "number"
              ? raw.alert.window.end_at
              : null,
        }
      : null;
    const rawKind = typeof raw.alert.kind === "string" ? raw.alert.kind : "";
    const rawState = typeof raw.alert.state === "string" ? raw.alert.state : "";
    alert = {
      kind: KNOWN_RESET_ALERT_KINDS.has(rawKind) ? rawKind : "未知",
      state: KNOWN_RESET_ALERT_STATES.has(rawState) ? rawState : "未知",
      url: String(raw.alert.url ?? ""),
      translation_status: String(raw.alert.translation_status ?? ""),
      summary: String(raw.alert.summary ?? ""),
      localized_summary:
        typeof raw.alert.localized_summary === "string"
          ? raw.alert.localized_summary
          : "",
      window: win,
    };
  }
  return {
    updated_at: Number(raw.updated_at ?? 0),
    alert,
    probabilities: {
      rounded_24h: probs.rounded_24h,
      range_24h: parseRange(probs.range_24h),
      rounded_48h: probs.rounded_48h,
      range_48h: parseRange(probs.range_48h),
      commitment_floor_percent:
        typeof probs.commitment_floor_percent === "number"
          ? probs.commitment_floor_percent
          : null,
    },
    last_reset_at:
      typeof raw.last_reset_at === "number" ? raw.last_reset_at : null,
    waiting_days:
      typeof raw.waiting_days === "number" ? raw.waiting_days : null,
    pace_days: typeof raw.pace_days === "number" ? raw.pace_days : null,
    wait_comparison: isRecord(raw.wait_comparison)
      ? {
          sample:
            typeof raw.wait_comparison.sample === "number"
              ? raw.wait_comparison.sample
              : null,
          median_days:
            typeof raw.wait_comparison.median_days === "number"
              ? raw.wait_comparison.median_days
              : null,
          mean_days:
            typeof raw.wait_comparison.mean_days === "number"
              ? raw.wait_comparison.mean_days
              : null,
          longest_days:
            typeof raw.wait_comparison.longest_days === "number"
              ? raw.wait_comparison.longest_days
              : null,
          shorter_share:
            typeof raw.wait_comparison.shorter_share === "number"
              ? raw.wait_comparison.shorter_share
              : null,
        }
      : null,
    history: isRecord(raw.history)
      ? {
          coverage_start:
            typeof raw.history.coverage_start === "number"
              ? raw.history.coverage_start
              : null,
          times: Array.isArray(raw.history.times)
            ? raw.history.times.filter(
                (t): t is number => typeof t === "number",
              )
            : [],
          global: Number(raw.history.global ?? 0),
          banked: Number(raw.history.banked ?? 0),
        }
      : null,
  };
}
