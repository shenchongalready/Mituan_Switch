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
  MITUAN_ANNOUNCEMENTS_CHANGED_EVENT,
  MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY,
  computeUnreadAnnouncementCount,
  parseAnnouncementsResponse,
  resolveAnnouncementCategory,
  sanitizeAnnouncementLines,
  sanitizeAnnouncementVersionTag,
} from "./announcements";
import { AuthGate, resetGateReadyForTest } from "./AuthGate";
import { setTimeZoneResolverForTest } from "./timezone";
import type { Pool } from "./types";

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(async () => "1.0.9"),
}));
const getVersionMock = vi.mocked(getVersion);

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));
const invokeMock = vi.mocked(invoke);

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
  reset_at: 1_798_396_200,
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

function getSidebarAuthButton(root: ParentNode = document): HTMLButtonElement {
  const btn = root.querySelector(
    'button[data-tour="nav-auth"]',
  ) as HTMLButtonElement | null;
  if (!btn) {
    throw new Error('Sidebar nav button [data-tour="nav-auth"] not found');
  }
  return btn;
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
  eventListeners.clear();
  getVersionMock.mockResolvedValue("1.0.9");
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  invokeMock.mockReset();
  eventListeners.clear();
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
  it("未读条数计算：覆盖 0 条、部分未读、从未看过（按当前显示条数算）及超过 5 条（封顶 5 条），且 error 与 warning 同为维护", () => {
    expect(resolveAnnouncementCategory("warning")).toEqual({
      key: "category",
      label: "维护",
      tone: "warning",
    });
    expect(resolveAnnouncementCategory("error")).toEqual({
      key: "category",
      label: "维护",
      tone: "warning",
    });
    expect(resolveAnnouncementCategory("ongoing").label).toBe("模型");
    expect(resolveAnnouncementCategory("success").label).toBe("功能");
    expect(resolveAnnouncementCategory("default").label).toBe("功能");

    const makePayload = (ids: number[], enabled = true) =>
      parseAnnouncementsResponse({
        enabled,
        items: ids.map((id, idx) => ({
          id,
          kind: "default",
          content: `公告 #${id}`,
          publishedAt: 1_798_396_200 - idx * 60,
          extra: "",
        })),
      });

    // 1) 0 条：未启用、空列表、或最新 5 条全部 <= seenId
    expect(computeUnreadAnnouncementCount(undefined, null)).toBe(0);
    expect(
      computeUnreadAnnouncementCount(makePayload([10, 9], false), null),
    ).toBe(0);
    expect(computeUnreadAnnouncementCount(makePayload([]), null)).toBe(0);
    expect(
      computeUnreadAnnouncementCount(makePayload([15, 14, 13, 12, 11]), 15),
    ).toBe(0);
    expect(
      computeUnreadAnnouncementCount(makePayload([15, 14, 13, 12, 11]), 20),
    ).toBe(0);

    // 2) 部分未读：最新 5 条 [15, 14, 13, 12, 11] 中 id > 13 的有 2 条
    expect(
      computeUnreadAnnouncementCount(
        makePayload([15, 14, 13, 12, 11, 10, 9]),
        13,
      ),
    ).toBe(2);

    // 3) 从没看过（seenId === null）：不足 5 条按实际显示条数算，超过 5 条按账号页显示的 5 条算
    expect(computeUnreadAnnouncementCount(makePayload([3, 2, 1]), null)).toBe(
      3,
    );
    expect(
      computeUnreadAnnouncementCount(
        makePayload([18, 17, 16, 15, 14, 13, 12]),
        null,
      ),
    ).toBe(5);

    // 4) 超过 5 条未读（例如已读 id = 10，返回了 8 条 18..11）：只算最新 5 条，最大 5
    expect(
      computeUnreadAnnouncementCount(
        makePayload([18, 17, 16, 15, 14, 13, 12, 11]),
        10,
      ),
    ).toBe(5);
  });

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

    expect(sanitizeAnnouncementVersionTag("<b>v1.0.9</b>")).toBe("v1.0.9");
    expect(sanitizeAnnouncementVersionTag("12345678901234567890")).toBe(
      "12345678901234567890",
    );
    expect(sanitizeAnnouncementVersionTag("123456789012345678901")).toBeNull();
    expect(sanitizeAnnouncementVersionTag("")).toBeNull();
    expect(sanitizeAnnouncementVersionTag(null)).toBeNull();
    expect(sanitizeAnnouncementVersionTag("/mituan/radar")).toBeNull();

    const parsed = parseAnnouncementsResponse({
      enabled: true,
      items: [
        {
          id: 9,
          kind: "unexpected_kind",
          content: rawContent,
          publishedAt: 1_798_396_200,
          extra: `v1.0.9 <script>${secretMarker}</script>`,
        },
        {
          id: "not-int",
          kind: "success",
          content: "坏 id 应跳过",
          publishedAt: 1_798_396_200,
        },
        {
          id: 8,
          kind: "success",
          content: "   /mituan/only-link   ",
          publishedAt: 1_798_396_200,
        },
      ],
    });
    expect(parsed.enabled).toBe(true);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].kind).toBe("default");
    expect(parsed.items[0].versionTag).toBe("v1.0.9");

    for (const spy of logSpies) {
      const loggedSecret = spy.mock.calls.some((args) =>
        args.some((arg) => String(arg).includes(secretMarker)),
      );
      expect(loggedSecret).toBe(false);
    }
  });

  it("未登录或离线时不请求服务公告，也不显示未读角标或红点", async () => {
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
    expect(
      eventListeners.get(MITUAN_ANNOUNCEMENTS_CHANGED_EVENT)?.size ?? 0,
    ).toBe(0);
    signedOutView.unmount();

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

    await waitFor(() => {
      expect(
        offlineView.container.querySelector('button[data-tour="nav-auth"]'),
      ).not.toBeNull();
    });
    const authNavBtn = getSidebarAuthButton(offlineView.container);
    expect(authNavBtn.querySelector("[data-nav-unread-count]")).toBeNull();
    expect(authNavBtn.querySelector("[data-nav-unread-dot]")).toBeNull();
    expect(
      invokeMock.mock.calls.filter(
        ([cmd, args]) =>
          cmd === "mituan_account" &&
          (args as { action?: string })?.action === "announcements",
      ),
    ).toHaveLength(0);
    offlineView.unmount();
  });

  it("类别标签（error 与 warning 均为维护）、最多显示 5 条、跨时区日期、点击展开全文与列表渲染、标题旁红色条数无障碍文字", async () => {
    const crossDayTs = Date.UTC(2026, 11, 27, 18, 30, 0) / 1000;
    // 已读到 104，则最新 5 条 [107, 106, 105, 104, 103] 里未读为 3 条（107, 106, 105）
    window.localStorage.setItem(
      MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY,
      "104",
    );

    // 固定不触发已读消隐，便于校验标题旁红色条数与 aria-label
    globalThis.IntersectionObserver = class {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
      takeRecords = () => [];
      root = null;
      rootMargin = "";
      thresholds = [0.2];
    } as unknown as typeof IntersectionObserver;

    const sevenItems = [
      {
        id: 107,
        kind: "warning",
        publishedAt: crossDayTs,
        extra: "v1.0.9",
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

    // 标题旁红色条数角标与无障碍文字 "3 条未读服务公告"
    const countBadge = within(sectionEl).getByRole("status", {
      name: "3 条未读服务公告",
    });
    expect(countBadge).toHaveTextContent("3");
    expect(countBadge.className).toContain("bg-danger");

    const rows = sectionEl.querySelectorAll("[data-mituan-announcement-item]");
    expect(rows).toHaveLength(5);
    expect(sectionEl).not.toHaveTextContent("第 6 条旧公告不应在账号页显示");
    expect(sectionEl).not.toHaveTextContent("第 7 条旧公告不应在账号页显示");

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

    // warning 与 error 均显示为提醒色“维护”
    const maintChip107 = within(row107).getByText("维护");
    const maintChip106 = within(row106).getByText("维护");
    expect(maintChip107.className).toContain("bg-warning-soft");
    expect(maintChip106.className).toContain("bg-warning-soft");
    expect(within(row107).getByText("v1.0.9")).toBeInTheDocument();
    expect(row106).not.toHaveTextContent("超过二十个字的版本号");
    expect(within(row105).getByText("模型")).toBeInTheDocument();
    expect(within(row104).getByText("功能")).toBeInTheDocument();

    expect(within(row107).getByText("2026/12/27")).toBeInTheDocument();

    fireEvent.click(within(row107).getByRole("button"));
    const listItems = within(row107).getAllByRole("listitem");
    expect(listItems.map((li) => li.textContent)).toEqual([
      "维护窗口：02:30–02:35",
      "影响范围：GPT 号池 短暂抖动",
    ]);
    expect(sectionEl).not.toHaveTextContent("/mituan/status");
    expect(sectionEl.querySelectorAll("a")).toHaveLength(0);
  });

  it("侧栏展开显示红色未读条数、收起时只显示红点不显示数字（不影响其他入口小点），看到公告区块约 400ms 后两处数字一起消失", async () => {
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

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return { state: "signed_in", username: "member" };
        }
        if (action === "pools") return [SAMPLE_POOL];
        if (action === "detect_apps") return {};
        if (action === "announcements") {
          return {
            enabled: true,
            items: [
              {
                id: 32,
                kind: "warning",
                content: "维护公告一",
                publishedAt: 1_798_396_200,
                extra: "",
              },
              {
                id: 31,
                kind: "ongoing",
                content: "模型公告二",
                publishedAt: 1_798_390_000,
                extra: "",
              },
              {
                id: 30,
                kind: "success",
                content: "功能公告三",
                publishedAt: 1_798_380_000,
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
            appsUpdateAvailable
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

    await waitFor(() => {
      const btn = getSidebarAuthButton(container);
      const badge = btn.querySelector("[data-nav-unread-count]");
      expect(badge).not.toBeNull();
      expect(badge).toHaveTextContent("3");
      expect(badge?.className).toContain("bg-danger");
      expect(btn.querySelector("[data-nav-unread-dot]")).toBeNull();
      expect(btn.querySelector(".bg-success")).toBeNull();
    });

    // 其他入口（如底栏「应用」的更新圆点 bg-fg-1）保持上游原有小点不变
    const appsNavBtn = container.querySelector(
      'button[data-tour="nav-apps"]',
    ) as HTMLElement;
    expect(appsNavBtn.querySelector(".bg-fg-1")).not.toBeNull();
    expect(appsNavBtn.querySelector("[data-nav-unread-count]")).toBeNull();

    // 点击收起侧栏：只显示红点，不显示数字
    const collapseBtn = screen.getByRole("button", {
      name: i18n.t("nav.collapseSidebar"),
    });
    fireEvent.click(collapseBtn);

    await waitFor(() => {
      const collapsedAuthBtn = getSidebarAuthButton(container);
      const dot = collapsedAuthBtn.querySelector("[data-nav-unread-dot]");
      expect(dot).not.toBeNull();
      expect(dot?.className).toContain("bg-danger");
      expect(
        collapsedAuthBtn.querySelector("[data-nav-unread-count]"),
      ).toBeNull();
      expect(collapsedAuthBtn.textContent).toBe("");
    });

    // 重新展开侧栏，恢复红色数字角标 "3"
    const expandBtn = screen.getByRole("button", {
      name: i18n.t("nav.expandSidebar"),
    });
    fireEvent.click(expandBtn);
    await waitFor(() => {
      const expandedAuthBtn = getSidebarAuthButton(container);
      expect(
        expandedAuthBtn.querySelector("[data-nav-unread-count]"),
      ).toHaveTextContent("3");
    });

    // 打开「米团账号」页：两处红色条数同时可见，可见约 400ms 后两处数字一起消失
    fireEvent.click(getSidebarAuthButton(container));
    await waitFor(() => {
      expect(
        screen.getByRole("status", { name: "3 条未读服务公告" }),
      ).toHaveTextContent("3");
    });
    expect(
      getSidebarAuthButton(container).querySelector("[data-nav-unread-count]"),
    ).toHaveTextContent("3");

    await act(async () => {
      observerCallback?.([{ isIntersecting: true }]);
    });
    await waitFor(() => {
      expect(
        container.querySelector("[data-announcement-unread-count]"),
      ).toBeNull();
      expect(
        getSidebarAuthButton(container).querySelector(
          "[data-nav-unread-count]",
        ),
      ).toBeNull();
      expect(
        window.localStorage.getItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY),
      ).toBe("32");
    });
  });

  it("收到 mituan-announcements-changed 事件后立即重取并更新未读条数；后端读取出错时保留上一次公告和条数不清空；卸载时取消监听", async () => {
    window.localStorage.setItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY, "40");

    let announcementCalls = 0;
    let serverItems = [
      {
        id: 41,
        kind: "default",
        content: "初始未读公告 #41",
        publishedAt: 1_798_396_200,
        extra: "",
      },
      {
        id: 40,
        kind: "default",
        content: "已读旧公告 #40",
        publishedAt: 1_798_390_000,
        extra: "",
      },
    ];
    let rejectWithError: { code: string } | null = null;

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
          if (rejectWithError) {
            throw rejectWithError;
          }
          return { enabled: true, items: serverItems };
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

    // 阻止账号页自动把未读消掉，用来验证出错时账号页已有列表和标题旁条数同样保留
    globalThis.IntersectionObserver = class {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
      takeRecords = () => [];
      root = null;
      rootMargin = "";
      thresholds = [0.2];
    } as unknown as typeof IntersectionObserver;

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

    const view = render(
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

    // 1) 启动加载一次：未读条数为 1
    await waitFor(() => {
      expect(announcementCalls).toBe(1);
      expect(
        getSidebarAuthButton(view.container).querySelector(
          "[data-nav-unread-count]",
        ),
      ).toHaveTextContent("1");
    });
    await waitFor(() => {
      expect(
        eventListeners.get(MITUAN_ANNOUNCEMENTS_CHANGED_EVENT)?.size,
      ).toBe(1);
    });

    // 2) 后端推送 mituan-announcements-changed（payload: null），新增 2 条维护公告 -> 立即重取，未读条数变为 3
    serverItems = [
      {
        id: 43,
        kind: "error",
        content: "紧急维护公告 #43",
        publishedAt: 1_798_400_000,
        extra: "",
      },
      {
        id: 42,
        kind: "warning",
        content: "线路切换维护 #42",
        publishedAt: 1_798_398_000,
        extra: "",
      },
      ...serverItems,
    ];
    await act(async () => {
      emitTauriEvent(MITUAN_ANNOUNCEMENTS_CHANGED_EVENT, null);
    });

    await waitFor(() => {
      expect(announcementCalls).toBe(2);
      expect(
        getSidebarAuthButton(view.container).querySelector(
          "[data-nav-unread-count]",
        ),
      ).toHaveTextContent("3");
    });

    // 3) 再次收到事件，但后端读取失败拒绝（如 { code: "NETWORK" }）：保留上次的条数 3，不清空
    rejectWithError = { code: "NETWORK" };
    await act(async () => {
      emitTauriEvent(MITUAN_ANNOUNCEMENTS_CHANGED_EVENT, null);
    });
    await waitFor(() => {
      expect(announcementCalls).toBe(3);
    });
    expect(
      getSidebarAuthButton(view.container).querySelector(
        "[data-nav-unread-count]",
      ),
    ).toHaveTextContent("3");

    // 4) 打开账号页时后端仍返回 { code: "RATE_LIMITED" } 拒绝：上次的公告列表与标题旁条数 "3" 均完整保留，不报错
    rejectWithError = { code: "RATE_LIMITED" };
    fireEvent.click(getSidebarAuthButton(view.container));
    await waitFor(() => {
      expect(announcementCalls).toBe(4);
    });
    expect(await screen.findByText("紧急维护公告 #43")).toBeInTheDocument();
    expect(
      screen.getByRole("status", { name: "3 条未读服务公告" }),
    ).toHaveTextContent("3");
    expect(
      getSidebarAuthButton(view.container).querySelector(
        "[data-nav-unread-count]",
      ),
    ).toHaveTextContent("3");
    expect(screen.queryByRole("alert")).toBeNull();

    // 5) 组件卸载时取消监听，后续再发事件不再请求
    view.unmount();
    expect(
      eventListeners.get(MITUAN_ANNOUNCEMENTS_CHANGED_EVENT)?.size ?? 0,
    ).toBe(0);
    await act(async () => {
      emitTauriEvent(MITUAN_ANNOUNCEMENTS_CHANGED_EVENT, null);
    });
    expect(announcementCalls).toBe(4);
  });

  it("enabled 为 false、列表为空或首次命令报错时：隐藏整个区块、不显示报错、不显示未读角标", async () => {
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
            throw { code: "NETWORK" };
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
      const sidebarAuthBtn = getSidebarAuthButton(view.container);
      expect(sidebarAuthBtn.querySelector("[data-nav-unread-count]")).toBeNull();
      expect(sidebarAuthBtn.querySelector("[data-nav-unread-dot]")).toBeNull();
      expect(
        view.container.querySelector("[data-mituan-announcements-section]"),
      ).toBeNull();
      expect(screen.queryByText("服务公告")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      view.unmount();
    }
  });

  it("localStorage 不可读写时不抛错、不卡住未读角标，公告列表仍可正常查看", async () => {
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
        container.querySelector("[data-announcement-unread-count]"),
      ).toBeNull();
    } finally {
      if (origDesc) {
        Object.defineProperty(window, "localStorage", origDesc);
      }
    }
  });

  it("距上次读取不足 10 分钟，窗口重新获得焦点时不请求；超过 10 分钟回到前台时重取一次并更新未读条数", async () => {
    let nowMs = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    focusManager.setFocused(true);
    window.localStorage.setItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY, "20");

    let announcementCalls = 0;
    let latestServerIds = [20];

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
            items: latestServerIds.map((id, idx) => ({
              id,
              kind: "ongoing",
              content: `公告 #${id}`,
              publishedAt: 1_798_396_200 - idx * 60,
              extra: "",
            })),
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

    const { container } = render(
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

    await waitFor(() => {
      expect(announcementCalls).toBe(1);
    });
    expect(
      getSidebarAuthButton(container).querySelector("[data-nav-unread-count]"),
    ).toBeNull();

    // 1) 不足 10 分钟（9 分 59 秒）回焦：不请求
    nowMs += ANNOUNCEMENTS_STALE_TIME_MS - 1_000;
    latestServerIds = [22, 21, 20];
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await act(async () => {});
    expect(announcementCalls).toBe(1);
    expect(
      getSidebarAuthButton(container).querySelector("[data-nav-unread-count]"),
    ).toBeNull();

    // 2) 超过 10 分钟回焦：请求 1 次，未读条数亮起 "2"
    nowMs += 2_000;
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));

    await waitFor(() => {
      expect(announcementCalls).toBe(2);
      expect(
        getSidebarAuthButton(container).querySelector(
          "[data-nav-unread-count]",
        ),
      ).toHaveTextContent("2");
    });
  });
});
