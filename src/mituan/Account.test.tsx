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
import { APP_IDS } from "@/config/appSpecs";
import { orderAppIds } from "@/config/appConfig";
import { SESSION_APP_IDS } from "@/components/sessions/utils";
import { resolveRequestLogColumns } from "@/components/usage/requestLogColumns";
import { UpdateProvider, useUpdate } from "@/contexts/UpdateContext";
import zh from "@/i18n/locales/zh.json";
import { parseView } from "@/lib/navigation";
import { formatMituanError } from "./errors";
import { Account, Usage } from "./Account";
import { canConnect, managed, matchesPoolCardId, protectCard } from "./policy";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);

const updateCheck = vi.hoisted(() => vi.fn());
vi.mock("@/lib/updater", () => ({
  checkForUpdate: updateCheck,
  UPDATE_READY_EVENT: "offline",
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
});

it("limits navigation and installation to approved tools even with saved order", () => {
  expect([...APP_IDS].sort()).toEqual(["claude", "codex", "opencode"]);
  expect(orderAppIds(["gemini", "codex"])).not.toContain("gemini");
  expect(resolveRequestLogColumns({ cost: true })).not.toContain("cost");
});

it("allows five direct combinations and restricts proxy modes to two tools", () => {
  for (const kind of ["gpt", "claude"])
    for (const app of ["codex", "claude", "opencode"]) {
      expect(canConnect(app, kind, "direct")).toBe(
        !(kind === "claude" && app === "codex"),
      );
      for (const mode of ["route", "stack"])
        expect(canConnect(app, kind, mode)).toBe(app !== "opencode");
    }
  expect(canConnect("gemini", "gpt", "direct")).toBe(false);
  expect(
    matchesPoolCardId("mituan-device-4-codex-gpt-17", "codex", "gpt", "17"),
  ).toBe(true);
  expect(
    matchesPoolCardId("mituan-device-x-codex-gpt-17", "codex", "gpt", "17"),
  ).toBe(false);
});

it("UI leaves first login setup to the host and submits the displayed plan and list on manual add", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_out" })
    .mockResolvedValueOnce({ state: "verification_required" })
    .mockResolvedValueOnce({ state: "signed_in", username: "test" })
    .mockResolvedValueOnce([sample])
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(true);
  mount();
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
  const add = await screen.findByRole("button", { name: /添加 Codex/ });
  expect(add.textContent).toContain("仅路由或聚合");
  expect(mock).toHaveBeenCalledTimes(4);
  fireEvent.click(add);
  await waitFor(() =>
    expect(mock).toHaveBeenCalledWith("mituan_account", {
      action: "add",
      args: { app: "codex", models: sample.allowed_models, plan: "27" },
    }),
  );
  // 添加完成后切换为状态与次要刷新入口，不再重复显示添加按钮
  expect(await screen.findByText("已添加卡片")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /添加 Codex/ })).toBeNull();
  expect(screen.getByRole("button", { name: /刷新 Codex/ })).toBeTruthy();
});

it("renders device tool connection statuses and differentiates active vs unadded tools", async () => {
  const client = new QueryClient();
  const claudeCardId = "mituan-device-4-claude-claude-27";
  const codexCardId = "mituan-device-4-codex-claude-27";
  client.setQueryData(["providers", "claude"], {
    providers: {
      [claudeCardId]: { id: claudeCardId, name: "米团 · MiniMax" },
    },
    currentProviderId: claudeCardId,
  });
  client.setQueryData(["providers", "claude", "mode"], {
    mode: "direct",
    attached: false,
    routeProviderId: null,
    directProviderId: claudeCardId,
  });
  client.setQueryData(["providers", "codex"], {
    providers: {
      [codexCardId]: { id: codexCardId, name: "米团 · MiniMax" },
    },
    currentProviderId: "",
  });
  client.setQueryData(["providers", "codex", "mode"], {
    mode: "route",
    attached: true,
    routeProviderId: codexCardId,
    directProviderId: "codex-official",
  });

  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "shen" })
    .mockResolvedValueOnce([sample]);
  mount(<Account />, client);

  expect(await screen.findByText("直连使用中")).toBeTruthy();
  expect(screen.getByText("路由使用中")).toBeTruthy();
  expect(screen.getByRole("meter", { name: /MiniMax 剩余额度/ })).toBeTruthy();
  // 已接入的两个工具只展示状态 + 次要刷新，未接入的 OpenCode 展示添加按钮
  expect(screen.queryByRole("button", { name: /添加 Claude Code/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /添加 Codex/ })).toBeNull();
  expect(screen.getByRole("button", { name: /添加 OpenCode/ })).toBeTruthy();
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
  expect(screen.getByRole("button", { name: "退出米团账号" })).toBeTruthy();
  view2.unmount();

  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "empty_user" })
    .mockResolvedValueOnce([]);
  mount();
  expect(await screen.findByText("暂无可用号池")).toBeTruthy();
});

it("shows account ledger blocks, empty state and read-failure state cleanly", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "shen" })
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
  expect(screen.getByText("263,880")).toBeTruthy();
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
    .mockResolvedValueOnce({ state: "signed_in", username: "shen" })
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
    .mockResolvedValueOnce({ state: "signed_in", username: "shen" })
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
  expect([...SESSION_APP_IDS].sort()).toEqual(["claude", "codex", "opencode"]);
  expect(zh.usage.totalCost).toBe("按官方标价估算");
  expect(zh.usage.costLabel).toBe("按官方标价估算");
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

it("does not start the upstream updater after mounting", async () => {
  vi.useFakeTimers();
  try {
    let controls!: ReturnType<typeof useUpdate>;
    function Probe() {
      controls = useUpdate();
      return null;
    }
    render(
      <UpdateProvider>
        <Probe />
      </UpdateProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(65_000);
    });
    expect(await controls.checkUpdate()).toBe(false);
    await controls.startAutoDownload();
    expect(updateCheck).not.toHaveBeenCalled();
    expect(mock).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("brands all eight languages on load, including fallback resources", async () => {
  const {
    i18nReady,
    ensureLocaleLoaded,
    default: i18n,
  } = await import("@/i18n");
  const { LANGUAGES } = await import("@/i18n/languages");
  await i18nReady;
  for (const { id } of LANGUAGES) {
    await ensureLocaleLoaded(id);
    const loaded = i18n.getResourceBundle(id, "translation");
    expect(loaded.app.title).toBe("Mituan Switch");
    expect(JSON.stringify(loaded)).not.toContain("CC Switch");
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
      username: "shen",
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
    target: { value: "shen" },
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
    .mockResolvedValueOnce({ state: "signed_in", username: "shen" })
    .mockResolvedValueOnce([sample]);
  mount();
  expect(
    await screen.findByRole("button", { name: /添加 Claude Code/ }),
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
