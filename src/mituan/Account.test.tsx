import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { Account, Usage } from "./Account";
import { canConnect } from "./policy";
import { APP_IDS } from "@/config/appSpecs";
import { orderAppIds } from "@/config/appConfig";
import { resolveRequestLogColumns } from "@/components/usage/requestLogColumns";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);
const sample = {
  plan_id: "27",
  pool_type: "claude",
  authorized: true,
  title: "MiniMax",
  total_quota: 1234,
  used_quota: 23,
  allowed_models: ["MiniMax-M4"],
};
function mount(view = <Account />) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      {view}
    </QueryClientProvider>,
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
  fireEvent.change(await screen.findByPlaceholderText("用户名或邮箱"), {
    target: { value: "test" },
  });
  fireEvent.change(screen.getByPlaceholderText("密码"), {
    target: { value: "fake" },
  });
  fireEvent.click(screen.getByText("登录米团"));
  fireEvent.change(await screen.findByPlaceholderText("两步验证码"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByText("验证"));
  const add = await screen.findByText(/添加或刷新 Codex/);
  expect(add.textContent).toContain("仅路由或聚合");
  expect(mock).toHaveBeenCalledTimes(4);
  fireEvent.click(add);
  await waitFor(() =>
    expect(mock).toHaveBeenCalledWith("mituan_account", {
      action: "add",
      args: { app: "codex", models: sample.allowed_models, plan: "27" },
    }),
  );
});
it("shows account ledger even when local results disagree", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in" })
    .mockResolvedValueOnce([sample])
    .mockResolvedValueOnce({
      used_quota: 236120,
      models: [{ model: "MiniMax-M4", count: 3, quota: 236120 }],
      days: [],
    });
  mount(
    <Usage>
      <span>local-only</span>
    </Usage>,
  );
  expect((await screen.findAllByText(/236,120/)).length).toBeGreaterThan(0);
  expect(screen.queryByText("local-only")).toBeNull();
  expect(mock).toHaveBeenLastCalledWith("mituan_account", {
    action: "usage",
    args: { plan: "27" },
  });
  fireEvent.click(screen.getByText("本机统计"));
  expect(screen.getByText("local-only")).toBeTruthy();
});
it("keeps account on cleanup conflict", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce("恢复失败")
    .mockResolvedValueOnce(true);
  mount();
  fireEvent.click(await screen.findByText("退出米团账号"));
  fireEvent.click(screen.getByText("确认退出"));
  expect(await screen.findByRole("alert")).toHaveTextContent("恢复失败");
  expect(screen.getByText(/member/)).toBeTruthy();
  expect(mock).toHaveBeenCalledTimes(4);
});

import { managed, protectCard } from "./policy";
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

import { SESSION_APP_IDS } from "@/components/sessions/utils";
import { parseView } from "@/lib/navigation";
import zh from "@/i18n/locales/zh.json";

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

import { UpdateProvider, useUpdate } from "@/contexts/UpdateContext";
import { act } from "@testing-library/react";
const updateCheck = vi.hoisted(() => vi.fn());
vi.mock("@/lib/updater", () => ({
  checkForUpdate: updateCheck,
  UPDATE_READY_EVENT: "offline",
}));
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

it("shows first-login results even when the subsequent quota refresh fails", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_out" })
    .mockResolvedValueOnce({
      state: "signed_in",
      setup: [
        "Codex：已直连「米团 · GPT」，原配置在「原卡」。",
        "Claude Code：正在路由或聚合，已保留当前模式。",
      ],
    })
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce("刷新失败");
  mount();
  expect(await screen.findByText("第一次使用")).toBeTruthy();
  fireEvent.submit(screen.getByText("登录米团").closest("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent("刷新失败");
  expect(screen.getByRole("status")).toHaveTextContent("原配置在「原卡」");
  expect(screen.getByRole("status")).toHaveTextContent("已保留当前模式");
  expect(screen.getByRole("status")).toHaveTextContent("重开");
  expect(mock.mock.calls.map((c) => c[0])).toEqual([
    "mituan_account",
    "mituan_account",
    "update_tray_menu",
    "mituan_account",
  ]);
});
it("restoration does not start provisioning", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in" })
    .mockResolvedValueOnce([sample]);
  mount();
  expect(await screen.findByText(/添加或刷新 Claude Code/)).toBeTruthy();
  expect(screen.queryByText(/首次加载结果/)).toBeNull();
  expect(
    mock.mock.calls.map((c) => (c[1] as { action: string }).action),
  ).toEqual(["restore", "pools"]);
});
