import { render, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import UsageFooter from "@/components/UsageFooter";
import { TONE_FILL, TONE_TEXT } from "@/components/quota/QuotaLines";
import { lineHint, tierLine } from "@/components/quota/quotaRules";
import i18n, { ensureLocaleLoaded, i18nReady } from "@/i18n";
import enLocale from "@/i18n/locales/en.json";
import zhTwLocale from "@/i18n/locales/zh-TW.json";
import zhLocale from "@/i18n/locales/zh.json";
import { queryClient as appQueryClient } from "@/lib/query/queryClient";
import { TrayPanel } from "@/tray-panel/TrayPanel";
import { trayPanelApi, type PanelPlacement } from "@/tray-panel/api";
import type { Provider, Settings, UsageData } from "@/types";
import { AccountSignedInView } from "./AccountSignedInView";
import { LedgerView } from "./LedgerView";
import { computePoolQuota, resolvePoolStatusChip } from "./errors";
import {
  POOL_QUOTA_TEMPLATES,
  createPoolQuotaTranslator,
  poolInlineBalance,
  poolQuotaLine,
  type PoolQuotaLocale,
} from "./poolQuota";
import { formatSummaryQuotaWithUnit, resolveCurrencyConfig } from "./currency";
import type { QuotaDisplay } from "./types";

const usage = vi.hoisted(() => vi.fn());
const settingsState = vi.hoisted(() => ({
  current: {} as Partial<Settings>,
}));

vi.mock("@/lib/query/queries", async (load) => ({
  ...(await load<typeof import("@/lib/query/queries")>()),
  useUsageQuery: usage,
  useSettingsQuery: () => ({ data: settingsState.current }),
}));
vi.mock("@/tray-panel/api", async (load) => ({
  ...(await load<typeof import("@/tray-panel/api")>()),
  trayPanelApi: {
    state: vi.fn(),
    placement: vi.fn(),
    layout: vi.fn(async () => {}),
    hide: vi.fn(async () => {}),
  },
}));
vi.mock("@/tray-panel/UsageTab", () => ({ UsageTab: () => null }));

beforeEach(async () => {
  await i18nReady;
  await ensureLocaleLoaded("zh");
  await i18n.changeLanguage("zh");
  settingsState.current = {};
  appQueryClient.clear();
  localStorage.clear();
  localStorage.setItem("language", "zh");
});

afterEach(() => {
  cleanup();
  appQueryClient.clear();
  localStorage.clear();
});

const noop = () => {};
const provider: Provider = {
  id: "mituan-device-7-claude-gpt-17",
  name: "米团 · GPT",
  settingsConfig: {},
  meta: {
    usage_script: {
      language: "javascript",
      code: "",
      enabled: true,
      templateType: "mituan_pool",
      autoQueryInterval: 5,
    },
  },
};

const cases: QuotaDisplay[] = [
  { quota_per_unit: 500000, quota_display_type: "USD" },
  {
    quota_per_unit: 500000,
    quota_display_type: "CNY",
    usd_exchange_rate: 7.12,
  },
  {
    quota_per_unit: 500000,
    quota_display_type: "CUSTOM",
    custom_currency_symbol: "币",
    custom_currency_exchange_rate: 2,
  },
  { quota_per_unit: 500000, quota_display_type: "TOKENS" },
  {},
];

function mockTrayWithSingleUsage(data: UsageData) {
  vi.mocked(trayPanelApi.placement).mockResolvedValue({
    seq: 1,
    platform: "windows",
    side: "left",
    edge: "bottom",
    scaleFactor: 1,
    boundsTop: -1000,
    boundsBottom: 0,
    mainWidth: 320,
    subWidth: 300,
    gap: 0,
    radius: 8,
    layout: "joined",
    glass: "frosted",
    texts: { configTab: "配置", usageTab: "用量" },
  } as PanelPlacement);
  vi.mocked(trayPanelApi.state).mockResolvedValue({
    problems: [],
    feedback: null,
    lightweight: false,
    quitHint: null,
    apps: [
      {
        name: "Claude Code",
        app: "claude",
        current: provider.name,
        mode: "直连",
        modeKind: "direct",
        header: null,
        checkedText: null,
        attention: null,
        addId: null,
        addText: "",
        rows: [],
        quota: {
          lines: [
            {
              mituan: data,
              text: "",
              emphasis: null,
              left: null,
              warn: false,
              resetsAt: null,
            },
          ],
          note: null,
          resetCredits: null,
        },
      },
    ],
  });
}

it.each(cases)(
  "shows percentage + upstream countdown on card, inline percentage in tray, and converted amounts in account & hover for %j",
  async (display) => {
    const futureResetSec = Math.floor(Date.now() / 1000) + 6 * 86400 + 6 * 3600;
    const pool = {
      title: "测试池",
      pool_type: "gpt",
      plan_id: "17",
      status: "active",
      authorized: true,
      allowed_models: ["sample"],
      total_quota: 1000000,
      used_quota: 810000,
      remaining_quota: 190000,
      reset_at: futureResetSec,
      ...display,
    };
    const data: UsageData = {
      planName: pool.title,
      isValid: true,
      used: pool.used_quota,
      total: pool.total_quota,
      remaining: pool.remaining_quota,
      extra: JSON.stringify({ ...display, reset_at: pool.reset_at }),
    };
    usage.mockReturnValue({
      data: { success: true, data: [data] },
      refetch: noop,
    });
    mockTrayWithSingleUsage(data);

    const view = render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <TooltipProvider>
          <section data-testid="account">
            <AccountSignedInView
              pools={[pool]}
              busy={false}
              error={null}
              notice=""
              onSyncAllCards={noop}
              onApplyDefaults={noop}
              onReload={noop}
              onOpenLogout={noop}
            />
          </section>
          <section data-testid="card-inline">
            <UsageFooter
              provider={provider}
              appId="claude"
              providerId={provider.id}
              inline
              usageEnabled
            />
          </section>
          <section data-testid="card-bars">
            <UsageFooter
              provider={provider}
              appId="claude"
              providerId={provider.id}
              inline={false}
              usageEnabled
            />
          </section>
          <section data-testid="tray">
            <TrayPanel />
          </section>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const currency = resolveCurrencyConfig(display);
    const expectedRemaining = formatSummaryQuotaWithUnit(190000, currency);
    const expectedTotal = formatSummaryQuotaWithUnit(1000000, currency);
    const expectedUsed = formatSummaryQuotaWithUnit(810000, currency);

    // 6. 账号页保持完整金额 + 百分比 + 重置时间，且 19%（<20%）显示「快用完」
    const account = view.getByTestId("account");
    expect(account).toHaveTextContent(
      expectedRemaining.replace(" 额度单位", ""),
    );
    expect(account).toHaveTextContent("19%");
    expect(account).toHaveTextContent("快用完");
    if (!display.quota_display_type) {
      expect(account).toHaveTextContent("额度单位");
    }

    // 2 & 3. 卡片显示「剩余 19%」+ 上游重置倒计时（6d05h / 6d06h），金额在悬停 title 中，重置只说一次
    const cardInline = view.getByTestId("card-inline");
    expect(cardInline).toHaveTextContent("剩余 19%");
    expect(cardInline).toHaveTextContent(/6d0[56]h/);
    const cardButton = cardInline.querySelector("button[title]");
    expect(cardButton).not.toBeNull();
    const cardHover = cardButton?.getAttribute("title") ?? "";
    expect(cardHover).toContain(`剩余 ${expectedRemaining}`);
    expect(cardHover).toContain(`总额度 ${expectedTotal}`);
    expect(cardHover).toContain(`已用 ${expectedUsed}`);
    expect(cardHover).toMatch(/\d+\/\d+ \d{2}:\d{2} · 6d0[56]h后重置/);
    expect(cardHover).not.toContain("重置 ·");
    expect(cardHover.match(/重置/g)).toHaveLength(1);

    // QuotaBars（展开模式）同样显示百分比与上游重置倒计时
    const cardBars = view.getByTestId("card-bars");
    expect(cardBars).toHaveTextContent("剩余 19%");
    expect(cardBars).toHaveTextContent(/6d0[56]h后重置/);

    // 4. 托盘行内仅显示百分比（19%，<20% 橙色），不挤入倒计时；悬停 title 含金额与重置倒计时，重置只说一次
    const tray = view.getByTestId("tray");
    await waitFor(() => expect(tray).toHaveTextContent("19%"));
    expect(tray).toHaveTextContent("米团 · GPT · 直连");
    expect(tray.querySelector("[data-quota-grid]")).toBeNull();
    const trayBadge = tray.querySelector<HTMLElement>("[title*=测试池]");
    expect(trayBadge).not.toBeNull();
    expect(trayBadge?.textContent).toBe("19%");
    expect(trayBadge?.className).toContain("text-amber-500");
    const trayHover = trayBadge?.getAttribute("title") ?? "";
    expect(trayHover).toContain(`剩余 ${expectedRemaining}`);
    expect(trayHover).toContain(`总额度 ${expectedTotal}`);
    expect(trayHover).toContain(`已用 ${expectedUsed}`);
    expect(trayHover).toMatch(/\d+\/\d+ \d{2}:\d{2} · 6d0[56]h后重置/);
    expect(trayHover).not.toContain("重置 ·");
    expect(trayHover.match(/重置/g)).toHaveLength(1);
  },
);

it("follows upstream 20% orange and 0% red thresholds and supports quotaDisplay 'used' switch", () => {
  const nowMs = 1_800_000_000_000;
  const futureSec = Math.floor(nowMs / 1000) + 7200; // +2h
  const extra = JSON.stringify({
    quota_per_unit: 500000,
    quota_display_type: "USD",
    reset_at: futureSec,
  });

  // 20% 剩余 -> 正常绿色（不低于 20%）
  const at20 = poolQuotaLine(
    {
      planName: "主力池",
      isValid: true,
      total: 100_000_000,
      used: 80_000_000,
      remaining: 20_000_000,
      extra,
    },
    { now: nowMs },
  );
  expect(at20.text).toBe("剩余 20%");
  expect(at20.tone).toBe("normal");
  expect(
    poolInlineBalance(
      {
        planName: "主力池",
        isValid: true,
        total: 100_000_000,
        used: 80_000_000,
        remaining: 20_000_000,
        extra,
      },
      { now: nowMs },
    ).className,
  ).toBeUndefined();

  // 19% 剩余（< 20%）-> 警告橙色
  const at19 = poolQuotaLine(
    {
      planName: "主力池",
      isValid: true,
      total: 100_000_000,
      used: 81_000_000,
      remaining: 19_000_000,
      extra,
    },
    { now: nowMs },
  );
  expect(at19.text).toBe("剩余 19%");
  expect(at19.tone).toBe("warning");
  expect(
    poolInlineBalance(
      {
        planName: "主力池",
        isValid: true,
        total: 100_000_000,
        used: 81_000_000,
        remaining: 19_000_000,
        extra,
      },
      { now: nowMs },
    ).className,
  ).toBe("text-amber-500");

  // 0% 已用完 -> 红色「已用完」
  const exhaustedData: UsageData = {
    planName: "主力池",
    isValid: true,
    total: 100_000_000,
    used: 100_000_000,
    remaining: 0,
    extra,
  };
  const exhausted = poolQuotaLine(exhaustedData, { now: nowMs });
  expect(exhausted.text).toBe("已用完");
  expect(exhausted.tone).toBe("danger");
  const exhaustedTray = poolInlineBalance(exhaustedData, { now: nowMs });
  expect(exhaustedTray.emphasis).toBe("已用完");
  expect(exhaustedTray.className).toBe("text-red-500");
  expect(exhaustedTray.text).toContain("剩余 $0 · 总额度 $200 · 已用 $200");

  // 设置切换为「显示已用」（quotaDisplay = "used"）时，文字变为「已用 81%」，颜色仍按剩余 19% 保持橙色
  appQueryClient.setQueryData<Partial<Settings>>(["settings"], {
    quotaDisplay: "used",
  });
  const usedMode = poolQuotaLine(
    {
      planName: "主力池",
      isValid: true,
      total: 100_000_000,
      used: 81_000_000,
      remaining: 19_000_000,
      extra,
    },
    { now: nowMs },
  );
  expect(usedMode.text).toBe("已用 81%");
  expect(usedMode.emphasis).toBe("81%");
  expect(usedMode.tone).toBe("warning");
});

it("shows only percentage without countdown when reset_at is missing or already past", () => {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const extraObj of [{}, { reset_at: 0 }, { reset_at: nowSec - 3600 }]) {
    const data: UsageData = {
      planName: "无重置时间池",
      isValid: true,
      total: 100_000_000,
      used: 24_000_000,
      remaining: 76_000_000,
      extra: JSON.stringify({
        quota_per_unit: 500000,
        quota_display_type: "USD",
        ...extraObj,
      }),
    };
    usage.mockReturnValue({
      data: { success: true, data: [data] },
      refetch: noop,
    });
    const view = render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <TooltipProvider>
          <UsageFooter
            provider={provider}
            appId="claude"
            providerId={provider.id}
            inline
            usageEnabled
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(view.container).toHaveTextContent("剩余 76%");
    // 无倒计时时钟图标，悬停说明中也不出现「后重置」
    expect(view.container.querySelector("svg.lucide-clock")).toBeNull();
    const title =
      view.container.querySelector("button[title]")?.getAttribute("title") ??
      "";
    expect(title).toContain("剩余 $152 · 总额度 $200 · 已用 $48");
    expect(title).not.toContain("后重置");
    expect(title).not.toContain(" 重置");
    cleanup();
  }
});

