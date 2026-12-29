import type { TFunction } from "i18next";
import type { Settings, UsageData } from "@/types";
import { queryClient } from "@/lib/query/queryClient";
import {
  isValidTimestampMs,
  lineHint,
  tierLine,
  type QuotaDisplay as QuotaDisplayMode,
  type QuotaLine,
} from "@/components/quota/quotaRules";
import { formatSummaryQuotaWithUnit, resolveCurrencyConfig } from "./currency";
import { formatResetTime } from "./errors";
import type { QuotaDisplay } from "./types";

const DISPLAY_MODE_STORAGE_KEY = "mituan-quota-display";

export interface PoolQuotaOptions {
  display?: QuotaDisplayMode;
  t?: TFunction;
  now?: number;
}

export type PoolQuotaLocale = "zh" | "zh-TW" | "en";

export const POOL_QUOTA_TEMPLATES = {
  zh: {
    "quota.percent": "{{value}}%",
    "quota.tierShort": "{{label}} {{value}}%",
    "quota.tierLeft": "{{labelSp}}剩余 {{value}}%",
    "quota.tierUsedUp": "{{labelSp}}已用完",
    "quota.tierUsed": "{{labelSp}}已用 {{value}}%",
    "quota.left": "剩余 {{value}}%",
    "quota.used": "已用 {{value}}%",
    "quota.usedUp": "已用完",
    "subscription.resetsIn": "{{time}}后重置",
  },
  "zh-TW": {
    "quota.percent": "{{value}}%",
    "quota.tierShort": "{{label}} {{value}}%",
    "quota.tierLeft": "{{labelSp}}剩餘 {{value}}%",
    "quota.tierUsedUp": "{{labelSp}}已用完",
    "quota.tierUsed": "{{labelSp}}已用 {{value}}%",
    "quota.left": "剩餘 {{value}}%",
    "quota.used": "已用 {{value}}%",
    "quota.usedUp": "已用完",
    "subscription.resetsIn": "{{time}} 後重設",
  },
  en: {
    "quota.percent": "{{value}}%",
    "quota.tierShort": "{{label}} {{value}}%",
    "quota.tierLeft": "{{label}} {{value}}% left",
    "quota.tierUsedUp": "{{label}} used up",
    "quota.tierUsed": "{{label}} {{value}}% used",
    "quota.left": "{{value}}% left",
    "quota.used": "{{value}}% used",
    "quota.usedUp": "Used up",
    "subscription.resetsIn": "Resets in {{time}}",
  },
} as const;

function detectLanguage(): PoolQuotaLocale {
  const docLang =
    typeof document !== "undefined"
      ? document.documentElement?.lang?.toLowerCase()
      : "";
  let stored = "";
  if (typeof window !== "undefined") {
    try {
      stored = window.localStorage.getItem("language")?.toLowerCase() ?? "";
    } catch {
      // ignore storage read errors
    }
  }
  const lang = stored || docLang || "zh";
  if (lang === "zh-tw" || lang === "zh-hk") return "zh-TW";
  if (lang.startsWith("zh")) return "zh";
  return "en";
}

export function createPoolQuotaTranslator(
  lang: PoolQuotaLocale,
  options?: { strict?: boolean },
): TFunction {
  const dict = POOL_QUOTA_TEMPLATES[lang];
  const fn = (key: string, params?: Record<string, unknown>): string => {
    if (!(key in dict)) {
      if (options?.strict) {
        throw new Error(`Unexpected poolQuota translation key: ${key}`);
      }
      return key;
    }
    const label = String(params?.label ?? "");
    if (lang === "en" && key === "quota.tierUsedUp" && !label) {
      return dict["quota.usedUp"];
    }
    const template = dict[key as keyof typeof dict];
    return template
      .replace(/\{\{(\w+)\}\}/g, (_, token: string) =>
        String(params?.[token] ?? ""),
      )
      .trim();
  };
  return fn as unknown as TFunction;
}

function resolveTranslator(override?: TFunction): TFunction {
  if (override) return override;
  return createPoolQuotaTranslator(detectLanguage());
}

