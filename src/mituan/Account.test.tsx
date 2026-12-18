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
it("login and verification do not issue keys; adding a card submits the displayed plan and list", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_out" })
    .mockResolvedValueOnce({ state: "verification_required" })
    .mockResolvedValueOnce({ state: "signed_in", username: "test" })
    .mockResolvedValueOnce([sample])
    .mockResolvedValueOnce(null);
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
    expect(mock).toHaveBeenLastCalledWith("mituan_account", {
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
it("keeps account on cleanup conflict and never disables a token", async () => {
  mock
    .mockResolvedValueOnce({ state: "signed_in", username: "member" })
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce("恢复失败");
  mount();
  fireEvent.click(await screen.findByText("退出米团账号"));
  fireEvent.click(screen.getByText("确认退出"));
  expect(await screen.findByRole("alert")).toHaveTextContent("恢复失败");
  expect(screen.getByText(/member/)).toBeTruthy();
  expect(mock).toHaveBeenCalledTimes(3);
});

import { managed, protectCard } from "./policy";
it("protects managed cards and excludes both direct actions for Codex MiniMax", () => {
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
  expect(protectCard(id, card).buttons.map((b) => b.key)).toEqual([
    "routeHere",
    "queueAdd",
  ]);
  expect(protectCard(id, card).editDisabledReason).toBeTruthy();
  expect(protectCard("mituan-device-4-claude-claude-2", card).buttons).toEqual(
    card.buttons,
  );
  expect(protectCard("manual", card)).toBe(card);
});