it.each(["未登录", "未授权", "号池未授权", "已停用", "号池已停用", "查询失败"])(
  "keeps %s text unchanged without manufacturing a percentage",
  (reason) => {
    const d = { isValid: false, invalidMessage: reason };
    expect(poolQuotaLine(d).text).toBe(reason);
    expect(poolQuotaLine(d).resetsAt).toBeUndefined();
    expect(poolInlineBalance(d).emphasis).toBe(reason);
    expect(poolInlineBalance(d).className).toBe("text-muted-foreground");
  },
);

it("handles unlimited, missing fields, and zero remaining cleanly", () => {
  const unlimited: UsageData = {
    planName: "无限池",
    isValid: true,
    total: 0,
    used: 6_000_000,
    extra: JSON.stringify({
      quota_per_unit: 500000,
      quota_display_type: "USD",
      reset_at: Math.floor(Date.now() / 1000) + 86400,
    }),
  };
  const unlimitedLine = poolQuotaLine(unlimited);
  expect(unlimitedLine.text).toBe("不限额");
  expect(unlimitedLine.resetsAt).toBeUndefined();
  expect(unlimitedLine.detail).toBe("无限池 · 不限额 · 已用 $12");
  expect(poolInlineBalance(unlimited).emphasis).toBe("不限额");
  expect(poolInlineBalance(unlimited).text).toBe("无限池 · 不限额 · 已用 $12");

  // 渲染到卡片上时，不限额同样不显示百分比与倒计时
  usage.mockReturnValue({
    data: { success: true, data: [unlimited] },
    refetch: noop,
  });
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TooltipProvider>
        <UsageFooter
          provider={provider}
          appId="claude"
          providerId={provider.id}
          inline
          usageEnabled
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  expect(view.container).toHaveTextContent("不限额");
  expect(view.container.textContent).not.toContain("%");
  expect(view.container.querySelector("svg.lucide-clock")).toBeNull();
  cleanup();

  // 缺少 remaining 且 total > 0 -> 额度查询失败
  expect(poolQuotaLine({ isValid: true, total: 3, used: 3 }).text).toBe(
    "额度查询失败",
  );

  // remaining = 0 -> 已用完（红色），悬停说明保留 0 额度单位
  const zeroRaw = { isValid: true, total: 3, used: 3, remaining: 0 };
  expect(poolQuotaLine(zeroRaw).text).toBe("已用完");
  expect(poolInlineBalance(zeroRaw).emphasis).toBe("已用完");
  expect(poolInlineBalance(zeroRaw).className).toBe("text-red-500");
  expect(poolInlineBalance(zeroRaw).text).toContain(
    "剩余 0 额度单位 · 总额度 3 额度单位 · 已用 3 额度单位",
  );
});

