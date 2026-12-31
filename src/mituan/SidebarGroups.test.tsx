import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { AppId } from "@/lib/api";
import { DEFAULT_VISIBLE_APPS } from "@/config/appConfig";
import { APP_DISPLAY_NAME, AppGlyph } from "@/components/shell/AppGlyph";
import { AppsPage } from "@/components/apps/AppsPage";
import { InstallCommandsDialog } from "@/components/apps/InstallCommandsDialog";
import { ManualUninstallDialog } from "@/components/apps/ManualUninstallDialog";
import { FeatureToggles } from "@/components/settings/FeatureToggles";
import { ensureLocaleLoaded, i18nReady } from "@/i18n";
import i18n from "@/i18n";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { notifyBackgroundTaskFailed } from "@/lib/backgroundTaskNotice";
import { AccountSignedInView } from "./AccountSignedInView";
import { AuthGate, resetGateReadyForTest } from "./AuthGate";
import {
  buildMituanAppSections,
  GroupHeaderIcon,
  MITUAN_APP_GROUPS,
  orderGroupApps,
  poolIconName,
  selectCnRepresentativeApps,
} from "./appGroups";
import { LedgerView } from "./LedgerView";
import { displayTools } from "./policy";
import {
  SIDEBAR_GROUP_OPEN_STORAGE_KEY,
  SidebarAppGroups,
} from "./SidebarAppGroups";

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

afterEach(() => {
  cleanup();
  mock.mockReset();
  eventListeners.clear();
  localStorage.clear();
  resetGateReadyForTest();
});

