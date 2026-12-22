import { describe, expect, it } from "vitest";
import enLocale from "@/i18n/locales/en.json";
import zhTwLocale from "@/i18n/locales/zh-TW.json";
import zhLocale from "@/i18n/locales/zh.json";
import { KNOWN_APP_TYPES } from "@/types/usage";
import { APP_IDS, APP_IDS_WITH } from "@/config/appSpecs";
import { DEFAULT_VISIBLE_APPS, orderAppIds } from "@/config/appConfig";
import { TOOL_APP_IDS, TOOL_NAMES } from "@/components/apps/useToolManagement";
import {
  DATA_DIR_NAME,
  brandLocale,
  canConnect,
  displayTools,
  tools,
} from "./policy";

describe("visible tools are independent of Mituan device cards", () => {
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
});
