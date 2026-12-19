import { z } from "zod";

const KNOWN_RESET_ALERT_KINDS = new Set(["watch", "reset"]);
const KNOWN_RESET_ALERT_STATES = new Set(["active", "expired", "confirmed"]);

/**
 * 严格可空字段：允许 undefined 或 null（统一归一为 null），
 * 但若传入了错误类型（如字符串 "12" 代替数字），校验直接失败，绝不静默转成 null 或默认值。
 */
function optionalNullable<T extends z.ZodTypeAny>(schema: T) {
  return schema
    .nullable()
    .optional()
    .transform((v): z.infer<T> | null => (v === undefined ? null : v));
}

/**
 * 校验列表并在单条记录缺失关键字段或类型不符时丢弃该条记录；
 * 若原始字段不是数组，或原始数组非空但全部记录均不合格，则判定整个列表不合格（按板块"取不到"处理）。
 */
function strictFilteredArray<T extends z.ZodTypeAny>(
  itemSchema: T,
  options: { allowAllDropped?: boolean } = {},
) {
  return z.array(z.unknown()).transform((rawItems, ctx): z.infer<T>[] => {
    const valid: z.infer<T>[] = [];
    for (const raw of rawItems) {
      const parsed = itemSchema.safeParse(raw);
      if (parsed.success) {
        valid.push(parsed.data);
      }
    }
    if (!options.allowAllDropped && rawItems.length > 0 && valid.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "all array records failed strict validation",
      });
      return z.NEVER;
    }
    return valid;
  });
}

const finiteNumber = z.number().finite();
const nonEmptyString = z.string().trim().min(1);

/** 可空字符串：空字符串或纯空白按 null 处理，非字符串类型仍然报错 */
const optionalNonEmptyStringOrNull = optionalNullable(z.string()).transform(
  (v): string | null => {
    if (v == null) return null;
    const trimmed = v.trim();
    return trimmed.length > 0 ? trimmed : null;
  },
);

/** 可空正数：0 或负数按 null 处理（界面隐藏对应步长说明），非数字类型仍然报错 */
const optionalPositiveNumberOrNull = optionalNullable(finiteNumber).transform(
  (v): number | null => (v != null && v > 0 ? v : null),
);

export const radarEnvelopeSchema = z.object({
  data: z.unknown(),
  fetched_at: finiteNumber,
  stale: z.boolean(),
});

// ── 1. 模型智商 (iq) ─────────────────────────────────────────────────────────

export const radarIqRoundSchema = z.object({
  id: nonEmptyString,
  current_id: optionalNonEmptyStringOrNull,
  state: nonEmptyString,
  total: finiteNumber,
  answered: finiteNumber,
  graded: finiteNumber,
  started_at: finiteNumber,
  completed_at: optionalNullable(finiteNumber),
});

export const radarIqModelMetaSchema = z
  .object({
    id: nonEmptyString,
    name: nonEmptyString.optional(),
    efforts: optionalNullable(z.array(nonEmptyString)).transform(
      (v) => v ?? [],
    ),
  })
  .transform((m) => ({
    id: m.id,
    name: m.name ?? m.id,
    efforts: m.efforts,
  }));

export const radarIqRowSchema = z.object({
  model: nonEmptyString,
  effort: nonEmptyString,
  total: finiteNumber,
  combined: finiteNumber,
  pompeii: finiteNumber,
  pelican: finiteNumber,
  candy: z.boolean(),
  cost_usd: finiteNumber,
  minutes: finiteNumber,
});

const radarIqTrendBestItemSchema = z.object({
  model: nonEmptyString,
  effort: nonEmptyString,
  score: finiteNumber,
});

export const radarIqTrendBatchSchema = z.object({
  id: nonEmptyString,
  started_at: finiteNumber,
  completed_at: optionalNullable(finiteNumber),
  key: z.string(),
  best: strictFilteredArray(radarIqTrendBestItemSchema),
});

export const radarIqSchema = z.object({
  round: radarIqRoundSchema,
  score_max: finiteNumber.positive(),
  models: strictFilteredArray(radarIqModelMetaSchema),
  rows: strictFilteredArray(radarIqRowSchema),
  trend: optionalNullable(
    strictFilteredArray(radarIqTrendBatchSchema, { allowAllDropped: true }),
  ).transform((v) => v ?? []),
});

export type RadarIqData = z.infer<typeof radarIqSchema>;
export type RadarIqRow = z.infer<typeof radarIqRowSchema>;

// ── 2. 实时速度 (speed) ──────────────────────────────────────────────────────

const radarSpeedSourceSchema = z.object({
  source: nonEmptyString,
  requests: finiteNumber,
});

export const radarSpeedItemSchema = z.object({
  model: nonEmptyString,
  requests: finiteNumber,
  devices: finiteNumber,
  low_sample: z.boolean(),
  tok_s: optionalNullable(finiteNumber),
  spark: optionalNullable(z.array(finiteNumber.nullable())).transform(
    (v) => v ?? [],
  ),
  sources: optionalNullable(
    strictFilteredArray(radarSpeedSourceSchema, { allowAllDropped: true }),
  ).transform((v) => v ?? []),
});

export const radarSpeedSchema = z.object({
  from: finiteNumber,
  to: finiteNumber,
  spark_seconds: optionalPositiveNumberOrNull,
  items: strictFilteredArray(radarSpeedItemSchema),
});

