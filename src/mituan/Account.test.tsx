import ReactDOMClient, { type Root } from "react-dom/client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { AutoUpdatePrompt } from "@/components/AutoUpdatePrompt";
import MituanApp from "@/App";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { APP_IDS } from "@/config/appSpecs";
import { orderAppIds } from "@/config/appConfig";
import { SESSION_APP_IDS } from "@/components/sessions/utils";
import { resolveRequestLogColumns } from "@/components/usage/requestLogColumns";
import { UpdateProvider, useUpdate } from "@/contexts/UpdateContext";
import i18n from "@/i18n";
import zh from "@/i18n/locales/zh.json";
import { settingsApi } from "@/lib/api/settings";
import { parseView } from "@/lib/navigation";
import { useAddToFailoverQueue } from "@/lib/query/failover";
import { useProvidersQuery } from "@/lib/query/queries";
import { queryClient } from "@/lib/query/queryClient";
import {
  formatDetailQuota,
  formatSummaryQuota,
  formatSummaryQuotaWithUnit,
  resolveCurrencyConfig,
} from "./currency";
import { formatMituanError } from "./errors";
import { AutoSetupResultView } from "./AutoSetupResultView";
import { Account, AuthGate, OfflineBanner, Usage } from "./Account";
import { resetGateReadyForTest } from "./AuthGate";
import {
  canConnect,
  managed,
  matchesPoolCardId,
  nextStep,
  protectCard,
} from "./policy";
import type { AutoSetupReport } from "./types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
}));
const mock = vi.mocked(invoke);

const eventListeners = vi.hoisted(
  () => new Map<string, Set<(event: { payload: unknown }) => void>>(),
);
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (event: string, cb: (event: { payload: unknown }) => void) => {
      let bucket = eventListeners.get(event);
      if (!bucket) {
        bucket = new Set();
        eventListeners.set(event, bucket);
      }
      bucket.add(cb);
      return () => {
        bucket?.delete(cb);
      };
    },
  ),
}));

function emitTauriEvent(event: string, payload: unknown = null) {
  for (const listener of [...(eventListeners.get(event) ?? [])]) {
    listener({ payload });
  }
}

const setDecorationsMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setDecorations: setDecorationsMock,
    isMaximized: vi.fn(async () => false),
    onResized: vi.fn(async () => () => {}),
    minimize: vi.fn(async () => undefined),
    toggleMaximize: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  }),
}));

const updateCheck = vi.hoisted(() => vi.fn());
vi.mock("@/lib/updater", () => ({
  checkForUpdate: updateCheck,
  UPDATE_READY_EVENT: "app-update-ready",
}));

const sample = {
  plan_id: "27",
  pool_type: "claude",
  authorized: true,
  title: "MiniMax",
  status: "active",
  total_quota: 1234,
  used_quota: 23,
  allowed_models: ["MiniMax-M4"],
};

function mount(view = <Account />, client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>{view}</QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mock.mockReset();
  eventListeners.clear();
  setDecorationsMock.mockClear();
  resetGateReadyForTest();
});

it("limits navigation and installation to approved tools even with saved order", () => {
  expect(APP_IDS).toHaveLength(13);
  const ordered = orderAppIds(["gemini", "openclaw", "codex"]);
  expect(ordered).toContain("gemini");
  expect(ordered).not.toContain("openclaw");
  expect(resolveRequestLogColumns({ cost: true })).not.toContain("cost");
});

it("preserves the original three policies and adds Gemini GPT", () => {
  for (const kind of ["gpt", "claude"])
    for (const app of ["codex", "claude", "opencode"]) {
      expect(canConnect(app, kind, "direct")).toBe(
        !(kind === "claude" && app === "codex"),
      );
      for (const mode of ["route", "stack"])
        expect(canConnect(app, kind, mode)).toBe(app !== "opencode");
    }
  expect(canConnect("gemini", "gpt", "direct")).toBe(true);
  expect(
    matchesPoolCardId("mituan-device-4-codex-gpt-17", "codex", "gpt", "17"),
  ).toBe(true);
  expect(
    matchesPoolCardId("mituan-device-x-codex-gpt-17", "codex", "gpt", "17"),
  ).toBe(false);
});

const sampleSyncCardsReport: AutoSetupReport = {
  enabled: [],
  updated: [
    {
      app: "codex",
      pool_title: "GPT 主力编程池",
      pool_type: "gpt",
      plan_id: "17",
      model: "gpt-5.4",
      mituan_card_name: "米团 · GPT 主力编程池",
      status: "updated",
      code: "CARD_UPDATED",
      retryable: false,
      restart_required: true,
    },
    {
      app: "codex",
      pool_title: "MiniMax",
      pool_type: "claude",
      plan_id: "27",
      model: "MiniMax-M4",
      mituan_card_name: "米团 · MiniMax",
      status: "unchanged",
      code: "UP_TO_DATE",
      retryable: false,
      restart_required: false,
    },
    {
      app: "claude",
      pool_title: "GPT 主力编程池",
      pool_type: "gpt",
      plan_id: "17",
      model: "gpt-5.4",
      mituan_card_name: "米团 · GPT 主力编程池",
      status: "unchanged",
      code: "UP_TO_DATE",
      retryable: false,
      restart_required: false,
    },
    {
      app: "zcode",
      pool_title: "GPT 主力编程池",
      pool_type: "gpt",
      plan_id: "17",
      model: "gpt-5.4",
      mituan_card_name: "米团 · GPT 主力编程池",
      status: "created",
      code: "CARD_CREATED",
      retryable: false,
      restart_required: true,
    },
    {
      app: "qoder",
      pool_title: "GPT 主力编程池",
      pool_type: "gpt",
      plan_id: "17",
      model: "gpt-5.4",
      mituan_card_name: "米团 · GPT 主力编程池",
      status: "updated",
      code: "CARD_UPDATED",
      retryable: false,
      restart_required: true,
    },
  ],
  skipped: [
    {
      app: "claude-desktop",
      pool_title: "GPT 主力编程池",
      pool_type: "gpt",
      plan_id: "17",
      status: "deferred",
      code: "MODE_UNSETTLED",
      retryable: false,
      reason:
        "无法确认当前模式或路由名单，请先在工具页检查路由和聚合状态，待操作完成后再同步。",
    },
    {
      app: "mcode",
      status: "skipped",
      code: "NOT_INSTALLED",
      retryable: false,
      reason: "未检测到安装，安装后再同步。",
    },
    {
      app: "kimi",
      status: "skipped",
      code: "NOT_INSTALLED",
      retryable: false,
      reason: "未检测到安装，安装后再同步。",
    },
    {
      app: "gemini",
      pool_title: "MiniMax",
      pool_type: "claude",
      plan_id: "27",
      status: "skipped",
      code: "UNSUPPORTED_POOL",
      retryable: false,
      reason: "该工具暂不支持此号池。",
    },
  ],
  conflicts: [
    {
      app: "workbuddy",
      pool_title: "GPT 主力编程池",
      pool_type: "gpt",
      plan_id: "17",
      model: "gpt-5.4",
      status: "conflict",
      code: "CARD_CONFLICT",
      retryable: false,
      reason:
        "已有同名模型「gpt-5.4」，模型已恢复为 default。请先在工具内核对并重命名后再同步。",
    },
  ],
  restart_tools: ["codex", "zcode", "qoder"],
};

it("invokes real sync_cards action, renders compact ordered sync results with collapsible tool rows, and never fakes success when backend rejects", async () => {
  const twoPools = [
    {
      plan_id: "17",
      pool_type: "gpt",
      authorized: true,
      title: "GPT 主力编程池",
      status: "active",
      total_quota: 500_000_000,
      used_quota: 128_450_000,
      remaining_quota: 371_550_000,
      remaining_percent: 74,
      allowed_models: ["gpt-5.4", "o4-mini"],
      quota_per_unit: 500_000,
      quota_display_type: "USD",
    },
    sample,
  ];

  mock
    .mockResolvedValueOnce({ state: "signed_out" })
    .mockResolvedValueOnce({ state: "verification_required" })
    .mockResolvedValueOnce({ state: "signed_in", username: "test" })
    .mockResolvedValueOnce(twoPools)
    // 第 1 次点同步：后端未接好或报错时，不得展示伪造成功结果
    .mockRejectedValueOnce({ code: "INVALID_REQUEST" })
    // 第 2 次点同步：真实后端返回 sync_cards Summary
    .mockResolvedValueOnce({
      auto_setup: sampleSyncCardsReport,
      setup: [],
    })
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(twoPools);

  const view = mount();
  fireEvent.change(await screen.findByLabelText("账号"), {
    target: { value: "test" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "fake" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));
  fireEvent.change(await screen.findByLabelText("两步验证码"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "验证" }));

  const syncBtn = await screen.findByRole("button", { name: "同步全部卡片" });
  const defaultsBtn = screen.getByRole("button", { name: "启用默认配置" });
  const logoutBtn = screen.getByRole("button", { name: "退出米团账号" });

  // 账号页新说明文案与主次按钮层级
  expect(logoutBtn).toBeTruthy();
  expect(syncBtn.className).toContain("bg-action");
  expect(defaultsBtn.className).not.toContain("bg-action");
  expect(
    screen.getByText("生成和更新米团卡片，不切换你当前的卡片和模式。"),
  ).toBeTruthy();
  expect(screen.getByText(/会把符合条件的工具切到米团卡片/)).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();

  // 1) 后端未接通/报错时：显示报错提示，绝不展示伪造的同步成功结果页
  fireEvent.click(syncBtn);
  expect(await screen.findByRole("alert")).toHaveTextContent("请求参数不完整");
  expect(screen.queryByRole("button", { name: "返回米团账号" })).toBeNull();
  expect(mock).toHaveBeenCalledWith("mituan_account", {
    action: "sync_cards",
    args: {},
  });

  // 2) 真实 sync_cards 返回后：NOT_INSTALLED 与 UNSUPPORTED_POOL 均不计入顶部跳过数（仅计 1 条 MODE_UNSETTLED）
  fireEvent.click(screen.getByRole("button", { name: "同步全部卡片" }));
  const backBtn = await screen.findByRole("button", { name: "返回米团账号" });
  expect(backBtn).toBeTruthy();
  expect(
    screen.getByText(
      "已同步 4 款工具（3 张已更新，2 张已是最新） · 冲突 1 · 跳过 1",
    ),
  ).toBeTruthy();

  // 正在使用的米团卡片被更新时，单独一行提示需要重开对应工具
  const restartRow = view.container.querySelector("[data-sync-restart-row]");
  expect(restartRow).toHaveTextContent("需要重开的工具：");
  expect(restartRow).toHaveTextContent("Codex、ZCode、Qoder CLI");

  // 顺序断言：冲突 -> 跳过及原因（仅含真正跳过项） -> 已同步的工具
  const headings = screen
    .getAllByRole("heading", { level: 2 })
    .map((h) => h.textContent);
  expect(headings).toEqual([
    "冲突（1）",
    "跳过及原因（1）",
    "已同步的工具（4）",
  ]);

  // 冲突 reason 原样完整显示（含「模型已恢复为 default」），不做字符串改写
  expect(
    screen.getByText(
      "已有同名模型「gpt-5.4」，模型已恢复为 default。请先在工具内核对并重命名后再同步。",
    ),
  ).toBeTruthy();

  // UNSUPPORTED_POOL 不单独出现在「跳过及原因」里
  expect(screen.queryByText("该工具暂不支持此号池。")).toBeNull();

  // 所有 NOT_INSTALLED 合并在页面最底部单行，默认折叠
  const uninstalledDetails = view.container.querySelector(
    "details[data-sync-uninstalled-row]",
  ) as HTMLDetailsElement;
  expect(uninstalledDetails).toBeTruthy();
  expect(uninstalledDetails.open).toBe(false);
  expect(uninstalledDetails.querySelector("summary")).toHaveTextContent(
    "未安装的工具 2 款，安装后再同步",
  );
  expect(uninstalledDetails).toHaveTextContent("MiniMax Code");
  expect(uninstalledDetails).toHaveTextContent("Kimi Code");

  // 成功的每个工具默认折叠（open 为 false），单行显示「N 张已更新 / 已是最新」
  const codexDetails = view.container.querySelector(
    'details[data-sync-tool-row="codex"]',
  ) as HTMLDetailsElement;
  const claudeDetails = view.container.querySelector(
    'details[data-sync-tool-row="claude"]',
  ) as HTMLDetailsElement;
  expect(codexDetails.open).toBe(false);
  expect(claudeDetails.open).toBe(false);
  expect(codexDetails.querySelector("summary")).toHaveTextContent("1 张已更新");
  expect(codexDetails.querySelector("summary")).toHaveTextContent(
    "/ 1 张已是最新",
  );
  expect(claudeDetails.querySelector("summary")).toHaveTextContent("已是最新");

  // Qoder CLI、ZCode、WorkBuddy 的 nextStep 提示均包含「需先在工具里登录厂商自己的账号」
  for (const app of ["qoder", "zcode", "workbuddy"] as const) {
    expect(nextStep(app, "gpt")).toContain("需先在工具里登录厂商自己的账号");
  }
  expect(
    screen.getAllByText(/需先在工具里登录厂商自己的账号/).length,
  ).toBeGreaterThanOrEqual(2);

  // retryable 全为 false 时不显示重试按钮
  expect(screen.queryByRole("button", { name: "重新同步" })).toBeNull();

  fireEvent.click(backBtn);
  expect(
    await screen.findByRole("button", { name: "同步全部卡片" }),
  ).toBeTruthy();
});

