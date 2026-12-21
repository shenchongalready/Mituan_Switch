import type { UsageData } from "@/types";
import type { QuotaLine } from "@/components/quota/quotaRules";
import { resolveCurrencyConfig, formatSummaryQuotaWithUnit } from "./currency";
import { computePoolQuota, formatResetTime } from "./errors";

// Amounts stay in ledger units through IPC. Use the account page's conversion,
// rounding and fallback for both the card and the separate tray webview.
export function poolQuotaLine(data: UsageData): QuotaLine {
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
    (data.total > 0 && data.remaining == null)
  )
    return unavailable;
  let display;
  try {
    display = JSON.parse(data.extra ?? "{}");
  } catch {
    return unavailable;
  }
  const currency = resolveCurrencyConfig(display);
  const quota = computePoolQuota({
    title: data.planName ?? "",
    pool_type: "",
    authorized: true,
    allowed_models: [],
    total_quota: data.total,
    used_quota: data.used,
    remaining_quota: data.remaining,
  });
  const format = (n: number) => formatSummaryQuotaWithUnit(n, currency);
  const amount = quota.unlimited ? "不限额" : format(quota.remaining);
  const text = "剩余 " + amount;
  const reset = formatResetTime(display?.reset_at);
  return {
    key,
    text,
    emphasis: amount,
    tone: quota.tone,
    left: quota.unlimited ? Infinity : quota.leftPercent,
    detail: [
      data.planName,
      text,
      !quota.unlimited && "总额度 " + format(quota.total),
      "已用 " + format(quota.used),
      reset && reset + " 重置",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

export function poolInlineBalance(data: UsageData) {
  const line = poolQuotaLine(data);
  return {
    text: line.detail || line.text,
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
