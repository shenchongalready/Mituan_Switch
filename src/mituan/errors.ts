import type { QuotaTone } from "@/components/quota/quotaRules";
import type { CardChip } from "@/components/providers/presentation";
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

export function formatBeijingDate(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "—";
  return new Date(unixSeconds * 1000).toLocaleDateString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

export function formatResetTime(unixSeconds?: number): string | null {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return null;
  }
  return new Date(unixSeconds * 1000).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function rawErrorText(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (raw instanceof Error) return raw.message.trim();
  if (
    typeof raw === "object" &&
    raw !== null &&
    "message" in raw &&
    typeof (raw as { message?: unknown }).message === "string"
  ) {
    return ((raw as { message: string }).message || "").trim();
  }
  return String(raw ?? "").trim();
}

/**
 * 将后端或 Tauri IPC 抛出的错误转换为成员易懂的中文提示，不直接暴露程序原始报错、接口路径或堆栈。
 */
export function formatMituanError(
  raw: unknown,
  context: MituanErrorContext = "restore",
): FriendlyError {
  const text = rawErrorText(raw);
  const lower = text.toLowerCase();

  if (text.includes("验证未通过")) {
    if (context === "verify") {
      return {
        title: "两步验证码不正确",
        detail: "请核对验证器应用中当前显示的 6 位动态验证码后重试。",
      };
    }
    if (context === "login") {
      return {
        title: "账号或密码不正确",
        detail: "请检查用户名（或邮箱）与密码后重新输入。",
      };
    }
    return {
      title: "请求未通过安全校验",
      detail: "当前登录状态可能已变化，请刷新页面后重试。",
    };
  }

  if (text.includes("请输入用户名") || text.includes("不超过 128")) {
    return {
      title: "请填写有效的账号和密码",
      detail: "账号不能为空，密码长度需在 128 个字符以内。",
    };
  }

  if (text.includes("请输入验证码")) {
    return {
      title: "请输入两步验证码",
      detail: "请填写验证器应用生成的 6 位动态数字。",
    };
  }

  if (text.includes("本次验证已失效")) {
    return {
      title: "两步验证已超时",
      detail: "本次验证流程已过期，请返回第一步重新输入账号密码。",
    };
  }

  if (text.includes("未开放密码登录")) {
    return {
      title: "当前暂未开放密码登录",
      detail: "请联系管理员确认米团面板的登录设置。",
    };
  }

  if (text.includes("不支持的验证方式") || lower.includes("turnstile")) {
    return {
      title: "暂不支持当前安全验证方式",
      detail: "桌面端目前仅支持两步验证码，请联系管理员检查验证配置。",
    };
  }

  if (text.includes("请求太频繁") || lower.includes("429")) {
    return {
      title: "操作过于频繁",
      detail: "请稍等片刻后再试。",
    };
  }

  if (
    text.includes("网络错误") ||
    text.includes("连接超时") ||
    text.includes("连接失败") ||
    text.includes("服务暂时不可用") ||
    text.includes("HTTP 客户端") ||
    lower.includes("network") ||
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("fetch") ||
    lower.includes("econn")
  ) {
    return {
      title: "暂时无法连接米团服务",
      detail: "请检查网络连接或系统代理设置后重试。",
    };
  }

  if (text.includes("账号已被禁用")) {
    return {
      title: "当前米团账号已停用",
      detail: "请联系管理员确认账号权益状态。",
    };
  }

  if (
    text.includes("登录已失效") ||
    text.includes("请先登录") ||
    text.includes("重新确认登录状态") ||
    text.includes("本地会话内容无效")
  ) {
    return {
      title: "登录状态已过期",
      detail: "请重新登录米团账号后再试。",
    };
  }

  if (text.includes("请先退出当前账号")) {
    return {
      title: "本机仍有未退出的账号记录",
      detail: "如需切换其他米团账号，请先退出当前账号并恢复原配置。",
    };
  }

  if (text.includes("登录状态已变化")) {
    return {
      title: "登录状态已更新",
      detail: "请点击右上角「刷新」同步最新账号状态。",
    };
  }

  if (text.includes("令牌已停用")) {
    return {
      title: "这台电脑的设备令牌已停用",
      detail: "请先退出账号后重新登录，系统会自动为你准备新的设备令牌。",
    };
  }

  if (
    text.includes("授权或设备令牌") ||
    text.includes("暂不支持桌面接入") ||
    text.includes("默认模型暂不可用") ||
    text.includes("缺少计划编号") ||
    text.includes("模型名单无效")
  ) {
    return {
      title: "当前号池暂无法接入此工具",
      detail: "计划授权或默认模型可能已变更，请点击「刷新」同步后再试。",
    };
  }

  if (text.includes("找不到原供应商")) {
    return {
      title: "未找到可切回的原配置卡片",
      detail:
        "请先到对应工具页选中一张你自己的非米团卡片作为原配置，再回到此处退出。",
    };
  }

  if (text.includes("设备令牌未全部确认停用")) {
    return {
      title: "设备令牌未能全部联网停用",
      detail:
        "本机米团卡片已清理。可联网后重试，或取消勾选停用选项后退出并到网页端核对。",
    };
  }

  if (
    text.includes("工具配置仍含米团凭据") ||
    text.includes("恢复失败") ||
    text.includes("卡片删除未完成") ||
    text.includes("凭据无法核验")
  ) {
    return {
      title: "原配置恢复失败，账号尚未退出",
      detail:
        "请先关闭正在运行的 AI 工具，确认配置文件未被占用或冲突后再重试退出。",
    };
  }

  if (
    text.includes("系统凭据库") ||
    text.includes("无法读写会话") ||
    lower.includes("keychain") ||
    lower.includes("keyring")
  ) {
    return {
      title: "无法访问系统凭据库",
      detail: "请在系统权限提示中允许访问钥匙串或凭据管理器后重试。",
    };
  }

  if (text.includes("数据库正忙") || text.includes("安全删除")) {
    return {
      title: "本机配置库正忙",
      detail: "请稍候几秒再试。",
    };
  }

  if (
    text.includes("接口不兼容") ||
    text.includes("JSON 响应") ||
    text.includes("响应大小")
  ) {
    return {
      title: "服务返回的数据格式暂不兼容",
      detail: "客户端版本可能较旧，请更新客户端或联系管理员。",
    };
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
        detail: "当前登录和工具配置仍保持原样，请先关闭运行中的工具后重试。",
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
      : leftPercent < 20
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
    case "paused":
      return { key: "status", label: "已暂停", tone: "warning" };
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
        return { key: "status", label: "额度偏低", tone: "warning" };
      }
      return { key: "status", label: "可用", tone: "success" };
  }
}

export function resolvePoolUnavailableHint(pool: Pool): string {
  if (pool.status === "paused") {
    return "该号池当前处于暂停状态，恢复后可在此添加工具卡片。";
  }
  if (pool.status === "expired" || pool.status === "cancelled") {
    return "该号池订阅已结束，当前仅保留周期额度查看。";
  }
  if (pool.allowed_models.length === 0) {
    return "管理员尚未给该号池配置可用模型，暂不能生成工具卡片。";
  }
  return "当前号池未开放桌面端工具接入，仅展示额度使用情况。";
}
