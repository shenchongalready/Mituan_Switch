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
        ? value
            .replace(/CC Switch/g, "Mituan Switch")
            .replace(/CC-Switch/g, "Mituan-Switch")
            .replace(/\.cc-switch\b/g, DATA_DIR_NAME)
            .replace(/\bcc-switch\.log\b/g, "mituan-switch.log")
            .replace(/\bcc-switch\.exe\b/g, "mituan-switch.exe")
            .replace(/齿轮图标/g, "设置图标")
            .replace(/齒輪圖示/g, "設定圖示")
        : value,
    ),
  );
  // Dynamic apps.<id> keys are missing for some supported tools. Prefer existing translations.
  if (branded?.apps) branded.apps = { ...toolNames, ...branded.apps };
  if (branded?.pluginsPage) {
    if (language === "zh") {
      branded.pluginsPage.loading =
        "正在读取 {{app}} 的插件，首次读取可能需要一两分钟…";
    } else if (language === "zh-TW") {
      branded.pluginsPage.loading =
        "正在讀取 {{app}} 的外掛，首次讀取可能需要一兩分鐘…";
    } else if (language === "en") {
      branded.pluginsPage.loading =
        "Reading {{app}} plugins (first load may take a minute or two)…";
    }
  }
  if (branded?.backgroundTask?.updateCheckFailed) {
    if (language === "zh") {
      branded.backgroundTask.updateCheckFailed.description =
        "检查更新没有成功：{{detail}}。不影响其他功能。";
    } else if (language === "zh-TW") {
      branded.backgroundTask.updateCheckFailed.description =
        "檢查更新沒有成功：{{detail}}。不影響其他功能。";
    } else if (language === "en") {
      branded.backgroundTask.updateCheckFailed.description =
        "Update check failed: {{detail}}. Other features are unaffected.";
    }
  }
  if (branded?.appsPage) {
    if (language === "zh") {
      branded.appsPage.helpBody =
        "在这里安装、升级工具，拖动行首调整组内顺序，选择启用哪些工具，或把已在侧栏隐藏的工具重新显示。";
      branded.appsPage.visibleHelp =
        "关掉后，Mituan Switch 不再管这款工具：它不再出现在侧栏、托盘菜单及各共享配置页，登录和同步卡片也会跳过它；已有数据和工具自己的配置文件原样保留，在路由模式的工具会先切回直连。若只想从侧栏收起，可在该工具页右上角「⋯」点「在侧栏隐藏」；已隐藏的工具会在开关旁显示隐藏图标，点击即可恢复显示。";
      branded.appsPage.shownInSidebar = "{{name}} 已在侧栏显示";
      branded.appsPage.hiddenFromSidebarToast = "已从侧栏隐藏 {{name}}";
      branded.appsPage.hiddenFromSidebarToastDesc =
        "配置仍保持启用，可在「应用」页点开关旁的隐藏图标重新显示。";
      for (const k of [
        "agyDesktopHelp",
        "dshDesktopHelp",
        "opencodeDesktopHelp",
      ] as const) {
        if (typeof branded.appsPage[k] === "string") {
          branded.appsPage[k] = branded.appsPage[k].replace(
            /是否显示由上方/g,
            "是否启用由上方",
          );
        }
      }
    } else if (language === "zh-TW") {
      branded.appsPage.helpBody =
        "在這裡安裝、升級工具，拖動行首調整組內順序，選擇啟用哪些工具，或把已在側欄隱藏的工具重新顯示。";
      branded.appsPage.visibleHelp =
        "關掉後，Mituan Switch 不再管這款工具：它不再出現在側欄、系統匣選單及各共用設定頁，登入和同步卡片也會跳過它；已有資料和工具自己的設定檔原樣保留，在路由模式的工具會先切回直連。若只想從側欄收起，可在該工具頁右上角「⋯」點「在側欄隱藏」；已隱藏的工具會在開關旁顯示隱藏圖示，點擊即可恢復顯示。";
      branded.appsPage.shownInSidebar = "{{name}} 已在側欄顯示";
      branded.appsPage.hiddenFromSidebarToast = "已從側欄隱藏 {{name}}";
      branded.appsPage.hiddenFromSidebarToastDesc =
        "設定仍保持啟用，可在「應用」頁點開關旁的隱藏圖示重新顯示。";
      for (const k of [
        "agyDesktopHelp",
        "dshDesktopHelp",
        "opencodeDesktopHelp",
      ] as const) {
        if (typeof branded.appsPage[k] === "string") {
          branded.appsPage[k] = branded.appsPage[k].replace(
            /是否顯示由上方/g,
            "是否啟用由上方",
          );
        }
      }
    } else if (language === "en") {
      branded.appsPage.helpBody =
        "Install and upgrade tools here, drag row handles to reorder within each vendor group, choose which tools are enabled, or restore tools hidden from the sidebar.";
      branded.appsPage.visibleHelp =
        'When off, Mituan Switch stops managing this tool: it leaves the sidebar, tray menu, and shared config pages, and sign-in or card sync skips it; existing data and the tool\'s own config files stay as they are, and a tool in Routing mode switches back to Direct first. To only hide a tool from the sidebar, open its top-right "⋯" menu and click "Hide from sidebar"; hidden tools show an icon next to the switch here to show them again.';
      branded.appsPage.shownInSidebar = "{{name}} is now shown in the sidebar";
      branded.appsPage.hiddenFromSidebarToast =
        "Hidden {{name}} from the sidebar";
      branded.appsPage.hiddenFromSidebarToastDesc =
        "Its configuration stays enabled. Click the hidden icon next to its switch on the Apps page to show it again.";
      for (const k of [
        "agyDesktopHelp",
        "dshDesktopHelp",
        "opencodeDesktopHelp",
      ] as const) {
        if (typeof branded.appsPage[k] === "string") {
          branded.appsPage[k] = branded.appsPage[k].replace(
            /shows or hides\./g,
            "enables or disables.",
          );
        }
      }
    }
  }
  if (branded?.settings?.features) {
    if (language === "zh") {
      branded.settings.features.help =
        "用不到的功能可以关掉：它的入口会隐藏，Mituan Switch 也不再为它读写各应用的文件。米团账号页和雷达页不受影响，但米团账本与「用量统计」共用页面，关闭「用量统计」会一并隐藏账本。已有数据都留着，可重新打开。";
      if (branded.settings.features.offDesc) {
        branded.settings.features.offDesc.auth =
          "仅影响工具自带的官方账号授权入口；米团账号和已登录的账号照常使用。";
        branded.settings.features.offDesc.usage =
          "Mituan Switch 不再从会话日志导入用量；经路由的请求照常记账。米团账本和它共用页面，关掉后账本也会一起隐藏。";
      }
    } else if (language === "zh-TW") {
      branded.settings.features.help =
        "用不到的功能可以關掉：它的入口會隱藏，Mituan Switch 也不再為它讀寫各應用的檔案。米團帳號頁和雷達頁不受影響，但米團帳本與「用量統計」共用頁面，關閉「用量統計」會一併隱藏帳本。已有資料都留著，可重新打開。";
      if (branded.settings.features.offDesc) {
        branded.settings.features.offDesc.auth =
          "僅影響工具自帶的官方帳號授權入口；米團帳號和已登入的帳號照常使用。";
        branded.settings.features.offDesc.usage =
          "Mituan Switch 不再從工作階段記錄匯入用量；經路由的請求照常記帳。米團帳本和它共用頁面，關掉後帳本也會一起隱藏。";
      }
    } else if (language === "en") {
      branded.settings.features.help =
        "Turn off the features you don't use: the entry is hidden, and Mituan Switch stops reading or writing any app's files for it. The Mituan Account and Radar pages stay available, except turning off Usage also hides Mituan Ledger on that shared page. Your data is kept and you can turn it back on later.";
      if (branded.settings.features.offDesc) {
        branded.settings.features.offDesc.auth =
          "Only affects built-in official account sign-in entries; Mituan Account and signed-in accounts keep working.";
        branded.settings.features.offDesc.usage =
          "Mituan Switch no longer imports usage from session logs. Requests that go through routing are still recorded. Mituan Ledger shares this page and is hidden together when turned off.";
      }
    }
  }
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
          "这里管理各工具的检测、安装与升级，也可拖动行首调整组内顺序。没安装的工具默认在侧栏隐藏，点开关旁的隐藏图标即可显示；一款都没检测到时，会先全部显示。关闭「启用」后，登录和同步都会跳过这款工具。";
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

