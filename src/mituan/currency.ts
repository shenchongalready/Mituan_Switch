import type { QuotaDisplay } from "./types";

export type CurrencyDisplayType = "USD" | "CNY" | "TOKENS" | "CUSTOM";

export interface CurrencyConfig {
  displayInCurrency: boolean;
  quotaDisplayType: CurrencyDisplayType;
  quotaPerUnit: number;
  usdExchangeRate: number;
  customCurrencySymbol: string;
  customCurrencyExchangeRate: number;
}

export interface CurrencyFormatOptions {
  /** Fraction digits to use when |value| >= 1 */
  digitsLarge?: number;
  /** Fraction digits to use when |value| < 1 */
  digitsSmall?: number;
  /** Whether to abbreviate thousands with k suffix */
  abbreviate?: boolean;
  /** Minimal absolute value to display when rounding would produce zero */
  minimumNonZero?: number;
  /** Use locale-aware compact notation for large values */
  compact?: boolean;
  /** Whether to include the currency/custom symbol */
  showSymbol?: boolean;
  /** Locale used for number formatting */
  locale?: Intl.LocalesArgument | undefined;
}

type ResolvedCurrencyFormatOptions = Omit<
  Required<CurrencyFormatOptions>,
  "locale"
> & {
  locale: Intl.LocalesArgument | undefined;
};

type DisplayMeta =
  | {
      kind: "currency";
      symbol: string;
      currencyCode: string;
      exchangeRate: number;
    }
  | {
      kind: "custom";
      symbol: string;
      exchangeRate: number;
    }
  | {
      kind: "tokens";
      quotaPerUnit: number;
    };

export const DEFAULT_CURRENCY_CONFIG: CurrencyConfig = {
  displayInCurrency: true,
  quotaDisplayType: "USD",
  quotaPerUnit: 500000,
  usdExchangeRate: 1,
  customCurrencySymbol: "¤",
  customCurrencyExchangeRate: 1,
};

const DEFAULT_FORMAT_OPTIONS: ResolvedCurrencyFormatOptions = {
  digitsLarge: 2,
  digitsSmall: 4,
  abbreviate: true,
  minimumNonZero: 0,
  compact: false,
  showSymbol: true,
  locale: undefined,
};

const DISPLAY_TYPE_VALUES = ["USD", "CNY", "TOKENS", "CUSTOM"] as const;
const PANEL_LOCALE = "zh-CN";
const DETAIL_COST_DIGITS = 4;

export function isCurrencyDisplayType(
  value: unknown,
): value is CurrencyDisplayType {
  return (
    typeof value === "string" &&
    DISPLAY_TYPE_VALUES.includes(value as CurrencyDisplayType)
  );
}

export function parseCurrencyDisplayType(
  value: unknown,
  fallback: CurrencyDisplayType = "USD",
): CurrencyDisplayType {
  return isCurrencyDisplayType(value) ? value : fallback;
}

function toFinitePositive(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }
  return fallback;
}

/**
 * Resolve backend `/api/status` display fields into a panel-compatible CurrencyConfig.
 * Returns `null` when the backend has no display config available (offline / older host).
 */
export function resolveCurrencyConfig(
  display?: QuotaDisplay | null,
): CurrencyConfig | null {
  if (!display || typeof display !== "object") return null;

  const hasValidPerUnit =
    typeof display.quota_per_unit === "number" &&
    Number.isFinite(display.quota_per_unit) &&
    display.quota_per_unit > 0;
  const hasValidType = isCurrencyDisplayType(display.quota_display_type);

  if (!hasValidPerUnit && !hasValidType) {
    return null;
  }

  const quotaDisplayType = parseCurrencyDisplayType(
    display.quota_display_type,
    DEFAULT_CURRENCY_CONFIG.quotaDisplayType,
  );

  return {
    displayInCurrency: quotaDisplayType !== "TOKENS",
    quotaDisplayType,
    quotaPerUnit: toFinitePositive(
      display.quota_per_unit,
      DEFAULT_CURRENCY_CONFIG.quotaPerUnit,
    ),
    usdExchangeRate: toFinitePositive(
      display.usd_exchange_rate,
      DEFAULT_CURRENCY_CONFIG.usdExchangeRate,
    ),
    customCurrencySymbol:
      typeof display.custom_currency_symbol === "string" &&
      display.custom_currency_symbol.trim()
        ? display.custom_currency_symbol.trim()
        : DEFAULT_CURRENCY_CONFIG.customCurrencySymbol,
    customCurrencyExchangeRate: toFinitePositive(
      display.custom_currency_exchange_rate,
      DEFAULT_CURRENCY_CONFIG.customCurrencyExchangeRate,
    ),
  };
}

