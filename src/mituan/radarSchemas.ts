import { z } from "zod";

const KNOWN_RESET_ALERT_KINDS = new Set(["watch", "reset"]);
const KNOWN_RESET_ALERT_STATES = new Set(["active", "expired", "confirmed"]);

export const radarEnvelopeSchema = z.object({
  data: z.unknown(),
  fetched_at: z.number(),
  stale: z.boolean(),
});

// ── 1. 模型智商 (iq) ─────────────────────────────────────────────────────────

export const radarIqRoundSchema = z.object({
  id: z.coerce.string().default(""),
  current_id: z
    .string()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  state: z.coerce.string().default("published"),
  total: z.coerce.number().default(0),
  answered: z.coerce.number().default(0),
  graded: z.coerce.number().default(0),
  started_at: z.coerce.number().default(0),
  completed_at: z
    .number()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
});

export const radarIqModelMetaSchema = z
  .object({
    id: z.coerce.string().default(""),
    name: z.string().optional(),
    efforts: z.array(z.coerce.string()).default([]),
  })
  .transform((m) => ({
    id: m.id,
    name: m.name ?? m.id,
    efforts: m.efforts,
  }));

export const radarIqRowSchema = z.object({
  model: z.coerce.string().default(""),
  effort: z.coerce.string().default(""),
  total: z.coerce.number().default(0),
  combined: z.coerce.number().default(0),
  pompeii: z.coerce.number().default(0),
  pelican: z.coerce.number().default(0),
  candy: z.coerce.boolean().default(false),
  cost_usd: z.coerce.number().default(0),
  minutes: z.coerce.number().default(0),
});

export const radarIqTrendBatchSchema = z.object({
  id: z.coerce.string().default(""),
  started_at: z.coerce.number().default(0),
  completed_at: z
    .number()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  key: z.coerce.string().default(""),
  best: z
    .array(
      z.object({
        model: z.coerce.string().default(""),
        effort: z.coerce.string().default(""),
        score: z.coerce.number().default(0),
      }),
    )
    .default([]),
});

export const radarIqSchema = z.object({
  round: radarIqRoundSchema,
  score_max: z.number(),
  models: z.array(radarIqModelMetaSchema),
  rows: z.array(radarIqRowSchema),
  trend: z.array(radarIqTrendBatchSchema).default([]),
});

export type RadarIqData = z.infer<typeof radarIqSchema>;
export type RadarIqRow = z.infer<typeof radarIqRowSchema>;

// ── 2. 实时速度 (speed) ──────────────────────────────────────────────────────

export const radarSpeedItemSchema = z.object({
  model: z.coerce.string().default(""),
  requests: z.coerce.number().default(0),
  devices: z.coerce.number().default(0),
  low_sample: z.coerce.boolean().default(false),
  tok_s: z
    .number()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  spark: z
    .array(z.union([z.number(), z.null()]).catch(null))
    .optional()
    .default([]),
  sources: z
    .array(
      z.object({
        source: z.coerce.string().default(""),
        requests: z.coerce.number().default(0),
      }),
    )
    .optional()
    .default([]),
});

export const radarSpeedSchema = z.object({
  from: z.coerce.number().default(0),
  to: z.coerce.number().default(0),
  spark_seconds: z.coerce.number().default(60),
  items: z.array(radarSpeedItemSchema),
});

export type RadarSpeedItem = z.infer<typeof radarSpeedItemSchema>;
export type RadarSpeedData = z.infer<typeof radarSpeedSchema>;

// ── 3. 24 小时速度曲线 (curve) ───────────────────────────────────────────────

export const radarCurvePointSchema = z.object({
  at: z.number(),
  tok_s: z
    .number()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
});

export const radarCurveSchema = z.object({
  model: z.coerce.string().default(""),
  bucket_seconds: z.coerce.number().default(300),
  points: z.array(radarCurvePointSchema),
});

export type RadarCurveData = z.infer<typeof radarCurveSchema>;

// ── 4. 推理档位分布 (effort) ─────────────────────────────────────────────────

export const radarEffortModelSchema = z.object({
  model: z.coerce.string().default(""),
  requests: z.coerce.number().default(0),
  low_sample: z.coerce.boolean().default(false),
  tok_s: z
    .number()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  efforts: z
    .array(
      z.object({
        effort: z.coerce.string().default(""),
        requests: z.coerce.number().default(0),
        tok_s: z
          .number()
          .nullable()
          .optional()
          .transform((v) => v ?? null),
      }),
    )
    .default([]),
});

export const radarEffortSchema = z.object({
  from: z.coerce.number().default(0),
  to: z.coerce.number().default(0),
  requests: z.coerce.number().default(0),
  models: z.array(radarEffortModelSchema),
});

export type RadarEffortModel = z.infer<typeof radarEffortModelSchema>;
export type RadarEffortData = z.infer<typeof radarEffortSchema>;