import type { QueryClient } from "@tanstack/react-query";
import type { CardPresentation } from "@/components/providers/presentation";
import type { Provider } from "@/types";
import type {} from "./types";

export const LEGACY_MITUAN_CARD_NAME = "旧的米团配置";

export const isLegacyMituanCard = (provider: Pick<Provider, "meta">): boolean =>
  provider.meta?.mituanOrigin === "legacy_mituan";

export function cardDisplayName(
  provider: Pick<Provider, "name" | "meta">,
): string {
  return isLegacyMituanCard(provider) ? LEGACY_MITUAN_CARD_NAME : provider.name;
}

export function orderCardsForDisplay<T extends Pick<Provider, "meta">>(
  cards: readonly T[],
): T[] {
  const regular: T[] = [];
  const legacy: T[] = [];
  for (const card of cards) {
    if (isLegacyMituanCard(card)) {
      legacy.push(card);
    } else {
      regular.push(card);
    }
  }
  return legacy.length > 0 ? [...regular, ...legacy] : [...regular];
}

const PROVIDER_STATE_QUERY_KEYS = [
  ["providers"],
  ["failoverQueue"],
  ["availableProvidersForFailover"],
  ["claudeDesktopStatus"],
  ["proxyStatus"],
  ["proxyTakeoverStatus"],
  ["opencodeLiveProviderIds"],
  ["zcode", "liveProviderIds"],
] as const;

export async function invalidateMituanProviderCaches(
  cache: QueryClient,
): Promise<void> {
  await Promise.all([
    cache.invalidateQueries({ queryKey: ["settings"] }),
    ...PROVIDER_STATE_QUERY_KEYS.map((queryKey) =>
      cache.invalidateQueries({ queryKey: [...queryKey] }),
    ),
  ]);
}

export function clearMituanProviderCaches(cache: QueryClient): void {
  for (const queryKey of PROVIDER_STATE_QUERY_KEYS) {
    cache.removeQueries({ queryKey: [...queryKey] });
  }
}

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
