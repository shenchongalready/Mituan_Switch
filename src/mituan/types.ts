import type { MituanToolId } from "./policy";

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
  /** 启用的号池名称（如 "GPT"、"MiniMax"） */
  pool_title: string;
  /** 号池类型 ("gpt" | "claude") */
  pool_type?: string;
  /** 计划编号 */
  plan_id?: string;
  /** 默认生效模型 */
  model?: string;
  /** 接入模式，默认 "direct" */
  mode?: "direct" | "route" | "stack";
  /** 生成的米团卡片名称（如 "米团 · GPT"） */
  mituan_card_name?: string;
  /** 原有配置保存在哪张卡片（如 "default"、"Claude 官方"）；共存模式无须切卡时可为空 */
  original_card_name?: string | null;
  /** 原有配置卡片 ID */
  original_card_id?: string | null;
  /** 该工具是否需要重启后才生效 */
  restart_required: boolean;
}

export interface AutoSetupSkippedItem {
  app: MituanToolId;
  reason: string;
  retryable?: boolean;
}

export interface AutoSetupReport {
  /** 本次登录后已自动启用号池的工具明细 */
  enabled: AutoSetupToolItem[];
  prepared?: AutoSetupToolItem[];
  /** 未自动启用的工具及原因（可选，如未安装或仅支持路由模式） */
  skipped?: AutoSetupSkippedItem[];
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

export type ToolConnectionKind =
  | "active_direct"
  | "active_route"
  | "active_stack"
  | "active_additive"
  | "card_ready"
  | "not_added";

export interface ToolConnectionInfo {
  kind: ToolConnectionKind;
  cardId?: string;
  directSupported: boolean;
}
