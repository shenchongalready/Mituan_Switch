import constants from "../../tests/config/backendConstants.json";
import specs from "../../tests/config/appSpecs.json";
import { APP_PROFILE_SCOPE } from "@/components/profiles/scope";
import { APP_SPECS } from "@/config/appSpecs";
import { providerNeedsRouting } from "@/utils/providerCapabilities";
import { peakPricingOnByDefault } from "@/components/providers/forms/PeakPricingField";
import { describe, expect, it } from "vitest";
import deLocale from "@/i18n/locales/de.json";
import enLocale from "@/i18n/locales/en.json";
import jaLocale from "@/i18n/locales/ja.json";
import koLocale from "@/i18n/locales/ko.json";
import ptBrLocale from "@/i18n/locales/pt-BR.json";
import ruLocale from "@/i18n/locales/ru.json";
import trLocale from "@/i18n/locales/tr.json";
import zhTwLocale from "@/i18n/locales/zh-TW.json";
import zhLocale from "@/i18n/locales/zh.json";
import { KNOWN_APP_TYPES } from "@/types/usage";
import { APP_IDS, APP_IDS_WITH } from "@/config/appSpecs";
import { FEATURE_IDS, isViewListed, isViewAvailable } from "@/config/features";
import {
  DEFAULT_VISIBLE_APPS,
  orderAppIds,
  isAppManaged,
  resolveVisibleApps,
} from "@/config/appConfig";
import { TOOL_APP_IDS, TOOL_NAMES } from "@/components/apps/useToolManagement";
import type { Provider } from "@/types";
import {
  DATA_DIR_NAME,
  LEGACY_MITUAN_CARD_NAME,
  brandLocale,
  canConnect,
  cardDisplayName,
  displayTools,
  isLegacyMituanCard,
  orderCardsForDisplay,
  tools,
} from "./policy";

describe("visible tools are independent of Mituan device cards", () => {
  it("keeps account and radar independent of all optional features", () => {
    const off = { disabledFeatures: [...FEATURE_IDS] };
    for (const view of ["auth", "radar"] as const) {
      expect(isViewListed(off, view)).toBe(true);
      expect(isViewAvailable(off, view)).toBe(true);
    }
    expect(isViewListed(off, "usage")).toBe(false);
  });

  it("hides uninstalled tools without disabling and respects explicit opt-outs", () => {
    const hidden = {
      visibleApps: { ...DEFAULT_VISIBLE_APPS, codex: false, stepcode: true },
    };
    expect(isAppManaged(hidden, "codex")).toBe(true);
    expect(resolveVisibleApps(hidden).codex).toBe(false);
    expect(Object.keys(resolveVisibleApps(hidden)).sort()).toEqual(
      [...displayTools].sort(),
    );
    const disabled = { managedApps: ["claude"] };
    expect(isAppManaged(disabled, "codex")).toBe(false);
    expect(resolveVisibleApps(disabled).codex).toBe(false);
  });

  it("includes the 13 tools, supported usage filters and both Qoder installers", () => {
    expect([...APP_IDS].sort()).toEqual([...displayTools].sort());
    expect(Object.keys(DEFAULT_VISIBLE_APPS).sort()).toEqual(
      [...displayTools].sort(),
    );
    expect(KNOWN_APP_TYPES).toEqual(
      APP_IDS.filter((id) => id !== "claude-desktop"),
    );
    expect(TOOL_NAMES).toEqual(
      expect.arrayContaining(["grok", "qoder", "qodercn"]),
    );
    const installers = TOOL_NAMES.map((t) => TOOL_APP_IDS[t]);
    expect(
      new Set([...installers, "claude-desktop", "workbuddy", "zcode"]),
    ).toEqual(new Set(displayTools));
    expect(APP_IDS_WITH.localProxy).toEqual(
      expect.arrayContaining(["gemini", "grokbuild", "agy"]),
    );
  });

  it("restricts each tool to its supported transports", () => {
    expect(tools).toEqual(displayTools);
    for (const kind of ["claude", "gpt"]) {
      expect(canConnect("claude-desktop", kind, "direct")).toBe(false);
      expect(canConnect("grokbuild", kind, "stack")).toBe(false);
      expect(canConnect("grokbuild", kind, "route")).toBe(kind === "claude");
      expect(canConnect("grokbuild", kind, "direct")).toBe(kind === "gpt");
      for (const mode of ["direct", "route", "stack"]) {
        expect(canConnect("claude-desktop", kind, mode)).toBe(
          mode !== "direct",
        );
        expect(canConnect("gemini", kind, mode)).toBe(
          kind === "gpt" && mode === "direct",
        );
      }
    }
    for (const app of [
      "qoder",
      "mcode",
      "zcode",
      "dsh",
      "kimi",
      "workbuddy",
      "agy",
    ])
      for (const kind of ["gpt", "claude"]) {
        expect(canConnect(app, kind, "direct")).toBe(true);
        for (const mode of ["route", "stack"])
          expect(canConnect(app, kind, mode)).toBe(false);
      }
    const excluded = [
      "openclaw",
      "hermes",
      "pi",
      "omp",
      "copilot",
      "codebuddy",
      "stepcode",
    ];
    expect(orderAppIds(excluded).sort()).toEqual([...displayTools].sort());
    for (const app of [...displayTools, ...excluded]) {
      if (tools.some((id) => id === app)) continue;
      for (const kind of ["gpt", "claude"])
        for (const mode of ["direct", "route", "stack"])
          expect(canConnect(app, kind, mode)).toBe(false);
    }
  });
});