// ── 5. 付费模式提速 (mode) ───────────────────────────────────────────────────

export const radarModeRowSchema = z.object({
  model: z.coerce.string().default(""),
  mode: z.coerce.string().default(""),
  available: z.coerce.boolean().default(false),
  tok_s: z
    .number()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  ratio: z
    .number()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  devices: z.coerce.number().default(0),
});

export const radarModeSchema = z.object({
  from: z.coerce.number().default(0),
  to: z.coerce.number().default(0),
  rows: z.array(radarModeRowSchema),
});

export type RadarModeRow = z.infer<typeof radarModeRowSchema>;
export type RadarModeData = z.infer<typeof radarModeSchema>;

// ── 6. 重置预告 (reset) ──────────────────────────────────────────────────────

const radarResetRangeSchema = z.object({
  lower: z.number(),
  upper: z.number(),
});

export type RadarResetRange = z.infer<typeof radarResetRangeSchema>;

const nullableResetRangeSchema = z
  .unknown()
  .optional()
  .transform((v) => {
    const res = radarResetRangeSchema.safeParse(v);
    return res.success ? res.data : null;
  });

const radarResetAlertSchema = z
  .object({
    kind: z.unknown().optional(),
    state: z.unknown().optional(),
    url: z.unknown().optional(),
    translation_status: z.unknown().optional(),
    summary: z.unknown().optional(),
    localized_summary: z.unknown().optional(),
    window: z
      .object({
        start_at: z
          .number()
          .nullable()
          .optional()
          .transform((v) => v ?? null),
        end_at: z
          .number()
          .nullable()
          .optional()
          .transform((v) => v ?? null),
      })
      .nullable()
      .optional()
      .transform((v) => v ?? null),
  })
  .transform((a) => {
    // 不给 kind / state 补默认值：缺失或不在已知集合内的取值统一保留为"未知"
    const rawKind = typeof a.kind === "string" ? a.kind : "";
    const rawState = typeof a.state === "string" ? a.state : "";
    return {
      kind: KNOWN_RESET_ALERT_KINDS.has(rawKind) ? rawKind : "未知",
      state: KNOWN_RESET_ALERT_STATES.has(rawState) ? rawState : "未知",
      url: typeof a.url === "string" ? a.url : String(a.url ?? ""),
      translation_status:
        typeof a.translation_status === "string" ? a.translation_status : "",
      summary:
        typeof a.summary === "string" ? a.summary : String(a.summary ?? ""),
      localized_summary:
        typeof a.localized_summary === "string" ? a.localized_summary : "",
      window: a.window,
    };
  });

export const radarResetSchema = z.object({
  updated_at: z.coerce.number().default(0),
  alert: radarResetAlertSchema
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  probabilities: z.object({
    rounded_24h: z.number(),
    range_24h: nullableResetRangeSchema,
    rounded_48h: z.number(),
    range_48h: nullableResetRangeSchema,
    commitment_floor_percent: z
      .number()
      .nullable()
      .optional()
      .transform((v) => (typeof v === "number" ? v : null)),
  }),
  last_reset_at: z
    .number()
    .nullable()
    .optional()
    .transform((v) => (typeof v === "number" ? v : null)),
  waiting_days: z
    .number()
    .nullable()
    .optional()
    .transform((v) => (typeof v === "number" ? v : null)),
  pace_days: z
    .number()
    .nullable()
    .optional()
    .transform((v) => (typeof v === "number" ? v : null)),
  wait_comparison: z
    .object({
      sample: z
        .number()
        .nullable()
        .optional()
        .transform((v) => (typeof v === "number" ? v : null)),
      median_days: z
        .number()
        .nullable()
        .optional()
        .transform((v) => (typeof v === "number" ? v : null)),
      mean_days: z
        .number()
        .nullable()
        .optional()
        .transform((v) => (typeof v === "number" ? v : null)),
      longest_days: z
        .number()
        .nullable()
        .optional()
        .transform((v) => (typeof v === "number" ? v : null)),
      shorter_share: z
        .number()
        .nullable()
        .optional()
        .transform((v) => (typeof v === "number" ? v : null)),
    })
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  history: z
    .object({
      coverage_start: z
        .number()
        .nullable()
        .optional()
        .transform((v) => (typeof v === "number" ? v : null)),
      times: z
        .array(z.unknown())
        .default([])
        .transform((arr) =>
          arr.filter((t): t is number => typeof t === "number"),
        ),
      banked_times: z
        .array(z.unknown())
        .transform((arr) =>
          arr.filter((t): t is number => typeof t === "number"),
        )
        .optional(),
      events: z
        .array(
          z.object({
            at: z.number(),
            kind: z.string().optional(),
          }),
        )
        .optional(),
      global: z.coerce.number().default(0),
      banked: z.coerce.number().default(0),
    })
    .nullable()
    .optional()
    .transform((v) => v ?? null),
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