function getDisplayMeta(config: CurrencyConfig): DisplayMeta {
  switch (config.quotaDisplayType) {
    case "CNY":
      return {
        kind: "currency",
        symbol: "¥",
        currencyCode: "CNY",
        exchangeRate: config.usdExchangeRate,
      };
    case "CUSTOM":
      return {
        kind: "custom",
        symbol: config.customCurrencySymbol,
        exchangeRate: config.customCurrencyExchangeRate,
      };
    case "TOKENS":
      return {
        kind: "tokens",
        quotaPerUnit: config.quotaPerUnit,
      };
    case "USD":
    default:
      return {
        kind: "currency",
        symbol: "$",
        currencyCode: "USD",
        exchangeRate: 1,
      };
  }
}

function mergeOptions(
  options?: CurrencyFormatOptions,
): ResolvedCurrencyFormatOptions {
  if (!options) return DEFAULT_FORMAT_OPTIONS;
  return {
    digitsLarge: options.digitsLarge ?? DEFAULT_FORMAT_OPTIONS.digitsLarge,
    digitsSmall: options.digitsSmall ?? DEFAULT_FORMAT_OPTIONS.digitsSmall,
    abbreviate: options.abbreviate ?? DEFAULT_FORMAT_OPTIONS.abbreviate,
    minimumNonZero:
      options.minimumNonZero ?? DEFAULT_FORMAT_OPTIONS.minimumNonZero,
    compact: options.compact ?? DEFAULT_FORMAT_OPTIONS.compact,
    showSymbol: options.showSymbol ?? DEFAULT_FORMAT_OPTIONS.showSymbol,
    locale: options.locale ?? DEFAULT_FORMAT_OPTIONS.locale,
  };
}

function getFractionDigits(
  value: number,
  digitsLarge: number,
  digitsSmall: number,
): number {
  return Math.abs(value) >= 1 ? digitsLarge : digitsSmall;
}

function removeTrailingZeros(str: string): string {
  if (!str.includes(".")) return str;
  return str.replace(/(\.[0-9]*?)0+$/, "$1").replace(/\.$/, "");
}

function formatNumberWithSuffix(
  value: number,
  digitsLarge: number,
  digitsSmall: number,
  abbreviate: boolean,
): string {
  const abs = Math.abs(value);
  if (abbreviate && abs >= 1000) {
    const result = value / 1000;
    return `${removeTrailingZeros(result.toFixed(1))}k`;
  }

  const digits = getFractionDigits(value, digitsLarge, digitsSmall);
  return removeTrailingZeros(value.toFixed(digits));
}

function adjustForMinimum(
  value: number,
  digits: number,
  minimumNonZero: number,
): number {
  if (value === 0) return value;

  const threshold = minimumNonZero > 0 ? minimumNonZero : Math.pow(10, -digits);
  const abs = Math.abs(value);
  if (abs > 0 && abs < threshold) {
    return value > 0 ? threshold : -threshold;
  }
  return value;
}