it("verifies dual-column compact pool grid across 2 pools and 6 pools including paused, low-quota, and unlimited states", async () => {
  // 1) 2 个号池状态
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([
      {
        plan_id: "17",
        pool_type: "gpt",
        authorized: true,
        title: "GPT 团队主力池",
        status: "active",
        total_quota: 500_000_000,
        used_quota: 128_500_000,
        remaining_quota: 371_500_000,
        remaining_percent: 74.3,
        allowed_models: ["gpt-5.4", "o4-mini"],
        quota_per_unit: 500_000,
        quota_display_type: "USD",
      },
      {
        plan_id: "27",
        pool_type: "claude",
        authorized: true,
        title: "MiniMax 高速编程池",
        status: "active",
        total_quota: 250_000_000,
        used_quota: 45_000_000,
        remaining_quota: 205_000_000,
        remaining_percent: 82,
        allowed_models: ["MiniMax-M4"],
        quota_per_unit: 500_000,
        quota_display_type: "USD",
      },
    ]);

  const twoPoolsView = mount();
  expect(await screen.findByText("可用号池（2）")).toBeTruthy();
  expect(
    twoPoolsView.container.querySelectorAll("[data-mituan-pool-card]"),
  ).toHaveLength(2);
  expect(
    screen.getByRole("meter", { name: "GPT 团队主力池 剩余额度" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("meter", { name: "MiniMax 高速编程池 剩余额度" }),
  ).toBeTruthy();
  twoPoolsView.unmount();

  // 2) 6 个号池状态（含可用、不限额、快用完、已暂停）
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([
      {
        plan_id: "17",
        pool_type: "gpt",
        authorized: true,
        title: "GPT 主力编程池",
        status: "active",
        total_quota: 500_000_000,
        used_quota: 128_500_000,
        remaining_quota: 371_500_000,
        remaining_percent: 74.3,
        allowed_models: ["gpt-5.4", "o4-mini", "gpt-5.3-codex"],
        quota_per_unit: 500_000,
        quota_display_type: "USD",
      },
      {
        plan_id: "18",
        pool_type: "gpt",
        authorized: true,
        title: "GPT 推理扩容池",
        status: "active",
        total_quota: 300_000_000,
        used_quota: 20_000_000,
        remaining_quota: 280_000_000,
        remaining_percent: 93.3,
        allowed_models: ["o4-mini"],
        quota_per_unit: 500_000,
        quota_display_type: "USD",
      },
      {
        plan_id: "27",
        pool_type: "claude",
        authorized: true,
        title: "MiniMax 高速主力池",
        status: "active",
        total_quota: 250_000_000,
        used_quota: 45_000_000,
        remaining_quota: 205_000_000,
        remaining_percent: 82,
        allowed_models: ["MiniMax-M4"],
        quota_per_unit: 500_000,
        quota_display_type: "USD",
      },
      {
        plan_id: "28",
        pool_type: "claude",
        authorized: true,
        title: "MiniMax 夜间备选池",
        status: "active",
        total_quota: 0,
        used_quota: 68_000_000,
        allowed_models: ["MiniMax-M1-80k"],
        quota_per_unit: 500_000,
        quota_display_type: "USD",
      },
      {
        plan_id: "19",
        pool_type: "gpt",
        authorized: true,
        title: "GPT 周末冲刺池",
        status: "low",
        total_quota: 150_000_000,
        used_quota: 136_500_000,
        remaining_quota: 13_500_000,
        remaining_percent: 9,
        allowed_models: ["gpt-5.3-codex"],
        quota_per_unit: 500_000,
        quota_display_type: "USD",
      },
      {
        plan_id: "29",
        pool_type: "claude",
        authorized: true,
        title: "MiniMax 团队二池",
        status: "paused",
        total_quota: 250_000_000,
        used_quota: 155_000_000,
        remaining_quota: 95_000_000,
        remaining_percent: 38,
        allowed_models: ["MiniMax-M4"],
        quota_per_unit: 500_000,
        quota_display_type: "USD",
      },
    ]);

  const sixPoolsView = mount();
  expect(await screen.findByText("可用号池（6）")).toBeTruthy();
  expect(
    sixPoolsView.container.querySelectorAll("[data-mituan-pool-card]"),
  ).toHaveLength(6);
  expect(screen.getByText("快用完")).toBeTruthy();
  expect(screen.getByText("已暂停")).toBeTruthy();
  expect(screen.getByText("不限额")).toBeTruthy();
  expect(screen.getByText("自动跳过 1 个暂停池")).toBeTruthy();
});

it("translates raw backend and runtime login failures into member-friendly notices", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_out" })
    .mockRejectedValueOnce({ code: "LOGIN_REJECTED", message: "网络错误：429" })
    .mockRejectedValueOnce(
      new Error("InvokeError: http://127.0.0.1/api/user/login stack panicked"),
    );
  mount();
  fireEvent.change(await screen.findByLabelText("账号"), {
    target: { value: "member" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "wrong" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));
  const firstAlert = await screen.findByRole("alert");
  expect(firstAlert).toHaveTextContent("账号或密码不正确");
  expect(firstAlert).not.toHaveTextContent("服务器拒绝");

  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "retry" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));
  const secondAlert = await screen.findByRole("alert");
  expect(secondAlert).toHaveTextContent("登录未成功");
  expect(secondAlert).not.toHaveTextContent("InvokeError");
  expect(secondAlert).not.toHaveTextContent("/api/user/login");
});

it("shows explicit offline, account-disabled and empty-pools states", async () => {
  mock.mockResolvedValueOnce({ state: "offline" });
  const view1 = mount();
  expect(await screen.findByText("暂时无法连接米团")).toBeTruthy();
  expect(screen.getByRole("button", { name: /重新连接/ })).toBeTruthy();
  view1.unmount();

  mock.mockResolvedValueOnce({ state: "account_disabled" });
  const view2 = mount();
  expect(await screen.findByText("当前账号已停用")).toBeTruthy();
  expect(screen.getByRole("button", { name: "退出并恢复原配置" })).toBeTruthy();
  view2.unmount();

  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "empty_user" })
    .mockResolvedValueOnce([]);
  mount();
  expect(await screen.findByText("暂无可用号池")).toBeTruthy();
});

it("shows account ledger blocks, empty state and read-failure state cleanly", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([
      { ...sample, remaining_quota: 100, remaining_percent: 10 },
    ])
    .mockResolvedValueOnce({
      used_quota: 236120,
      total_quota: 500000,
      models: [{ model: "MiniMax-M4", count: 3, quota: 236120 }],
      days: [{ start: 1797465600, quota: 236120 }],
    });
  const first = mount(
    <Usage>
      <span>local-only</span>
    </Usage>,
  );
  expect((await screen.findAllByText(/236,120/)).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/263,880/).length).toBeGreaterThan(0);
  expect(screen.getByText("已扣额度（额度单位）")).toBeTruthy();
  expect(screen.getByText("当日已扣额度（额度单位）")).toBeTruthy();
  expect(screen.getByText("账本总额")).toBeTruthy();
  expect(screen.getByRole("table", { name: "按模型扣费明细" })).toBeTruthy();
  expect(screen.getByRole("table", { name: "按天扣费明细" })).toBeTruthy();
  expect(screen.queryByText("local-only")).toBeNull();
  expect(mock).toHaveBeenLastCalledWith("mituan_account", {
    action: "usage",
    args: { plan: "27" },
  });
  fireEvent.click(screen.getByText("本机统计"));
  expect(screen.getByText("local-only")).toBeTruthy();
  first.unmount();

  // 空账本状态
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([{ ...sample, used_quota: 0, total_quota: 500000 }])
    .mockResolvedValueOnce({
      used_quota: 0,
      total_quota: 500000,
      models: [],
      days: [],
    });
  const second = mount(<Account billing />);
  expect(await screen.findByText("本周期暂无扣费记录")).toBeTruthy();
  second.unmount();

  // 读取失败状态（不泄漏原始报错）
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([sample])
    .mockRejectedValueOnce({
      code: "NETWORK",
      message: "reqwest::Error https://internal",
    });
  mount(<Account billing />);
  const errCard = await screen.findByRole("alert");
  expect(errCard).toHaveTextContent("暂时无法连接米团服务");
  expect(errCard).not.toHaveTextContent("reqwest");
});

