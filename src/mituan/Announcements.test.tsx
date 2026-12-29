import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Sidebar } from "@/components/shell/Sidebar";
import { UpdateProvider } from "@/contexts/UpdateContext";
import { DEFAULT_VISIBLE_APPS } from "@/config/appConfig";
import i18n, { i18nReady } from "@/i18n";
import { Account } from "./Account";
import {
  ANNOUNCEMENTS_STALE_TIME_MS,
  MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY,
  parseAnnouncementsResponse,
  sanitizeAnnouncementLines,
  sanitizeAnnouncementVersionTag,
} from "./announcements";
import { AuthGate, resetGateReadyForTest } from "./AuthGate";
import { setTimeZoneResolverForTest } from "./timezone";
import type { Pool } from "./types";

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(async () => "1.0.8"),
}));
const getVersionMock = vi.mocked(getVersion);

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));
const invokeMock = vi.mocked(invoke);

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setDecorations: vi.fn(async () => undefined),
  }),
}));

vi.mock("@/lib/updater", () => ({
  checkForUpdate: vi.fn(),
  UPDATE_READY_EVENT: "app-update-ready",
}));

vi.mock("@/hooks/useSidebarStatus", () => ({
  useSidebarStatus: () => ({
    appStatus: () => ({ mode: "direct", alert: false }),
    todayCost: 0,
    todayTokens: 0,
    todayRequests: 0,
    todayHitRate: 0,
    authNeedsAttention: false,
  }),
}));

vi.mock("@/hooks/useAppDisplayOrder", () => ({
  useAppDisplayOrder: () => ({
    orderedApps: ["claude", "codex"],
    isInstalled: () => true,
    detectionSettled: true,
  }),
}));

const SAMPLE_POOL: Pool = {
  plan_id: "17",
  pool_type: "gpt",
  authorized: true,
  title: "GPT",
  status: "active",
  total_quota: 1_000_000,
  used_quota: 200_000,
  remaining_quota: 800_000,
  reset_at: 1_798_482_600,
  allowed_models: ["gpt-5.4"],
  quota_per_unit: 500_000,
  quota_display_type: "USD",
};

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

const origIntersectionObserver = globalThis.IntersectionObserver;

beforeEach(async () => {
  await i18nReady;
  await i18n.changeLanguage("zh");
  setTimeZoneResolverForTest(() => "Asia/Shanghai");
  window.matchMedia ??= vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  window.localStorage.clear();
  getVersionMock.mockResolvedValue("1.0.8");
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  invokeMock.mockReset();
  setTimeZoneResolverForTest(null);
  resetGateReadyForTest();
  globalThis.IntersectionObserver = origIntersectionObserver;
  try {
    window.localStorage.clear();
  } catch {
    // ignore if test replaced localStorage
  }
});