function formatCurrencyValue(
  value: number,
  options: ResolvedCurrencyFormatOptions,
  meta: DisplayMeta,
): string {
  if (meta.kind === "tokens") {
    if (options.compact) {
      return new Intl.NumberFormat(options.locale, {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(value);
    }
    return formatNumberWithSuffix(
      value,
      options.digitsLarge,
      options.digitsSmall,
      options.abbreviate,
    );
  }

  const digits = getFractionDigits(
    value,
    options.digitsLarge,
    options.digitsSmall,
  );
  const adjustedValue = adjustForMinimum(value, digits, options.minimumNonZero);

  if (meta.kind === "currency") {
    if (!options.showSymbol) {
      return new Intl.NumberFormat(options.locale, {
        notation: options.compact ? "compact" : "standard",
        minimumFractionDigits: 0,
        maximumFractionDigits: options.compact ? 1 : digits,
      }).format(adjustedValue);
    }

    return new Intl.NumberFormat(options.locale, {
      style: "currency",
      currency: meta.currencyCode,
      currencyDisplay: "narrowSymbol",
      notation: options.compact ? "compact" : "standard",
      minimumFractionDigits: 0,
      maximumFractionDigits: options.compact ? 1 : digits,
    }).format(adjustedValue);
  }

  const decimal = new Intl.NumberFormat(options.locale, {
    notation: options.compact ? "compact" : "standard",
    minimumFractionDigits: 0,
    maximumFractionDigits: options.compact ? 1 : digits,
  }).format(adjustedValue);

  return options.showSymbol ? `${meta.symbol} ${decimal}` : decimal;
}

export function isCurrencyDisplayEnabled(config: CurrencyConfig): boolean {
  return getDisplayMeta(config).kind !== "tokens";
}

export function formatCurrencyFromUSD(
  amountUSD: number | null | undefined,
  config: CurrencyConfig,
  options?: CurrencyFormatOptions,
): string {
  if (amountUSD == null || Number.isNaN(amountUSD)) return "-";

  const meta = getDisplayMeta(config);
  const merged = mergeOptions(options);

  if (meta.kind === "tokens") {
    const tokens = amountUSD * config.quotaPerUnit;
    if (merged.compact) {
      return new Intl.NumberFormat(merged.locale, {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(tokens);
    }
    return formatNumberWithSuffix(
      tokens,
      0,
      merged.digitsSmall,
      merged.abbreviate,
    );
  }

  const value = amountUSD * meta.exchangeRate;
  return formatCurrencyValue(value, merged, meta);
}

/**
 * Ported from panel `lib/currency.ts` (`formatQuotaWithCurrency`):
 * converts raw quota units to USD (`quota / config.quotaPerUnit`), then renders
 * in `USD` / `CNY` / `TOKENS` / `CUSTOM`.
 */
export function formatQuotaWithCurrency(
  quota: number | null | undefined,
  config: CurrencyConfig,
  options?: CurrencyFormatOptions,
): string {
  if (quota == null || Number.isNaN(quota)) return "-";

  const amountUSD = quota / config.quotaPerUnit;
  return formatCurrencyFromUSD(amountUSD, config, options);
}

/**
 * Ported from panel `features/mituan/lib/usage.ts` (`padFraction`):
 * pads the formatted amount to fixed fraction digits while keeping currency symbols intact.
 */
export function padFraction(
  text: string,
  digits: number,
  locale: string = PANEL_LOCALE,
): string {
  const mark =
    new Intl.NumberFormat(locale)
      .formatToParts(1.5)
      .find((part) => part.type === "decimal")?.value ?? ".";
  const numbers = [...text.matchAll(/\d(?:[\d.,'\s\u00a0\u202f]*\d)?/gu)];
  const last = numbers.at(-1);
  if (last?.index == null) return text;
  const amount = last[0];
  const at = amount.lastIndexOf(mark);
  const shown = at < 0 ? 0 : amount.length - at - 1;
  if (shown >= digits) return text;
  const padded = (at < 0 ? amount + mark : amount) + "0".repeat(digits - shown);
  return (
    text.slice(0, last.index) + padded + text.slice(last.index + amount.length)
  );
}

/**
 * Ported from panel `features/mituan/lib/time.ts` (`wholePercent`):
 * formats a [0, 1] share without claiming 0% or 100% prematurely.
 */
export function wholePercentFromPercent(percent: number): string {
  if (!Number.isFinite(percent) || percent <= 0) return "0";
  const share = Math.min(1, Math.max(0, percent / 100));
  if (share > 0 && share < 0.01) return "<1";
  if (share < 1 && share > 0.99) return "99";
  return String(Math.round(share * 100));
}

export function formatRawQuotaInteger(quota: number): string {
  return Number.isFinite(quota)
    ? Math.round(quota).toLocaleString(PANEL_LOCALE)
    : "0";
}

/**
 * Summary precision matching panel `PoolCard` and `UsageSummary`:
 * `digitsLarge: 0, digitsSmall: 2, abbreviate: false`.
 * Falls back to raw integer when config is absent.
 */
export function formatSummaryQuota(
  quota: number,
  config: CurrencyConfig | null,
): string {
  if (!config) {
    return formatRawQuotaInteger(quota);
  }
  return formatQuotaWithCurrency(quota, config, {
    digitsLarge: 0,
    digitsSmall: 2,
    abbreviate: false,
    locale: PANEL_LOCALE,
  });
}

/**
 * Same as `formatSummaryQuota`, appending `" 额度单位"` when config is absent.
 */
export function formatSummaryQuotaWithUnit(
  quota: number,
  config: CurrencyConfig | null,
): string {
  if (!config) {
    return `${formatRawQuotaInteger(quota)} 额度单位`;
  }
  return formatSummaryQuota(quota, config);
}

/**
 * Detail precision matching panel `RequestList`:
 * fixed 4 fraction digits (`digitsLarge: 4, digitsSmall: 4, abbreviate: false` + `padFraction`).
 * Falls back to raw integer when config is absent.
 */
export function formatDetailQuota(
  quota: number,
  config: CurrencyConfig | null,
): string {
  if (!config) {
    return formatRawQuotaInteger(quota);
  }
  const text = formatQuotaWithCurrency(quota, config, {
    digitsLarge: DETAIL_COST_DIGITS,
    digitsSmall: DETAIL_COST_DIGITS,
    abbreviate: false,
    locale: PANEL_LOCALE,
  });
  return isCurrencyDisplayEnabled(config)
    ? padFraction(text, DETAIL_COST_DIGITS, PANEL_LOCALE)
    : text;
}

export function formatDetailQuotaWithUnit(
  quota: number,
  config: CurrencyConfig | null,
): string {
  if (!config) {
    return `${formatRawQuotaInteger(quota)} 额度单位`;
  }
  return formatDetailQuota(quota, config);
}