it("keeps account on cleanup conflict", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce({ code: "RESTORE_FAILED" })
    .mockResolvedValueOnce(true);
  mount();
  fireEvent.click(await screen.findByText("退出米团账号"));
  fireEvent.click(screen.getByText("确认退出"));
  expect(await screen.findByRole("alert")).toHaveTextContent("恢复失败");
  expect(screen.getByText(/member/)).toBeTruthy();
  expect(mock).toHaveBeenCalledTimes(4);
});

it("protects managed card editing while retaining upstream mode actions", () => {
  const card = {
    chips: [],
    buttons: ["switch", "exitAndUse", "routeHere", "queueAdd"].map((key) => ({
      key,
      label: key,
      onClick: vi.fn(),
    })),
  };
  const id = "mituan-device-4-codex-claude-2";
  expect(managed(id)).toBe(true);
  expect(protectCard(id, card).buttons).toBe(card.buttons);
  expect(protectCard(id, card).editDisabledReason).toBeTruthy();
  expect(protectCard("mituan-device-4-claude-claude-2", card).buttons).toEqual(
    card.buttons,
  );
  expect(protectCard("manual", card)).toBe(card);
});

it("keeps local sessions scoped to supported tools and names the local estimate", () => {
  expect(parseView("sessions")).toBe("sessions");
  expect([...SESSION_APP_IDS].sort()).toEqual(
    APP_IDS.filter((id) => id !== "claude-desktop").sort(),
  );
  expect(zh.usage.totalCost).toBe("按官方标价估算");
  expect(zh.usage.cost).toBe("估算成本");
});

it.each([true, false])(
  "sends the confirmed device retirement preference %s",
  async (retire) => {
    mock
      .mockResolvedValueOnce({ state: "signed_in", username: "member" })
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce({ remote: "confirmed" })
      .mockResolvedValueOnce(true);
    mount();
    fireEvent.click(await screen.findByText("退出米团账号"));
    const option = screen.getByRole("checkbox", {
      name: "同时停用本机绑定的设备令牌",
    });
    expect(option).toBeChecked();
    if (!retire) fireEvent.click(option);
    fireEvent.click(screen.getByText("确认退出"));
    await waitFor(() =>
      expect(mock).toHaveBeenCalledWith("mituan_account", {
        action: "logout",
        args: { disableTokens: retire },
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      retire ? "已停用" : "未要求停用",
    );
  },
);

it("resets the opt-out on cancellation", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([]);
  mount();
  fireEvent.click(await screen.findByText("退出米团账号"));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("取消"));
  fireEvent.click(screen.getByText("退出米团账号"));
  expect(screen.getByRole("checkbox")).toBeChecked();
  expect(mock).toHaveBeenCalledTimes(2);
});

it("does not check for updates before the login gate opens", async () => {
  vi.useFakeTimers();
  try {
    updateCheck.mockClear();
    render(
      <UpdateProvider>
        <span />
      </UpdateProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(65_000);
    });
    expect(updateCheck).not.toHaveBeenCalled();
    expect(mock).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("shows a verified background download with a settings dot", async () => {
  const { default: i18n, i18nReady } = await import("@/i18n");
  await i18nReady;
  updateCheck.mockResolvedValue({ status: "up-to-date" });
  const ready = { version: "1.0.1", notes: null };
  const status = vi
    .spyOn(settingsApi, "getAutoUpdateStatus")
    .mockResolvedValue({
      supported: true,
      enabled: true,
      downloading: false,
      ready,
      routingInUse: false,
    });
  const install = vi
    .spyOn(settingsApi, "installUpdateAndRestart")
    .mockResolvedValue(true);
  function Probe() {
    const { hasUpdate } = useUpdate();
    return (
      <>
        {hasUpdate && "settings-dot"}
        <AutoUpdatePrompt />
      </>
    );
  }
  try {
    render(
      <UpdateProvider>
        <Probe />
      </UpdateProvider>,
    );
    await act(async () => emitTauriEvent("app-update-ready", ready));
    expect(
      await screen.findByText(i18n.t("autoUpdate.readyBody")),
    ).toBeTruthy();
    expect(screen.getByText("settings-dot")).toBeVisible();
    expect(install).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(i18n.t("autoUpdate.installNow")));
    await waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    await act(async () => emitTauriEvent("app-update-ready", null));
    expect(screen.queryByText(i18n.t("autoUpdate.readyBody"))).toBeNull();
  } finally {
    status.mockRestore();
    install.mockRestore();
  }
});

it("brands all nine languages on load, including fallback resources", async () => {
  const {
    i18nReady,
    ensureLocaleLoaded,
    default: i18n,
  } = await import("@/i18n");
  const { LANGUAGES } = await import("@/i18n/languages");
  await i18nReady;
  expect(LANGUAGES).toHaveLength(9);
  expect(LANGUAGES.map(({ id }) => id)).toContain("pt-BR");
  for (const { id } of LANGUAGES) {
    await ensureLocaleLoaded(id);
    const loaded = i18n.getResourceBundle(id, "translation");
    expect(loaded.firstRunNotice.title).toContain("Mituan Switch");
    for (const app of APP_IDS) expect(loaded.apps[app]?.trim()).toBeTruthy();
    expect(loaded.settings.starPrompt).toContain("Mituan Switch");
    expect(loaded.autoUpdate.toggleHelp).not.toMatch(
      /portable|便携|ccswitch\.io/i,
    );
    expect(loaded.autoUpdate.readyBody).toContain("Mituan Switch");
    expect(loaded.autoUpdate.readyBodyRouting).toContain("Mituan Switch");
    expect(loaded.backgroundTask.updateCheckFailed.description).toContain(
      "{{detail}}",
    );
    expect(JSON.stringify(loaded)).not.toMatch(/CC[ -]Switch|ccswitch\.io/);
  }
});

it("sends Codex MiniMax to routing help and Claude GPT directly to switch", async () => {
  const { buildSwitchSections } = await import(
    "@/components/providers/presentation"
  );
  const { default: i18next } = await import("i18next");
  for (const app of ["codex", "claude"] as const) {
    const id =
      app === "codex"
        ? "mituan-device-4-codex-claude-2"
        : "mituan-device-4-claude-gpt-1";
    const provider = {
      id,
      name: id,
      settingsConfig: {},
      meta: { apiFormat: "anthropic" as const },
    };
    const switchDirect = vi.fn(),
      needsRouteDialog = vi.fn();
    const [section] = buildSwitchSections({
      t: i18next.t,
      app,
      providers: [provider],
      active: "direct",
      view: "direct",
      directId: null,
      routeId: null,
      failoverOn: false,
      queue: [],
      stackMembers: new Map(),
      routingReason: () => "需要转换格式",
      serviceRunning: false,
      actions: {
        switchDirect,
        needsRouteDialog,
        exitAndUse: vi.fn(),
        routeTo: vi.fn(),
        queueAdd: vi.fn(),
        queueRemove: vi.fn(),
        queueMove: vi.fn(),
        stackAdd: vi.fn(),
        stackRemove: vi.fn(),
        stackSetDefault: vi.fn(),
      },
    });
    const card = protectCard(id, section.items[0].presentation);
    expect(card.chips.some((c) => c.key === "needsRoute")).toBe(
      app === "codex",
    );
    card.buttons.find((b) => b.key === "switch")!.onClick();
    expect(needsRouteDialog).toHaveBeenCalledTimes(app === "codex" ? 1 : 0);
    expect(switchDirect).toHaveBeenCalledTimes(app === "codex" ? 0 : 1);
  }
});

it("shows structured first-login auto_setup results even when the subsequent quota refresh fails", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_out" })
    .mockResolvedValueOnce({
      state: "signed_in",
      username: "member",
      auto_setup: {
        enabled: [
          {
            app: "codex",
            pool_title: "GPT",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-5.4",
            mode: "direct",
            mituan_card_name: "米团 · GPT",
            original_card_name: "原卡",
            original_card_id: "prior",
            restart_required: true,
          },
          {
            app: "opencode",
            pool_title: "GPT",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-5.4",
            mode: "direct",
            mituan_card_name: "米团 · GPT",
            original_card_name: null,
            original_card_id: null,
            restart_required: true,
          },
        ],
        skipped: [
          {
            app: "claude",
            reason:
              "正在路由或聚合，已保留当前模式。请到工具页核对后手动选择。",
          },
        ],
        restart_tools: ["codex", "opencode"],
      },
    })
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce({ code: "NETWORK" });
  mount();
  fireEvent.change(await screen.findByLabelText("账号"), {
    target: { value: "member" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "secret" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "暂时无法连接米团服务",
  );
  const statusRegion = screen.getByRole("status");
  expect(statusRegion).toHaveTextContent("米团 · GPT");
  expect(statusRegion).toHaveTextContent("保存在「原卡」卡片");
  expect(statusRegion).toHaveTextContent("正在路由或聚合，已保留当前模式");
  expect(statusRegion).toHaveTextContent("请完全退出并重启 Codex、OpenCode");
  expect(statusRegion).not.toHaveTextContent("需重启工具");
  expect(mock.mock.calls.map((c) => c[0])).toEqual([
    "mituan_account",
    "mituan_account",
    "update_tray_menu",
    "mituan_account",
  ]);

  fireEvent.click(screen.getByRole("button", { name: "完成，进入米团账号" }));
  expect(screen.queryByText("登录成功，已完成首次自动加载")).toBeNull();
});

it("restoration does not start provisioning", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([sample]);
  mount();
  expect(
    await screen.findByRole("button", { name: "同步全部卡片" }),
  ).toBeTruthy();
  expect(screen.queryByText(/首次自动加载/)).toBeNull();
  expect(
    mock.mock.calls.map((c) => (c[1] as { action: string }).action),
  ).toEqual(["restore", "pools"]);
});

it("uses only a known IPC error code and ignores arbitrary error messages", () => {
  expect(
    formatMituanError(
      { code: "CARD_READBACK_FAILED", message: "登录已失效" },
      "add",
    ).title,
  ).toContain("已写入");
  expect(
    formatMituanError({ code: "VERIFICATION_REJECTED" }, "verify").title,
  ).toContain("验证码不正确");
  for (const raw of [
    "网络错误",
    new Error("验证未通过"),
    { message: "连接超时" },
    { code: "__proto__" },
    { code: "constructor" },
    { code: "BAD", message: "账号已被禁用" },
  ]) {
    expect(formatMituanError(raw, "login").title).toBe("登录未成功");
  }
});

it("reuses the protected defaults action only on explicit request and shows skips", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "local" })
    .mockResolvedValueOnce([sample])
    .mockResolvedValueOnce({
      auto_setup: {
        enabled: [],
        skipped: [{ app: "codex", reason: "保留现有路由" }],
      },
    })
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([sample]);
  mount();
  const button = await screen.findByRole("button", { name: "启用默认配置" });
  await waitFor(() => expect(button).toBeEnabled());
  expect(mock).toHaveBeenCalledTimes(2);
  fireEvent.click(button);
  expect(await screen.findByText("默认配置结果")).toBeTruthy();
  expect(screen.getByRole("status")).toHaveTextContent("保留现有路由");
  expect(mock.mock.calls[2]).toEqual([
    "mituan_account",
    { action: "apply_defaults", args: {} },
  ]);
});