it("computes identical percentage from remaining / total on card, tray, and account page when remaining < total - used (open holds)", async () => {
  // 总额 100M，已结算已用 10M，另有 25M 预扣未结算 -> 剩余 65M（< 总额减已用 90M）
  const pool = {
    title: "预扣测试池",
    pool_type: "gpt",
    plan_id: "17",
    status: "active",
    authorized: true,
    allowed_models: ["gpt-5.4"],
    total_quota: 100_000_000,
    used_quota: 10_000_000,
    remaining_quota: 65_000_000,
    quota_per_unit: 500_000,
    quota_display_type: "USD" as const,
  };
  const data: UsageData = {
    planName: pool.title,
    isValid: true,
    total: pool.total_quota,
    used: pool.used_quota,
    remaining: pool.remaining_quota,
    extra: JSON.stringify({
      quota_per_unit: pool.quota_per_unit,
      quota_display_type: pool.quota_display_type,
    }),
  };

  expect(computePoolQuota(pool).leftPercent).toBe(65);
  expect(poolQuotaLine(data).left).toBe(65);
  expect(poolQuotaLine(data).text).toBe("剩余 65%");
  expect(poolInlineBalance(data).emphasis).toBe("65%");

  usage.mockReturnValue({
    data: { success: true, data: [data] },
    refetch: noop,
  });
  mockTrayWithSingleUsage(data);

  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TooltipProvider>
        <section data-testid="hold-account">
          <AccountSignedInView
            pools={[pool]}
            busy={false}
            error={null}
            notice=""
            onSyncAllCards={noop}
            onApplyDefaults={noop}
            onReload={noop}
            onOpenLogout={noop}
          />
        </section>
        <section data-testid="hold-card">
          <UsageFooter
            provider={provider}
            appId="claude"
            providerId={provider.id}
            inline
            usageEnabled
          />
        </section>
        <section data-testid="hold-tray">
          <TrayPanel />
        </section>
      </TooltipProvider>
    </QueryClientProvider>,
  );

  const account = view.getByTestId("hold-account");
  const card = view.getByTestId("hold-card");
  const tray = view.getByTestId("hold-tray");

  expect(account).toHaveTextContent("65%");
  expect(account).not.toHaveTextContent("90%");
  expect(card).toHaveTextContent("剩余 65%");
  expect(card).not.toHaveTextContent("90%");
  await waitFor(() => expect(tray).toHaveTextContent("65%"));
});