function resolveDisplayMode(override?: QuotaDisplayMode): QuotaDisplayMode {
  if (override === "used" || override === "left") return override;
  const cached = queryClient.getQueryData<Settings>(["settings"]);
  if (cached && "quotaDisplay" in cached) {
    const mode: QuotaDisplayMode =
      cached.quotaDisplay === "used" ? "used" : "left";
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(DISPLAY_MODE_STORAGE_KEY, mode);
      } catch {
        // ignore storage write errors
      }
    }
    return mode;
  }
  if (typeof window !== "undefined") {
    try {
      if (window.localStorage.getItem(DISPLAY_MODE_STORAGE_KEY) === "used") {
        return "used";
      }
    } catch {
      // ignore storage read errors
    }
  }
  return "left";
}

// Cards and tray show subscription-style remaining/used percentages + upstream reset
// countdown via tierLine, while keeping full converted amounts in hover detail.
export function poolQuotaLine(
  data: UsageData,
  options?: PoolQuotaOptions,
): QuotaLine {
  const key = "mituan-pool";
  const unavailable: QuotaLine = {
    key,
    tone: "muted",
    left: -1,
    text: data.invalidMessage || "额度查询失败",
  };
  if (
    !data.isValid ||
    data.used == null ||
    data.total == null ||
    !Number.isFinite(data.used) ||
    !Number.isFinite(data.total) ||
    (data.total > 0 &&
      (data.remaining == null || !Number.isFinite(data.remaining)))
  ) {
    return unavailable;
  }

  let extra: QuotaDisplay & { reset_at?: number };
  try {
    const parsed = JSON.parse(data.extra ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return unavailable;
    }
    extra = parsed as QuotaDisplay & { reset_at?: number };
  } catch {
    return unavailable;
  }

  const currency = resolveCurrencyConfig(extra);
  const format = (n: number) => formatSummaryQuotaWithUnit(n, currency);
  const used = Math.max(0, data.used);
  const total = Math.max(0, data.total);

  if (total <= 0) {
    return {
      key,
      text: "不限额",
      emphasis: "不限额",
      tone: "normal",
      left: Infinity,
      detail: [data.planName, "不限额", "已用 " + format(used)]
        .filter(Boolean)
        .join(" · "),
    };
  }

  // Use the panel's remaining_quota for both display modes, as the account page does.
  const remaining = Math.max(0, data.remaining!);
  const leftPercent =
    remaining <= 0 ? 0 : Math.max(0, Math.min(100, (remaining / total) * 100));
  const utilization = 100 - leftPercent;

  const now = options?.now ?? Date.now();
  const resetSec =
    typeof extra.reset_at === "number" &&
    Number.isFinite(extra.reset_at) &&
    extra.reset_at > 0
      ? extra.reset_at
      : undefined;
  const resetMs = resetSec !== undefined ? resetSec * 1000 : null;
  const hasFutureReset = isValidTimestampMs(resetMs) && resetMs > now;
  const resetsAt = isValidTimestampMs(resetMs)
    ? new Date(resetMs).toISOString()
    : null;
  const resetLabel = hasFutureReset ? formatResetTime(resetSec) : null;

  const t = resolveTranslator(options?.t);
  const display = resolveDisplayMode(options?.display);
  const base = tierLine(
    t,
    {
      name: key,
      utilization,
      resetsAt,
    },
    "",
    {
      display,
      paceDisabled: true,
    },
  );

  const detail = [
    data.planName,
    "剩余 " + format(remaining),
    "总额度 " + format(total),
    "已用 " + format(used),
    resetLabel,
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    ...base,
    detail,
  };
}

export function poolInlineBalance(data: UsageData, options?: PoolQuotaOptions) {
  const t = resolveTranslator(options?.t);
  const now = options?.now ?? Date.now();
  const line = poolQuotaLine(data, { ...options, t, now });
  return {
    text: lineHint(t, line, now),
    emphasis: line.emphasis || line.text,
    className:
      line.tone === "muted"
        ? "text-muted-foreground"
        : line.tone === "danger"
          ? "text-red-500"
          : line.tone === "warning"
            ? "text-amber-500"
            : undefined,
  };
}