it("includes vendor login requirement for Qoder CLI, ZCode and WorkBuddy in auto-setup results", () => {
  mount(
    <AutoSetupResultView
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [
          {
            app: "qoder",
            pool_title: "GPT",
            pool_type: "gpt",
            model: "gpt-5.4",
            restart_required: false,
          },
          {
            app: "zcode",
            pool_title: "GPT",
            pool_type: "gpt",
            model: "gpt-5.4",
            restart_required: false,
          },
        ],
        prepared: [
          {
            app: "workbuddy",
            pool_title: "MiniMax",
            pool_type: "claude",
            model: "MiniMax-M4",
            restart_required: false,
          },
        ],
      }}
    />,
  );
  expect(screen.getAllByText(/需先在工具里登录厂商自己的账号/)).toHaveLength(3);
});

it("matches panel currency conversion across USD, CNY, TOKENS, CUSTOM and empty config fallback", async () => {
  expect(
    resolveCurrencyConfig({
      quota_per_unit: null,
      quota_display_type: null,
    }),
  ).toBeNull();
  expect(formatSummaryQuotaWithUnit(128_450_000, null)).toBe(
    "128,450,000 额度单位",
  );
  expect(formatDetailQuota(96_400_000, null)).toBe("96,400,000");

  const usd = resolveCurrencyConfig({
    quota_per_unit: 500_000,
    quota_display_type: "USD",
    usd_exchange_rate: 7.2,
  })!;
  // USD ignores usd_exchange_rate, summary rounds >=1 to 0 decimals and <1 to 2 decimals
  expect(formatSummaryQuota(371_550_000, usd)).toBe("$743");
  expect(formatSummaryQuota(128_450_000, usd)).toBe("$257");
  expect(formatSummaryQuota(225_000, usd)).toBe("$0.45");
  expect(formatSummaryQuota(20, usd)).toBe("$0.01");
  // Detail aligns on 4 fixed decimals
  expect(formatDetailQuota(96_400_000, usd)).toBe("$192.8000");
  expect(formatDetailQuota(123_450, usd)).toBe("$0.2469");
  expect(formatDetailQuota(20, usd)).toBe("$0.0001");

  const cny = resolveCurrencyConfig({
    quota_per_unit: 500_000,
    quota_display_type: "CNY",
    usd_exchange_rate: 7.2,
  })!;
  expect(formatSummaryQuota(500_000_000, cny)).toBe("¥7,200");
  expect(formatDetailQuota(96_400_000, cny)).toBe("¥1,388.1600");

  const custom = resolveCurrencyConfig({
    quota_per_unit: 500_000,
    quota_display_type: "CUSTOM",
    custom_currency_symbol: "积分",
    custom_currency_exchange_rate: 10,
  })!;
  expect(formatSummaryQuota(500_000_000, custom)).toBe("积分 10,000");
  expect(formatDetailQuota(96_400_000, custom)).toBe("积分 1,928.0000");

  const tokens = resolveCurrencyConfig({
    quota_per_unit: 500_000,
    quota_display_type: "TOKENS",
  })!;
  expect(formatSummaryQuota(128_450_000, tokens)).toBe("128450000");
  expect(formatDetailQuota(96_400_000, tokens)).toBe("96400000");

  // End-to-end render check for unified Remaining-on-left bar text & 4-decimal ledger rows
  const displayPool = {
    plan_id: "17",
    pool_type: "gpt",
    authorized: true,
    title: "GPT 团队主力编程与推理共享套餐",
    status: "active",
    total_quota: 500_000_000,
    used_quota: 128_450_000,
    remaining_quota: 371_550_000,
    remaining_percent: 74.31,
    allowed_models: ["gpt-5.4", "o4-mini"],
    quota_per_unit: 500_000,
    quota_display_type: "USD",
  };
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([displayPool])
    .mockResolvedValueOnce({
      used_quota: 128_450_000,
      total_quota: 500_000_000,
      models: [
        { model: "gpt-5.4", count: 186, quota: 96_400_000 },
        { model: "o4-mini", count: 74, quota: 32_050_000 },
      ],
      days: [{ start: 1797465600, quota: 128_450_000 }],
      quota_per_unit: 500_000,
      quota_display_type: "USD",
    });

  mount(<Account billing />);
  expect((await screen.findAllByText("$743")).length).toBeGreaterThan(0);
  expect(screen.getAllByText("$257").length).toBeGreaterThan(0);
  expect(await screen.findByText("$192.8000")).toBeTruthy();
  expect(screen.getByText("$64.1000")).toBeTruthy();
  expect(screen.getByText("$256.9000")).toBeTruthy();
});

it("keeps raw quota when a field required for conversion is missing", () => {
  for (const display of [
    { quota_display_type: "USD" },
    { quota_per_unit: 600000 },
    { quota_per_unit: 600000, quota_display_type: "unknown" },
    {
      quota_per_unit: 600000,
      quota_display_type: "CNY",
      usd_exchange_rate: null,
    },
    {
      quota_per_unit: 600000,
      quota_display_type: "CUSTOM",
      custom_currency_symbol: "点",
    },
    {
      quota_per_unit: 600000,
      quota_display_type: "CUSTOM",
      custom_currency_exchange_rate: 2,
    },
  ]) {
    const config = resolveCurrencyConfig(display);
    expect(config).toBeNull();
    expect(formatSummaryQuotaWithUnit(120000, config)).toBe("120,000 额度单位");
  }
});