it("unifies account and ledger low-quota warning threshold at 20% matching card and tray", () => {
  const basePool = {
    title: "阈值测试池",
    pool_type: "gpt",
    plan_id: "17",
    status: "active",
    authorized: true,
    allowed_models: ["gpt-5.4"],
    total_quota: 100_000_000,
    quota_per_unit: 500_000,
    quota_display_type: "USD" as const,
  };

  // 20% -> 正常态
  const poolAt20 = {
    ...basePool,
    used_quota: 80_000_000,
    remaining_quota: 20_000_000,
  };
  expect(computePoolQuota(poolAt20).tone).toBe("normal");
  expect(resolvePoolStatusChip(poolAt20)).toMatchObject({
    label: "可用",
    tone: "success",
  });

  // 15%（旧阈值 10% 下为正常，现 20% 下账号页与账本页均为警告态）
  const poolAt15 = {
    ...basePool,
    used_quota: 85_000_000,
    remaining_quota: 15_000_000,
  };
  expect(computePoolQuota(poolAt15).tone).toBe("warning");
  expect(resolvePoolStatusChip(poolAt15)).toMatchObject({
    label: "快用完",
    tone: "warning",
  });

  const ledger = render(
    <LedgerView
      session={{ state: "signed_in", username: "member" }}
      pools={[poolAt15]}
      bills={{
        "17": {
          total_quota: 100_000_000,
          used_quota: 85_000_000,
          models: [],
          days: [],
        },
      }}
      billErrors={{}}
      busy={false}
      error={null}
      onReload={noop}
    />,
  );
  const meter = ledger.getByRole("meter", { name: "阈值测试池 周期剩余额度" });
  expect(meter.innerHTML).toContain(TONE_FILL.warning);
  expect(ledger.getByText("15%").className).toContain(TONE_TEXT.warning);
});

