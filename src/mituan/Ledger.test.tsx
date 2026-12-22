import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { Account, AuthGate, Usage } from "./Account";
import { resetGateReadyForTest } from "./AuthGate";
import type { Bill, Pool } from "./types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
}));
const mockInvoke = vi.mocked(invoke);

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

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setDecorations: vi.fn(async () => undefined),
    isMaximized: vi.fn(async () => false),
    onResized: vi.fn(async () => () => {}),
    minimize: vi.fn(async () => undefined),
    toggleMaximize: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  }),
}));

afterEach(() => {
  cleanup();
  mockInvoke.mockReset();
  eventListeners.clear();
  resetGateReadyForTest();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const POOL_GPT: Pool = {
  plan_id: "10",
  pool_type: "gpt",
  authorized: true,
  title: "主力开发池",
  status: "active",
  total_quota: 250_000_000,
  used_quota: 60_000_000,
  remaining_quota: 190_000_000,
  remaining_percent: 76,
  reset_at: 1_798_416_000,
  allowed_models: ["gpt-6.2-sol"],
  quota_per_unit: 500_000,
  quota_display_type: "USD",
};

const POOL_MINIMAX: Pool = {
  plan_id: "20",
  pool_type: "claude",
  authorized: true,
  title: "高速编程池",
  status: "active",
  total_quota: 150_000_000,
  used_quota: 30_000_000,
  remaining_quota: 120_000_000,
  remaining_percent: 80,
  reset_at: 1_798_416_000,
  allowed_models: ["MiniMax-M4"],
  quota_per_unit: 500_000,
  quota_display_type: "USD",
};

it("requests multiple pool bills in parallel and shows pool quota card immediately while bills load independently", async () => {
  const bill10 = deferred<Bill>();
  const bill20 = deferred<Bill>();

  mockInvoke.mockImplementation(async (cmd, rawArgs) => {
    if (cmd !== "mituan_account") return null;
    const { action, args } = rawArgs as {
      action: string;
      args?: { plan?: string };
    };
    if (action === "restore") {
      return { state: "signed_in", username: "member" };
    }
    if (action === "pools") {
      return [POOL_GPT, POOL_MINIMAX];
    }
    if (action === "usage") {
      if (args?.plan === "10") return bill10.promise;
      if (args?.plan === "20") return bill20.promise;
    }
    return null;
  });

  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <AuthGate>
        <Usage>
          <span>local-only</span>
        </Usage>
      </AuthGate>
    </QueryClientProvider>,
  );

  // 1) 首次进入：pools 返回后立刻渲染号池切换与顶部号池额度卡，不等账本明细到齐
  expect(await screen.findByText("账本总额")).toBeVisible();
  expect(screen.getAllByText("$380").length).toBeGreaterThan(0);
  expect(screen.getByText("正在加载明细…")).toBeVisible();
  expect(screen.getByLabelText("正在加载账本明细")).toBeVisible();

  // 2) 两个号池的 usage 请求已同时并行发出，而非串行等待第一个完成
  await waitFor(() => {
    const usagePlans = mockInvoke.mock.calls
      .filter(
        ([cmd, a]) =>
          cmd === "mituan_account" &&
          (a as { action?: string }).action === "usage",
      )
      .map(([, a]) => (a as { args?: { plan?: string } }).args?.plan);
    expect(usagePlans.sort()).toEqual(["10", "20"]);
  });

  // 3) 第二个池先返回：切过去即可立即看到明细，无需等待第一个池
  await act(async () => {
    bill20.resolve({
      used_quota: 30_000_000,
      total_quota: 150_000_000,
      quota_per_unit: 500_000,
      quota_display_type: "USD",
      models: [{ model: "MiniMax-M4", count: 8, quota: 30_000_000 }],
      days: [{ start: 1_797_811_200, quota: 30_000_000 }],
    });
  });

  fireEvent.click(screen.getByRole("button", { name: /高速编程池/ }));
  expect(await screen.findByText("MiniMax-M4")).toBeVisible();

  // 切回第一个池时它仍在加载，不会误显示第二个池的数据
  fireEvent.click(screen.getByRole("button", { name: /主力开发池/ }));
  expect(screen.getByText("正在加载明细…")).toBeVisible();

  await act(async () => {
    bill10.resolve({
      used_quota: 60_000_000,
      total_quota: 250_000_000,
      quota_per_unit: 500_000,
      quota_display_type: "USD",
      models: [{ model: "gpt-6.2-sol", count: 15, quota: 60_000_000 }],
      days: [{ start: 1_797_811_200, quota: 60_000_000 }],
    });
  });
  expect(await screen.findByText("gpt-6.2-sol")).toBeVisible();
});

it("immediately renders cached data on re-entry while refreshing in the background with only a corner status", async () => {
  let round = 1;
  const secondPools = deferred<Pool[]>();
  const secondBill = deferred<Bill>();

  mockInvoke.mockImplementation(async (cmd, rawArgs) => {
    if (cmd !== "mituan_account") return null;
    const { action } = rawArgs as { action: string };
    if (action === "restore") {
      return { state: "signed_in", username: "member" };
    }
    if (action === "pools") {
      return round === 1 ? [POOL_GPT] : secondPools.promise;
    }
    if (action === "usage") {
      return round === 1
        ? {
            used_quota: 60_000_000,
            total_quota: 250_000_000,
            quota_per_unit: 500_000,
            quota_display_type: "USD",
            models: [{ model: "gpt-6.2-sol", count: 15, quota: 60_000_000 }],
            days: [{ start: 1_797_811_200, quota: 60_000_000 }],
          }
        : secondBill.promise;
    }
    return null;
  });

  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <AuthGate>
        <Usage>
          <span>local-only</span>
        </Usage>
      </AuthGate>
    </QueryClientProvider>,
  );

  expect(await screen.findByText("gpt-6.2-sol")).toBeVisible();
  expect(screen.getAllByText("15").length).toBeGreaterThan(0);

  // 切到「本机统计」离开米团账本，再切回「米团账本」模拟再次进入
  round = 2;
  fireEvent.click(screen.getByRole("button", { name: "本机统计" }));
  expect(screen.getByText("local-only")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "米团账本" }));

  // 后台刷新尚未返回时：旧数据立刻在屏、无整页骨架屏，仅右上角显示「刷新中…」
  expect(screen.getByText("gpt-6.2-sol")).toBeVisible();
  expect(screen.getAllByText("15").length).toBeGreaterThan(0);
  expect(screen.queryByLabelText("正在加载账本明细")).toBeNull();
  const cornerBtn = screen.getByRole("button", { name: /刷新中/ });
  expect(cornerBtn).toHaveAttribute("data-ledger-refreshing", "true");

  // 后台刷新完成后平滑更新为新次数，角落恢复为「刷新」
  await act(async () => {
    secondPools.resolve([POOL_GPT]);
    secondBill.resolve({
      used_quota: 65_000_000,
      total_quota: 250_000_000,
      quota_per_unit: 500_000,
      quota_display_type: "USD",
      models: [{ model: "gpt-6.2-sol", count: 19, quota: 65_000_000 }],
      days: [{ start: 1_797_811_200, quota: 65_000_000 }],
    });
  });

  expect((await screen.findAllByText("19")).length).toBeGreaterThan(0);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "刷新" })).toHaveAttribute(
      "data-ledger-refreshing",
      "false",
    ),
  );
});

