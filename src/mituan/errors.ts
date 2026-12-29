import { extractErrorMessage } from "@/utils/errorUtils";
import {
  WARN_BELOW_PERCENT,
  type QuotaTone,
} from "@/components/quota/quotaRules";
import type { CardChip } from "@/components/providers/presentation";
import { getLocalTimeZone } from "./timezone";
import type { Pool } from "./types";

export type MituanErrorContext =
  | "restore"
  | "login"
  | "verify"
  | "add"
  | "logout"
  | "pools"
  | "usage";

export interface FriendlyError {
  title: string;
  detail?: string;
}

export const units = (n: number): string =>
  Number.isFinite(n) ? n.toLocaleString("zh-CN") : "0";

export function formatLocalDate(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "—";
  const timeZone = getLocalTimeZone();
  return new Date(unixSeconds * 1000).toLocaleDateString("zh-CN", {
    ...(timeZone ? { timeZone } : {}),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

export function formatResetTime(unixSeconds?: number): string | null {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return null;
  }
  const timeZone = getLocalTimeZone();
  return new Date(unixSeconds * 1000).toLocaleString("zh-CN", {
    ...(timeZone ? { timeZone } : {}),
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Only the closed IPC code table selects a message. Never display or parse an exception.
const accountErrors = {
  VERIFICATION_REJECTED: {
    title: "两步验证码不正确",
    detail: "请核对验证器应用中当前显示的 6 位动态验证码后重试。",
  },
  LOGIN_REJECTED: {
    title: "账号或密码不正确",
    detail: "请检查用户名（或邮箱）与密码后重新输入。",
  },
  REJECTED: {
    title: "本次请求未通过",
    detail: "请核对当前账号状态和操作权限，刷新后再试。",
  },
  INVALID_LOGIN_INPUT: {
    title: "请填写有效的账号和密码",
    detail: "账号不能为空，密码长度需在 128 个字符以内。",
  },
  MISSING_VERIFICATION_CODE: {
    title: "请输入两步验证码",
    detail: "请填写验证器应用生成的 6 位动态数字。",
  },
  VERIFICATION_ENDED: {
    title: "两步验证已超时",
    detail: "本次验证流程已过期，请返回第一步重新输入账号密码。",
  },
  PASSWORD_LOGIN_DISABLED: {
    title: "当前暂未开放密码登录",
    detail: "请联系管理员确认米团面板的登录设置。",
  },
  UNSUPPORTED_VERIFICATION: {
    title: "暂不支持当前安全验证方式",
    detail: "桌面端目前仅支持两步验证码，请联系管理员检查验证配置。",
  },
  RATE_LIMITED: { title: "操作过于频繁", detail: "请稍等片刻后再试。" },
  NETWORK: {
    title: "暂时无法连接米团服务",
    detail: "请检查网络连接或系统代理设置后重试。",
  },
  ACCOUNT_DISABLED: {
    title: "当前米团账号已停用",
    detail: "请联系管理员确认账号权益状态。",
  },
  UNAUTHORIZED: {
    title: "登录状态已过期",
    detail: "请重新登录米团账号后再试。",
  },
  ALREADY_SIGNED_IN: {
    title: "本机仍有未退出的账号记录",
    detail: "如需切换其他米团账号，请先退出当前账号并恢复原配置。",
  },
  SESSION_CHANGED: {
    title: "登录状态已更新",
    detail: "请点击右上角「刷新」同步最新账号状态。",
  },
  TOKEN_DISABLED: {
    title: "这台电脑的设备令牌不可用",
    detail: "请先核对设备令牌，退出后重新登录，在账号页重新添加卡片。",
  },
  POOL_UNAVAILABLE: {
    title: "当前号池暂无法接入此工具",
    detail: "计划授权或默认模型可能已变更，请点击「刷新」同步后再试。",
  },
  ORIGINAL_NOT_FOUND: {
    title: "未找到可切回的原配置卡片",
    detail:
      "请先到对应工具页选中一张你自己的非米团卡片作为原配置，再回到此处退出。",
  },
  TOKEN_RETIREMENT_UNCONFIRMED: {
    title: "设备令牌未能全部联网停用",
    detail:
      "本机米团卡片已清理。可联网后重试，或取消勾选停用选项后退出并到网页端核对。",
  },
  RESTORE_FAILED: {
    title: "原配置恢复失败，账号尚未退出",
    detail:
      "请先关闭正在运行的 AI 工具，确认配置文件未被占用或冲突后再重试退出。",
  },
  KEYCHAIN: {
    title: "无法访问系统凭据库",
    detail: "请检查系统凭据库状态。遇到反复授权提示请暂停操作，联系车主。",
  },
  DATABASE_UNAVAILABLE: { title: "本机配置库正忙", detail: "请稍候几秒再试。" },
  PROTOCOL: {
    title: "服务返回的数据格式暂不兼容",
    detail: "客户端版本可能较旧，请更新客户端或联系管理员。",
  },
  CARD_WRITE_FAILED: {
    title: "未能保存工具卡片",
    detail: "请检查工具配置和本机存储，刷新卡片列表后重试。",
  },
  CARD_READBACK_FAILED: {
    title: "卡片已写入，暂时无法确认列表",
    detail: "请先刷新工具列表，核对卡片是否出现。",
  },
  INVALID_REQUEST: {
    title: "请求参数不完整",
    detail: "请重新打开米团账号页后再试。",
  },
  UNSUPPORTED_TOOL: {
    title: "暂不支持此工具",
    detail: "请在米团账号页选择已支持的工具。",
  },
  LOGOUT_IN_PROGRESS: {
    title: "正在退出米团账号",
    detail: "请等待本次退出完成。",
  },
} satisfies Record<string, FriendlyError>;

// A running task can lose access between two IPC calls. Do not stringify its rejection.
export function backgroundTaskError(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = error.code;
    if (
      typeof code === "string" &&
      Object.prototype.hasOwnProperty.call(accountErrors, code)
    ) {
      return accountErrors[code as keyof typeof accountErrors].title;
    }
  }
  const message = extractErrorMessage(error).trim();
  return message && !message.includes("[object Object]")
    ? message
    : "暂时无法完成，请稍后重试";
}

export function formatMituanError(
  raw: unknown,
  context: MituanErrorContext = "restore",
): FriendlyError {
  const code =
    raw && typeof raw === "object" && "code" in raw ? raw.code : undefined;
  if (
    typeof code === "string" &&
    Object.prototype.hasOwnProperty.call(accountErrors, code)
  ) {
    return accountErrors[code as keyof typeof accountErrors];
  }

  // 兜底：彻底屏蔽堆栈、URL、JSON、Rust 枚举名等底层报错信息
  switch (context) {
    case "login":
      return {
        title: "登录未成功",
        detail: "请核对账号密码并检查网络连接后重试。",
      };
    case "verify":
      return {
        title: "两步验证未通过",
        detail: "请检查验证码是否正确，或返回上一步重新登录。",
      };
    case "add":
      return {
        title: "未能准备工具接入卡片",
        detail: "请点击右上角「刷新」同步账号权益后重试。",
      };
    case "logout":
      return {
        title: "退出账号未完成",
        detail: "请核对账号和工具配置，关闭运行中的工具后重试。",
      };
    case "usage":
      return {
        title: "暂时无法读取账本数据",
        detail: "请检查网络连接后点击「刷新」重试。",
      };
    default:
      return {
        title: "暂时无法读取账号信息",
        detail: "请稍后点击「刷新」重试。",
      };
  }
}

export function computePoolQuota(pool: Pool): {
  unlimited: boolean;
  used: number;
  total: number;
  remaining: number;
  leftPercent: number;
  tone: QuotaTone;
} {
  const used = Math.max(0, pool.used_quota ?? 0);
  const total = Math.max(0, pool.total_quota ?? 0);
  if (total <= 0) {
    return {
      unlimited: true,
      used,
      total: 0,
      remaining: 0,
      leftPercent: 100,
      tone: "normal",
    };
  }
  const remaining =
    pool.remaining_quota != null
      ? Math.max(0, pool.remaining_quota)
      : Math.max(0, total - used);
  const leftPercent =
    pool.remaining_percent != null && Number.isFinite(pool.remaining_percent)
      ? Math.max(0, Math.min(100, pool.remaining_percent))
      : Math.max(0, Math.min(100, (remaining / total) * 100));
  const tone: QuotaTone =
    pool.status === "exhausted" || remaining <= 0 || leftPercent <= 0
      ? "danger"
      : pool.status === "low" || leftPercent < WARN_BELOW_PERCENT
        ? "warning"
        : "normal";
  return {
    unlimited: false,
    used,
    total,
    remaining,
    leftPercent,
    tone,
  };
}

export function resolvePoolStatusChip(pool: Pool): CardChip {
  const quota = computePoolQuota(pool);
  switch (pool.status) {
    case "exhausted":
      return { key: "status", label: "额度已用完", tone: "danger" };
    case "low":
      return { key: "status", label: "快用完", tone: "warning" };
    case "paused":
      return { key: "status", label: "已暂停", tone: "outline" };
    case "pending":
      return { key: "status", label: "待发放", tone: "outline" };
    case "expired":
      return { key: "status", label: "已到期", tone: "danger" };
    case "cancelled":
      return { key: "status", label: "已取消", tone: "outline" };
    default:
      if (!pool.authorized) {
        return { key: "status", label: "仅查看额度", tone: "outline" };
      }
      if (!quota.unlimited && quota.tone === "danger") {
        return { key: "status", label: "额度已用完", tone: "danger" };
      }
      if (!quota.unlimited && quota.tone === "warning") {
        return { key: "status", label: "快用完", tone: "warning" };
      }
      return { key: "status", label: "可用", tone: "success" };
  }
}

export function resolvePoolUnavailableHint(pool: Pool): string {
  if (pool.status === "paused") {
    return "该号池当前处于暂停状态，恢复后可同步工具卡片。";
  }
  if (pool.status === "expired" || pool.status === "cancelled") {
    return "该号池订阅已结束，当前仅保留周期额度查看。";
  }
  if (pool.allowed_models.length === 0) {
    return "管理员尚未给该号池配置可用模型，暂不能生成工具卡片。";
  }
  return "当前号池未开放桌面端工具接入，仅展示额度使用情况。";
}

export function isPoolProvisionable(pool?: Pool): pool is Pool {
  return Boolean(
    pool &&
      pool.authorized &&
      pool.status !== "paused" &&
      pool.status !== "expired" &&
      pool.status !== "cancelled" &&
      Boolean(pool.plan_id) &&
      pool.allowed_models.length > 0,
  );
}