it("shows a notice when no tool was activated and retries only via protected defaults", async () => {
  let finish!: (value: unknown) => void;
  const retry = new Promise((resolve) => {
    finish = resolve;
  });
  mock
    .mockResolvedValueOnce({ state: "signed_out" })
    .mockResolvedValueOnce({
      state: "signed_in",
      username: "test",
      auto_setup: {
        enabled: [],
        skipped: [{ app: "claude", reason: "MiniMax 设备令牌申请失败。" }],
      },
    })
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([sample])
    .mockImplementationOnce(() => retry)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([sample]);
  mount();
  fireEvent.change(await screen.findByLabelText("账号"), {
    target: { value: "test" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "fixture" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));
  const heading = await screen.findByRole("heading", {
    name: "已登录，工具还没有接入",
  });
  expect(
    heading.closest("section")?.querySelector(".text-warning-text"),
  ).toBeTruthy();
  expect(
    heading.closest("section")?.querySelector(".text-success-text"),
  ).toBeNull();
  expect(screen.getAllByText("MiniMax 设备令牌申请失败。")).toHaveLength(1);
  const button = screen.getByRole("button", { name: "重试启用默认配置" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(mock.mock.calls).toHaveLength(5);
  expect(mock.mock.calls[4]).toEqual([
    "mituan_account",
    { action: "apply_defaults", args: {} },
  ]);
  await act(async () => {
    finish({
      auto_setup: {
        enabled: [
          {
            app: "claude",
            pool_title: "MiniMax",
            model: "MiniMax-M4",
            plan_id: "27",
            restart_required: true,
          },
        ],
        skipped: [],
      },
    });
  });
  expect(await screen.findByText("默认配置结果")).toBeTruthy();
  expect(screen.getByRole("status")).toHaveTextContent(
    "请完全退出并重启 Claude Code",
  );
  expect(screen.queryByText("MiniMax 设备令牌申请失败。")).toBeNull();
  expect(screen.queryByRole("button", { name: "重试启用默认配置" })).toBeNull();
});

it("gates the entire window during restore, login, 2FA and full-window auto-setup without flashing main UI", async () => {
  let resolveRestore!: (value: unknown) => void;
  mock
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRestore = resolve;
        }),
    )
    .mockResolvedValueOnce({
      state: "verification_required",
      expires_at: 2000000000,
    })
    .mockResolvedValueOnce({
      state: "signed_in",
      username: "member",
      auto_setup: {
        enabled: [
          {
            app: "codex",
            pool_title: "GPT",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-5.4",
            mode: "direct",
            mituan_card_name: "米团 · GPT",
            original_card_name: "default",
            original_card_id: "default",
            restart_required: true,
          },
        ],
        skipped: [],
        restart_tools: ["codex"],
      },
    });

  mount(
    <AuthGate>
      <div data-testid="main-shell">主界面侧栏</div>
    </AuthGate>,
  );

  // 恢复期间只显示加载态，不闪主界面
  expect(screen.queryByTestId("main-shell")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("正在读取登录状态");

  await act(async () => {
    resolveRestore({ state: "signed_out" });
  });

  // 未登录整窗显示极简登录页，无外层边框卡片，无「暂不登录」入口
  expect(screen.queryByTestId("main-shell")).toBeNull();
  expect(screen.queryByText(/暂不登录|跳过|稍后/)).toBeNull();
  const loginSection = screen.getByRole("region", { name: "登录米团账号" });
  expect(loginSection.className).not.toContain("border");
  expect(loginSection.className).not.toContain("shadow");

  fireEvent.change(screen.getByLabelText("账号"), {
    target: { value: "member" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "secret" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

  // 两步验证「正在验证账号」为普通文字行，不套灰底框
  expect(await screen.findByLabelText("两步验证码")).toBeTruthy();
  const verifyingLine = screen.getByText(/正在验证账号/);
  expect(verifyingLine.tagName).toBe("P");
  expect(verifyingLine.className).not.toContain("bg-subtle");

  fireEvent.change(screen.getByLabelText("两步验证码"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "验证" }));

  // 登录成功后整窗展示自动加载结果页，主界面仍未挂载
  expect(await screen.findByText("登录成功，已完成首次自动加载")).toBeTruthy();
  expect(screen.queryByTestId("main-shell")).toBeNull();

  // 点击「完成」后进入带侧栏的主界面，且门禁全程未调用任何业务命令
  fireEvent.click(screen.getByRole("button", { name: "完成" }));
  expect(screen.getByTestId("main-shell")).toBeTruthy();
  expect(mock.mock.calls.every((c) => c[0] === "mituan_account")).toBe(true);
});

it("keeps expired and disabled accounts on full-window gate with local-only restore logout", async () => {
  for (const state of ["expired", "account_disabled"] as const) {
    mock
      .mockResolvedValueOnce({ state })
      .mockResolvedValueOnce({ remote: "no_session" });

    const view = mount(
      <AuthGate>
        <div data-testid="main-shell">主界面</div>
      </AuthGate>,
    );

    expect(
      await screen.findByText(
        state === "expired" ? "登录会话已过期" : "当前账号已停用",
      ),
    ).toBeTruthy();
    if (state === "expired") {
      expect(
        screen.getByText(
          /本机退出后设备令牌仍然有效，需要停用请重新登录后再退出，或到网页端撤销/,
        ),
      ).toBeTruthy();
    }
    expect(screen.queryByTestId("main-shell")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "退出并恢复原配置" }));
    await waitFor(() =>
      expect(mock).toHaveBeenCalledWith("mituan_account", {
        action: "logout",
        args: { disableTokens: false },
      }),
    );
    expect(await screen.findByText("登录米团账号")).toBeTruthy();
    expect(screen.queryByTestId("main-shell")).toBeNull();
    expect(mock.mock.calls.every((c) => c[0] === "mituan_account")).toBe(true);

    view.unmount();
    mock.mockReset();
  }
});

it("lets existing offline sessions into main UI with top offline banner and returns to login gate on sign-out", async () => {
  mock
    .mockResolvedValueOnce({ state: "offline" })
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([sample])
    .mockResolvedValueOnce({ remote: "confirmed" });

  mount(
    <AuthGate>
      <div data-testid="main-shell">
        <OfflineBanner />
        <Account />
      </div>
    </AuthGate>,
  );

  // 离线放行进入主界面，顶部显示离线提示条
  expect(await screen.findByTestId("main-shell")).toBeTruthy();
  expect(screen.getByText("当前处于离线状态，无法连接米团面板")).toBeTruthy();

  // 点击顶部提示条的「重新连接」恢复在线状态，离线条消失
  fireEvent.click(screen.getAllByRole("button", { name: /重新连接/ })[0]);
  expect(await screen.findByText("MiniMax")).toBeTruthy();
  expect(screen.queryByText("当前处于离线状态，无法连接米团面板")).toBeNull();

  // 在主界面退出账号后立即回到整窗登录页
  fireEvent.click(screen.getByRole("button", { name: "退出米团账号" }));
  fireEvent.click(screen.getByRole("button", { name: "确认退出" }));
  expect(await screen.findByText("登录米团账号")).toBeTruthy();
  expect(screen.queryByTestId("main-shell")).toBeNull();
});

it("returns to the full-window login page and closes open dialogs when mituan-session-locked fires on the provider page", async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));

  try {
    localStorage.setItem("cc-switch-last-app", "claude");
    localStorage.setItem("cc-switch-last-view", "providers");

    mock.mockImplementation(async (cmd, payload) => {
      if (cmd === "mituan_account") {
        const action = (payload as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return { state: "signed_in", username: "member" };
        }
        return [];
      }
      switch (cmd) {
        case "get_providers":
          return {
            "custom-1": {
              id: "custom-1",
              name: "个人测试供应商",
              settingsConfig: { env: {} },
              category: "custom",
            },
          };
        case "get_current_provider":
          return "custom-1";
        case "get_app_mode":
          return {
            mode: "direct",
            attached: false,
            routeProviderId: null,
            directProviderId: "custom-1",
          };
        case "get_proxy_status":
          return {
            running: false,
            address: "127.0.0.1",
            port: 15721,
            active_connections: 0,
            total_requests: 0,
            success_requests: 0,
            failed_requests: 0,
            success_rate: 0,
            uptime_seconds: 0,
            current_provider: null,
            current_provider_id: null,
            listen_address: "127.0.0.1",
            listen_port: 15721,
            takeover_active: false,
            targets: [],
          };
        case "get_proxy_takeover_status":
          return { claude: false, codex: false, opencode: false };
        case "get_settings":
          return {
            language: "zh",
            visibleApps: { claude: true, codex: true, opencode: true },
          };
        case "get_auto_failover_enabled":
        case "get_migration_result":
          return false;
        case "get_proxy_stack":
        case "get_failover_queue":
        case "check_env_conflicts":
        case "get_unreadable_providers":
        case "get_unreadable_mcp_servers":
        case "list_profiles":
        case "list_custom_icons":
        case "get_opencode_live_provider_ids":
          return [];
        default:
          return null;
      }
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <ThemeProvider defaultTheme="light" storageKey="cc-switch-theme-test">
          <UpdateProvider>
            <TooltipProvider delayDuration={0} skipDelayDuration={0}>
              <MituanApp />
            </TooltipProvider>
          </UpdateProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    );

    // 确认当前停在供应商页并渲染了供应商卡片
    expect(
      await screen.findByRole("heading", { name: "个人测试供应商" }),
    ).toBeTruthy();

    // 在供应商页打开模态对话框（OpenTerminalDialog）
    const terminalIcon = document.querySelector(".lucide-square-terminal");
    const terminalBtn = terminalIcon?.closest("button");
    expect(terminalBtn).toBeTruthy();
    fireEvent.click(terminalBtn!);
    expect(await screen.findByRole("dialog")).toBeTruthy();

    // 不经过任何账号请求返回 UNAUTHORIZED，直接收到后端的 mituan-session-locked 事件
    act(() => {
      emitTauriEvent("mituan-session-locked");
    });

    // 立即关闭仍打开的对话框，卸载供应商页并回到整窗登录页
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.queryByText("个人测试供应商")).toBeNull();
    expect(screen.getByLabelText("账号")).toBeTruthy();
    expect(screen.getByLabelText("密码")).toBeTruthy();
    expect(screen.getByRole("button", { name: "登录米团" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "退出并恢复原配置" }),
    ).toBeTruthy();
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});

it("does not invoke get_settings or business commands while locked and uses Linux system default decorations", async () => {
  const originalPlatform = navigator.platform;
  const originalUserAgent = navigator.userAgent;
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: {},
    configurable: true,
  });
  Object.defineProperty(navigator, "platform", {
    value: "Linux x86_64",
    configurable: true,
  });
  Object.defineProperty(navigator, "userAgent", {
    value: "Mozilla/5.0 (X11; Linux x86_64)",
    configurable: true,
  });

  try {
    mock.mockImplementation(async (cmd, payload) => {
      if (cmd === "mituan_account") {
        const action = (payload as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return { state: "signed_out" };
        }
      }
      return null;
    });

    mount(
      <AuthGate>
        <div data-testid="main-shell">主界面</div>
      </AuthGate>,
    );

    expect(await screen.findByText("登录米团账号")).toBeTruthy();

    // 门禁锁定期间：不调用 get_settings、update_tray_menu 等任何业务命令
    expect(mock.mock.calls.map((c) => c[0])).toEqual(["mituan_account"]);

    // Linux 下读不到设置时按系统默认启用原生窗口装饰
    expect(setDecorationsMock).toHaveBeenCalledWith(true);
  } finally {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    Object.defineProperty(navigator, "platform", {
      value: originalPlatform,
      configurable: true,
    });
    Object.defineProperty(navigator, "userAgent", {
      value: originalUserAgent,
      configurable: true,
    });
  }
});

