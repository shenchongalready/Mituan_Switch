import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoSetupResultView } from "./AutoSetupResultView";
import {
  buildRecent24hCurveAxis,
  computeHourlyDistribution,
  formatLocalHourMinute,
  parseRadarCurve,
  parseRadarEffort,
  parseRadarIq,
  parseRadarMode,
  parseRadarReset,
  parseRadarSpeed,
  splitClientRequests,
  summarizeResetForecast,
} from "./radarModel";
import { setTimeZoneResolverForTest } from "./timezone";
import { useRadarCurveQuery } from "./useRadarQueries";
import {
  RADAR_CHART_COLORS,
  RADAR_PALETTE_STYLE_CSS,
  resolveRadarSeriesVisual,
} from "./radarPalette";
import type { Pool, SessionState } from "./types";
import { RadarPage } from "./RadarPage";

const invokeMock = vi.fn();
let mockAuthState: {
  session: { state: SessionState; username?: string };
} | null = {
  session: { state: "signed_in", username: "member" },
};

vi.mock("./AuthGate", () => ({
  useMituanAuth: () => mockAuthState,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("@/lib/api/settings", () => ({
  settingsApi: {
    openExternal: vi.fn().mockResolvedValue(undefined),
  },
}));

const makePool = (
  title: string,
  allowedModels: string[],
  status = "active",
): Pool => ({
  title,
  plan_id: "1",
  pool_type: "gpt",
  bundles: ["Team"],
  status,
  reset_at: 1798000000,
  allowed_models: allowedModels,
  authorized: true,
  used_quota: 100,
  total_quota: 1000,
  remaining_quota: 900,
  remaining_percent: 90,
});

const SAMPLE_IQ = {
  round: {
    id: "round-r2",
    state: "published",
    total: 232,
    answered: 232,
    graded: 232,
    started_at: 1795361153,
    completed_at: 1795397062,
  },
  score_max: 150,
  models: [
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", efforts: ["low", "xhigh"] },
    { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", efforts: ["xhigh"] },
    { id: "gpt-6-luna", name: "GPT-6 Luna", efforts: ["max"] },
  ],
  rows: [
    {
      model: "gpt-6.2-sol",
      effort: "low",
      total: 117.4,
      combined: 69,
      pompeii: 100,
      pelican: 99,
      candy: true,
      cost_usd: 0.4,
      minutes: 8,
    },
    {
      model: "gpt-6.2-sol",
      effort: "xhigh",
      total: 137.2,
      combined: 79,
      pompeii: 100,
      pelican: 99,
      candy: true,
      cost_usd: 1.2,
      minutes: 24,
    },
    {
      model: "gpt-6.2-astra",
      effort: "xhigh",
      total: 130.5,
      combined: 70,
      pompeii: 96,
      pelican: 94,
      candy: true,
      cost_usd: 1.0,
      minutes: 20,
    },
    {
      model: "gpt-6-luna",
      effort: "max",
      total: 89,
      combined: 40,
      pompeii: 50,
      pelican: 50,
      candy: false,
      cost_usd: 0.04,
      minutes: 20,
    },
  ],
  trend: [
    {
      id: "r-a",
      started_at: 1795140000,
      completed_at: 1795143600,
      key: "f",
      best: [
        { model: "gpt-6.2-sol", effort: "xhigh", score: 130 },
        { model: "gpt-6.2-astra", effort: "xhigh", score: 126 },
      ],
    },
    {
      id: "r-b",
      started_at: 1795168800,
      completed_at: 1795172400,
      key: "f",
      best: [
        { model: "gpt-6.2-sol", effort: "xhigh", score: 132 },
        { model: "gpt-6.2-astra", effort: "xhigh", score: 128 },
      ],
    },
    {
      id: "r-c",
      started_at: 1795312800,
      completed_at: 1795316400,
      key: "g",
      best: [
        { model: "gpt-6.2-sol", effort: "xhigh", score: 137.2 },
        { model: "gpt-6.2-astra", effort: "xhigh", score: 130.5 },
      ],
    },
  ],
};

const SAMPLE_SPEED = {
  from: 1795413565,
  to: 1795413865,
  spark_seconds: 15,
  items: [
    {
      model: "gpt-6.2-sol",
      requests: 521,
      devices: 65,
      low_sample: false,
      tok_s: 45.98,
      spark: [43.5, 44.8, 45.2, 46.5],
      sources: [
        { source: "codex", requests: 476 },
        { source: "pi", requests: 45 },
      ],
    },
    {
      model: "gpt-6.2-astra",
      requests: 236,
      devices: 30,
      low_sample: true,
      tok_s: 26.4,
      spark: [25, 27],
      sources: [{ source: "codex", requests: 236 }],
    },
    {
      model: "claude-opus-5-5",
      requests: 86,
      devices: 9,
      low_sample: false,
      tok_s: 93.9,
      spark: [],
      sources: [],
    },
  ],
};

const SAMPLE_EFFORT = {
  from: 1795406700,
  to: 1795413850,
  requests: 20000,
  models: [
    {
      model: "gpt-6.2-sol",
      requests: 15000,
      low_sample: false,
      tok_s: 44.56,
      efforts: [
        { effort: "high", requests: 6000, tok_s: 41 },
        { effort: "xhigh", requests: 3000, tok_s: 39 },
        { effort: "max", requests: 1000, tok_s: 30 },
        { effort: "unknown", requests: 5000, tok_s: null },
      ],
    },
    {
      model: "gpt-6-luna",
      requests: 1058,
      low_sample: false,
      tok_s: 50,
      efforts: [{ effort: "max", requests: 500, tok_s: 50 }],
    },
  ],
};

const SAMPLE_MODE = {
  from: 1794808800,
  to: 1795413600,
  rows: [
    {
      model: "gpt-6.2-sol",
      mode: "standard",
      available: true,
      tok_s: 31.1,
      ratio: 1,
      devices: 383,
    },
    {
      model: "gpt-6.2-sol",
      mode: "fast",
      available: true,
      tok_s: 47.3,
      ratio: 1.5212,
      devices: 101,
    },
    {
      model: "gpt-6.2-sol",
      mode: "ultrafast",
      available: false,
      tok_s: null,
      ratio: null,
      devices: 0,
    },
  ],
};

const SAMPLE_RESET = {
  updated_at: 1797665208,
  alert: {
    kind: "watch",
    state: "active",
    url: "https://x.com/thsottiaux/status/2134162240869916889",
    translation_status: "translated",
    summary: "OK fine. Reset landing tomorrow by 4pm PST. Merry GPT-6.3 Astra.",
    localized_summary:
      "好的。明天下午 4 点 PST 前重置着陆。祝 GPT-6.3 Astra 快乐。",
    window: {
      start_at: 1797658903,
      // 2026-12-20 08:00:00 Asia/Shanghai = 2026-12-20 00:00:00 UTC = 1797724800
      end_at: 1797724800,
    },
  },
  probabilities: {
    rounded_24h: 12,
    range_24h: { lower: 0.05, upper: 0.264 },
    rounded_48h: 23,
    range_48h: { lower: 0.121, upper: 0.384 },
    commitment_floor_percent: 93,
  },
  last_reset_at: 1797048002,
  waiting_days: 7.14,
  pace_days: 9.09,
  wait_comparison: {
    sample: 4,
    median_days: 7.4,
    mean_days: 7.3,
    longest_days: 13.3,
    shorter_share: 0.5,
  },
  history: {
    // 2026-09-29 08:00:00 Asia/Shanghai = 2026-09-29 00:00:00 UTC = 1790640000
    coverage_start: 1790640000,
    times: [1796282875, 1797048002],
    global: 15,
    banked: 6,
  },
};

interface MockServerOptions {
  pools?: Pool[];
  sections?: Partial<
    Record<
      string,
      { data: unknown; stale?: boolean; fetched_at?: number } | "error"
    >
  >;
}

function setupRadarMock(options: MockServerOptions = {}) {
  const pools = options.pools ?? [
    makePool("GPT", ["gpt-6.2-sol", "gpt-6.2-astra"]),
  ];
  const defaultSections: Record<
    string,
    { data: unknown; stale?: boolean; fetched_at?: number } | "error"
  > = {
    iq: { data: SAMPLE_IQ },
    speed: { data: SAMPLE_SPEED },
    effort: { data: SAMPLE_EFFORT },
    mode: { data: SAMPLE_MODE },
    reset: { data: SAMPLE_RESET },
  };
  const merged = { ...defaultSections, ...options.sections };

  invokeMock.mockImplementation(
    async (
      cmd: string,
      payload?: {
        action?: string;
        args?: { section?: string; model?: string };
      },
    ) => {
      if (cmd !== "mituan_account") throw new Error(`unexpected cmd ${cmd}`);
      if (payload?.action === "pools") {
        return pools;
      }
      if (payload?.action === "radar") {
        const section = payload.args?.section ?? "";
        if (section === "curve") {
          const curveModel = payload.args?.model ?? "gpt-6.2-sol";
          const customCurve = merged[`curve:${curveModel}`] ?? merged.curve;
          if (customCurve === "error") throw { code: "NETWORK" };
          if (customCurve) {
            return {
              data: customCurve.data,
              fetched_at: customCurve.fetched_at ?? 1795413900,
              stale: customCurve.stale ?? false,
            };
          }
          return {
            data: {
              model: curveModel,
              bucket_seconds: 300,
              points: [
                {
                  at: 1795380000,
                  tok_s: curveModel.includes("astra") ? 24.5 : 43.2,
                },
                {
                  at: 1795394400,
                  tok_s: curveModel.includes("astra") ? 25.8 : 45.1,
                },
                {
                  at: 1795413600,
                  tok_s: curveModel.includes("astra") ? 26.4 : 46.0,
                },
              ],
            },
            fetched_at: 1795413900,
            stale: false,
          };
        }
        const entry = merged[section];
        if (!entry || entry === "error") {
          throw { code: "NETWORK" };
        }
        return {
          data: entry.data,
          fetched_at: entry.fetched_at ?? 1795413900,
          stale: entry.stale ?? false,
        };
      }
      throw new Error(`unexpected action ${payload?.action}`);
    },
  );
}

const writeTextMock = vi.fn<(text: string) => Promise<void>>();

function renderRadar(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
  return {
    ...view,
    queryClient,
    rerenderRadar: (nextUi: ReactElement) =>
      view.rerender(
        <QueryClientProvider client={queryClient}>
          {nextUi}
        </QueryClientProvider>,
      ),
  };
}

beforeEach(() => {
  setTimeZoneResolverForTest(() => "Asia/Shanghai");
  invokeMock.mockReset();
  mockAuthState = { session: { state: "signed_in", username: "member" } };
  writeTextMock.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: writeTextMock },
  });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
});

afterEach(() => {
  setTimeZoneResolverForTest(null);
  vi.useRealTimers();
});

describe("RadarPage", () => {
  it("只显示有效号池白名单内的模型，排除暂停号池与池外模型，且页面不出现违禁词", async () => {
    setupRadarMock({
      pools: [
        makePool("GPT", ["gpt-6.2-sol", "gpt-6.2-astra"], "active"),
        makePool("PausedPool", ["gpt-6-luna"], "paused"),
      ],
    });

    // 距离 1797724800 还有 16 小时 45 分 = 60300 秒 -> now = 1797664500
    const { container } = renderRadar(
      <RadarPage initialTab="overview" nowOverrideSeconds={1797664500} />,
    );

    const iqRegion = await screen.findByRole("region", {
      name: "模型智商排行",
    });
    await waitFor(() => {
      expect(iqRegion).toHaveTextContent("gpt-6.2-sol");
    });
    expect(iqRegion).toHaveTextContent("gpt-6.2-astra");
    expect(screen.queryByText(/gpt-6-luna/)).not.toBeInTheDocument();
    expect(screen.queryByText(/claude-opus-5-5/)).not.toBeInTheDocument();

    // 顶部精简重置预告：有承诺时最醒目显示承诺概率下限，历史间隔估算降为次要信息，绝不互相矛盾
    const resetStrip = screen.getByRole("region", { name: "重置预告速览" });
    expect(resetStrip).toHaveTextContent(
      "Tibo 承诺重置 · 北京时间 12 月 20 日 08:00 前",
    );
    expect(resetStrip).toHaveTextContent("还有 16 小时 45 分");
    expect(resetStrip).toHaveTextContent(
      "按这次承诺，截止时间前重置的概率不低于 93%",
    );
    expect(resetStrip).toHaveTextContent(
      "只按历史间隔估算，不考虑这次预告：24 小时 12%，48 小时 23%",
    );
    expect(resetStrip).not.toHaveTextContent("未来 24 小时重置概率 12%");
    expect(resetStrip).toHaveTextContent(
      "已经等了 7.1 天，按最近几次间隔估算，约每 9.1 天一次",
    );
    expect(resetStrip).toHaveTextContent(
      "9 月 29 日以来 21 次（全局 15、备用 6）",
    );
    expect(resetStrip).not.toHaveTextContent("历史共");
    expect(resetStrip).toHaveTextContent("机器翻译");
    expect(
      within(resetStrip).getByRole("link", { name: "codex-reset.com" }),
    ).toHaveAttribute("href", "https://codex-reset.com/");

    // 四个核心指标格：主单位（/ 150、tok/s、60%）与数字绑定在不换行容器内，次要档位/次数独立可换行
    const heroRegion = screen.getByRole("region", { name: "雷达核心指标" });
    expect(within(heroRegion).getByText("/ 150").parentElement).toHaveClass(
      "whitespace-nowrap",
    );
    expect(within(heroRegion).getByText("tok/s").parentElement).toHaveClass(
      "whitespace-nowrap",
    );
    expect(within(heroRegion).getByText("· xhigh")).toBeInTheDocument();

    // 雷达源站署名链接
    const radarLinks = screen.getAllByRole("link", { name: "codexradar.com" });
    expect(radarLinks.length).toBeGreaterThan(0);
    expect(radarLinks[0]).toHaveAttribute("href", "https://codexradar.com/");

    // 严禁出现"官方"与"等待翻译"
    expect(container.textContent).not.toContain("官方");
    expect(container.textContent).not.toContain("等待翻译");
  });

  it("没有号池或号池全部暂停时给出说明，且不请求任何雷达板块", async () => {
    setupRadarMock({
      pools: [makePool("GPT", ["gpt-6.2-sol"], "paused")],
    });

    renderRadar(<RadarPage />);

    expect(await screen.findByText("当前所在号池已暂停")).toBeInTheDocument();
    const radarCalls = invokeMock.mock.calls.filter(
      ([, payload]) => payload?.action === "radar",
    );
    expect(radarCalls).toHaveLength(0);
  });

  it("网关尚未开放重置预告板块或单板块失败时，优雅显示暂时取不到并保留其余板块与重试按钮", async () => {
    setupRadarMock({
      sections: {
        reset: "error",
        speed: { data: SAMPLE_SPEED, stale: true, fetched_at: 1795413900 },
      },
    });

    renderRadar(<RadarPage />);

    const resetStrip = await screen.findByRole("region", {
      name: "重置预告速览",
    });
    await waitFor(() => {
      expect(resetStrip).toHaveTextContent("暂时无法获取重置预告");
    });
    expect(
      within(resetStrip).getByRole("button", { name: "重试" }),
    ).toBeInTheDocument();

    const speedCard = await screen.findByRole("region", {
      name: "实时响应速度（近 5 分钟）",
    });
    await waitFor(() => {
      expect(speedCard).toHaveTextContent("旧数据");
    });
    expect(speedCard).toHaveTextContent("gpt-6.2-sol");
  });

  it("Tibo 原话未完成翻译时只显示英文原文，不显示等待翻译占位", async () => {
    setupRadarMock({
      sections: {
        reset: {
          data: {
            ...SAMPLE_RESET,
            alert: {
              ...SAMPLE_RESET.alert,
              translation_status: "pending",
              localized_summary: "",
            },
          },
        },
      },
    });

    renderRadar(<RadarPage nowOverrideSeconds={1797664500} />);

    const resetStrip = await screen.findByRole("region", {
      name: "重置预告速览",
    });
    expect(
      await within(resetStrip).findByText(/Reset landing tomorrow by 4pm PST/),
    ).toBeInTheDocument();
    expect(resetStrip).not.toHaveTextContent("机器翻译");
    expect(resetStrip).not.toHaveTextContent("等待翻译");
  });

  it("模型智商视图：只请求 iq 板块、按最高分排模型、固定列不透明、支持切题、复制配置与日期去重", async () => {
    setupRadarMock({
      sections: {
        iq: {
          data: {
            ...SAMPLE_IQ,
            // 源数据把分数更低的模型排在前面，界面仍应将最高分排在第一行
            models: [SAMPLE_IQ.models[1], SAMPLE_IQ.models[0]],
          },
        },
      },
    });

    const { container } = renderRadar(<RadarPage initialTab="iq" />);

    const matrixPanel = await screen.findByRole("region", {
      name: "评分矩阵（模型 × 推理强度）",
    });

    // 只请求了 pools 和 iq，不拉取 speed / effort / mode / reset
    const radarSections = invokeMock.mock.calls
      .filter(([, payload]) => payload?.action === "radar")
      .map(([, payload]) => payload.args.section);
    expect(radarSections).toEqual(["iq"]);

    // 行顺序按最高总分降序，且左侧固定列具备 sticky + 不透明实心底色
    const matrixTable = within(matrixPanel).getByRole("table");
    const rowHeaders = within(matrixTable).getAllByRole("rowheader");
    expect(rowHeaders.map((th) => th.textContent)).toEqual([
      "gpt-6.2-sol",
      "gpt-6.2-astra",
    ]);
    for (const th of rowHeaders) {
      expect(th).toHaveClass("sticky", "bg-surface");
    }
    expect(
      within(matrixTable).getByRole("columnheader", { name: "模型" }),
    ).toHaveClass("sticky", "bg-subtle");

    // 点击低档单元格并复制 Codex 配置
    fireEvent.click(
      within(matrixPanel).getByRole("button", {
        name: "gpt-6.2-sol 的 low 档：117.4",
      }),
    );
    expect(matrixPanel).toHaveTextContent("gpt-6.2-sol · low");
    expect(matrixPanel).toHaveTextContent("秦始皇 69.0/100");

    await act(async () => {
      fireEvent.click(
        within(matrixPanel).getByRole("button", {
          name: "复制 gpt-6.2-sol 的 low 档配置",
        }),
      );
    });
    expect(writeTextMock).toHaveBeenCalledWith(
      'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "low"',
    );

    // 切换到单题（秦始皇）时分数切换，行顺序保持不变
    fireEvent.click(
      within(matrixPanel).getByRole("button", { name: "秦始皇" }),
    );
    expect(
      within(matrixPanel).getByRole("button", {
        name: "gpt-6.2-sol 的 xhigh 档：79.0",
      }),
    ).toBeInTheDocument();
    expect(
      within(matrixTable)
        .getAllByRole("rowheader")
        .map((th) => th.textContent),
    ).toEqual(["gpt-6.2-sol", "gpt-6.2-astra"]);

    // 历史趋势图按北京时间自然日去重（11/20 两轮只标一次 11/20，再标 11/22）
    const trendChart = screen.getByRole("img", {
      name: "各模型近 15 天最高分趋势",
    });
    const dates = [...trendChart.querySelectorAll("text")]
      .map((node) => node.textContent)
      .filter((txt) => txt?.includes("/"));
    expect(dates).toEqual(["11/20", "11/22"]);

    expect(container.textContent).not.toContain("官方");
  });

  it("窗口不可见时暂停自动轮询，不会在后台继续请求", async () => {
    vi.useFakeTimers();
    setupRadarMock();

    renderRadar(
      <RadarPage initialTab="overview" nowOverrideSeconds={1797664500} />,
    );

    // 等待 pools 与五个板块初始加载完成（React Query notifyManager 使用 setTimeout(0) 批处理通知）
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    const initialCalls = invokeMock.mock.calls.length;
    expect(initialCalls).toBeGreaterThanOrEqual(6);

    // 窗口切入后台隐藏后推进 10 分钟：不应再触发任何新的定时请求
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await act(async () => {
      vi.advanceTimersByTime(600_000);
    });

    expect(invokeMock.mock.calls.length).toBe(initialCalls);
  });

  it("watch + active 进行中：有 commitment_floor_percent 写 Tibo 承诺重置，无该值写 Tibo 预告重置，缺截止时间不显示倒计时", () => {
    const withCommitment = summarizeResetForecast(SAMPLE_RESET, 1797664500);
    expect(withCommitment.statusKind).toBe("active");
    expect(withCommitment.badgeLabel).toBe("预告进行中");
    expect(withCommitment.headline).toBe(
      "Tibo 承诺重置 · 北京时间 12 月 20 日 08:00 前",
    );
    expect(withCommitment.countdown).toBe("还有 16 小时 45 分");

    const withoutCommitmentNoDeadline = summarizeResetForecast(
      {
        ...SAMPLE_RESET,
        alert: {
          ...SAMPLE_RESET.alert,
          window: null,
        },
        probabilities: {
          ...SAMPLE_RESET.probabilities,
          commitment_floor_percent: null,
        },
      },
      1797664500,
    );
    expect(withoutCommitmentNoDeadline.statusKind).toBe("active");
    expect(withoutCommitmentNoDeadline.badgeLabel).toBe("预告进行中");
    expect(withoutCommitmentNoDeadline.headline).toBe("Tibo 预告重置");
    expect(withoutCommitmentNoDeadline.headline).not.toContain("承诺");
    expect(withoutCommitmentNoDeadline.countdown).toBeNull();
  });

  it("watch + expired 与 watch + active 但截止时间已到/已过：均显示预告已过期、停止倒计时且不推断是否已重置", () => {
    const explicitExpired = summarizeResetForecast(
      {
        ...SAMPLE_RESET,
        alert: {
          ...SAMPLE_RESET.alert,
          kind: "watch",
          state: "expired",
        },
      },
      1797664500,
    );
    expect(explicitExpired.statusKind).toBe("expired");
    expect(explicitExpired.badgeLabel).toBe("预告已过期");
    expect(explicitExpired.countdown).toBeNull();
    expect(explicitExpired.headline).toBe(
      "预告已过期 · 原截止时间 北京时间 12 月 20 日 08:00",
    );

    const pastDeadlineActive = summarizeResetForecast(
      SAMPLE_RESET,
      1797724800, // 恰好到达 end_at
    );
    expect(pastDeadlineActive.statusKind).toBe("expired");
    expect(pastDeadlineActive.badgeLabel).toBe("预告已过期");
    expect(pastDeadlineActive.countdown).toBeNull();
  });

  it("reset + confirmed：显示源站已确认重置，作为重置记录展示且不推断米团额度已到账", () => {
    const confirmed = summarizeResetForecast(
      {
        ...SAMPLE_RESET,
        alert: {
          ...SAMPLE_RESET.alert,
          kind: "reset",
          state: "confirmed",
        },
      },
      1797664500,
    );
    expect(confirmed.statusKind).toBe("confirmed");
    expect(confirmed.badgeLabel).toBe("源站已确认重置");
    expect(confirmed.countdown).toBeNull();
    expect(confirmed.headline).toContain("源站已确认重置");
    expect(confirmed.headline).not.toContain("已到账");
  });

  it("alert 为 null 时才显示暂无预告", () => {
    const noAlert = summarizeResetForecast(
      {
        ...SAMPLE_RESET,
        alert: null,
      },
      1797664500,
    );
    expect(noAlert.statusKind).toBe("none");
    expect(noAlert.badgeLabel).toBe("暂无预告");
    expect(noAlert.headline).toBe("暂无预告");
    expect(noAlert.countdown).toBeNull();
    expect(noAlert.quote).toBeNull();
  });

  it("alert 缺失 kind/state 或包含未知取值/未定义组合时：解析保留为未知，界面显示状态待确认，保留原话和链接，不显示倒计时与承诺", async () => {
    const parsedMissing = parseRadarReset({
      ...SAMPLE_RESET,
      alert: {
        url: SAMPLE_RESET.alert.url,
        translation_status: "translated",
        summary: SAMPLE_RESET.alert.summary,
        localized_summary: SAMPLE_RESET.alert.localized_summary,
        window: SAMPLE_RESET.alert.window,
      },
    });
    expect(parsedMissing?.alert?.kind).toBe("未知");
    expect(parsedMissing?.alert?.state).toBe("未知");

    const parsedUnknown = parseRadarReset({
      ...SAMPLE_RESET,
      alert: {
        ...SAMPLE_RESET.alert,
        kind: "confirmed", // kind 不会等于 confirmed，应归为未知
        state: "future_state",
      },
    });
    expect(parsedUnknown?.alert?.kind).toBe("未知");
    expect(parsedUnknown?.alert?.state).toBe("未知");

    const parsedMismatched = parseRadarReset({
      ...SAMPLE_RESET,
      alert: {
        ...SAMPLE_RESET.alert,
        kind: "watch",
        state: "confirmed", // 不在三种合法组合内，同样按状态待确认处理
      },
    });

    for (const candidate of [
      parsedMissing!,
      parsedUnknown!,
      parsedMismatched!,
    ]) {
      const summary = summarizeResetForecast(candidate, 1797664500);
      expect(summary.statusKind).toBe("unknown");
      expect(summary.badgeLabel).toBe("状态待确认");
      expect(summary.headline).toBe("状态待确认");
      expect(summary.countdown).toBeNull();
      expect(summary.headline).not.toContain("承诺");
      expect(summary.quote?.zh).toContain("明天下午 4 点 PST 前重置着陆");
      expect(summary.quote?.url).toBe(SAMPLE_RESET.alert.url);
    }

    // 在页面 DOM 中同样验证缺失 kind/state 时的渲染结果
    setupRadarMock({
      sections: {
        reset: {
          data: {
            ...SAMPLE_RESET,
            alert: {
              url: SAMPLE_RESET.alert.url,
              translation_status: "translated",
              summary: SAMPLE_RESET.alert.summary,
              localized_summary: SAMPLE_RESET.alert.localized_summary,
              window: SAMPLE_RESET.alert.window,
            },
          },
        },
      },
    });
    renderRadar(<RadarPage nowOverrideSeconds={1797664500} />);
    const strip = await screen.findByRole("region", { name: "重置预告速览" });
    await waitFor(() => {
      expect(within(strip).getAllByText("状态待确认").length).toBeGreaterThan(
        0,
      );
    });
    expect(strip).toHaveTextContent("明天下午 4 点 PST 前重置着陆");
    expect(within(strip).getByRole("link", { name: "原帖" })).toHaveAttribute(
      "href",
      SAMPLE_RESET.alert.url,
    );
    expect(strip).not.toHaveTextContent("还有 16 小时 45 分");
    expect(strip).not.toHaveTextContent("承诺");
  });

  it("拿不到登录状态或未登录时默认按未登录处理，不发起任何取数且不显示雷达内容", async () => {
    setupRadarMock();
    mockAuthState = null;

    const { rerenderRadar } = renderRadar(<RadarPage />);
    expect(screen.getByText("请先登录米团账号")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();

    mockAuthState = { session: { state: "signed_out" } };
    rerenderRadar(<RadarPage />);
    expect(screen.getByText("请先登录米团账号")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("AutoSetupResultView 顶部汇总条使用不透明背景且无半透明模糊类，图表配色不借用模式色与警告色", () => {
    const { container } = render(
      <AutoSetupResultView
        report={{ enabled: [], updated: [], skipped: [], conflicts: [] }}
        syncOnly
        busy={false}
        error={null}
        onRetry={vi.fn()}
        onContinue={vi.fn()}
      />,
    );
    const stickyBar = container.querySelector("[data-sync-sticky-summary]");
    expect(stickyBar).not.toBeNull();
    expect(stickyBar).toHaveClass("sticky", "bg-app", "-mx-6", "px-6");
    expect(stickyBar?.className).not.toContain("backdrop-blur");
    expect(stickyBar?.className).not.toContain("bg-app/");

    expect(RADAR_CHART_COLORS).toHaveLength(8);
    expect(RADAR_PALETTE_STYLE_CSS).not.toContain("--direct-");
    expect(RADAR_PALETTE_STYLE_CSS).not.toContain("--route-");
    expect(RADAR_PALETTE_STYLE_CSS).not.toContain("--stack-");
    expect(RADAR_PALETTE_STYLE_CSS).not.toContain("--warning");

    // 超过 8 个模型时，第 9 个切换为虚线 + 空心节点加以区分
    expect(resolveRadarSeriesVisual(0)).toEqual({
      color: "var(--radar-c1)",
      strokeDasharray: undefined,
      hollowMarker: false,
    });
    expect(resolveRadarSeriesVisual(8)).toEqual({
      color: "var(--radar-c1)",
      strokeDasharray: "5 3",
      hollowMarker: true,
    });
  });

  it("同屏相同相对更新时间只在页头显示一次，不重复出现在多张卡片上", async () => {
    // 全部 5 个板块都在 5 分钟前（1797664500 - 300 = 1797664200）更新
    setupRadarMock({
      sections: {
        iq: { data: SAMPLE_IQ, fetched_at: 1797664200 },
        speed: { data: SAMPLE_SPEED, fetched_at: 1797664200 },
        effort: { data: SAMPLE_EFFORT, fetched_at: 1797664200 },
        mode: { data: SAMPLE_MODE, fetched_at: 1797664200 },
        reset: { data: SAMPLE_RESET, fetched_at: 1797664200 },
      },
    });

    renderRadar(
      <RadarPage initialTab="overview" nowOverrideSeconds={1797664500} />,
    );
    const iqRegion = await screen.findByRole("region", {
      name: "模型智商排行",
    });
    await waitFor(() => {
      expect(iqRegion).toHaveTextContent("gpt-6.2-sol");
    });

    const matches = screen.getAllByText("5 分钟前更新");
    expect(matches).toHaveLength(1);
  });

  it("React Query 刷新失败时保留上次数据，且 Zod schema 完整校验全部六个板块", async () => {
    expect(typeof useRadarCurveQuery).toBe("function");
    expect(formatLocalHourMinute(1797724800)).toBe("08:00");
    expect(splitClientRequests(SAMPLE_SPEED.items[0])).toEqual({
      codex: 476,
      other: 45,
    });
    expect(parseRadarIq(SAMPLE_IQ)).not.toBeNull();
    expect(parseRadarSpeed(SAMPLE_SPEED)).not.toBeNull();
    expect(
      parseRadarCurve({
        model: "gpt-6.2-sol",
        bucket_seconds: 300,
        points: [
          { at: 1795410000, tok_s: 42.3 },
          { at: 1795410300, tok_s: null },
        ],
      }),
    ).not.toBeNull();
    expect(parseRadarEffort(SAMPLE_EFFORT)).not.toBeNull();
    expect(parseRadarMode(SAMPLE_MODE)).not.toBeNull();
    expect(parseRadarReset(SAMPLE_RESET)).not.toBeNull();
    expect(parseRadarIq({ invalid: true })).toBeNull();

    setupRadarMock();
    renderRadar(<RadarPage initialTab="iq" nowOverrideSeconds={1795414200} />);
    const matrixPanel = await screen.findByRole("region", {
      name: "评分矩阵（模型 × 推理强度）",
    });
    expect(matrixPanel).toHaveTextContent("gpt-6.2-sol");

    // 后续刷新失败时，React Query 保留已加载的矩阵数据，不会清空为报错空白态
    setupRadarMock({ sections: { iq: "error" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /分钟前更新|刷新/ }));
    });
    expect(
      screen.getByRole("region", { name: "评分矩阵（模型 × 推理强度）" }),
    ).toHaveTextContent("gpt-6.2-sol");
  });

  it("模型速度视图：展示实时均速、首字等待口径、样本少标记、不透明固定列与按模型切换 24 小时曲线", async () => {
    setupRadarMock();
    const { container } = renderRadar(
      <RadarPage initialTab="speed" nowOverrideSeconds={1795414200} />,
    );

    const speedTableRegion = await screen.findByRole("region", {
      name: /各模型实时速度明细/,
    });
    await waitFor(() => {
      expect(speedTableRegion).toHaveTextContent("gpt-6.2-sol");
    });
    expect(speedTableRegion).toHaveTextContent("gpt-6.2-astra");
    expect(speedTableRegion).not.toHaveTextContent("claude-opus-5-5");
    expect(speedTableRegion).toHaveTextContent("样本少");
    expect(speedTableRegion).toHaveTextContent("Codex 476 · 其他 45");
    expect(container).toHaveTextContent("中位实时均速");
    expect(container).toHaveTextContent("36.2");
    expect(container).toHaveTextContent("各模型上报设备合计");
    expect(container).toHaveTextContent("同一设备可能重复计");
    expect(container).toHaveTextContent("速度均含首字等待耗时");

    // 表格左侧固定列为 sticky + 不透明实心背景
    const table = within(speedTableRegion).getByRole("table");
    for (const th of within(table).getAllByRole("rowheader")) {
      expect(th).toHaveClass("sticky", "bg-surface");
    }

    // 默认拉取第一个模型 gpt-6.2-sol 的 24 小时曲线，点击 gpt-6.2-astra 后按模型独立请求曲线
    await screen.findByRole("img", {
      name: "gpt-6.2-sol 近 24 小时速度曲线",
    });
    const curveSection = screen.getByRole("region", {
      name: "24 小时速度曲线",
    });
    fireEvent.click(
      within(curveSection).getByRole("button", { name: /gpt-6\.2-astra/ }),
    );
    await screen.findByRole("img", {
      name: "gpt-6.2-astra 近 24 小时速度曲线",
    });
    expect(container.textContent).not.toContain("官方");
  });

  it("档位选择视图：只请求 effort 与 mode 板块，展示最常用档位、各档占比与近 7 天付费模式提速对比", async () => {
    setupRadarMock();
    const { container } = renderRadar(
      <RadarPage initialTab="effort" nowOverrideSeconds={1795414200} />,
    );

    const effortSection = await screen.findByRole("region", {
      name: "各模型推理档位占比（近 2 小时）",
    });
    await waitFor(() => {
      expect(effortSection).toHaveTextContent("gpt-6.2-sol");
    });
    expect(effortSection).not.toHaveTextContent("gpt-6-luna");
    expect(effortSection).toHaveTextContent("high");
    expect(effortSection).toHaveTextContent("60%");
    expect(container).toHaveTextContent("近 2 小时社区请求");
    expect(container).not.toHaveTextContent("近 2 小时社区请求（号池内模型）");
    expect(container).toHaveTextContent("覆盖 1 个号池内模型");
    expect(container).toHaveTextContent("近7天暂无可用样本");
    expect(container).not.toHaveTextContent("近 7 天暂无可用样本");

    const modeSection = screen.getByRole("region", {
      name: "付费模式提速对比（近 7 天）",
    });
    expect(modeSection).toHaveTextContent("1.52×");
    expect(modeSection).toHaveTextContent("31.1 tok/s");
    expect(modeSection).toHaveTextContent("47.3 tok/s");

    const radarSections = invokeMock.mock.calls
      .filter(([, payload]) => payload?.action === "radar")
      .map(([, payload]) => payload.args.section)
      .sort();
    expect(radarSections).toEqual(["effort", "mode"]);
    expect(container.textContent).not.toContain("官方");
  });

  it("重置预告视图：按固定六模块顺序展示，日历只画统计起点之后月份，样本少于 10 次不画图，样本足时绘制 24 小时分布且不出现违禁词", async () => {
    // 1) 样本 = 2（< 10 次）：不渲染按小时分布图，只显示一句说明
    setupRadarMock({
      sections: {
        reset: {
          data: {
            ...SAMPLE_RESET,
            history: {
              // 2026-09-29 08:00 北京时间，夹带一条 8 月份旧记录验证不会被画进日历
              coverage_start: 1790640000,
              times: [1787000000, 1796282875, 1797048002],
              global: 15,
              banked: 6,
            },
          },
        },
      },
    });

    const { container, unmount } = renderRadar(
      <RadarPage initialTab="reset" nowOverrideSeconds={1797664500} />,
    );

    const headings = await waitFor(() => {
      const h2s = [...container.querySelectorAll("#radar-tabpanel h2")].map(
        (el) => el.textContent,
      );
      expect(h2s).toHaveLength(6);
      return h2s;
    });
    expect(headings).toEqual([
      "重置预告",
      "重置概率",
      "等待情况",
      "重置日历",
      "一天里的时间分布",
      "重置对米团额度意味着什么",
    ]);

    // 日历只绘制统计起点（2026 年 9 月）及之后的月份，不出现 2026 年 8 月
    expect(screen.getByLabelText("2026 年 9 月")).toBeInTheDocument();
    expect(screen.getByLabelText("2026 年 12 月")).toBeInTheDocument();
    expect(screen.queryByLabelText("2026 年 8 月")).not.toBeInTheDocument();

    // 等待情况、日历图例与米团额度说明口径
    expect(container).toHaveTextContent("按这次承诺，截止时间前重置的概率");
    expect(container).toHaveTextContent("≥ 93%");
    expect(container).not.toHaveTextContent(
      "按这次承诺，截止时间前重置的概率不低于 93%",
    );
    expect(container).toHaveTextContent(
      "只按历史间隔估算，不考虑这次预告：24 小时 12%（区间 5%–26%），48 小时 23%（区间 12%–38%）",
    );
    expect(container).toHaveTextContent("北京时间");
    expect(container).not.toHaveTextContent("7.1 天前");
    expect(container).toHaveTextContent("按最近几次间隔和当前等待估算");
    expect(container).not.toHaveTextContent("9 月 29 日以来的平均间隔");
    expect(container).not.toHaveTextContent("统计窗口平均周期");
    expect(container).not.toHaveTextContent("略偏短或持平");
    expect(container).toHaveTextContent("全局重置 15 次、备用重置 6 次");
    expect(container).toHaveTextContent("高亮的是发生重置的日期");
    expect(container).toHaveTextContent("最近 4 次中位数 7.4 天");
    expect(container).toHaveTextContent(
      "最近 4 次完整间隔：平均 7.3 天，最长 13.3 天。",
    );
    expect(container).not.toHaveTextContent("和历史相比");
    expect(container).not.toHaveTextContent("历史共");
    expect(container).toHaveTextContent("这是预告，不一定发生");
    expect(container).toHaveTextContent("样本量较少，暂不绘制按小时分布图");
    expect(
      screen.queryByRole("img", { name: /按北京时间分小时重置次数分布/ }),
    ).not.toBeInTheDocument();
    expect(container.textContent).not.toContain("官方");

    unmount();

    // 2) 没有承诺且样本 >= 10 次：以 24h / 48h 概率卡片为主（数字不重复出现），绘制北京时间 24 小时分布图
    const twentyOneTimes = Array.from(
      { length: 21 },
      (_, idx) => 1790707994 + idx * 310_000,
    );
    setupRadarMock({
      sections: {
        reset: {
          data: {
            ...SAMPLE_RESET,
            probabilities: {
              ...SAMPLE_RESET.probabilities,
              commitment_floor_percent: null,
            },
            history: {
              coverage_start: 1790707994,
              times: twentyOneTimes,
              global: 15,
              banked: 6,
            },
          },
        },
      },
    });
    renderRadar(
      <RadarPage initialTab="reset" nowOverrideSeconds={1797664500} />,
    );
    expect(
      await screen.findByRole("img", {
        name: "按北京时间分小时重置次数分布，样本 21 次",
      }),
    ).toBeInTheDocument();
    const probRegion = screen.getByRole("region", { name: "重置概率" });
    expect(within(probRegion).getAllByText("12%")).toHaveLength(1);
    expect(within(probRegion).getAllByText("23%")).toHaveLength(1);
    expect(probRegion).not.toHaveTextContent("按这次承诺");
  });

  it("速度曲线只保留最近 24 小时数据点，跨北京时间自然日时在换日刻度标出日期", () => {
    // 2026-12-20 00:00:00 北京时间 = 2026-12-19 16:00:00 UTC = 1797696000
    const midnightBeijing = 1797696000;
    const rawPoints = [
      { at: midnightBeijing - 90_000, tok_s: 99.9 }, // 超过 24 小时前的旧点，应丢弃
      { at: midnightBeijing - 7200, tok_s: 42.0 }, // 12/19 22:00
      { at: midnightBeijing - 3600, tok_s: 43.0 }, // 12/19 23:00
      { at: midnightBeijing + 600, tok_s: 45.5 }, // 12/20 00:10（跨日点）
      { at: midnightBeijing + 7200, tok_s: 46.2 }, // 12/20 02:00
    ];
    const axis = buildRecent24hCurveAxis(rawPoints, midnightBeijing + 7200);
    expect(axis.points).toHaveLength(4);
    expect(axis.points.some((p) => p.tok_s === 99.9)).toBe(false);
    const dayChangePt = axis.points.find((p) => p.isDayChange);
    expect(dayChangePt?.label).toBe("12/20 00:10");
    expect(axis.xTicks).toContain(dayChangePt?.xKey);
  });

  it("iq 板块缺关键字段或类型不符：单条坏记录丢弃、缺轮次状态时整个板块按取不到处理，不伪造 0 或已发布", async () => {
    // 1) 单行缺 total 分数或传字符串分数时，丢弃坏行而不补 0
    const partialIq = parseRadarIq({
      ...SAMPLE_IQ,
      rows: [
        SAMPLE_IQ.rows[1],
        { ...SAMPLE_IQ.rows[0], total: undefined },
        { ...SAMPLE_IQ.rows[2], total: "130.5" },
      ],
    });
    expect(partialIq?.rows).toHaveLength(1);
    expect(partialIq?.rows[0].total).toBe(137.2);

    // 2) 缺 round.state 时整个板块判为不合格，页面显示取不到，绝不显示"已发布"
    const { state: _omitted, ...roundWithoutState } = SAMPLE_IQ.round;
    expect(parseRadarIq({ ...SAMPLE_IQ, round: roundWithoutState })).toBeNull();

    setupRadarMock({
      sections: {
        iq: { data: { ...SAMPLE_IQ, round: roundWithoutState } },
      },
    });
    const { container } = renderRadar(<RadarPage initialTab="iq" />);
    expect(
      await screen.findByText("模型智商评测暂时取不到"),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain("已发布");
  });

  it("speed 板块缺关键字段或类型不符：坏记录丢弃、全坏时按取不到处理，tok_s 为 null 显示 — 而不补 0", async () => {
    const partialSpeed = parseRadarSpeed({
      ...SAMPLE_SPEED,
      items: [
        { ...SAMPLE_SPEED.items[0], tok_s: null },
        { ...SAMPLE_SPEED.items[1], requests: "236" }, // 非数字类型，丢弃
        { model: "", requests: 10, devices: 2, low_sample: false, tok_s: 20 }, // 空模型名，丢弃
      ],
    });
    expect(partialSpeed?.items).toHaveLength(1);
    expect(partialSpeed?.items[0].tok_s).toBeNull();

    // 全部记录缺 requests 时整个板块显示取不到，不显示 0 次
    setupRadarMock({
      sections: {
        speed: {
          data: {
            ...SAMPLE_SPEED,
            items: [{ model: "gpt-6.2-sol", devices: 10, low_sample: false }],
          },
        },
      },
    });
    renderRadar(<RadarPage initialTab="speed" />);
    expect(
      await screen.findByText("实时响应速度暂时取不到"),
    ).toBeInTheDocument();
  });

  it("curve 板块缺关键字段或类型不符：丢弃坏点、缺 model 或全坏点时按取不到处理，bucket_seconds 为 null 不伪造 300 秒", async () => {
    const noBucket = parseRadarCurve({
      model: "gpt-6.2-sol",
      bucket_seconds: null,
      points: [
        { at: 1795410000, tok_s: 42.1 },
        { at: "1795410300", tok_s: 43.0 }, // 非数字时间戳，丢弃
      ],
    });
    expect(noBucket?.bucket_seconds).toBeNull();
    expect(noBucket?.points).toHaveLength(1);

    expect(
      parseRadarCurve({
        bucket_seconds: 60,
        points: [{ at: 1795410000, tok_s: 42.1 }],
      }),
    ).toBeNull();

    setupRadarMock({
      sections: {
        curve: {
          data: {
            model: "",
            points: [{ tok_s: 42.1 }],
          },
        },
      },
    });
    renderRadar(<RadarPage initialTab="speed" />);
    expect(
      await screen.findByText("24 小时速度曲线暂时取不到"),
    ).toBeInTheDocument();
  });

  it("effort 板块缺关键字段或类型不符：缺总请求数或模型请求数时按取不到处理，不伪造 0", async () => {
    const { requests: _omitted, ...effortWithoutRequests } = SAMPLE_EFFORT;
    expect(parseRadarEffort(effortWithoutRequests)).toBeNull();

    const partialEffort = parseRadarEffort({
      ...SAMPLE_EFFORT,
      models: [
        SAMPLE_EFFORT.models[0],
        { model: "gpt-6-luna", low_sample: false, tok_s: 50, efforts: [] }, // 缺 requests，丢弃
      ],
    });
    expect(partialEffort?.models).toHaveLength(1);

    setupRadarMock({
      sections: {
        effort: { data: effortWithoutRequests },
      },
    });
    renderRadar(<RadarPage initialTab="effort" />);
    expect(
      await screen.findByText("推理档位分布暂时取不到"),
    ).toBeInTheDocument();
  });

  it("mode 板块缺关键字段或类型不符：缺 mode/available 丢弃，devices 为 null 显示 — 而不补 0", async () => {
    const partialMode = parseRadarMode({
      ...SAMPLE_MODE,
      rows: [
        { ...SAMPLE_MODE.rows[0], devices: null },
        { model: "gpt-6.2-sol", mode: "fast", tok_s: 47.3, ratio: 1.5 }, // 缺 available，丢弃
      ],
    });
    expect(partialMode?.rows).toHaveLength(1);
    expect(partialMode?.rows[0].devices).toBeNull();

    setupRadarMock({
      sections: {
        mode: {
          data: {
            from: 1794808800,
            to: 1795413600,
            rows: [{ model: "gpt-6.2-sol", tok_s: "31.1" }],
          },
        },
      },
    });
    renderRadar(<RadarPage initialTab="effort" />);
    expect(
      await screen.findByText("付费模式提速暂时取不到"),
    ).toBeInTheDocument();
  });

  it("reset 板块缺关键字段或类型不符：缺概率或历史次数时不自动补 0，按取不到处理", async () => {
    expect(
      parseRadarReset({
        ...SAMPLE_RESET,
        probabilities: { rounded_48h: 23 },
      }),
    ).toBeNull();
    expect(
      parseRadarReset({
        ...SAMPLE_RESET,
        history: { coverage_start: 1790640000, times: [] }, // 缺 global / banked，不补 0
      }),
    ).toBeNull();

    setupRadarMock({
      sections: {
        reset: {
          data: {
            ...SAMPLE_RESET,
            updated_at: "1797665208", // 字符串而非数字，拒绝自动 coerce
          },
        },
      },
    });
    renderRadar(<RadarPage initialTab="reset" />);
    expect(await screen.findByText("重置预告暂时取不到")).toBeInTheDocument();
  });

  it("重置预告统计口径：近期样本对比、统计起点北京时间与少于 10 次不画小时分布图", () => {
    const summary = summarizeResetForecast(SAMPLE_RESET, 1797664500);

    // 对比文案写"和最近几次相比"并带样本数，不写"和历史相比"
    expect(summary.comparisonText).toBe(
      "和最近几次相比：最近 4 次间隔的中位数是 7.4 天",
    );
    expect(summary.comparisonText).not.toContain("和历史相比");

    // 次数带统计起点北京时间，不写"历史共 N 次"；coverage_start 为 null 时不用第一条记录代替
    expect(summary.historyCountText).toBe(
      "9 月 29 日以来 21 次（全局 15、备用 6）",
    );
    const nullStartSummary = summarizeResetForecast(
      {
        ...SAMPLE_RESET,
        history: {
          ...SAMPLE_RESET.history,
          coverage_start: null,
        },
      },
      1797664500,
    );
    expect(nullStartSummary.historyCountText).toBe(
      "统计期内 21 次（全局 15、备用 6）",
    );

    // 按小时分布：样本少于 10 次时 sufficient 为 false
    const small = computeHourlyDistribution([1796282875, 1797048002]);
    expect(small.sampleCount).toBe(2);
    expect(small.sufficient).toBe(false);

    const enough = computeHourlyDistribution(
      Array.from({ length: 10 }, (_, idx) => 1796282875 + idx * 3600),
    );
    expect(enough.sampleCount).toBe(10);
    expect(enough.sufficient).toBe(true);
  });

  it("iq models[].efforts 为 null 时按空数组处理，保留该模型而不丢弃", async () => {
    const parsed = parseRadarIq({
      ...SAMPLE_IQ,
      models: [
        { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", efforts: null },
        { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", efforts: null },
      ],
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.models).toHaveLength(2);
    expect(parsed?.models[0].efforts).toEqual([]);
    expect(parsed?.models[1].efforts).toEqual([]);

    setupRadarMock({
      sections: {
        iq: {
          data: {
            ...SAMPLE_IQ,
            models: [
              { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", efforts: null },
              { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", efforts: null },
            ],
          },
        },
      },
    });
    renderRadar(<RadarPage initialTab="iq" />);
    const matrixPanel = await screen.findByRole("region", {
      name: "评分矩阵（模型 × 推理强度）",
    });
    expect(matrixPanel).toHaveTextContent("gpt-6.2-sol");
    expect(matrixPanel).toHaveTextContent("gpt-6.2-astra");
  });

  it("speed.spark_seconds 与 curve.bucket_seconds 为 0 或负数时按 null 处理并隐藏步长文字，不导致板块失败", async () => {
    const speedZero = parseRadarSpeed({ ...SAMPLE_SPEED, spark_seconds: 0 });
    const speedNeg = parseRadarSpeed({ ...SAMPLE_SPEED, spark_seconds: -15 });
    expect(speedZero?.spark_seconds).toBeNull();
    expect(speedNeg?.spark_seconds).toBeNull();

    const curveZero = parseRadarCurve({
      model: "gpt-6.2-sol",
      bucket_seconds: 0,
      points: [
        { at: 1795410000, tok_s: 42.3 },
        { at: 1795411800, tok_s: 44.1 },
      ],
    });
    const curveNeg = parseRadarCurve({
      model: "gpt-6.2-sol",
      bucket_seconds: -300,
      points: [
        { at: 1795410000, tok_s: 42.3 },
        { at: 1795411800, tok_s: 44.1 },
      ],
    });
    expect(curveZero?.bucket_seconds).toBeNull();
    expect(curveNeg?.bucket_seconds).toBeNull();

    setupRadarMock({
      sections: {
        speed: { data: { ...SAMPLE_SPEED, spark_seconds: 0 } },
        curve: {
          data: {
            model: "gpt-6.2-sol",
            bucket_seconds: -60,
            points: [
              { at: 1795410000, tok_s: 42.3 },
              { at: 1795411800, tok_s: 44.1 },
            ],
          },
          fetched_at: 1795412000,
        },
      },
    });
    const { container } = renderRadar(
      <RadarPage initialTab="speed" nowOverrideSeconds={1795414200} />,
    );
    expect(
      await screen.findByRole("img", {
        name: "gpt-6.2-sol 近 24 小时速度曲线",
      }),
    ).toBeInTheDocument();
    expect(container).toHaveTextContent("gpt-6.2-sol");
    expect(container).not.toHaveTextContent("每 0");
    expect(container).not.toHaveTextContent("秒一格");
    expect(container).not.toHaveTextContent("分钟一格");
    expect(container).not.toHaveTextContent("暂时取不到");
  });

  it("iq round.current_id 为空字符串时按 null 处理，不导致智商板块失败", async () => {
    const parsedEmpty = parseRadarIq({
      ...SAMPLE_IQ,
      round: { ...SAMPLE_IQ.round, current_id: "" },
    });
    const parsedBlank = parseRadarIq({
      ...SAMPLE_IQ,
      round: { ...SAMPLE_IQ.round, current_id: "   " },
    });
    expect(parsedEmpty).not.toBeNull();
    expect(parsedEmpty?.round.current_id).toBeNull();
    expect(parsedBlank?.round.current_id).toBeNull();

    setupRadarMock({
      sections: {
        iq: {
          data: {
            ...SAMPLE_IQ,
            round: { ...SAMPLE_IQ.round, current_id: "" },
          },
        },
      },
    });
    renderRadar(<RadarPage initialTab="iq" />);
    const matrixPanel = await screen.findByRole("region", {
      name: "评分矩阵（模型 × 推理强度）",
    });
    expect(matrixPanel).toHaveTextContent("gpt-6.2-sol");
  });
});