function collectStrings(
  obj: unknown,
  prefix = "",
  out: Array<[string, string]> = [],
): Array<[string, string]> {
  if (typeof obj === "string") {
    out.push([prefix, obj]);
    return out;
  }
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      collectStrings(v, prefix ? `${prefix}.${k}` : k, out);
    }
  }
  return out;
}

function extractPlaceholders(text: string): string[] {
  return [...text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1]);
}

describe("brandLocale overrides and DATA_DIR_NAME", () => {
  it("exports DATA_DIR_NAME as .mituan-switch and overrides zh, zh-TW, and en cleanly with matching placeholder counts", () => {
    expect(DATA_DIR_NAME).toBe(".mituan-switch");

    const locales = [
      ["zh", zhLocale],
      ["zh-TW", zhTwLocale],
      ["en", enLocale],
    ] as const;

    // 豁免非米团本机目录/日志/程序文件名的上游字样：
    // - hermes.form.providerKeyBuiltin*：描述写入 Hermes 配置的供应商标识示例，后端未改名，文案不得自行替换
    // - providerForm.partnerPromotion.*：第三方商户充值优惠码（"cc-switch"），改动会导致优惠码失效
    // - settings.s3Sync.bucketPlaceholder：外部云端存储桶名称示例，非米团本机目录、日志或程序文件名
    const allowedCcSwitchKeys = new Set([
      "hermes.form.providerKeyBuiltin",
      "hermes.form.providerKeyBuiltinLocked",
      "providerForm.partnerPromotion.packycode",
      "providerForm.partnerPromotion.openmodel",
      "settings.s3Sync.bucketPlaceholder",
    ]);

    for (const [lang, rawLocale] of locales) {
      const branded = brandLocale(rawLocale, lang) as Record<string, any>;

      // v4.0.61 新增的 33 个文案键（含两处带 "CC Switch" 的 Skills 文件缺失文案）在三语下全部无上游品牌、目录或网址泄露
      const v4061NewKeys = [
        "appsPage.codexPlatformPackageUnavailable",
        "appsPage.companionDesktopHelp",
        "mode.roleBindingDefault",
        "mode.roleBindingDefaultModel",
        "mode.roleBindingInvalid",
        "mode.roleBindingInvalidTag",
        "mode.roleBindingsLead",
        "mode.roleBindingsReset",
        "mode.roleBindingsTitle",
        "mode.roleBindingsUnavailable",
        "provider.roleBindingsFailed",
        "provider.roleBindingsSaved",
        "quota.remainingLimit",
        "quota.remainingLimitFull",
        "quota.usedAmount",
        "skillsPage.missing.badge",
        "skillsPage.missing.body",
        "skillsPage.missing.confirmBody",
        "skillsPage.missing.confirmButton",
        "skillsPage.missing.confirmTitle",
        "skillsPage.missing.confirmTitleOne",
        "skillsPage.missing.listAria",
        "skillsPage.missing.review",
        "skillsPage.missing.title",
        "skillsPage.missing.uninstallNote",
        "skillsPage.toast.missingRemoved",
        "subscription.copilotCountUsed",
        "usage.sources.cadenceBackground",
        "usage.sources.cadenceForeground",
        "usage.sources.cadenceTitle",
        "usage.sources.coverageSummary",
        "usage.sources.supportedLabel",
        "usage.sources.unsupportedLabel",
      ] as const;

      expect(branded.skillsPage.missing.body).toContain("Mituan Switch");
      expect(branded.skillsPage.missing.confirmBody).toContain("Mituan Switch");

      for (const keyPath of v4061NewKeys) {
        const value = keyPath
          .split(".")
          .reduce<unknown>(
            (acc, seg) => (acc as Record<string, unknown>)?.[seg],
            branded,
          );
        expect(typeof value, `${lang}:${keyPath} exists`).toBe("string");
        expect(value as string, `${lang}:${keyPath} brand`).not.toMatch(
          /CC Switch|\.cc-switch|ccswitch\.io|https?:\/\//i,
        );
      }

      // Hermes 供应商标识示例保持上游原样，不被前端替换
      expect(branded.hermes.form.providerKeyBuiltin).toContain(
        "cc-switch-{{key}}",
      );
      expect(branded.hermes.form.providerKeyBuiltinLocked).toContain(
        "cc-switch-{{key}}",
      );

      // 1) 插件页首次读取耗时提示
      expect(branded.pluginsPage.loading).toContain("{{app}}");
      if (lang === "zh") {
        expect(branded.pluginsPage.loading).toContain(
          "首次读取可能需要一两分钟",
        );
      } else if (lang === "zh-TW") {
        expect(branded.pluginsPage.loading).toContain(
          "首次讀取可能需要一兩分鐘",
        );
      } else {
        expect(branded.pluginsPage.loading).toMatch(/first load.*minute/i);
      }

      // 2) 配置目录输入框示例引用 DATA_DIR_NAME
      expect(branded.settings.browsePlaceholderApp).toContain(
        `C:\\Users\\Administrator\\${DATA_DIR_NAME}`,
      );
      expect(branded.settings.browsePlaceholderApp).not.toMatch(/cc-switch/i);

      // 3) 更新检查失败提示去掉 dl.ccswitch.io / github.com，保留 {{detail}} 占位符
      expect(branded.backgroundTask.updateCheckFailed.description).not.toMatch(
        /ccswitch\.io|github\.com/i,
      );
      expect(branded.backgroundTask.updateCheckFailed.description).toContain(
        "{{detail}}",
      );

      // 4) 后端 2568bcddb 已将诊断日志改名为 mituan-switch.log，三语说明同步更新
      expect(branded.settings.advanced.logConfig.enabledDescription).toContain(
        "mituan-switch.log",
      );
      expect(
        branded.settings.advanced.logConfig.enabledDescription,
      ).not.toMatch(/cc-switch/i);

      // 全量扫描：无 ccswitch.io，除暂缓的日志键与第三方优惠码外无 cc-switch，且每条文案占位符数量与名称同原文一致
      const rawMap = new Map(collectStrings(rawLocale));
      for (const [keyPath, text] of collectStrings(branded)) {
        expect(text, `${lang}:${keyPath} ccswitch.io`).not.toMatch(
          /ccswitch\.io/i,
        );
        if (!allowedCcSwitchKeys.has(keyPath)) {
          expect(text, `${lang}:${keyPath} cc-switch`).not.toMatch(
            /cc-switch/i,
          );
        }
        const rawText = rawMap.get(keyPath);
        if (rawText !== undefined && keyPath !== "mituanTour.noModes") {
          const rawTokens = extractPlaceholders(rawText);
          const brandedTokens = extractPlaceholders(text);
          expect(brandedTokens.length, `${lang}:${keyPath} count`).toBe(
            rawTokens.length,
          );
          expect([...brandedTokens].sort(), `${lang}:${keyPath} names`).toEqual(
            [...rawTokens].sort(),
          );
        }
      }
    }
  });

  it("replaces CC Switch (including hyphenated CC-Switch) across all 9 locales for 1.0.7 keys and has zero missing translation keys", () => {
    const allLocales = [
      ["zh", zhLocale],
      ["zh-TW", zhTwLocale],
      ["en", enLocale],
      ["ja", jaLocale],
      ["ko", koLocale],
      ["de", deLocale],
      ["ru", ruLocale],
      ["tr", trLocale],
      ["pt-BR", ptBrLocale],
    ] as const;

    const zhKeys = new Set(collectStrings(zhLocale).map(([k]) => k));
    expect(zhKeys.size).toBeGreaterThan(4500);

    const v107CheckKeys = [
      "appsPage.appState",
      "appsPage.stateEnabled",
      "appsPage.stateHidden",
      "appsPage.stateDisabled",
      "appsPage.appEnabled",
      "appsPage.appDisabled",
      "appsPage.appDisabledDesc",
      "appsPage.appDisabledRouteDesc",
      "appsPage.columnVisible",
      "appsPage.visibleHelp",
      "appsPage.detectionFailed",
      "appsPage.detectionFailedHint",
      "codexConfig.managedRouteHint",
      "codexConfig.contextWindow500K",
      "mode.dialog.needsRouteLead",
      "mode.dialog.turnOnRouteAndUse",
      "providerForm.partnerPromotion.layso",
      "quota.reason.codexLoginExpired",
      "quota.reason.codexLoginExpiredDetail",
      "settings.features.title",
      "settings.features.help",
      "settings.features.turnedOn",
      "settings.features.turnedOff",
      "settings.features.willLeaveRoute",
      "settings.features.leftRoute",
      "settings.features.stackNeedsRouting",
      "settings.features.offDesc.mcp",
      "settings.features.offDesc.skills",
      "settings.features.offDesc.prompts",
      "settings.features.offDesc.plugins",
      "settings.features.offDesc.sessions",
      "settings.features.offDesc.auth",
      "settings.features.offDesc.usage",
      "settings.features.offDesc.routing",
      "settings.features.offDesc.stack",
      "settings.general.visibleApps",
      "stepcode.current.stateUnavailableHint",
      "authCenter.stepcode.invalid",
      "authCenter.stepcode.removeNote",
      "tutorial.appsPage.body",
      "tutorial.setup.appsBody",
      "tutorial.setup.featuresBody",
      "tutorial.setup.providersPending",
    ] as const;

    for (const [lang, rawLocale] of allLocales) {
      const rawEntries = collectStrings(rawLocale);
      const rawKeySet = new Set(rawEntries.map(([k]) => k));
      // 9 语种翻译键完全对齐，0 缺失
      expect(rawKeySet.size, `${lang} key count`).toBe(zhKeys.size);
      for (const key of zhKeys) {
        expect(rawKeySet.has(key), `${lang} missing ${key}`).toBe(true);
      }

      const branded = brandLocale(rawLocale, lang) as Record<string, any>;
      for (const keyPath of v107CheckKeys) {
        const value = keyPath
          .split(".")
          .reduce<unknown>(
            (acc, seg) => (acc as Record<string, unknown>)?.[seg],
            branded,
          );
        expect(typeof value, `${lang}:${keyPath} string`).toBe("string");
        expect(value as string, `${lang}:${keyPath} brand`).not.toMatch(
          /CC[\s-]Switch|\.cc-switch|ccswitch\.io/i,
        );
      }

      // 全量扫描：任何语言在 brandLocale 后都不残留大写品牌名 CC Switch / CC-Switch
      for (const [keyPath, text] of collectStrings(branded)) {
        expect(text, `${lang}:${keyPath} CC Switch`).not.toMatch(
          /CC[\s-]Switch|\.cc-switch\b|\bcc-switch\.(?:log|exe)\b|ccswitch\.io/,
        );
      }
    }

    // v4.0.66 的共用桌面端说明和三态菜单取代旧开关与隐藏图标。
    const zhBranded = brandLocale(zhLocale, "zh") as Record<string, any>;
    const zhTwBranded = brandLocale(zhTwLocale, "zh-TW") as Record<string, any>;
    const enBranded = brandLocale(enLocale, "en") as Record<string, any>;
    for (const locale of [zhBranded, zhTwBranded, enBranded]) {
      const page = locale.appsPage;
      expect(page.companionDesktopHelp).toContain(page.columnVisible);
      expect(page.hiddenFromSidebarToastDesc).toContain(page.stateEnabled);
      for (const state of [page.stateEnabled, page.stateHidden, page.stateDisabled])
        expect(page.visibleHelp).toContain(state);
    }
    expect(zhBranded.appsPage.visibleHelp).toContain("默认只隐藏，不停用");
    expect(zhBranded.appsPage.visibleHelp).toContain("登录和同步卡片都会跳过");
    expect(zhBranded.settings.features.help).toContain(
      "米团账号页和雷达页不受影响",
    );
    expect(zhBranded.settings.features.help).toContain(
      "关闭「用量统计」会一并隐藏账本",
    );
    expect(zhTwBranded.settings.features.help).toContain(
      "關閉「用量統計」會一併隱藏帳本",
    );
    expect(enBranded.settings.features.help).toContain(
      "turning off Usage also hides Mituan Ledger",
    );
    expect(zhBranded.settings.features.offDesc.usage).toContain(
      "米团账本和它共用页面，关掉后账本也会一起隐藏。",
    );
    expect(zhTwBranded.settings.features.offDesc.usage).toContain(
      "米團帳本和它共用頁面，關掉後帳本也會一起隱藏。",
    );
    expect(enBranded.settings.features.offDesc.usage).toContain(
      "Mituan Ledger shares this page and is hidden together when turned off.",
    );
  });
});