it("delays main.tsx startup settings read and pricing sync until first gate release, sends each once, and does not repeat on re-login", async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));

  const rootEl = document.createElement("div");
  rootEl.id = "root";
  document.body.appendChild(rootEl);

  let createdRoot: Root | null = null;
  const origCreateRoot = ReactDOMClient.createRoot.bind(ReactDOMClient);
  const createRootSpy = vi
    .spyOn(ReactDOMClient, "createRoot")
    .mockImplementation((container, options) => {
      const root = origCreateRoot(container, options);
      createdRoot = root;
      return root;
    });

  try {
    queryClient.clear();
    localStorage.setItem("cc-switch-last-app", "claude");
    localStorage.setItem("cc-switch-last-view", "providers");
    await i18n.changeLanguage("en");

    mock.mockImplementation(async (cmd, payload) => {
      if (cmd === "mituan_account") {
        const action = (payload as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return { state: "signed_out" };
        }
        if (action === "login") {
          return { state: "signed_in", username: "member" };
        }
        return [];
      }
      switch (cmd) {
        case "get_settings":
          return {
            language: "zh",
            visibleApps: { claude: true, codex: true, opencode: true },
          };
        case "get_models_dev_sync_config":
          return {
            configPath: "/tmp/model-pricing.json",
            config: {
              source: "models.dev",
              autoSyncEnabled: false,
              includeCommonModels: true,
              selectedModelKeys: [],
              excludedCommonModelKeys: [],
              lastSyncAt: null,
              lastSyncError: null,
            },
          };
        case "get_providers":
          return {
            "custom-1": {
              id: "custom-1",
              name: "个人测试供应商",
              settingsConfig: { env: {} },
              category: "custom",
            },
          };
        case "get_current_provider":
          return "custom-1";
        case "get_app_mode":
          return {
            mode: "direct",
            attached: false,
            routeProviderId: null,
            directProviderId: "custom-1",
          };
        case "get_proxy_status":
          return {
            running: false,
            address: "127.0.0.1",
            port: 15721,
            active_connections: 0,
            total_requests: 0,
            success_requests: 0,
            failed_requests: 0,
            success_rate: 0,
            uptime_seconds: 0,
            current_provider: null,
            current_provider_id: null,
            listen_address: "127.0.0.1",
            listen_port: 15721,
            takeover_active: false,
            targets: [],
          };
        case "get_proxy_takeover_status":
          return { claude: false, codex: false, opencode: false };
        case "get_auto_failover_enabled":
        case "get_migration_result":
          return false;
        case "get_proxy_stack":
        case "get_failover_queue":
        case "check_env_conflicts":
        case "get_unreadable_providers":
        case "get_unreadable_mcp_servers":
        case "list_profiles":
        case "list_custom_icons":
        case "get_opencode_live_provider_ids":
          return [];
        default:
          return null;
      }
    });

    const countCmd = (name: string) =>
      mock.mock.calls.filter((callArgs) => callArgs[0] === name).length;

    await import("@/main");

    // 1. 登录前：整窗登录页已就绪，启动设置读取与模型价格配置读取均未发出（0 次）
    expect(
      await screen.findByRole("heading", { name: "登录米团账号" }),
    ).toBeTruthy();
    expect(countCmd("get_settings")).toBe(0);
    expect(countCmd("get_models_dev_sync_config")).toBe(0);
    expect(i18n.language).toBe("en");

    // 2. 登录放行后：两项启动调用各发出 1 次，界面语言校正为 zh
    fireEvent.change(screen.getByLabelText("账号"), {
      target: { value: "member" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

    expect(
      await screen.findByRole("heading", { name: "个人测试供应商" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(countCmd("get_settings")).toBe(1);
      expect(countCmd("get_models_dev_sync_config")).toBe(1);
      expect(i18n.language).toBe("zh");
    });

    // 3. 语言校正只做这一次，不挂在每次 settingsApi.get() 上
    await i18n.changeLanguage("en");
    await settingsApi.get();
    expect(countCmd("get_settings")).toBe(2);
    expect(i18n.language).toBe("en");

    // 4. 会话再次被锁定后重新登录：不重复触发启动同步
    queryClient.clear();
    act(() => {
      emitTauriEvent("mituan-session-locked");
    });
    expect(
      await screen.findByRole("heading", { name: "登录会话已过期" }),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("账号"), {
      target: { value: "member" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

    expect(
      await screen.findByRole("heading", { name: "个人测试供应商" }),
    ).toBeTruthy();
    expect(countCmd("get_models_dev_sync_config")).toBe(1);
    expect(i18n.language).toBe("en");
  } finally {
    act(() => {
      createdRoot?.unmount();
    });
    createRootSpy.mockRestore();
    rootEl.remove();
    queryClient.clear();
    window.matchMedia = originalMatchMedia;
    await i18n.changeLanguage("zh");
  }
});

it("explains provider conflicts without suggesting an immediate retry", async () => {
  const reason =
    "供应商名称「米团 · GPT」已存在。请先为自己的同名供应商改名，再到米团账号启用默认配置。";
  mock
    .mockResolvedValueOnce({ state: "signed_out" })
    .mockResolvedValueOnce({
      state: "signed_in",
      username: "test",
      auto_setup: {
        enabled: [],
        skipped: [
          { app: "qoder", reason, retryable: false },
          { app: "mcode", reason: "未确认本机安装。", retryable: false },
        ],
      },
    })
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([sample]);
  mount();
  fireEvent.change(await screen.findByLabelText("账号"), {
    target: { value: "test" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "fixture" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));
  expect(await screen.findByText(reason)).toBeTruthy();
  expect(screen.queryByText(/重试/)).toBeNull();
});

it("separates Grok GPT direct activation from its route-only MiniMax card", () => {
  mount(
    <AutoSetupResultView
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [
          {
            app: "grokbuild",
            pool_title: "GPT",
            pool_type: "gpt",
            original_card_name: "我的模型",
            mode: "direct",
            restart_required: true,
          },
        ],
        prepared: [
          {
            app: "grokbuild",
            pool_title: "MiniMax",
            pool_type: "claude",
            restart_required: false,
          },
        ],
      }}
    />,
  );
  expect(screen.getByText("已直连 GPT，重开 Grok Build 后生效。")).toBeTruthy();
  expect(screen.getByText(/保存在「我的模型」卡片/)).toBeTruthy();
  expect(screen.getByText("MiniMax · 仅路由")).toBeTruthy();
  expect(screen.getByText(/MiniMax 不会自动启用/)).toBeTruthy();
  expect(
    screen.getByText("请完全退出并重启 Grok Build 后再开始使用"),
  ).toBeTruthy();
  expect(screen.queryByText(/在工具页切到 GPT/)).toBeNull();
});

it("explains how to restore Grok without implying a vendor login", () => {
  mount(
    <AutoSetupResultView
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [
          {
            app: "grokbuild",
            pool_title: "GPT",
            pool_type: "gpt",
            mode: "direct",
            original_card_id: "grokbuild-official",
            original_card_name: "Grok Official",
            restart_required: true,
          },
        ],
      }}
    />,
  );
  expect(
    screen.getByText(
      "切回「Grok Official」会移除米团模型，保留 MCP 等原设置。",
    ),
  ).toBeTruthy();
  expect(screen.getByText("已直连 GPT，重开 Grok Build 后生效。")).toBeTruthy();
});

it.each([
  "已在路由模式，已保留当前设置",
  "准备期间配置被改过，未自动切换",
  "无法确认原配置，未自动切换",
])("shows a non-retry Grok decision and manual next step for %s", (why) => {
  const reason = `${why}。请核对设置后到 Grok Build 页手动选择卡片。`;
  mount(
    <AutoSetupResultView
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [],
        prepared: [
          {
            app: "grokbuild",
            pool_title: "GPT",
            pool_type: "gpt",
            restart_required: false,
          },
        ],
        skipped: [{ app: "grokbuild", reason, retryable: false }],
      }}
    />,
  );
  expect(screen.getByText(reason)).toBeTruthy();
  expect(screen.queryByText(/重试|已直连 GPT|请完全退出并重启/)).toBeNull();
});

it("keeps prepared-only cards out of active and restart summaries", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_out" })
    .mockResolvedValueOnce({
      state: "signed_in",
      username: "test",
      auto_setup: {
        enabled: [],
        prepared: [
          {
            app: "grokbuild",
            pool_title: "MiniMax",
            pool_type: "claude",
            restart_required: false,
          },
        ],
      },
    })
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([sample]);
  mount();
  fireEvent.change(await screen.findByLabelText("账号"), {
    target: { value: "test" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "fixture" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));
  expect(await screen.findByText("已生成卡片，尚未切换")).toBeTruthy();
  expect(screen.getByText("MiniMax · 仅路由")).toBeTruthy();
  expect(screen.queryByText("已自动启用的工具")).toBeNull();
  expect(screen.queryByText(/请完全退出并重启/)).toBeNull();
  expect(screen.getByText(/MiniMax 不会自动启用/)).toBeTruthy();
  expect(screen.queryByText(/已直连 GPT/)).toBeNull();
});
it("aggregates pool-wide skips and retries sync_cards when retryable is true", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([sample])
    .mockResolvedValueOnce({
      auto_setup: {
        enabled: [],
        updated: [],
        conflicts: [
          {
            app: "workbuddy",
            pool_title: "MiniMax",
            status: "conflict",
            code: "CARD_CONFLICT",
            retryable: false,
            reason: "已有同名模型「MiniMax-M4」，原配置已保留。",
          },
        ],
        skipped: [
          {
            app: "claude",
            pool_title: "GPT 暂停池",
            pool_type: "gpt",
            status: "skipped",
            code: "POOL_PAUSED",
            retryable: false,
            reason: "号池暂停，已有卡片保留。",
          },
          {
            app: "codex",
            pool_title: "GPT 暂停池",
            pool_type: "gpt",
            status: "skipped",
            code: "POOL_PAUSED",
            retryable: false,
            reason: "号池暂停，已有卡片保留。",
          },
          {
            app: "opencode",
            pool_title: "MiniMax",
            pool_type: "claude",
            status: "failed",
            code: "PROVISION_FAILED",
            retryable: true,
            reason: "设备令牌未就绪，已保留该池卡片。",
          },
        ],
      },
      setup: [],
    })
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([sample])
    .mockResolvedValueOnce({
      auto_setup: {
        enabled: [],
        updated: [
          {
            app: "opencode",
            pool_title: "MiniMax",
            pool_type: "claude",
            model: "MiniMax-M4",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            restart_required: false,
          },
        ],
        skipped: [],
        conflicts: [],
      },
      setup: [],
    })
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce([sample]);

  mount();
  fireEvent.click(await screen.findByRole("button", { name: "同步全部卡片" }));

  // 同一暂停池跨多个工具合并为单行，冲突 reason 原样展示不篡改
  expect(await screen.findByText("涉及 2 款已装工具")).toBeTruthy();
  expect(
    screen.getByText("已有同名模型「MiniMax-M4」，原配置已保留。"),
  ).toBeTruthy();

  // retryable: true 时出现「重新同步」，点击调用 sync_cards 而非 apply_defaults
  const retryBtn = screen.getByRole("button", { name: "重新同步" });
  fireEvent.click(retryBtn);
  await waitFor(() => {
    const syncCalls = mock.mock.calls.filter(
      (c) => (c[1] as { action?: string } | undefined)?.action === "sync_cards",
    );
    expect(syncCalls).toHaveLength(2);
  });
  expect(
    mock.mock.calls.some(
      (c) =>
        (c[1] as { action?: string } | undefined)?.action === "apply_defaults",
    ),
  ).toBe(false);
});

