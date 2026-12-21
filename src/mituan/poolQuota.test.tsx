import { render, cleanup, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import UsageFooter from "@/components/UsageFooter";
import { TrayPanel } from "@/tray-panel/TrayPanel";
import { trayPanelApi, type PanelPlacement } from "@/tray-panel/api";
import type { Provider, UsageData } from "@/types";
import { AccountSignedInView } from "./AccountSignedInView";
import { poolQuotaLine, poolInlineBalance } from "./poolQuota";
import { formatSummaryQuotaWithUnit, resolveCurrencyConfig } from "./currency";
import type { QuotaDisplay } from "./types";

const usage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/query/queries", async (load) => ({
  ...(await load<typeof import("@/lib/query/queries")>()),
  useUsageQuery: usage,
  useSettingsQuery: () => ({ data: {} }),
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
afterEach(cleanup);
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
it.each(cases)(
  "matches account, card and inline tray for %j",
  async (display) => {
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
      reset_at: 2000000000,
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
          <section data-testid="card">
            <UsageFooter
              provider={provider}
              appId="claude"
              providerId={provider.id}
              inline
              usageEnabled
            />
          </section>
          <section data-testid="tray">
            <TrayPanel />
          </section>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const expected = formatSummaryQuotaWithUnit(
      190000,
      resolveCurrencyConfig(display),
    );
    const account = view.getByTestId("account");
    expect(account).toHaveTextContent(expected.replace(" 额度单位", ""));
    if (!display.quota_display_type)
      expect(account).toHaveTextContent("额度单位");
    expect(view.getByTestId("card")).toHaveTextContent(expected);
    const tray = view.getByTestId("tray");
    await waitFor(() => expect(tray).toHaveTextContent(expected));
    expect(tray).toHaveTextContent("米团 · GPT · 直连");
    expect(tray.querySelector("[data-quota-grid]")).toBeNull();
    expect(tray.querySelector("[title*=测试池]")).toHaveAttribute(
      "title",
      expect.stringMatching(/总额度 .* · 已用 .* · \d+\/\d+ \d{2}:\d{2} 重置/),
    );
  },
);
it.each(["未登录", "未授权", "已停用", "查询失败"])(
  "shows %s without manufacturing a percentage",
  (reason) => {
    const d = { isValid: false, invalidMessage: reason };
    expect(poolQuotaLine(d).text).toBe(reason);
    expect(poolInlineBalance(d).emphasis).toBe(reason);
  },
);
it("does not confuse unlimited, missing and zero remaining", () => {
  const d = { isValid: true, total: 0, used: 3 };
  expect(poolInlineBalance(d).emphasis).toBe("不限额");
  expect(poolQuotaLine({ ...d, total: 3 }).text).toBe("额度查询失败");
  expect(poolInlineBalance({ ...d, total: 3, remaining: 0 }).emphasis).toBe(
    "0 额度单位",
  );
});