export type RadarSpeedItem = z.infer<typeof radarSpeedItemSchema>;
export type RadarSpeedData = z.infer<typeof radarSpeedSchema>;

// ── 3. 24 小时速度曲线 (curve) ───────────────────────────────────────────────

export const radarCurvePointSchema = z.object({
  at: finiteNumber,
  tok_s: optionalNullable(finiteNumber),
});

export const radarCurveSchema = z.object({
  model: nonEmptyString,
  bucket_seconds: optionalPositiveNumberOrNull,
  points: strictFilteredArray(radarCurvePointSchema),
});

export type RadarCurvePoint = z.infer<typeof radarCurvePointSchema>;
export type RadarCurveData = z.infer<typeof radarCurveSchema>;

// ── 4. 推理档位分布 (effort) ─────────────────────────────────────────────────

const radarEffortEntrySchema = z.object({
  effort: nonEmptyString,
  requests: finiteNumber,
  tok_s: optionalNullable(finiteNumber),
});

export const radarEffortModelSchema = z.object({
  model: nonEmptyString,
  requests: finiteNumber,
  low_sample: z.boolean(),
  tok_s: optionalNullable(finiteNumber),
  efforts: strictFilteredArray(radarEffortEntrySchema),
});

export const radarEffortSchema = z.object({
  from: finiteNumber,
  to: finiteNumber,
  requests: finiteNumber,
  models: strictFilteredArray(radarEffortModelSchema),
});

export type RadarEffortModel = z.infer<typeof radarEffortModelSchema>;
export type RadarEffortData = z.infer<typeof radarEffortSchema>;

// ── 5. 付费模式提速 (mode) ───────────────────────────────────────────────────

export const radarModeRowSchema = z.object({
  model: nonEmptyString,
  mode: nonEmptyString,
  available: z.boolean(),
  tok_s: optionalNullable(finiteNumber),
  ratio: optionalNullable(finiteNumber),
  devices: optionalNullable(finiteNumber),
});

export const radarModeSchema = z.object({
  from: finiteNumber,
  to: finiteNumber,
  rows: strictFilteredArray(radarModeRowSchema),
});

export type RadarModeRow = z.infer<typeof radarModeRowSchema>;
export type RadarModeData = z.infer<typeof radarModeSchema>;

// ── 6. 重置预告 (reset) ──────────────────────────────────────────────────────

const radarResetRangeSchema = z.object({
  lower: finiteNumber,
  upper: finiteNumber,
});

export type RadarResetRange = z.infer<typeof radarResetRangeSchema>;

const radarResetAlertSchema = z
  .object({
    kind: z.unknown().optional(),
    state: z.unknown().optional(),
    url: z.string(),
    translation_status: optionalNullable(z.string()),
    summary: z.string(),
    localized_summary: optionalNullable(z.string()),
    window: optionalNullable(
      z.object({
        start_at: optionalNullable(finiteNumber),
        end_at: optionalNullable(finiteNumber),
      }),
    ),
  })
  .transform((a) => {
    // 不给 kind / state 补默认值：缺失或不在已知集合内的取值统一保留为"未知"
    const rawKind = typeof a.kind === "string" ? a.kind : "";
    const rawState = typeof a.state === "string" ? a.state : "";
    return {
      kind: KNOWN_RESET_ALERT_KINDS.has(rawKind) ? rawKind : "未知",
      state: KNOWN_RESET_ALERT_STATES.has(rawState) ? rawState : "未知",
      url: a.url,
      translation_status: a.translation_status ?? "",
      summary: a.summary,
      localized_summary: a.localized_summary ?? "",
      window: a.window,
    };
  });

export const radarResetSchema = z.object({
  updated_at: finiteNumber,
  alert: optionalNullable(radarResetAlertSchema),
  probabilities: z.object({
    rounded_24h: finiteNumber,
    range_24h: optionalNullable(radarResetRangeSchema),
    rounded_48h: finiteNumber,
    range_48h: optionalNullable(radarResetRangeSchema),
    commitment_floor_percent: optionalNullable(finiteNumber),
  }),
  last_reset_at: optionalNullable(finiteNumber),
  waiting_days: optionalNullable(finiteNumber),
  pace_days: optionalNullable(finiteNumber),
  wait_comparison: optionalNullable(
    z.object({
      sample: optionalNullable(finiteNumber),
      median_days: optionalNullable(finiteNumber),
      mean_days: optionalNullable(finiteNumber),
      longest_days: optionalNullable(finiteNumber),
      shorter_share: optionalNullable(finiteNumber),
    }),
  ),
  history: optionalNullable(
    z.object({
      coverage_start: optionalNullable(finiteNumber),
      times: z.array(finiteNumber),
      global: finiteNumber.int(),
      banked: finiteNumber.int(),
    }),
  ),
});

export type RadarResetData = z.infer<typeof radarResetSchema>;

export function parseRadarIq(raw: unknown): RadarIqData | null {
  const res = radarIqSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseRadarSpeed(raw: unknown): RadarSpeedData | null {
  const res = radarSpeedSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseRadarCurve(raw: unknown): RadarCurveData | null {
  const res = radarCurveSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseRadarEffort(raw: unknown): RadarEffortData | null {
  const res = radarEffortSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseRadarMode(raw: unknown): RadarModeData | null {
  const res = radarModeSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseRadarReset(raw: unknown): RadarResetData | null {
  const res = radarResetSchema.safeParse(raw);
  return res.success ? res.data : null;
}