it("handles backend example-direct, example-partial, and 3-tools-2-pools-up-to-date payloads cleanly", () => {
  const uninstalledEleven = [
    "claude-desktop",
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

  // 1) example-direct.json：装 2 个工具、2 个池更新 4 张卡 + 11 条 NOT_INSTALLED
  const directView = mount(
    <AutoSetupResultView
      syncOnly
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [],
        updated: [
          {
            app: "claude",
            pool_title: "pool",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · MiniMax · pool",
            restart_required: false,
          },
          {
            app: "claude",
            pool_title: "pool",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-6.3-astra",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · GPT · pool",
            restart_required: true,
          },
          {
            app: "codex",
            pool_title: "pool",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · MiniMax · pool",
            restart_required: false,
          },
          {
            app: "codex",
            pool_title: "pool",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-6.3-astra",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · GPT · pool",
            restart_required: true,
          },
        ],
        skipped: uninstalledEleven.map((app) => ({
          app,
          status: "skipped",
          code: "NOT_INSTALLED",
          retryable: false,
          reason: "未检测到安装，安装后再同步。",
        })),
        conflicts: [],
        restart_tools: ["claude", "codex"],
      }}
    />,
  );
  expect(screen.getByText("已为 2 款工具更新 4 张米团卡片")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: /跳过及原因/ })).toBeNull();
  expect(screen.getByText("未安装的工具 11 款，安装后再同步")).toBeTruthy();
  directView.unmount();

  // 2) example-partial.json：10 条 NOT_INSTALLED + 1 条 Gemini UNSUPPORTED_POOL + 3 条 GPT PROVISION_FAILED
  const uninstalledTen = [
    "claude-desktop",
    "codex",
    "grokbuild",
    "opencode",
    "mcode",
    "kimi",
    "dsh",
    "agy",
    "workbuddy",
    "zcode",
  ] as const;
  const partialView = mount(
    <AutoSetupResultView
      syncOnly
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [],
        updated: [
          {
            app: "claude",
            pool_title: "pool",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "created",
            code: "CARD_CREATED",
            retryable: false,
            mituan_card_name: "米团 · MiniMax · pool",
            restart_required: false,
          },
          {
            app: "qoder",
            pool_title: "pool",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "created",
            code: "CARD_CREATED",
            retryable: false,
            mituan_card_name: "米团 · MiniMax · pool",
            restart_required: true,
          },
        ],
        skipped: [
          ...uninstalledTen.map((app) => ({
            app,
            status: "skipped" as const,
            code: "NOT_INSTALLED",
            retryable: false,
            reason: "未检测到安装，安装后再同步。",
          })),
          {
            app: "gemini",
            pool_title: "pool",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "skipped",
            code: "UNSUPPORTED_POOL",
            retryable: false,
            reason: "该工具暂不支持此号池。",
          },
          ...(["claude", "gemini", "qoder"] as const).map((app) => ({
            app,
            pool_title: "pool",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-6.3-astra",
            cause: "NETWORK",
            status: "failed" as const,
            code: "PROVISION_FAILED",
            retryable: true,
            reason:
              "设备令牌未就绪，已保留该池卡片。请检查网络、授权及设备令牌状态。",
          })),
        ],
        conflicts: [],
        restart_tools: ["qoder"],
      }}
    />,
  );
  expect(
    screen.getByText("已为 2 款工具更新 2 张米团卡片 · 跳过 1"),
  ).toBeTruthy();
  expect(screen.getByRole("heading", { name: "跳过及原因（1）" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "重新同步" })).toBeTruthy();
  expect(screen.queryByText("该工具暂不支持此号池。")).toBeNull();
  expect(screen.getByText("未安装的工具 10 款，安装后再同步")).toBeTruthy();
  partialView.unmount();

  // 3) 常见情况：装 3 个工具（Claude Code、Codex、Gemini）、2 个池、全部已是最新
  const upToDateTen = [
    "claude-desktop",
    "agy",
    "grokbuild",
    "zcode",
    "qoder",
    "dsh",
    "mcode",
    "kimi",
    "workbuddy",
    "opencode",
  ] as const;
  const commonView = mount(
    <AutoSetupResultView
      syncOnly
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [],
        updated: [
          {
            app: "claude",
            pool_title: "GPT 主力池",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-5.4",
            status: "unchanged",
            code: "UP_TO_DATE",
            retryable: false,
            restart_required: false,
          },
          {
            app: "claude",
            pool_title: "MiniMax 编程池",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "unchanged",
            code: "UP_TO_DATE",
            retryable: false,
            restart_required: false,
          },
          {
            app: "codex",
            pool_title: "GPT 主力池",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-5.4",
            status: "unchanged",
            code: "UP_TO_DATE",
            retryable: false,
            restart_required: false,
          },
          {
            app: "codex",
            pool_title: "MiniMax 编程池",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "unchanged",
            code: "UP_TO_DATE",
            retryable: false,
            restart_required: false,
          },
          {
            app: "gemini",
            pool_title: "GPT 主力池",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-5.4",
            status: "unchanged",
            code: "UP_TO_DATE",
            retryable: false,
            restart_required: false,
          },
        ],
        skipped: [
          ...upToDateTen.map((app) => ({
            app,
            status: "skipped" as const,
            code: "NOT_INSTALLED",
            retryable: false,
            reason: "未检测到安装，安装后再同步。",
          })),
          {
            app: "gemini",
            pool_title: "MiniMax 编程池",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "skipped",
            code: "UNSUPPORTED_POOL",
            retryable: false,
            reason: "该工具暂不支持此号池。",
          },
        ],
        conflicts: [],
        restart_tools: [],
      }}
    />,
  );
  expect(screen.getByText("3 款工具的 5 张米团卡片均已是最新")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: /跳过及原因/ })).toBeNull();
  expect(
    commonView.container.querySelector("[data-sync-restart-row]"),
  ).toBeNull();
  // UNSUPPORTED_POOL 只放进 Gemini 点开后的明细 DOM 中，不单独成行
  const geminiDetails = commonView.container.querySelector(
    'details[data-sync-tool-row="gemini"]',
  ) as HTMLDetailsElement;
  expect(geminiDetails.open).toBe(false);
  expect(geminiDetails).toHaveTextContent("该工具暂不支持此号池。");
  expect(screen.getByText("未安装的工具 10 款，安装后再同步")).toBeTruthy();
  commonView.unmount();
});

it("marks model_restored on collapsed tool summaries and only on the restored pool row for sync-response.json while leaving noop-response.json unmarked", () => {
  const uninstalledTen = [
    "claude-desktop",
    "gemini",
    "opencode",
    "mcode",
    "kimi",
    "dsh",
    "agy",
    "workbuddy",
    "zcode",
    "qoder",
  ] as const;

  // 1) sync-response.json（3 条恢复：claude 的 MiniMax、codex 的 GPT、grokbuild 的 GPT）
  const syncResponseView = mount(
    <AutoSetupResultView
      syncOnly
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [],
        updated: [
          {
            app: "claude",
            pool_title: "GPT",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-6.3-astra",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · GPT",
            restart_required: false,
          },
          {
            app: "claude",
            pool_title: "MiniMax",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · MiniMax",
            restart_required: true,
            reason: "模型已恢复为 MiniMax-M4",
            model_restored: true,
          },
          {
            app: "codex",
            pool_title: "MiniMax",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · MiniMax",
            restart_required: false,
          },
          {
            app: "codex",
            pool_title: "GPT",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-6.3-astra",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · GPT",
            restart_required: true,
            reason: "模型已恢复为 gpt-6.3-astra",
            model_restored: true,
          },
          {
            app: "grokbuild",
            pool_title: "MiniMax",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · MiniMax",
            restart_required: false,
          },
          {
            app: "grokbuild",
            pool_title: "GPT",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-6.3-astra",
            status: "updated",
            code: "CARD_UPDATED",
            retryable: false,
            mituan_card_name: "米团 · GPT",
            restart_required: true,
            reason: "模型已恢复为 gpt-6.3-astra",
            model_restored: true,
          },
        ],
        skipped: uninstalledTen.map((app) => ({
          app,
          status: "skipped",
          code: "NOT_INSTALLED",
          retryable: false,
          reason: "未检测到安装，安装后再同步。",
        })),
        conflicts: [],
        restart_tools: ["claude", "codex", "grokbuild"],
      }}
    />,
  );

  // 成功数量、重开清单、重试逻辑均保持不变
  expect(screen.getByText("已为 3 款工具更新 6 张米团卡片")).toBeTruthy();
  expect(
    syncResponseView.container.querySelector("[data-sync-restart-row]"),
  ).toHaveTextContent("Claude Code、Codex、Grok Build");
  expect(screen.queryByRole("button", { name: "重新同步" })).toBeNull();

  // 折叠状态下三款工具的 summary 行均可见「模型已恢复默认」标记
  for (const app of ["claude", "codex", "grokbuild"] as const) {
    const details = syncResponseView.container.querySelector(
      `details[data-sync-tool-row="${app}"]`,
    ) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")).toHaveTextContent(
      "模型已恢复默认",
    );
  }

  // 只标发生恢复的那个号池并原样显示 reason，同一工具的另一号池不标
  expect(
    syncResponseView.container.querySelector(
      '[data-sync-pool-row="claude-27"] [data-sync-pool-restored-reason]',
    ),
  ).toHaveTextContent("模型已恢复为 MiniMax-M4");
  expect(
    syncResponseView.container.querySelector(
      '[data-sync-pool-row="claude-17"] [data-sync-pool-restored-reason]',
    ),
  ).toBeNull();

  expect(
    syncResponseView.container.querySelector(
      '[data-sync-pool-row="codex-17"] [data-sync-pool-restored-reason]',
    ),
  ).toHaveTextContent("模型已恢复为 gpt-6.3-astra");
  expect(
    syncResponseView.container.querySelector(
      '[data-sync-pool-row="codex-27"] [data-sync-pool-restored-reason]',
    ),
  ).toBeNull();

  expect(
    syncResponseView.container.querySelector(
      '[data-sync-pool-row="grokbuild-17"] [data-sync-pool-restored-reason]',
    ),
  ).toHaveTextContent("模型已恢复为 gpt-6.3-astra");
  expect(
    syncResponseView.container.querySelector(
      '[data-sync-pool-row="grokbuild-27"] [data-sync-pool-restored-reason]',
    ),
  ).toBeNull();
  syncResponseView.unmount();

  // 2) noop-response.json（无恢复）
  const noopView = mount(
    <AutoSetupResultView
      syncOnly
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [],
        updated: (["claude", "codex", "grokbuild"] as const).flatMap((app) => [
          {
            app,
            pool_title: "GPT",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-6.3-astra",
            status: "unchanged" as const,
            code: "UP_TO_DATE",
            retryable: false,
            mituan_card_name: "米团 · GPT",
            restart_required: false,
          },
          {
            app,
            pool_title: "MiniMax",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            status: "unchanged" as const,
            code: "UP_TO_DATE",
            retryable: false,
            mituan_card_name: "米团 · MiniMax",
            restart_required: false,
          },
        ]),
        skipped: uninstalledTen.map((app) => ({
          app,
          status: "skipped",
          code: "NOT_INSTALLED",
          retryable: false,
          reason: "未检测到安装，安装后再同步。",
        })),
        conflicts: [],
        restart_tools: [],
      }}
    />,
  );
  expect(screen.getByText("3 款工具的 6 张米团卡片均已是最新")).toBeTruthy();
  expect(screen.queryByText("模型已恢复默认")).toBeNull();
  expect(
    noopView.container.querySelector("[data-sync-pool-restored-reason]"),
  ).toBeNull();
  noopView.unmount();
});

