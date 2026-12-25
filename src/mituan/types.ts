import type { MituanToolId } from "./policy";

// View-only marker provided by the backend for imported defaults.
declare module "@/types" {
  interface ProviderMeta {
    mituanOrigin?: "official_original" | "legacy_mituan";
  }
}

/** Public /api/status values. null when unavailable, optional for older hosts. */
export interface QuotaDisplay {
  quota_per_unit?: number | null;
  quota_display_type?: string | null;
  usd_exchange_rate?: number | null;
  custom_currency_symbol?: string | null;
  custom_currency_exchange_rate?: number | null;
}

export interface Pool extends QuotaDisplay {
  title: string;
  plan_id?: string | null;
  pool_type: string;
  bundles?: string[];
  status?: string;
  reset_at?: number;
  allowed_models: string[];
  authorized: boolean;
  used_quota: number;
  total_quota: number;
  remaining_quota?: number;
  remaining_percent?: number | null;
}

export interface ModelCharge {
  model: string;
  quota: number;
  count: number;
}

export interface DayCharge {
  start: number;
  quota: number;
}

export interface Bill extends QuotaDisplay {
  used_quota: number;
  total_quota?: number;
  details_unavailable?: boolean;
  models?: ModelCharge[];
  days?: DayCharge[];
  unattributed_quota?: number;
  over_attributed_quota?: number;
}

/**
 * 登录后自动加载（与后端约定的返回结构）：
 * 后端在 login / verify 成功返回 SignedIn 时可附带 auto_setup；
 * 后端尚未实现该字段时为 undefined，前端直接进入常规账号页。
 */
export interface AutoSetupToolItem {
  /** 工具标识，与后端 AppType::as_str() 一致 */
  app: MituanToolId;
  /** 号池名称（如 "GPT"、"MiniMax"） */
  pool_title: string;
  /** 号池类型 ("gpt" | "claude") */
  pool_type?: string;
  /** 计划编号 */
  plan_id?: string | null;
  /** 默认生效模型 */
  model?: string | null;
  /** 接入模式，默认 "direct" */
  mode?: "direct" | "route" | "stack";
  /** 生成的米团卡片名称（如 "米团 · GPT"） */
  mituan_card_name?: string;
  /** 原有配置保存在哪张卡片（如 "default"、"Claude 官方"）；共存模式无须切卡时可为空 */
  original_card_name?: string | null;
  /** 原有配置卡片 ID */
  original_card_id?: string | null;
  /** 原有配置为已隐藏的旧米团配置（切换后不在当前卡片列表展示，退出时恢复） */
  original_card_hidden?: boolean;
  /** 该工具是否需要重开后才生效 */
  restart_required: boolean;
  /** sync_cards 逐池明细状态 */
  status?: "created" | "updated" | "unchanged";
  /** sync_cards 状态代号（CARD_CREATED / CARD_UPDATED / UP_TO_DATE） */
  code?: string;
  /** 是否可重试 */
  retryable?: boolean;
  /** 同步时该号池卡片是否已将自定义模型恢复为号池默认模型 */
  model_restored?: boolean;
  /** 同步该号池卡片时的附加说明（如模型恢复说明），原样显示 */
  reason?: string;
}

export interface AutoSetupSkippedItem {
  app: MituanToolId;
  reason: string;
  pool_title?: string;
  pool_type?: string;
  plan_id?: string | null;
  model?: string | null;
  status?: "skipped" | "deferred" | "failed";
  code?: string;
  cause?: string;
  retryable?: boolean;
}

export interface AutoSetupConflictItem {
  app: MituanToolId;
  reason: string;
  pool_title?: string;
  pool_type?: string;
  plan_id?: string | null;
  model?: string | null;
  status?: "conflict";
  code?: string;
  retryable?: boolean;
}

export interface AutoSetupReport {
  /** 本次登录后已自动启用号池的工具明细 */
  enabled: AutoSetupToolItem[];
  /** 已生成卡片但未切换当前配置的工具明细 */
  prepared?: AutoSetupToolItem[];
  /** 同步全部卡片时已生成或更新受管卡片的工具明细（不改当前生效配置） */
  updated?: AutoSetupToolItem[];
  /** 跳过的工具及原因（可选，如未安装、无匹配号池或保留当前模式） */
  skipped?: AutoSetupSkippedItem[];
  /** 因同名模型、同名供应商或外部配置异常产生冲突而未改写的工具 */
  conflicts?: AutoSetupConflictItem[];
  /** 需要重启才能生效的工具 ID 列表（可选；省略时由 enabled[].restart_required 推导） */
  restart_tools?: MituanToolId[];
}

export type SessionState =
  | "signed_out"
  | "signed_in"
  | "verification_required"
  | "offline"
  | "expired"
  | "account_disabled";

export interface Session {
  state: SessionState;
  username?: string;
  expires_at?: number;
  auto_setup?: AutoSetupReport | null;
  setup?: string[];
}

export interface LogoutResult {
  remote: string;
}