describe("cardDisplayName and orderCardsForDisplay pure helpers", () => {
  it("formats legacy_mituan as 旧的米团配置, preserves official_original and untagged cards, and never guesses origin", () => {
    const legacyCard: Provider = Object.freeze({
      id: "default",
      name: "default",
      sortIndex: 0,
      settingsConfig: {},
      meta: Object.freeze({ mituanOrigin: "legacy_mituan" as const }),
    });
    const officialDefaultCard: Provider = Object.freeze({
      id: "default",
      name: "OpenAI 官方（原有配置）",
      websiteUrl: "https://chatgpt.com",
      settingsConfig: {},
      meta: Object.freeze({ mituanOrigin: "official_original" as const }),
    });
    const officialRenamedCard: Provider = Object.freeze({
      id: "default",
      name: "成员自定义官方名",
      websiteUrl: "https://claude.ai",
      settingsConfig: {},
      meta: Object.freeze({ mituanOrigin: "official_original" as const }),
    });
    const untaggedDefaultLookingCard: Provider = Object.freeze({
      id: "default",
      name: "default",
      websiteUrl: "https://api.mituan.example/v1",
      settingsConfig: Object.freeze({
        auth: { OPENAI_API_KEY: "sk-mituan-legacy-looking" },
      }),
    });

    expect(isLegacyMituanCard(legacyCard)).toBe(true);
    expect(cardDisplayName(legacyCard)).toBe(LEGACY_MITUAN_CARD_NAME);
    expect(cardDisplayName(legacyCard)).toBe("旧的米团配置");
    expect(legacyCard.name).toBe("default");

    expect(isLegacyMituanCard(officialDefaultCard)).toBe(false);
    expect(cardDisplayName(officialDefaultCard)).toBe(
      "OpenAI 官方（原有配置）",
    );
    expect(cardDisplayName(officialRenamedCard)).toBe("成员自定义官方名");

    // 无 mituanOrigin 字段时绝不按 id、name、网址或令牌猜测来源
    expect(isLegacyMituanCard(untaggedDefaultLookingCard)).toBe(false);
    expect(cardDisplayName(untaggedDefaultLookingCard)).toBe("default");
  });

  it("stably moves legacy_mituan cards to the end without mutating the input array or any card object", () => {
    const legacyFirst: Provider = Object.freeze({
      id: "default",
      name: "default",
      sortIndex: 0,
      settingsConfig: {},
      meta: Object.freeze({ mituanOrigin: "legacy_mituan" as const }),
    });
    const mituanGpt: Provider = Object.freeze({
      id: "mituan-device-4-codex-gpt-17",
      name: "米团 · GPT",
      sortIndex: 1,
      settingsConfig: {},
    });
    const officialOriginal: Provider = Object.freeze({
      id: "official-seed",
      name: "Claude 官方（原有配置）",
      sortIndex: 2,
      settingsConfig: {},
      meta: Object.freeze({ mituanOrigin: "official_original" as const }),
    });
    const legacySecond: Provider = Object.freeze({
      id: "legacy-backup",
      name: "历史米团",
      sortIndex: 3,
      settingsConfig: {},
      meta: Object.freeze({ mituanOrigin: "legacy_mituan" as const }),
    });
    const untaggedDefault: Provider = Object.freeze({
      id: "default-untagged",
      name: "default",
      sortIndex: 4,
      settingsConfig: {},
    });

    const alreadySorted = Object.freeze([
      legacyFirst,
      mituanGpt,
      officialOriginal,
      legacySecond,
      untaggedDefault,
    ]);

    const ordered = orderCardsForDisplay(alreadySorted);

    expect(ordered).not.toBe(alreadySorted);
    expect(ordered.map((card) => card.id)).toEqual([
      "mituan-device-4-codex-gpt-17",
      "official-seed",
      "default-untagged",
      "default",
      "legacy-backup",
    ]);

    // 原对象引用、名称与 sortIndex 均未被改写
    expect(ordered[0]).toBe(mituanGpt);
    expect(ordered[1]).toBe(officialOriginal);
    expect(ordered[2]).toBe(untaggedDefault);
    expect(ordered[3]).toBe(legacyFirst);
    expect(ordered[4]).toBe(legacySecond);
    expect(legacyFirst.name).toBe("default");
    expect(legacyFirst.sortIndex).toBe(0);
    expect(legacySecond.name).toBe("历史米团");
    expect(legacySecond.sortIndex).toBe(3);

    // 无 legacy_mituan 卡片时保持原顺序且返回新数组
    const noLegacyInput = Object.freeze([
      untaggedDefault,
      mituanGpt,
      officialOriginal,
    ]);
    const noLegacyOrdered = orderCardsForDisplay(noLegacyInput);
    expect(noLegacyOrdered).not.toBe(noLegacyInput);
    expect(noLegacyOrdered).toEqual([
      untaggedDefault,
      mituanGpt,
      officialOriginal,
    ]);
  });
});

it("matches the same unchanged capability, routing, ordering and pricing fixtures as Rust for the retained tools", () => {
  expect(FEATURE_IDS).toEqual(constants.features);
  for (const id of displayTools) {
    const {
      additive,
      localProxy,
      routeMode,
      stack,
      desktopApp,
      restartToApply,
    } = APP_SPECS[id];
    expect({
      id,
      additive,
      localProxy,
      routeMode,
      stack,
      desktopApp,
      restartToApply,
    }).toEqual(specs.find((row) => row.id === id));
    expect(APP_PROFILE_SCOPE[id] ?? null).toBe(constants.profileScopeByApp[id]);
    for (const row of constants.providerNeedsRouting) {
      expect(
        providerNeedsRouting(id, row.provider as unknown as Provider),
        id,
      ).toBe(row.needsRouting[id]);
    }
  }
  for (const row of constants.appOrder) {
    expect(orderAppIds(row.saved)).toEqual(
      row.ordered.filter((id) => displayTools.some((tool) => tool === id)),
    );
  }
  for (const [url, flag] of Object.entries(constants.peakPricingByUrl)) {
    expect(peakPricingOnByDefault(url)).toBe(flag);
  }
});