it("omits redundant explanatory subtitles on LoginCard, Account, and LedgerView while keeping operational consequences and billing scope", async () => {
  mock.mockResolvedValueOnce({ state: "signed_out" });
  const loginView = mount();
  const loginHeading = await screen.findByRole("heading", {
    name: "登录米团账号",
  });
  expect(loginHeading.nextElementSibling).toBeNull();
  expect(screen.queryByText(/一键为本机 AI 工具接入共享号池/)).toBeNull();
  loginView.unmount();
  mock.mockReset();

  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([sample]);
  const accountView = mount();
  expect(
    await screen.findByText(
      "退出账号时会移除米团卡片并恢复原配置，默认停用本机设备令牌。",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText("生成和更新米团卡片，不切换你当前的卡片和模式。"),
  ).toBeTruthy();
  expect(screen.queryByText(/日常可在此查看各池剩余额度/)).toBeNull();
  expect(
    screen.queryByText(/切换卡片或开启路由、聚合请在左侧各工具页操作/),
  ).toBeNull();
  accountView.unmount();
  mock.mockReset();

  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([sample])
    .mockResolvedValueOnce({
      total_quota: 500_000,
      used_quota: 100_000,
      models: [{ model: "gpt-5.4", count: 4, quota: 100_000 }],
      days: [{ start: 1710000000, quota: 100_000 }],
    });
  const ledgerView = mount(<Account billing />);
  expect(await screen.findByText("含所有设备 · 以米团账本为准")).toBeTruthy();
  expect(
    screen.queryByText(/展示当前计费周期内此米团账号下所有设备的实际扣费/),
  ).toBeNull();
  ledgerView.unmount();
});

it("refreshes active tool provider list and current selection across first setup, sync, route member change, logout, and re-login without mutating cache objects", async () => {
  let currentId = "default";
  let providersSnapshot: Record<string, Record<string, unknown>> = {
    default: {
      id: "default",
      name: "default",
      sortIndex: 0,
      settingsConfig: {},
    },
  };
  let getProvidersCount = 0;
  let getCurrentCount = 0;

  mock.mockImplementation(async (cmd, payload) => {
    if (cmd === "get_providers") {
      getProvidersCount += 1;
      return structuredClone(providersSnapshot);
    }
    if (cmd === "get_current_provider") {
      getCurrentCount += 1;
      return currentId;
    }
    if (cmd === "add_to_failover_queue") {
      currentId = "mituan-device-4-codex-gpt-17";
      return true;
    }
    if (cmd === "update_tray_menu") {
      return true;
    }
    if (cmd === "mituan_account") {
      const { action } = payload as { action: string };
      if (action === "restore") {
        return { state: "signed_out" };
      }
      if (action === "login") {
        // 第 1 次登录（带首次自动接入）：保留正在直连的旧配置并生成米团卡
        if (getProvidersCount <= 1) {
          providersSnapshot = {
            default: {
              id: "default",
              name: "default",
              sortIndex: 0,
              settingsConfig: {},
              meta: { mituanOrigin: "legacy_mituan" },
            },
            "mituan-device-4-codex-gpt-17": {
              id: "mituan-device-4-codex-gpt-17",
              name: "米团 · GPT",
              sortIndex: 1,
              settingsConfig: {},
            },
          };
          currentId = "default";
          return {
            state: "signed_in",
            username: "member",
            auto_setup: {
              enabled: [
                {
                  app: "codex",
                  pool_title: "GPT",
                  model: "gpt-5.4",
                  plan_id: "17",
                  restart_required: true,
                },
              ],
              skipped: [],
              conflicts: [],
              restart_tools: ["codex"],
            },
          };
        }
        // 第 2 次普通重新登录（无 auto_setup）：同样刷新列表与当前选中项
        providersSnapshot = {
          default: {
            id: "default",
            name: "OpenAI 官方（原有配置）",
            websiteUrl: "https://chatgpt.com",
            sortIndex: 0,
            settingsConfig: {},
            meta: { mituanOrigin: "official_original" },
          },
          "mituan-device-4-codex-gpt-17": {
            id: "mituan-device-4-codex-gpt-17",
            name: "米团 · GPT",
            sortIndex: 1,
            settingsConfig: {},
          },
        };
        currentId = "mituan-device-4-codex-gpt-17";
        return {
          state: "signed_in",
          username: "member",
        };
      }
      if (action === "pools") {
        return [sample];
      }
      if (action === "sync_cards") {
        providersSnapshot = {
          ...providersSnapshot,
          "mituan-device-4-codex-gpt-18": {
            id: "mituan-device-4-codex-gpt-18",
            name: "米团 · GPT Pro",
            sortIndex: 2,
            settingsConfig: {},
          },
        };
        return {
          auto_setup: {
            updated: [
              {
                app: "codex",
                pool_title: "GPT Pro",
                model: "gpt-5.4",
                plan_id: "18",
                status: "updated",
                code: "UPDATED",
                retryable: false,
                restart_required: false,
              },
            ],
            enabled: [],
            skipped: [],
            conflicts: [],
            restart_tools: [],
          },
        };
      }
      if (action === "logout") {
        providersSnapshot = {
          default: {
            id: "default",
            name: "default",
            sortIndex: 0,
            settingsConfig: {},
          },
        };
        currentId = "default";
        return { remote: "confirmed" };
      }
    }
    return null;
  });

  function ActiveCodexObserver() {
    const { data } = useProvidersQuery("codex");
    const addQueue = useAddToFailoverQueue();
    return (
      <div>
        <span data-testid="observer-current">
          {data?.currentProviderId ?? ""}
        </span>
        <span data-testid="observer-ids">
          {Object.keys(data?.providers ?? {}).join(",")}
        </span>
        <button
          type="button"
          onClick={() =>
            addQueue.mutate({
              appType: "codex",
              providerId: "mituan-device-4-codex-gpt-17",
            })
          }
        >
          加入路由队列
        </button>
      </div>
    );
  }

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = mount(
    <>
      <ActiveCodexObserver />
      <Account />
    </>,
    client,
  );

  await waitFor(() =>
    expect(screen.getByTestId("observer-ids")).toHaveTextContent("default"),
  );
  expect(getProvidersCount).toBe(1);
  expect(getCurrentCount).toBe(1);

  // 1) 首次接入登录：刷新列表与选中项，且查询缓存内不改写 legacy_mituan 的原名和 sortIndex
  fireEvent.change(await screen.findByLabelText("账号"), {
    target: { value: "member" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "secret" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

  await waitFor(() =>
    expect(screen.getByTestId("observer-ids").textContent).toContain(
      "mituan-device-4-codex-gpt-17",
    ),
  );
  expect(getProvidersCount).toBe(2);
  expect(getCurrentCount).toBe(2);
  const cachedAfterSetup = client.getQueryData<{
    providers: Record<string, { name: string; sortIndex?: number }>;
  }>(["providers", "codex"]);
  expect(cachedAfterSetup?.providers.default.name).toBe("default");
  expect(cachedAfterSetup?.providers.default.sortIndex).toBe(0);

  fireEvent.click(
    await screen.findByRole("button", { name: "完成，进入米团账号" }),
  );

  // 2) 同步卡片：刷新列表与当前选中项
  fireEvent.click(await screen.findByRole("button", { name: "同步全部卡片" }));
  await waitFor(() =>
    expect(screen.getByTestId("observer-ids").textContent).toContain(
      "mituan-device-4-codex-gpt-18",
    ),
  );
  expect(getProvidersCount).toBe(3);
  expect(getCurrentCount).toBe(3);
  fireEvent.click(await screen.findByRole("button", { name: "返回米团账号" }));

  // 3) 路由成员变化：刷新列表与当前选中项
  fireEvent.click(screen.getByRole("button", { name: "加入路由队列" }));
  await waitFor(() =>
    expect(screen.getByTestId("observer-current")).toHaveTextContent(
      "mituan-device-4-codex-gpt-17",
    ),
  );
  expect(getProvidersCount).toBe(4);
  expect(getCurrentCount).toBe(4);

  // 4) 退出账号：刷新列表与当前选中项（恢复回 default）
  fireEvent.click(await screen.findByRole("button", { name: "退出米团账号" }));
  fireEvent.click(screen.getByRole("button", { name: "确认退出" }));
  await waitFor(() =>
    expect(screen.getByTestId("observer-current")).toHaveTextContent("default"),
  );
  expect(screen.getByTestId("observer-ids")).toHaveTextContent(/^default$/);
  expect(getProvidersCount).toBe(5);
  expect(getCurrentCount).toBe(5);

  // 5) 普通重新登录（无 auto_setup）：同样刷新列表与当前选中项
  fireEvent.change(await screen.findByLabelText("账号"), {
    target: { value: "member" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "secret" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));
  await waitFor(() =>
    expect(screen.getByTestId("observer-current")).toHaveTextContent(
      "mituan-device-4-codex-gpt-17",
    ),
  );
  expect(getProvidersCount).toBe(6);
  expect(getCurrentCount).toBe(6);
  const cachedAfterRelogin = client.getQueryData<{
    providers: Record<string, { name: string }>;
  }>(["providers", "codex"]);
  expect(cachedAfterRelogin?.providers.default.name).toBe(
    "OpenAI 官方（原有配置）",
  );

  // 全程未触发任何保存或改写排序的命令
  expect(
    mock.mock.calls.some(([cmd]) =>
      ["update_provider", "update_providers_sort_order"].includes(cmd),
    ),
  ).toBe(false);

  view.unmount();
});

it("renders replacement-and-restore copy when original_card_hidden is true and preserves card-name copy otherwise", () => {
  const view = mount(
    <AutoSetupResultView
      fullWindow
      username="member"
      busy={false}
      onRetry={vi.fn()}
      onContinue={vi.fn()}
      report={{
        enabled: [
          {
            app: "codex",
            pool_title: "GPT",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-6.3-astra",
            mituan_card_name: "米团 · GPT",
            original_card_id: "default",
            original_card_name: "default",
            original_card_hidden: true,
            restart_required: true,
          },
          {
            app: "claude",
            pool_title: "MiniMax",
            pool_type: "claude",
            plan_id: "27",
            model: "MiniMax-M4",
            mituan_card_name: "米团 · MiniMax",
            original_card_id: "default",
            original_card_name: "Claude 官方（原有配置）",
            original_card_hidden: false,
            restart_required: true,
          },
          {
            app: "gemini",
            pool_title: "GPT",
            pool_type: "gpt",
            plan_id: "17",
            model: "gpt-6.3-astra",
            mituan_card_name: "米团 · GPT",
            original_card_id: "default",
            original_card_name: "default",
            original_card_hidden: false,
            restart_required: true,
          },
        ],
        skipped: [],
        conflicts: [],
      }}
    />,
  );

  expect(
    screen.getByText("原来的米团配置已由新卡片接替，退出账号时恢复"),
  ).toBeTruthy();
  expect(
    screen.getByText("保存在「Claude 官方（原有配置）」卡片"),
  ).toBeTruthy();
  // original_card_hidden 为 false 时不按 "default" 名字猜测隐藏，维持原有文案
  expect(screen.getAllByText("保存在「default」卡片")).toHaveLength(1);

  view.unmount();
});