function renderGroups(
  overrides: Partial<Parameters<typeof SidebarAppGroups>[0]> = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const props: Parameters<typeof SidebarAppGroups>[0] = {
    collapsed: false,
    activeApp: "codex",
    onAppPage: true,
    visibleApps: { ...DEFAULT_VISIBLE_APPS },
    installedApps: ["codex"],
    hasInstalledGrouping: true,
    appStatus: () => ({ mode: "direct", alert: false }),
    renderItem: (app: AppId) => (
      <button key={app} type="button" data-rendered-app={app}>
        <AppGlyph app={app} size={16} />
        <span>{APP_DISPLAY_NAME[app]}</span>
      </button>
    ),
    ...overrides,
  };

  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        <SidebarAppGroups {...props} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe("Mituan six-group sidebar navigation", () => {
  it("partitions all 13 visible tools across the exact six groups without overlap or omission", () => {
    expect(MITUAN_APP_GROUPS.map((g) => [g.label, g.apps])).toEqual([
      ["Anthropic", ["claude", "claude-desktop"]],
      ["OpenAI", ["codex"]],
      ["Google", ["gemini", "agy"]],
      ["xAI", ["grokbuild"]],
      ["国模", ["zcode", "qoder", "dsh", "mcode", "kimi", "workbuddy"]],
      ["其他", ["opencode"]],
    ]);
    const flattened = MITUAN_APP_GROUPS.flatMap((g) => [...g.apps]);
    expect(flattened).toHaveLength(displayTools.length);
    expect([...flattened].sort()).toEqual([...displayTools].sort());
  });

  it("expands only groups with installed tools or the active tool by default, remembers manual clicks, and hides empty groups", () => {
    const visibleApps = { ...DEFAULT_VISIBLE_APPS, opencode: false };
    const first = renderGroups({
      activeApp: "claude",
      onAppPage: true,
      installedApps: ["codex", "kimi"],
      hasInstalledGrouping: true,
      visibleApps,
    });

    // 「其他」组唯一的 OpenCode 被隐藏 -> 整组隐藏
    expect(screen.queryByRole("button", { name: "其他" })).toBeNull();

    // Anthropic（当前选中 claude）、OpenAI（已装 codex）、国模（已装 kimi）默认展开；Google、xAI 默认折叠
    const anthropicBtn = screen.getByRole("button", { name: "Anthropic" });
    const openaiBtn = screen.getByRole("button", { name: "OpenAI" });
    const googleBtn = screen.getByRole("button", { name: "Google" });
    const xaiBtn = screen.getByRole("button", { name: "xAI" });
    const cnBtn = screen.getByRole("button", { name: "国模" });

    expect(anthropicBtn).toHaveAttribute("aria-expanded", "true");
    expect(openaiBtn).toHaveAttribute("aria-expanded", "true");
    expect(cnBtn).toHaveAttribute("aria-expanded", "true");
    expect(googleBtn).toHaveAttribute("aria-expanded", "false");
    expect(xaiBtn).toHaveAttribute("aria-expanded", "false");

    // 点击展开 Google、折叠 OpenAI，并写入本机记忆
    fireEvent.click(googleBtn);
    fireEvent.click(openaiBtn);
    expect(googleBtn).toHaveAttribute("aria-expanded", "true");
    expect(openaiBtn).toHaveAttribute("aria-expanded", "false");
    expect(
      JSON.parse(localStorage.getItem(SIDEBAR_GROUP_OPEN_STORAGE_KEY) || "{}"),
    ).toEqual({
      google: true,
      openai: false,
    });

    first.unmount();

    // 重新挂载后读取本机记忆的展开/折叠状态
    renderGroups({
      activeApp: "claude",
      onAppPage: true,
      installedApps: ["codex", "kimi"],
      hasInstalledGrouping: true,
      visibleApps,
    });
    expect(screen.getByRole("button", { name: "Google" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("button", { name: "OpenAI" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("preserves drag order and installed-first sorting strictly within each group without crossing groups", () => {
    const cnApps = MITUAN_APP_GROUPS.find((g) => g.id === "cn")!.apps;
    const savedAppOrder = [
      "kimi",
      "codex",
      "workbuddy",
      "claude-desktop",
      "zcode",
      "claude",
    ];

    // 已安装优先在组内生效：mcode 与 zcode 已安装（按 savedAppOrder 顺序 zcode 在前，mcode 按默认相对位置在后），
    // 未安装项保持 kimi -> workbuddy -> qoder -> dsh 的组内拖动顺序，且 codex/claude 不会混入国模组
    const orderedCn = orderGroupApps(cnApps, {
      visibleApps: DEFAULT_VISIBLE_APPS,
      savedAppOrder,
      installedApps: ["mcode", "zcode", "claude"],
      hasInstalledGrouping: true,
    });
    expect(orderedCn).toEqual([
      "zcode",
      "mcode",
      "kimi",
      "workbuddy",
      "qoder",
      "dsh",
    ]);

    const orderedAnthropic = orderGroupApps(["claude", "claude-desktop"], {
      visibleApps: DEFAULT_VISIBLE_APPS,
      savedAppOrder,
      installedApps: ["claude"],
      hasInstalledGrouping: true,
    });
    expect(orderedAnthropic).toEqual(["claude", "claude-desktop"]);
  });

  it("renders icon-only grouped capsules and expandable collapsed group tiles in narrow-rail mode", () => {
    renderGroups({
      collapsed: true,
      activeApp: "claude",
      onAppPage: true,
      installedApps: ["claude", "claude-desktop"],
      hasInstalledGrouping: true,
      renderItem: (app: AppId) => (
        <button
          key={app}
          type="button"
          aria-label={APP_DISPLAY_NAME[app]}
          data-rail-app={app}
        >
          <AppGlyph app={app} size={20} />
        </button>
      ),
    });

    // 窄条下不出现可见文字标签；已展开的 Anthropic 渲染为分组胶囊，未展开的 Google 渲染为单图标折叠块
    const anthropicCapsule = screen.getByRole("group", { name: "Anthropic" });
    expect(anthropicCapsule.querySelectorAll("[data-rail-app]").length).toBe(2);

    const collapsedGoogleTile = screen.getByRole("button", {
      name: /Google · 已折叠 2 项/,
    });
    expect(collapsedGoogleTile).toHaveAttribute("aria-expanded", "false");

    // 在窄条中点击折叠组图标即可展开为分组胶囊
    fireEvent.click(collapsedGoogleTile);
    expect(screen.getByRole("group", { name: "Google" })).toBeTruthy();

    // 折叠组不在 display:none 容器内挂载内联 SVG <defs>，避免遮蔽右侧卡片同 ID 渐变（如 minimax）
    const hiddenPanels = document.querySelectorAll("[hidden]");
    for (const panel of hiddenPanels) {
      expect(panel.querySelector("svg")).toBeNull();
    }
  });

  it("renders three overlapping rounded-tile CN icons (installed-first, filled by DeepSeek/Kimi/MiniMax), keeps other groups unshifted, and renders a single CN icon in narrow rail", () => {
    expect(selectCnRepresentativeApps(3, [], true)).toEqual([
      "dsh",
      "kimi",
      "mcode",
    ]);
    expect(selectCnRepresentativeApps(3, ["workbuddy"], true)).toEqual([
      "workbuddy",
      "dsh",
      "kimi",
    ]);
    expect(selectCnRepresentativeApps(1, ["kimi"], true)).toEqual(["kimi"]);

    const { container, rerender } = render(
      <div>
        <GroupHeaderIcon
          groupId="anthropic"
          installedApps={[]}
          hasInstalledGrouping
        />
        <GroupHeaderIcon groupId="cn" installedApps={[]} hasInstalledGrouping />
      </div>,
    );

    // 其他组保持固定 18px 槽位，不因国模加宽而右移
    const anthropicSlot = container.querySelector(
      '[data-group-icon="anthropic"]',
    );
    expect(anthropicSlot?.className).toContain("w-[18px]");

    // 国模展开态渲染 3 个横向叠放圆角底块图标（后一个负边距压住前一个约四成）
    const cnStack = container.querySelector(
      '[data-group-icon="cn"][data-cn-stack-count="3"]',
    );
    expect(cnStack).toBeTruthy();
    const tiles = Array.from(
      cnStack?.querySelectorAll<HTMLElement>("[data-cn-stack-app]") ?? [],
    );
    expect(tiles.map((el) => el.dataset.cnStackApp)).toEqual([
      "dsh",
      "kimi",
      "mcode",
    ]);
    expect(tiles[0].style.marginInlineStart).toBe("0px");
    expect(tiles[1].style.marginInlineStart).toBe("-8px");
    expect(tiles[2].style.marginInlineStart).toBe("-8px");

    // 窄条状态下国模只显示 1 个图标
    rerender(
      <GroupHeaderIcon
        groupId="cn"
        installedApps={["kimi"]}
        hasInstalledGrouping
        railMode
      />,
    );
    const railIcon = container.querySelector(
      '[data-group-icon="cn"][data-cn-stack-count="1"]',
    );
    expect(railIcon).toBeTruthy();
    expect(railIcon?.querySelectorAll("[data-cn-stack-app]").length).toBe(0);
  });

  it("builds six grouped sections for AppsPage with installed-first ordering inside each group", () => {
    const sections = buildMituanAppSections({
      appOrder: ["kimi", "claude-desktop", "claude", "codex"],
      installedApps: ["claude", "kimi"],
      hasInstalledGrouping: true,
      toRow: (id) => id,
    });
    expect(sections.map((s) => [s.title, s.rows, s.installedIds])).toEqual([
      ["Anthropic", ["claude", "claude-desktop"], ["claude"]],
      ["OpenAI", ["codex"], []],
      ["Google", ["gemini", "agy"], []],
      ["xAI", ["grokbuild"], []],
      [
        "国模",
        ["kimi", "zcode", "qoder", "dsh", "mcode", "workbuddy"],
        ["kimi"],
      ],
      ["其他", ["opencode"], []],
    ]);
  });

  it("renders no empty vendor headers or wrappers when only 1 tool is visible, and keeps it expanded by default", () => {
    const onlyCodexVisible = Object.fromEntries(
      displayTools.map((id) => [id, id === "codex"]),
    ) as typeof DEFAULT_VISIBLE_APPS;

    const expandedView = renderGroups({
      activeApp: "codex",
      onAppPage: false,
      visibleApps: onlyCodexVisible,
      installedApps: [],
      hasInstalledGrouping: false,
    });

    const renderedGroups = expandedView.container.querySelectorAll(
      "[data-sidebar-group]",
    );
    expect(renderedGroups).toHaveLength(1);
    expect(renderedGroups[0].getAttribute("data-sidebar-group")).toBe("openai");
    expect(screen.getByRole("button", { name: "OpenAI" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(
      expandedView.container.querySelector('[data-rendered-app="codex"]'),
    ).toBeTruthy();
    for (const hiddenLabel of ["Anthropic", "Google", "xAI", "国模", "其他"]) {
      expect(screen.queryByRole("button", { name: hiddenLabel })).toBeNull();
    }
    expandedView.unmount();

    const railView = renderGroups({
      collapsed: true,
      activeApp: "codex",
      onAppPage: false,
      visibleApps: onlyCodexVisible,
      installedApps: [],
      hasInstalledGrouping: false,
    });
    expect(
      railView.container.querySelectorAll("[data-sidebar-group]"),
    ).toHaveLength(1);
    expect(screen.getByRole("group", { name: "OpenAI" })).toBeTruthy();
    railView.unmount();

    const zeroVisible = Object.fromEntries(
      displayTools.map((id) => [id, false]),
    ) as typeof DEFAULT_VISIBLE_APPS;
    const emptyView = renderGroups({ visibleApps: zeroVisible });
    expect(emptyView.container.firstChild).toBeNull();
    emptyView.unmount();
  });

  it("renders only matching vendor groups without empty headers when only 2 tools are visible", () => {
    const twoVendorsVisible = Object.fromEntries(
      displayTools.map((id) => [id, id === "claude" || id === "codex"]),
    ) as typeof DEFAULT_VISIBLE_APPS;

    const twoGroupView = renderGroups({
      activeApp: "codex",
      onAppPage: false,
      visibleApps: twoVendorsVisible,
      installedApps: [],
      hasInstalledGrouping: false,
    });

    const groups = Array.from(
      twoGroupView.container.querySelectorAll<HTMLElement>(
        "[data-sidebar-group]",
      ),
    ).map((el) => el.dataset.sidebarGroup);
    expect(groups).toEqual(["anthropic", "openai"]);
    expect(screen.getByRole("button", { name: "Anthropic" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("button", { name: "OpenAI" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(
      twoGroupView.container.querySelectorAll("[data-rendered-app]"),
    ).toHaveLength(2);
    for (const hiddenLabel of ["Google", "xAI", "国模", "其他"]) {
      expect(screen.queryByRole("button", { name: hiddenLabel })).toBeNull();
    }

    // 手动折叠其中一个组后仍正常折叠并记忆
    fireEvent.click(screen.getByRole("button", { name: "Anthropic" }));
    expect(screen.getByRole("button", { name: "Anthropic" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    twoGroupView.unmount();
    localStorage.clear();

    const sameVendorTwoVisible = Object.fromEntries(
      displayTools.map((id) => [
        id,
        id === "claude" || id === "claude-desktop",
      ]),
    ) as typeof DEFAULT_VISIBLE_APPS;
    const oneGroupView = renderGroups({
      activeApp: "claude",
      onAppPage: true,
      visibleApps: sameVendorTwoVisible,
      installedApps: ["claude", "claude-desktop"],
      hasInstalledGrouping: true,
    });
    expect(
      Array.from(
        oneGroupView.container.querySelectorAll<HTMLElement>(
          "[data-sidebar-group]",
        ),
      ).map((el) => el.dataset.sidebarGroup),
    ).toEqual(["anthropic"]);
    expect(
      oneGroupView.container.querySelectorAll("[data-rendered-app]"),
    ).toHaveLength(2);
    oneGroupView.unmount();
  });
});

describe("Pool icons, 13-tool card provisioning rows, and login-gate background toast suppression", () => {
  const samplePools = [
    {
      plan_id: "17",
      pool_type: "gpt",
      authorized: true,
      title: "GPT 主力套餐",
      status: "active",
      total_quota: 500_000,
      used_quota: 100_000,
      allowed_models: ["gpt-5.4"],
    },
    {
      plan_id: "27",
      pool_type: "claude",
      authorized: true,
      title: "MiniMax 编程套餐",
      status: "active",
      total_quota: 500_000,
      used_quota: 50_000,
      allowed_models: ["MiniMax-M4"],
    },
  ];

  it("shows OpenAI/MiniMax pool icons in Account dual-column compact pool grid and LedgerView without rendering any tool table", () => {
    expect(poolIconName("gpt")).toBe("openai");
    expect(poolIconName("claude")).toBe("minimax");

    const { container, unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
          <AccountSignedInView
            username="member"
            pools={samplePools}
            busy={false}
            error={null}
            notice=""
            onSyncAllCards={vi.fn()}
            onApplyDefaults={vi.fn()}
            onReload={vi.fn()}
            onOpenLogout={vi.fn()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(container.querySelector("[data-mituan-pool-grid]")).toBeTruthy();
    expect(container.querySelectorAll("[data-mituan-pool-card]")).toHaveLength(
      2,
    );
    expect(container.querySelector('[data-pool-icon="openai"]')).toBeTruthy();
    expect(container.querySelector('[data-pool-icon="minimax"]')).toBeTruthy();

    // 工具表与逐工具添加按钮已彻底移除
    expect(container.querySelector("[data-mituan-tool-table]")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: /添加 / })).toBeNull();
    expect(screen.getByRole("button", { name: "同步全部卡片" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "启用默认配置" })).toBeTruthy();
    unmount();

    const ledgerRender = render(
      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        <LedgerView
          session={{ state: "signed_in", username: "member" }}
          pools={samplePools}
          bills={{
            "17": { used_quota: 0, total_quota: 500_000, models: [], days: [] },
            "27": { used_quota: 0, total_quota: 500_000, models: [], days: [] },
          }}
          billErrors={{}}
          busy={false}
          error={null}
          onReload={vi.fn()}
        />
      </TooltipProvider>,
    );
    expect(
      ledgerRender.container.querySelector('[data-pool-icon="openai"]'),
    ).toBeTruthy();
    expect(
      ledgerRender.container.querySelector('[data-pool-icon="minimax"]'),
    ).toBeTruthy();
  });

  it("suppresses background task toasts while full-window login gate is displayed and clears active toasts on returning to login", async () => {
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
      mock.mockImplementation(async (cmd, payload) => {
        if (cmd === "mituan_account") {
          const action = (payload as { action?: string } | undefined)?.action;
          if (action === "restore") return { state: "signed_out" };
          if (action === "login") {
            return { state: "signed_in", username: "member" };
          }
        }
        return null;
      });

      const client = new QueryClient();
      const { container } = render(
        <QueryClientProvider client={client}>
          <ThemeProvider defaultTheme="light" storageKey="test-gate-toast">
            <AuthGate>
              <div data-testid="main-ui">主界面</div>
            </AuthGate>
            <Toaster />
          </ThemeProvider>
        </QueryClientProvider>,
      );

      expect(await screen.findByText("登录米团账号")).toBeTruthy();
      expect(container.querySelector("style")?.textContent).toContain(
        "[data-sonner-toaster] { display: none !important; }",
      );

      // 登录门禁显示期间触发后台任务失败提示 -> 门禁样式隐藏且立即被清理
      act(() => {
        notifyBackgroundTaskFailed("modelsDevSync", "价格源超时");
      });
      await waitFor(() => {
        expect(
          document.querySelector(
            '[data-sonner-toast]:not([data-removed="true"])',
          ),
        ).toBeNull();
      });

      // 登录进入主界面后可正常弹通知；收到 mituan-session-locked 回到登录页时立即清掉已弹出的通知
      fireEvent.change(screen.getByLabelText("账号"), {
        target: { value: "member" },
      });
      fireEvent.change(screen.getByLabelText("密码"), {
        target: { value: "secret" },
      });
      fireEvent.click(screen.getByRole("button", { name: "登录米团" }));
      expect(await screen.findByTestId("main-ui")).toBeTruthy();

      act(() => {
        notifyBackgroundTaskFailed("updateCheck", "更新检查失败");
      });

      act(() => {
        emitTauriEvent("mituan-session-locked");
      });
      expect(await screen.findByText("登录会话已过期")).toBeTruthy();
      await waitFor(() => {
        expect(
          document.querySelector(
            '[data-sonner-toast]:not([data-removed="true"])',
          ),
        ).toBeNull();
      });
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("offers the WorkBuddy desktop installer without exposing WorkBuddy Code in either manual dialog", async () => {
    await i18nReady;
    await ensureLocaleLoaded("zh");
    await i18n.changeLanguage("zh");

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const install = render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <InstallCommandsDialog
            initialTool="workbuddy"
            workbuddyEdition="cn"
            onClose={vi.fn()}
            toolVersionByName={new Map()}
            onInstall={vi.fn()}
            isInstallBusy={() => false}
            isInstallQueued={() => false}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const apps = await screen.findByRole("list", { name: "安装方式" });
    expect(apps).toHaveTextContent("WorkBuddy");
    expect(apps).not.toHaveTextContent(/WorkBuddy Code|CodeBuddy/i);
    install.unmount();

    render(
      <ManualUninstallDialog toolVersionByName={new Map()} onClose={vi.fn()} />,
    );
    const tools = await screen.findByRole("list", { name: "手动卸载命令" });
    expect(tools).toHaveTextContent("Codex");
    expect(tools).not.toHaveTextContent(/WorkBuddy|CodeBuddy/i);
  });

  it("renders only 13 tools on AppsPage, distinguishes hiding from disabling and keeps feature toggles compact", async () => {
    await i18nReady;
    await ensureLocaleLoaded("zh");
    await i18n.changeLanguage("zh");

    let savedSettings: Record<string, unknown> = {
      language: "zh",
      visibleApps: {
        ...DEFAULT_VISIBLE_APPS,
        gemini: false,
      },
      managedApps: [...displayTools],
    };

    mock.mockImplementation(async (cmd, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      switch (cmd) {
        case "get_settings":
          return savedSettings;
        case "save_settings":
          if (payload.settings && typeof payload.settings === "object") {
            savedSettings = {
              ...savedSettings,
              ...(payload.settings as Record<string, unknown>),
            };
          }
          return { requiresRestart: false };
        case "set_app_managed":
          return { changed: true, exitedRouteMode: false };
        case "set_feature_enabled":
          return true;
        case "get_tool_versions": {
          const list = Array.isArray(payload.tools)
            ? (payload.tools as string[])
            : [];
          return list.map((name) => ({
            name,
            version: name === "claude" || name === "codex" ? "2.1.12" : null,
            latest_version: "2.1.12",
            error: null,
            installed_but_broken: false,
            env_type: "macos",
            wsl_distro: null,
            update_blocked_by_node: null,
          }));
        }
        case "get_install_manager_availability":
          return { npm: true, brew: true, curl: true, powershell: false };
        case "get_preferred_tool_installation":
          return {
            supported: false,
            selected_path: null,
            enabled: false,
            disabled_paths: [],
          };
        case "get_claude_desktop_status":
          return { supported: true, installed: false, configured: false };
        case "get_agy_desktop_status":
        case "get_dsh_desktop_status":
        case "get_grokbuild_desktop_status":
        case "get_opencode_desktop_status":
          return {
            supported: true,
            installed: false,
            version: null,
            installPath: null,
          };
        case "get_config_status":
          return { exists: false, path: "" };
        case "get_app_mode":
          return {
            mode: "direct",
            attached: false,
            routeProviderId: null,
            directProviderId: null,
          };
        case "get_tool_installation_reports":
        case "list_tool_installations":
        case "probe_tool_installations":
        case "get_tool_installation_updates":
          return [];
        default:
          return null;
      }
    });

    const excludedNames = [
      "OpenClaw",
      "Hermes",
      "Oh My Pi",
      "Copilot CLI",
      "CodeBuddy",
      "WorkBuddy Code",
      "Step Code",
    ];
    const excludedIds = [
      "openclaw",
      "hermes",
      "pi",
      "omp",
      "copilot",
      "codebuddy",
      "stepcode",
    ];

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const appsView = render(
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
          <AppsPage />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        appsView.container.querySelectorAll("[data-tool-row]"),
      ).toHaveLength(13);
    });
    const renderedIds = Array.from(
      appsView.container.querySelectorAll<HTMLElement>("[data-tool-row]"),
      (el) => el.dataset.toolRow,
    );
    expect([...renderedIds].sort()).toEqual([...displayTools].sort());
    for (const badId of excludedIds) {
      expect(renderedIds).not.toContain(badId);
    }
    for (const badName of excludedNames) {
      expect(appsView.container.textContent).not.toContain(badName);
    }

    const workbuddy = appsView.container.querySelector(
      '[data-tool-row="workbuddy"]',
    );
    expect(workbuddy).toHaveTextContent("WorkBuddy");
    expect(workbuddy).not.toHaveTextContent(/\bCLI\b|WorkBuddy Code/i);

    Element.prototype.scrollIntoView ??= vi.fn();
    const geminiState = () =>
      screen.getByRole("combobox", { name: "Gemini CLI 的状态" });
    const chooseState = (name: string) => {
      fireEvent.keyDown(geminiState(), { key: "Enter" });
      fireEvent.keyDown(screen.getByRole("option", { name }), { key: "Enter" });
    };

    // 从「仅隐藏」恢复显示只保存 visibleApps，选「停用」才会停用配置。
    await waitFor(() => expect(geminiState()).toHaveTextContent("仅隐藏"));
    chooseState("启用");
    await waitFor(() => {
      expect(
        (savedSettings.visibleApps as Record<string, boolean>)?.gemini,
      ).toBe(true);
      expect(geminiState()).toBeEnabled();
      expect(geminiState()).toHaveTextContent("启用");
    });
    expect(mock.mock.calls.some(([cmd]) => cmd === "set_app_managed")).toBe(
      false,
    );

    chooseState("停用");
    await waitFor(() => {
      expect(mock).toHaveBeenCalledWith("set_app_managed", {
        app: "gemini",
        managed: false,
      });
    });

    appsView.unmount();

    // 设置「功能」开关区：标题直接接开关卡片，无说明性二级小标题，且顶部说明与关闭「用量统计」提示均写明米团账本一并隐藏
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
      const featuresView = render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <ThemeProvider defaultTheme="light" storageKey="test-feature-toast">
            <TooltipProvider delayDuration={0} skipDelayDuration={0}>
              <FeatureToggles />
            </TooltipProvider>
            <Toaster />
          </ThemeProvider>
        </QueryClientProvider>,
      );

      const heading = await screen.findByRole("heading", { name: "功能" });
      const section = heading.closest("section")!;
      // SettingsBlock 只有标题栏 div + SettingsCard div 两个直接子节点，中间无副标题段落
      expect(section.children).toHaveLength(2);
      expect(section.querySelector("p")).toBeNull();
      expect(section.textContent).toContain("关闭「用量统计」会一并隐藏账本");
      await waitFor(() => {
        expect(screen.getByRole("switch", { name: "用量统计" })).toBeEnabled();
      });
      fireEvent.click(screen.getByRole("switch", { name: "用量统计" }));
      expect(
        await screen.findByText(
          /米团账本和它共用页面，关掉后账本也会一起隐藏。/,
        ),
      ).toBeTruthy();
      featuresView.unmount();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("renders eight feature toggle rows in Settings without showing 授权中心", async () => {
    await i18nReady;
    await ensureLocaleLoaded("zh");
    await i18n.changeLanguage("zh");

    mock.mockImplementation(async (cmd) => {
      if (cmd === "get_settings") return { language: "zh" };
      if (cmd === "get_app_mode") {
        return {
          mode: "direct",
          attached: false,
          routeProviderId: null,
          directProviderId: null,
        };
      }
      return null;
    });

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
          <FeatureToggles />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("switch", { name: "MCP" })).toBeEnabled();
    });

    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(8);
    expect(switches.map((el) => el.getAttribute("aria-label"))).toEqual([
      "MCP",
      "Skills",
      "提示词",
      "插件",
      "会话",
      "用量统计",
      "路由",
      "聚合",
    ]);
    expect(screen.queryByRole("switch", { name: "授权中心" })).toBeNull();
    expect(screen.queryByText("授权中心")).toBeNull();
  });
});