it("guards built-in quota translations against upstream locale drift and unhandled keys", () => {
  const upstreamLocales: Record<PoolQuotaLocale, Record<string, unknown>> = {
    zh: zhLocale as Record<string, unknown>,
    "zh-TW": zhTwLocale as Record<string, unknown>,
    en: enLocale as Record<string, unknown>,
  };

  const lookupDotKey = (
    obj: Record<string, unknown>,
    dotKey: string,
  ): unknown =>
    dotKey.split(".").reduce<unknown>((acc, segment) => {
      if (acc && typeof acc === "object" && segment in acc) {
        return (acc as Record<string, unknown>)[segment];
      }
      return undefined;
    }, obj);

  const zhKeys = Object.keys(POOL_QUOTA_TEMPLATES.zh).sort();

  // 1) 与上游 zh / zh-TW / en 三个语言文件的真实文案逐条严格比对
  for (const lang of ["zh", "zh-TW", "en"] as const) {
    const table = POOL_QUOTA_TEMPLATES[lang];
    expect(Object.keys(table).sort()).toEqual(zhKeys);
    for (const [key, expectedTemplate] of Object.entries(table)) {
      const upstreamValue = lookupDotKey(upstreamLocales[lang], key);
      expect(upstreamValue, `${lang}:${key}`).toBe(expectedTemplate);
    }
  }

  // 2) 用「遇到未收录 key 即抛错」的翻译函数跑遍 tierLine 与 lineHint 的所有分支
  for (const lang of ["zh", "zh-TW", "en"] as const) {
    const strictT = createPoolQuotaTranslator(lang, { strict: true });
    expect(() => strictT("quota.unexpectedRenamedKey" as never)).toThrow(
      /Unexpected poolQuota translation key/,
    );

    const nowMs = 1_800_000_000_000;
    const futureIso = new Date(nowMs + 3 * 3600 * 1000).toISOString();
    const pastIso = new Date(nowMs - 3600 * 1000).toISOString();

    for (const label of ["", "每周"]) {
      for (const display of ["left", "used"] as const) {
        for (const compact of [false, true]) {
          const activeLine = tierLine(
            strictT,
            { name: "mituan-pool", utilization: 24, resetsAt: futureIso },
            label,
            { display, compact, short: "周", paceDisabled: true },
          );
          expect(activeLine.text.length).toBeGreaterThan(0);
          expect(
            lineHint(
              strictT,
              { ...activeLine, detail: "测试池 · 12/28 16:46" },
              nowMs,
            ).length,
          ).toBeGreaterThan(0);

          const exhaustedLine = tierLine(
            strictT,
            { name: "mituan-pool", utilization: 100, resetsAt: pastIso },
            label,
            { display, compact, short: "周", paceDisabled: true },
          );
          expect(exhaustedLine.text.length).toBeGreaterThan(0);
          expect(lineHint(strictT, exhaustedLine, nowMs)).toBe(
            exhaustedLine.text,
          );
        }
      }
    }
  }
});
