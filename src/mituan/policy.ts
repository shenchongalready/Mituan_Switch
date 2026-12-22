import { mituanTour } from "./onboarding";

// MITUAN: product entry points, kept separate from upstream capabilities.
export const DATA_DIR_NAME = ".mituan-switch";
export const displayTools = [
  "claude",
  "claude-desktop",
  "codex",
  "gemini",
  "grokbuild",
  "opencode",
  "mcode",
  "kimi",
  "dsh",
  "agy",
  "workbuddy",
  "zcode",
  "qoder",
] as const;

// Visibility and device policy are independent, even while their sets coincide.
export const tools = [...displayTools] as const;
export const needsModelChoice = (app: MituanToolId) =>
  ["qoder", "mcode", "zcode", "kimi", "workbuddy", "dsh"].includes(app);
export type MituanToolId = (typeof tools)[number];
export const upstreamExtras = false;

// Apply to translated values only. Leave upstream's lazy imports, keys and files intact.
export function brandLocale<T>(resource: T, language: string): T {
  const branded = JSON.parse(
    JSON.stringify(resource, (_, value) =>
      typeof value === "string"
        ? value.replace(/CC Switch/g, "Mituan Switch")
        : value,
    ),
  );
  if (branded?.tutorial) {
    if (language === "zh") {
      branded.tutorial.modes.title = "连接模式";
      branded.tutorial.shared.title = "共享配置、插件与会话";
      if (branded.tutorial.shared) {
        branded.tutorial.shared.body =
          "MCP、Skills 和提示词页管理跨工具的共享配置，可按需同步到各工具；「插件」页管理官方插件，「会话」页可浏览并恢复历史对话。";
      }
      if (branded.tutorial.appsPage) {
        branded.tutorial.appsPage.body =
          "这里管理各工具的检测、安装与升级，也可拖动行首调整侧栏顺序。没安装的工具默认不显示，可以在这里打开。";
        branded.tutorial.appsPage.callout =
          "右上角可检查工具更新，或在「⋯」菜单里诊断安装冲突、查看手动安装与卸载命令。";
      }
    }
    branded.mituanTour = {
      ...mituanTour,
      noModes: [branded.tutorial.modes?.unavailable, mituanTour.minimax]
        .filter(Boolean)
        .join(" "),
    };
  }
  return branded;
}
export function supported(id: string) {
  // The installer uses binary names for Grok Build and Qoder CN.
  const app = id === "grok" ? "grokbuild" : id === "qodercn" ? "qoder" : id;
  return displayTools.some((tool) => tool === app);
}
export function canConnect(app: string, kind: string, mode: string) {
  if (!tools.some((tool) => tool === app) || !["gpt", "claude"].includes(kind))
    return false;
  if (app === "claude-desktop") return mode === "route" || mode === "stack";
  if (app === "grokbuild")
    return mode === (kind === "gpt" ? "direct" : "route");
  if (app === "gemini") return mode === "direct" && kind === "gpt";
  if (mode === "direct") return app !== "codex" || kind === "gpt";
  return (
    (app === "claude" || app === "codex") && ["route", "stack"].includes(mode)
  );
}
export function connectionLabel(app: MituanToolId, kind: string) {
  if (canConnect(app, kind, "direct"))
    return canConnect(app, kind, "route") ? "直连 / 路由 / 聚合" : "直连";
  if (canConnect(app, kind, "route"))
    return canConnect(app, kind, "stack") ? "仅路由或聚合" : "仅路由";
  return null;
}
export function nextStep(app: MituanToolId, kind: string) {
  switch (app) {
    case "claude-desktop":
      return "在工具页手动开启路由或聚合，重开后选择模型别名。";
    case "gemini":
      return "在工具页切到 GPT 卡片，再重开 Gemini。";
    case "agy":
      return "先在工具页切换卡片，再重开并选择网关模型。";
    case "grokbuild":
      return kind === "gpt"
        ? "在工具页切到 GPT 卡片，再重开 Grok Build。"
        : "在工具页手动开启路由并选择 MiniMax，再重开工具。";
    case "dsh":
      return "在工具内选择米团供应商和对应模型。";
    case "kimi":
      return "在工具内选择米团模型，无需更改默认模型。";
    case "workbuddy":
      return "需先在工具里登录厂商自己的账号，再在模型列表中按名称选择米团模型。";
    case "qoder":
    case "zcode":
      return "需先在工具里登录厂商自己的账号，再在工具内选择米团模型。";
    default:
      return needsModelChoice(app) || app === "opencode"
        ? "在工具内选择米团模型。"
        : "切换卡片后重开工具。";
  }
}
export const toolNames = {
  claude: "Claude Code",
  "claude-desktop": "Claude Desktop",
  gemini: "Gemini",
  agy: "Antigravity",
  grokbuild: "Grok Build",
  dsh: "DeepSeek Harness",
  kimi: "Kimi Code",
  workbuddy: "WorkBuddy",
  codex: "Codex",
  opencode: "OpenCode",
  qoder: "Qoder CLI",
  mcode: "MiniMax Code",
  zcode: "ZCode",
};

import type { CardPresentation } from "@/components/providers/presentation";

export const managed = (id: string) => id.startsWith("mituan-device-");
export const routeOnly = (id: string) =>
  managed(id) &&
  ["-codex-claude-", "-claude-desktop-", "-grokbuild-claude-"].some((key) =>
    id.includes(key),
  );

export function matchesPoolCardId(
  providerId: string,
  app: MituanToolId,
  poolType: string,
  planId: string,
): boolean {
  const suffix = `-${app}-${poolType}-${planId}`;
  if (!managed(providerId) || !providerId.endsWith(suffix)) return false;
  const uid = providerId.slice("mituan-device-".length, -suffix.length);
  return /^\d+$/.test(uid);
}

export function protectCard(
  id: string,
  data: CardPresentation,
): CardPresentation {
  if (!managed(id)) return data;
  return {
    ...data,
    editDisabledReason: "请从米团账号刷新卡片",
  };
}