describe("Mituan 服务公告（Announcements）", () => {
  it("正文与 extra 清洗：去除 HTML 标签与 Markdown 符号、保留列表行、过滤整行 /mituan/ 路径、不渲染 HTML 或链接、不写日志", () => {
    const logSpies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
    ];

    const secretMarker = "UNTRUSTED_ANNOUNCEMENT_PAYLOAD_991";
    const rawContent = [
      `# **GPT 号池线路升级** <script>alert("${secretMarker}")</script>`,
      `今晚完成节点扩容，详见 [状态页](https://status.example.com) 与 \`gpt_5_codex\` 说明。`,
      `/mituan/radar`,
      `  /mituan/account?from=notice  `,
      `[/mituan/billing](/mituan/billing)`,
      `- **直连延迟**下降约 15%，响应 < 20ms`,
      `* 支持 [Grok Build](https://x.ai) 路由`,
      `1. 无需重新登录或同步卡片`,
      `<img src="x" onerror="alert('${secretMarker}')" />`,
    ].join("\n");

    const lines = sanitizeAnnouncementLines(rawContent);
    expect(lines).toEqual([
      { text: "GPT 号池线路升级", isList: false },
      {
        text: "今晚完成节点扩容，详见 状态页 与 gpt_5_codex 说明。",
        isList: false,
      },
      { text: "直连延迟下降约 15%，响应 < 20ms", isList: true },
      { text: "支持 Grok Build 路由", isList: true },
      { text: "无需重新登录或同步卡片", isList: true },
    ]);

    // extra 非空且 <= 20 字才显示为版本标签
    expect(sanitizeAnnouncementVersionTag("<b>v1.0.8</b>")).toBe("v1.0.8");
    expect(sanitizeAnnouncementVersionTag("12345678901234567890")).toBe(
      "12345678901234567890",
    );
    expect(sanitizeAnnouncementVersionTag("123456789012345678901")).toBeNull();
    expect(sanitizeAnnouncementVersionTag("")).toBeNull();
    expect(sanitizeAnnouncementVersionTag(null)).toBeNull();
    expect(sanitizeAnnouncementVersionTag("/mituan/radar")).toBeNull();

    // 校验异常项跳过、未知 kind 回退 default
    const parsed = parseAnnouncementsResponse({
      enabled: true,
      items: [
        {
          id: 9,
          kind: "unexpected_kind",
          content: rawContent,
          publishedAt: 1_798_482_600,
          extra: `v1.0.8 <script>${secretMarker}</script>`,
        },
        {
          id: "not-int",
          kind: "success",
          content: "坏 id 应跳过",
          publishedAt: 1_798_482_600,
        },
        {
          id: 8,
          kind: "success",
          content: "   /mituan/only-link   ",
          publishedAt: 1_798_482_600,
        },
      ],
    });
    expect(parsed.enabled).toBe(true);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].kind).toBe("default");
    expect(parsed.items[0].versionTag).toBe("v1.0.8");

    for (const spy of logSpies) {
      const loggedSecret = spy.mock.calls.some((args) =>
        args.some((arg) => String(arg).includes(secretMarker)),
      );
      expect(loggedSecret).toBe(false);
    }
  });

  it("未登录或离线时不请求服务公告，也不显示未读小点", async () => {
    // 1) 未登录
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") return { state: "signed_out" };
      }
      return null;
    });

    const signedOutView = render(
      <QueryClientProvider client={makeQueryClient()}>
        <AuthGate>
          <div>主界面</div>
        </AuthGate>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "登录米团账号" }),
    ).toBeInTheDocument();
    expect(
      invokeMock.mock.calls.filter(
        ([cmd, args]) =>
          cmd === "mituan_account" &&
          (args as { action?: string })?.action === "announcements",
      ),
    ).toHaveLength(0);
    signedOutView.unmount();

    // 2) 离线放行进入主界面（含 Sidebar）
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return { state: "offline", username: "member" };
        }
        if (action === "detect_apps") return {};
      }
      if (cmd === "get_settings") return { language: "zh" };
      if (cmd === "get_auto_update_status") {
        return {
          supported: true,
          enabled: true,
          downloading: false,
          ready: null,
          routingInUse: false,
        };
      }
      return null;
    });

    const offlineView = render(
      <QueryClientProvider client={makeQueryClient()}>
        <TooltipProvider>
          <UpdateProvider>
            <AuthGate>
              <Sidebar
                activeApp="claude"
                view="providers"
                visibleApps={DEFAULT_VISIBLE_APPS}
                settingsSection="general"
                onSelectApp={() => {}}
                onSelectPage={() => {}}
                onSelectSettingsSection={() => {}}
                onExitSettings={() => {}}
              />
            </AuthGate>
          </UpdateProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const authNavBtn = await screen.findByRole("button", { name: "米团账号" });
    expect(authNavBtn.querySelector(".bg-success")).toBeNull();
    expect(
      invokeMock.mock.calls.filter(
        ([cmd, args]) =>
          cmd === "mituan_account" &&
          (args as { action?: string })?.action === "announcements",
      ),
    ).toHaveLength(0);
    offlineView.unmount();
  });

  it("类别标签、最多显示 5 条、跨时区日期、点击展开全文与列表渲染、无二级说明小标题且无 HTML/链接", async () => {
    // CROSS_DAY_TS: 东八区 2026/12/28，美西 2026/12/27
    const crossDayTs = Date.UTC(2026, 11, 27, 18, 30, 0) / 1000;
    const sevenItems = [
      {
        id: 107,
        kind: "warning",
        publishedAt: crossDayTs,
        extra: "v1.0.8",
        content: [
          "凌晨网关例行维护通知",
          "预计耗时 5 分钟，连接会自动重连",
          "/mituan/status",
          "- 维护窗口：02:30–02:35",
          "- 影响范围：[GPT 号池](https://panel.example.com) 短暂抖动",
        ].join("\n"),
      },
      {
        id: 106,
        kind: "error",
        publishedAt: crossDayTs - 86_400,
        extra: "超过二十个字的版本号说明文本不应作为标签渲染出来",
        content: "节点故障已恢复\n全部线路现已恢复正常转发",
      },
      {
        id: 105,
        kind: "ongoing",
        publishedAt: crossDayTs - 2 * 86_400,
        extra: "",
        content: "新增 o3-pro 模型支持\n已在 GPT 号池默认开放",
      },
      {
        id: 104,
        kind: "success",
        publishedAt: crossDayTs - 3 * 86_400,
        extra: "桌面端",
        content: "账本加载提速\n切换页签立即展示上次缓存",
      },
      {
        id: 103,
        kind: "default",
        publishedAt: crossDayTs - 4 * 86_400,
        extra: "",
        content: "雷达页上线重置预告",
      },
      {
        id: 102,
        kind: "default",
        publishedAt: crossDayTs - 5 * 86_400,
        extra: "",
        content: "第 6 条旧公告不应在账号页显示",
      },
      {
        id: 101,
        kind: "default",
        publishedAt: crossDayTs - 6 * 86_400,
        extra: "",
        content: "第 7 条旧公告不应在账号页显示",
      },
    ];

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return { state: "signed_in", username: "member" };
        }
        if (action === "pools") return [SAMPLE_POOL];
        if (action === "announcements") {
          // 确认省略了 args 字段
          expect("args" in (args as Record<string, unknown>)).toBe(false);
          return { enabled: true, items: sevenItems };
        }
      }
      return null;
    });

    setTimeZoneResolverForTest(() => "America/Los_Angeles");

    const { container } = render(
      <QueryClientProvider client={makeQueryClient()}>
        <TooltipProvider>
          <AuthGate>
            <Account />
          </AuthGate>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const sectionEl = await waitFor(() => {
      const found = container.querySelector(
        "[data-mituan-announcements-section]",
      ) as HTMLElement | null;
      expect(found).not.toBeNull();
      return found!;
    });

    // 位置检查：位于号池区域之后、底部版本行之前，且标题下无解释性二级副标题
    const poolGrid = container.querySelector("[data-mituan-pool-grid]")!;
    const footer = container.querySelector("[data-mituan-version-footer]")!;
    expect(
      Boolean(
        poolGrid.compareDocumentPosition(sectionEl) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(
        sectionEl.compareDocumentPosition(footer) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    const heading = within(sectionEl).getByRole("heading", {
      name: /服务公告/,
    });
    expect(heading.parentElement?.nextElementSibling?.tagName).toBe("DIV");

    // 仅展示最近 5 条
    const rows = sectionEl.querySelectorAll("[data-mituan-announcement-item]");
    expect(rows).toHaveLength(5);
    expect(sectionEl).not.toHaveTextContent("第 6 条旧公告不应在账号页显示");
    expect(sectionEl).not.toHaveTextContent("第 7 条旧公告不应在账号页显示");

    // 类别标签与版本标签：warning 与 error 均为“维护”（提醒色），ongoing 为“模型”，success/default 为“功能”
    const row107 = sectionEl.querySelector(
      '[data-mituan-announcement-item="107"]',
    ) as HTMLElement;
    const row106 = sectionEl.querySelector(
      '[data-mituan-announcement-item="106"]',
    ) as HTMLElement;
    const row105 = sectionEl.querySelector(
      '[data-mituan-announcement-item="105"]',
    ) as HTMLElement;
    const row104 = sectionEl.querySelector(
      '[data-mituan-announcement-item="104"]',
    ) as HTMLElement;

    const maintChip107 = within(row107).getByText("维护");
    const maintChip106 = within(row106).getByText("维护");
    expect(maintChip107.className).toContain("bg-warning-soft");
    expect(maintChip106.className).toContain("bg-warning-soft");
    expect(within(row107).getByText("v1.0.8")).toBeInTheDocument();
    // > 20 字的 extra 不显示
    expect(row106).not.toHaveTextContent("超过二十个字的版本号");
    expect(within(row105).getByText("模型")).toBeInTheDocument();
    expect(within(row104).getByText("功能")).toBeInTheDocument();
    expect(within(row104).getByText("桌面端")).toBeInTheDocument();

    // 日期按本机时区（美西 2026/12/27）
    expect(within(row107).getByText("2026/12/27")).toBeInTheDocument();

    // 折叠态显示第二行摘要，不展示第 3+ 行正文
    expect(row107).toHaveTextContent("预计耗时 5 分钟，连接会自动重连");
    expect(row107).not.toHaveTextContent("维护窗口：02:30–02:35");

    // 点击展开全文：列表行保留为 <ul><li>，/mituan/status 被过滤，无任何 <a> 可点击链接
    fireEvent.click(within(row107).getByRole("button"));
    const listItems = within(row107).getAllByRole("listitem");
    expect(listItems.map((li) => li.textContent)).toEqual([
      "维护窗口：02:30–02:35",
      "影响范围：GPT 号池 短暂抖动",
    ]);
    expect(sectionEl).not.toHaveTextContent("/mituan/status");
    expect(sectionEl.querySelectorAll("a")).toHaveLength(0);
  });

  it("登录完成后请求一次并点亮侧栏未读小点；打开账号页再请求一次，看到区块后侧栏与标题小点一并消失", async () => {
    let observerCallback:
      | ((entries: Array<{ isIntersecting: boolean }>) => void)
      | null = null;
    class MockIntersectionObserver {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        observerCallback = cb;
      }
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
      takeRecords = () => [];
      root = null;
      rootMargin = "";
      thresholds = [0.2];
    }
    globalThis.IntersectionObserver =
      MockIntersectionObserver as unknown as typeof IntersectionObserver;

    let sessionState: "signed_out" | "signed_in" = "signed_out";
    let announcementCalls = 0;

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return sessionState === "signed_in"
            ? { state: "signed_in", username: "member" }
            : { state: "signed_out" };
        }
        if (action === "login") {
          sessionState = "signed_in";
          return { state: "signed_in", username: "member" };
        }
        if (action === "pools") return [SAMPLE_POOL];
        if (action === "detect_apps") return {};
        if (action === "announcements") {
          announcementCalls += 1;
          return {
            enabled: true,
            items: [
              {
                id: 12,
                kind: "success",
                content: "新功能公告\n侧栏与区块标题同步显示未读圆点",
                publishedAt: 1_798_482_600,
                extra: "v1.0.8",
              },
            ],
          };
        }
      }
      if (cmd === "get_settings") return { language: "zh" };
      if (cmd === "get_auto_update_status") {
        return {
          supported: true,
          enabled: true,
          downloading: false,
          ready: null,
          routingInUse: false,
        };
      }
      return null;
    });

    function ShellHarness() {
      const [page, setPage] = React.useState<"providers" | "auth">("providers");
      return (
        <div className="flex">
          <Sidebar
            activeApp="claude"
            view={page}
            visibleApps={DEFAULT_VISIBLE_APPS}
            settingsSection="general"
            onSelectApp={() => setPage("providers")}
            onSelectPage={(next) => {
              if (next === "auth") setPage("auth");
            }}
            onSelectSettingsSection={() => {}}
            onExitSettings={() => {}}
          />
          {page === "auth" ? <Account /> : <div>工具卡片页</div>}
        </div>
      );
    }
    const React = await import("react");

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TooltipProvider>
          <UpdateProvider>
            <AuthGate>
              <ShellHarness />
            </AuthGate>
          </UpdateProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    // 登录前 0 次请求
    expect(
      await screen.findByRole("heading", { name: "登录米团账号" }),
    ).toBeInTheDocument();
    expect(announcementCalls).toBe(0);

    // 完成登录进入工具页：请求 1 次，侧栏「米团账号」亮起未读绿点，不弹窗
    fireEvent.change(screen.getByLabelText("账号"), {
      target: { value: "member" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

    const sidebarAuthBtn = await screen.findByRole("button", {
      name: "米团账号",
    });
    await waitFor(() => {
      expect(announcementCalls).toBe(1);
      expect(sidebarAuthBtn.querySelector(".bg-success")).not.toBeNull();
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    // 点击打开「米团账号」页：再请求 1 次（共 2 次），区块未进入视口前两个未读小点均保持显示
    fireEvent.click(sidebarAuthBtn);
    await waitFor(() => {
      expect(announcementCalls).toBe(2);
      expect(
        document.querySelector("[data-announcement-unread-dot]"),
      ).not.toBeNull();
    });
    expect(sidebarAuthBtn.querySelector(".bg-success")).not.toBeNull();

    // 滚动看到「服务公告」区块后，两个小点同时消失并持久化已读 id = 12
    await act(async () => {
      observerCallback?.([{ isIntersecting: true }]);
    });
    await waitFor(() => {
      expect(
        document.querySelector("[data-announcement-unread-dot]"),
      ).toBeNull();
      expect(sidebarAuthBtn.querySelector(".bg-success")).toBeNull();
      expect(
        window.localStorage.getItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY),
      ).toBe("12");
    });
  });

  it("enabled 为 false、列表为空或命令报错时：隐藏整个区块、不显示报错、不亮未读点", async () => {
    for (const scenario of ["disabled", "empty", "rejected"] as const) {
      invokeMock.mockReset();
      invokeMock.mockImplementation(async (cmd, args) => {
        if (cmd === "mituan_account") {
          const action = (args as { action?: string } | undefined)?.action;
          if (action === "restore") {
            return { state: "signed_in", username: "member" };
          }
          if (action === "pools") return [SAMPLE_POOL];
          if (action === "detect_apps") return {};
          if (action === "announcements") {
            if (scenario === "disabled") return { enabled: false, items: [] };
            if (scenario === "empty") return { enabled: true, items: [] };
            throw new Error("announcement backend failure");
          }
        }
        if (cmd === "get_settings") return { language: "zh" };
        if (cmd === "get_auto_update_status") {
          return {
            supported: true,
            enabled: true,
            downloading: false,
            ready: null,
            routingInUse: false,
          };
        }
        return null;
      });

      const view = render(
        <QueryClientProvider client={makeQueryClient()}>
          <TooltipProvider>
            <UpdateProvider>
              <AuthGate>
                <Sidebar
                  activeApp="claude"
                  view="auth"
                  visibleApps={DEFAULT_VISIBLE_APPS}
                  settingsSection="general"
                  onSelectApp={() => {}}
                  onSelectPage={() => {}}
                  onSelectSettingsSection={() => {}}
                  onExitSettings={() => {}}
                />
                <Account />
              </AuthGate>
            </UpdateProvider>
          </TooltipProvider>
        </QueryClientProvider>,
      );

      expect(await screen.findByText("可用号池（1）")).toBeInTheDocument();
      const sidebarAuthBtn = screen.getByRole("button", { name: "米团账号" });
      expect(sidebarAuthBtn.querySelector(".bg-success")).toBeNull();
      expect(
        view.container.querySelector("[data-mituan-announcements-section]"),
      ).toBeNull();
      expect(screen.queryByText("服务公告")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      view.unmount();
    }
  });

  it("localStorage 不可读写时不抛错、不卡住未读小点，公告列表仍可正常查看", async () => {
    const origDesc = Object.getOwnPropertyDescriptor(window, "localStorage");
    try {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        value: {
          getItem: () => {
            throw new Error("SecurityError");
          },
          setItem: () => {
            throw new Error("SecurityError");
          },
          removeItem: () => {},
          clear: () => {},
        },
      });

      invokeMock.mockImplementation(async (cmd, args) => {
        if (cmd === "mituan_account") {
          const action = (args as { action?: string } | undefined)?.action;
          if (action === "restore") {
            return { state: "signed_in", username: "member" };
          }
          if (action === "pools") return [SAMPLE_POOL];
          if (action === "announcements") {
            return {
              enabled: true,
              items: [
                {
                  id: 15,
                  kind: "default",
                  content: "存储受限环境公告展示正常",
                  publishedAt: Date.UTC(2026, 11, 27, 18, 30, 0) / 1000,
                  extra: "",
                },
              ],
            };
          }
        }
        return null;
      });

      const { container } = render(
        <QueryClientProvider client={makeQueryClient()}>
          <TooltipProvider>
            <AuthGate>
              <Account />
            </AuthGate>
          </TooltipProvider>
        </QueryClientProvider>,
      );

      expect(
        await screen.findByText("存储受限环境公告展示正常"),
      ).toBeInTheDocument();
      expect(
        container.querySelector("[data-announcement-unread-dot]"),
      ).toBeNull();
    } finally {
      if (origDesc) {
        Object.defineProperty(window, "localStorage", origDesc);
      }
    }
  });

  it("距上次读取不足 10 分钟，窗口重新获得焦点时不请求", async () => {
    let nowMs = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    focusManager.setFocused(true);
    window.localStorage.setItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY, "20");

    let announcementCalls = 0;
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return { state: "signed_in", username: "member" };
        }
        if (action === "detect_apps") return {};
        if (action === "announcements") {
          announcementCalls += 1;
          return {
            enabled: true,
            items: [
              {
                id: 20,
                kind: "default",
                content: "已有公告",
                publishedAt: 1_798_396_200,
                extra: "",
              },
            ],
          };
        }
      }
      if (cmd === "get_settings") return { language: "zh" };
      if (cmd === "get_auto_update_status") {
        return {
          supported: true,
          enabled: true,
          downloading: false,
          ready: null,
          routingInUse: false,
        };
      }
      return null;
    });

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TooltipProvider>
          <UpdateProvider>
            <AuthGate>
              <Sidebar
                activeApp="claude"
                view="providers"
                visibleApps={DEFAULT_VISIBLE_APPS}
                settingsSection="general"
                onSelectApp={() => {}}
                onSelectPage={() => {}}
                onSelectSettingsSection={() => {}}
                onExitSettings={() => {}}
              />
            </AuthGate>
          </UpdateProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const sidebarAuthBtn = await screen.findByRole("button", {
      name: "米团账号",
    });
    await waitFor(() => {
      expect(announcementCalls).toBe(1);
    });
    expect(sidebarAuthBtn.querySelector(".bg-success")).toBeNull();

    // 推进 9 分 59 秒（不足 10 分钟），窗口失焦再回焦：不应发起新请求
    nowMs += ANNOUNCEMENTS_STALE_TIME_MS - 1_000;
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await act(async () => {});

    expect(announcementCalls).toBe(1);
    expect(sidebarAuthBtn.querySelector(".bg-success")).toBeNull();
  });

  it("超过 10 分钟，窗口重新获得焦点时请求一次；返回更新的 id 时小点亮起，且后续读取失败不会清空已有数据和小点", async () => {
    let nowMs = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    focusManager.setFocused(true);
    window.localStorage.setItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY, "20");

    let announcementCalls = 0;
    let latestServerId = 20;
    let shouldFailNext = false;

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return { state: "signed_in", username: "member" };
        }
        if (action === "pools") return [SAMPLE_POOL];
        if (action === "detect_apps") return {};
        if (action === "announcements") {
          announcementCalls += 1;
          if (shouldFailNext) {
            throw new Error("transient network glitch");
          }
          return {
            enabled: true,
            items: [
              {
                id: latestServerId,
                kind: "ongoing",
                content: `模型上新公告 #${latestServerId}\n常驻托盘回焦后自动提示`,
                publishedAt: 1_798_396_200,
                extra: "v1.0.8",
              },
            ],
          };
        }
      }
      if (cmd === "get_settings") return { language: "zh" };
      if (cmd === "get_auto_update_status") {
        return {
          supported: true,
          enabled: true,
          downloading: false,
          ready: null,
          routingInUse: false,
        };
      }
      return null;
    });

    const React = await import("react");
    function ShellHarness() {
      const [page, setPage] = React.useState<"providers" | "auth">("providers");
      return (
        <div className="flex">
          <Sidebar
            activeApp="claude"
            view={page}
            visibleApps={DEFAULT_VISIBLE_APPS}
            settingsSection="general"
            onSelectApp={() => setPage("providers")}
            onSelectPage={(next) => {
              if (next === "auth") setPage("auth");
            }}
            onSelectSettingsSection={() => {}}
            onExitSettings={() => {}}
          />
          {page === "auth" ? <Account /> : <div>工具卡片页</div>}
        </div>
      );
    }

    const { container } = render(
      <QueryClientProvider client={makeQueryClient()}>
        <TooltipProvider>
          <UpdateProvider>
            <AuthGate>
              <ShellHarness />
            </AuthGate>
          </UpdateProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const sidebarAuthBtn = await screen.findByRole("button", {
      name: "米团账号",
    });
    await waitFor(() => {
      expect(announcementCalls).toBe(1);
    });
    expect(sidebarAuthBtn.querySelector(".bg-success")).toBeNull();

    // 超过 10 分钟后服务端发布 id = 21，窗口重新获得焦点：AuthGate 与 Sidebar 共用查询键，仅请求 1 次，侧栏小点亮起
    nowMs += ANNOUNCEMENTS_STALE_TIME_MS + 1_000;
    latestServerId = 21;
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));

    await waitFor(() => {
      expect(announcementCalls).toBe(2);
      expect(sidebarAuthBtn.querySelector(".bg-success")).not.toBeNull();
    });

    // 再过 10 分钟发生网络抖动导致读取失败：不应用空结果覆盖上次成功数据，侧栏未读小点保持亮起
    nowMs += ANNOUNCEMENTS_STALE_TIME_MS + 1_000;
    shouldFailNext = true;
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));

    await waitFor(() => {
      expect(announcementCalls).toBe(3);
    });
    expect(sidebarAuthBtn.querySelector(".bg-success")).not.toBeNull();

    // 此时打开「米团账号」页（即使距上次成功不足 10 分钟也必读一次；本次仍处于抖动失败时，区块依旧保留上次成功公告且不报错）
    fireEvent.click(sidebarAuthBtn);
    await waitFor(() => {
      expect(announcementCalls).toBe(4);
    });
    expect(await screen.findByText("模型上新公告 #21")).toBeInTheDocument();
    expect(
      container.querySelector("[data-mituan-announcements-section]"),
    ).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