it("isolates single-pool bill failure without blocking other pools", async () => {
  mockInvoke.mockImplementation(async (cmd, rawArgs) => {
    if (cmd !== "mituan_account") return null;
    const { action, args } = rawArgs as {
      action: string;
      args?: { plan?: string };
    };
    if (action === "restore") return { state: "signed_in", username: "member" };
    if (action === "pools") return [POOL_GPT, POOL_MINIMAX];
    if (action === "usage") {
      if (args?.plan === "10") {
        throw { code: "NETWORK", message: "upstream timeout" };
      }
      return {
        used_quota: 30_000_000,
        total_quota: 150_000_000,
        quota_per_unit: 500_000,
        quota_display_type: "USD",
        models: [{ model: "MiniMax-M4", count: 6, quota: 30_000_000 }],
        days: [{ start: 1_797_811_200, quota: 30_000_000 }],
      };
    }
    return null;
  });

  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthGate>
        <Account billing />
      </AuthGate>
    </QueryClientProvider>,
  );

  // 池 10 失败：显示错误提示，但顶部号池切换器与号池总额卡仍保留
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("暂时无法连接米团服务");
  expect(screen.getByText("账本总额")).toBeVisible();

  // 切换到池 20：正常显示账本明细，完全不受池 10 失败影响
  fireEvent.click(screen.getByRole("button", { name: /高速编程池/ }));
  expect(await screen.findByText("MiniMax-M4")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("clears cached ledger data on logout or session lock so a subsequent account never sees stale data", async () => {
  let currentUser = "member-a";
  const memberBBill = deferred<Bill>();

  mockInvoke.mockImplementation(async (cmd, rawArgs) => {
    if (cmd !== "mituan_account") return null;
    const { action } = rawArgs as { action: string };
    if (action === "restore") {
      return { state: "signed_in", username: currentUser };
    }
    if (action === "login") {
      currentUser = "member-b";
      return { state: "signed_in", username: "member-b" };
    }
    if (action === "pools") {
      return [POOL_GPT];
    }
    if (action === "usage") {
      if (currentUser === "member-a") {
        return {
          used_quota: 60_000_000,
          total_quota: 250_000_000,
          quota_per_unit: 500_000,
          quota_display_type: "USD",
          models: [
            { model: "gpt-only-for-member-a", count: 5, quota: 60_000_000 },
          ],
          days: [{ start: 1_797_811_200, quota: 60_000_000 }],
        };
      }
      return memberBBill.promise;
    }
    return null;
  });

  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <AuthGate>
        <Account billing />
      </AuthGate>
    </QueryClientProvider>,
  );

  expect(await screen.findByText("gpt-only-for-member-a")).toBeVisible();

  // 会话锁定退出 -> 账本缓存已被清除
  act(() => {
    emitTauriEvent("mituan-session-locked");
  });
  expect(await screen.findByText("登录会话已过期")).toBeVisible();
  expect(
    client.getQueriesData({ queryKey: ["mituan", "ledger"] }),
  ).toHaveLength(0);

  // 登录第二个账号 member-b（其账本明细仍在请求中）：绝不会看到 member-a 的旧记录
  fireEvent.change(screen.getByLabelText("账号"), {
    target: { value: "member-b" },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "secret" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

  expect(await screen.findByText("member-b")).toBeVisible();
  expect(screen.queryByText("gpt-only-for-member-a")).toBeNull();
  expect(screen.getByText("正在加载明细…")).toBeVisible();
});

it("filters zero-charge and future days/models while preserving negative reversals and API cycle totals, and shows empty states when all rows are 0", async () => {
  const billWithZerosAndReversal: Bill = {
    used_quota: 500_000, // $1.00 周期总额（含冲正后净额）
    total_quota: 2_000_000, // $4.00 总额度 -> 剩余 $3.00 (75%)
    quota_per_unit: 500_000,
    quota_display_type: "USD",
    models: [
      { model: "gpt-6.2-sol", count: 12, quota: 550_000 },
      { model: "gpt-6.2-reversal", count: 0, quota: -50_000 },
      { model: "gpt-6.2-free", count: 2, quota: 0 },
      { model: "gpt-6.2-unused-zero", count: 0, quota: 0 },
    ],
    days: [
      // 未来日期（均为 0）
      { start: 1_798_329_600, quota: 0 }, // 2026/12/28
      { start: 1_798_243_200, quota: 0 }, // 2026/12/27
      // 有扣费与负数冲正的日期（乱序传入以验证按日期从新到旧排序）
      { start: 1_797_897_600, quota: -50_000 }, // 2026/12/23 冲正 -$0.1000
      { start: 1_798_070_400, quota: 300_000 }, // 2026/12/25 +$0.6000
      { start: 1_797_984_000, quota: 0 }, // 2026/12/24 过去但 0 扣费
      { start: 1_797_811_200, quota: 250_000 }, // 2026/12/22 +$0.5000
    ],
  };

  mockInvoke.mockImplementation(async (cmd, rawArgs) => {
    if (cmd !== "mituan_account") return null;
    const { action } = rawArgs as { action: string };
    if (action === "restore") return { state: "signed_in", username: "member" };
    if (action === "pools") {
      return [
        {
          ...POOL_GPT,
          total_quota: 2_000_000,
          used_quota: 500_000,
          remaining_quota: 1_500_000,
          remaining_percent: 75,
        },
      ];
    }
    if (action === "usage") return billWithZerosAndReversal;
    return null;
  });

  const first = render(
    <QueryClientProvider client={new QueryClient()}>
      <Account billing />
    </QueryClientProvider>,
  );

  // 按模型表格：剔除金额和次数都为 0 的行，保留正常扣费、负数冲正和 0 金额有次数的行
  const modelTable = await screen.findByRole("table", {
    name: "按模型扣费明细",
  });
  expect(within(modelTable).getByText("gpt-6.2-sol")).toBeVisible();
  expect(within(modelTable).getByText("gpt-6.2-reversal")).toBeVisible();
  expect(within(modelTable).getByText("gpt-6.2-free")).toBeVisible();
  expect(within(modelTable).queryByText("gpt-6.2-unused-zero")).toBeNull();

  // 按天表格：只渲染 quota !== 0 的 3 天，按日期从新到旧排序，保留负数冲正记录
  const dayTable = screen.getByRole("table", { name: "按天扣费明细" });
  const dayBodyRows = dayTable.querySelectorAll("tbody tr");
  expect(dayBodyRows).toHaveLength(3);
  expect(dayBodyRows[0]).toHaveTextContent("$0.6000");
  expect(dayBodyRows[0]).toHaveTextContent("60.0%"); // 300k / 500k（按接口总额算）
  expect(dayBodyRows[1]).toHaveTextContent("-$0.1000"); // 负数冲正保留
  expect(dayBodyRows[1]).toHaveTextContent("—"); // 冲正行占总额比例显示「—」，不显示 0.0%
  expect(dayBodyRows[1]).not.toHaveTextContent("0.0%");
  expect(dayBodyRows[2]).toHaveTextContent("$0.5000");
  expect(dayBodyRows[2]).toHaveTextContent("50.0%"); // 250k / 500k

  // 顶部周期总额与进度条仍按接口返回的 500k / 2000k (剩余 75%) 计算
  expect(
    screen.getByRole("meter", { name: "主力开发池 周期剩余额度" }),
  ).toHaveAttribute("aria-valuenow", "75");
  first.unmount();

  // 全为 0 的情况 A：按天全为 0、但周期总额/模型非 0 -> 按天表显示「当前周期暂无按天记录」
  mockInvoke.mockImplementation(async (cmd, rawArgs) => {
    if (cmd !== "mituan_account") return null;
    const { action } = rawArgs as { action: string };
    if (action === "restore") return { state: "signed_in", username: "member" };
    if (action === "pools") return [POOL_GPT];
    if (action === "usage") {
      return {
        used_quota: 100_000,
        total_quota: 250_000_000,
        quota_per_unit: 500_000,
        quota_display_type: "USD",
        models: [{ model: "gpt-6.2-sol", count: 1, quota: 100_000 }],
        days: [
          { start: 1_798_070_400, quota: 0 },
          { start: 1_798_156_800, quota: 0 },
        ],
      };
    }
    return null;
  });

  const second = render(
    <QueryClientProvider client={new QueryClient()}>
      <Account billing />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("当前周期暂无按天记录")).toBeVisible();
  second.unmount();

  // 全为 0 的情况 B：周期总额、按模型、按天（含未来预填的 0 行）全为 0 -> 显示周期空状态
  mockInvoke.mockImplementation(async (cmd, rawArgs) => {
    if (cmd !== "mituan_account") return null;
    const { action } = rawArgs as { action: string };
    if (action === "restore") return { state: "signed_in", username: "member" };
    if (action === "pools") return [{ ...POOL_GPT, used_quota: 0 }];
    if (action === "usage") {
      return {
        used_quota: 0,
        total_quota: 250_000_000,
        quota_per_unit: 500_000,
        quota_display_type: "USD",
        models: [{ model: "gpt-6.2-sol", count: 0, quota: 0 }],
        days: [
          { start: 1_798_070_400, quota: 0 },
          { start: 1_798_156_800, quota: 0 },
        ],
      };
    }
    return null;
  });

  render(
    <QueryClientProvider client={new QueryClient()}>
      <Account billing />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("本周期暂无扣费记录")).toBeVisible();
});
