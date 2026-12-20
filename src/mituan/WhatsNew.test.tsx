import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { useSettingsQuery } from "@/lib/query/settings";
import type { Settings } from "@/types";
import pkg from "../../package.json";
import { AccountSignedInView } from "./AccountSignedInView";
import { AuthGate, OfflineBanner, resetGateReadyForTest } from "./AuthGate";
import {
  MituanWhatsNewNotice,
  resetMituanAppVersionCacheForTest,
} from "./MituanWhatsNewDialog";
import {
  CC_SWITCH_BASE_VERSION,
  RAW_MITUAN_WHATS_NEW_FILES,
  validateMituanWhatsNewFile,
  type MituanWhatsNewEntry,
} from "./whatsNew";

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(async () => "1.0.0"),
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

const SAMPLE_ENTRIES: MituanWhatsNewEntry[] = [
  {
    version: "1.0.5",
    items: [{ type: "new", text: "未来版本条目不应在低版本出现" }],
  },
  {
    version: "1.0.4",
    items: [
      { type: "new", text: "新增雷达页，支持查看模型评测与重置预告" },
      { type: "improve", text: "优化窄窗口下指标格与表格横向排版" },
    ],
  },
  {
    version: "1.0.3",
    items: [], // 空 items：这一版不弹窗
  },
  {
    version: "1.0.2",
    items: [{ type: "fix", text: "修复冷启动门禁放行前的后台同步报错提示" }],
  },
  {
    version: "1.0.1",
    items: [
      { type: "improve", text: "卡片同步结果页将未安装工具合并折叠到底部" },
    ],
  },
  {
    version: "1.0.0",
    items: [{ type: "new", text: "支持米团账号整窗登录与自动生成号池卡片" }],
  },
  {
    version: "0.9.5",
    items: [{ type: "fix", text: "修复退出账号时本机原配置恢复提示文案" }],
  },
  {
    version: "0.9.0",
    items: [{ type: "new", text: "初始内测版本" }],
  },
];

function makeTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function setTauriFlag(enabled: boolean) {
  if (enabled) {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  } else {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  }
}

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
  getVersionMock.mockReset();
  getVersionMock.mockResolvedValue("1.0.0");
  resetMituanAppVersionCacheForTest();
  setTauriFlag(false);
  resetGateReadyForTest();
});

describe("Mituan 版本公告（WhatsNew）", () => {
  it("公告文件格式检查：仓库内所有 whats-new/*.json 合规，且能拦截超条数、超字数、错误类型、外链与非中文", () => {
    const repoProblems = Object.entries(RAW_MITUAN_WHATS_NEW_FILES).flatMap(
      ([path, raw]) => validateMituanWhatsNewFile(path, raw),
    );
    expect(repoProblems).toEqual([]);

    // 合法：空 items 与恰好 4 条、恰好 40 字中文
    const exact40 = "一".repeat(40);
    expect(
      validateMituanWhatsNewFile("src/mituan/whats-new/1.0.0.json", {
        version: "1.0.0",
        items: [],
      }),
    ).toEqual([]);
    expect(
      validateMituanWhatsNewFile("src/mituan/whats-new/1.0.1.json", {
        version: "1.0.1",
        items: [
          { type: "new", text: exact40 },
          { type: "fix", text: "修复 Codex 配置冲突检测" },
          { type: "improve", text: "优化号池剩余额度进度条显示" },
          { type: "fix", text: "修复离线状态下账号页刷新提示" },
        ],
      }),
    ).toEqual([]);

    // 超过 4 条（5 条）
    const tooMany = validateMituanWhatsNewFile("x/1.0.2.json", {
      version: "1.0.2",
      items: [
        { type: "new", text: "第一条改动说明" },
        { type: "new", text: "第二条改动说明" },
        { type: "fix", text: "第三条改动说明" },
        { type: "improve", text: "第四条改动说明" },
        { type: "fix", text: "第五条超出上限" },
      ],
    });
    expect(tooMany).toEqual(["1.0.2.json: at most 4 items (got 5)"]);

    // 超过 40 字、未知 type、文件名与 version 不符、非中文、带外链、多余字段
    const broken = validateMituanWhatsNewFile("x/1.0.3.json", {
      version: "1.0.9",
      extra: true,
      items: [
        {
          type: "feature",
          text: "测".repeat(41),
          en: "english",
        },
        {
          type: "new",
          text: "English only release note",
        },
        {
          type: "fix",
          text: "详见 https://ccswitch.io/zh/changelog",
        },
      ],
    });
    expect(broken).toEqual([
      '1.0.3.json: unexpected top-level field "extra"',
      '1.0.3.json: "version" must match the file name',
      '1.0.3.json items[0]: unexpected field "en"',
      '1.0.3.json items[0]: unknown type "feature"',
      '1.0.3.json items[0]: "text" exceeds 40 characters (got 41)',
      '1.0.3.json items[1]: "text" must be written in Chinese',
      '1.0.3.json items[2]: "text" must not contain external URLs',
    ]);
  });

  it("全新安装（无 whatsNewSeenVersion）：不弹窗，静默把当前版本写入 whatsNewSeenVersion", async () => {
    setTauriFlag(true);
    getVersionMock.mockResolvedValue("1.0.1");
    let savedSettings: Settings | null = null;
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "get_settings") {
        return {
          language: "zh",
          webdavSync: { enabled: false, url: "", username: "", password: "" },
        };
      }
      if (cmd === "save_settings") {
        savedSettings = (args as { settings: Settings }).settings;
        return true;
      }
      return null;
    });

    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <MituanWhatsNewNotice entriesOverride={SAMPLE_ENTRIES} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(savedSettings).not.toBeNull();
    });
    expect(savedSettings!.whatsNewSeenVersion).toBe("1.0.1");
    expect(
      "webdavSync" in (savedSettings as unknown as Record<string, unknown>),
    ).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("登录前在登录页绝不弹窗，登录放行进入主界面后才自动弹出升级公告", async () => {
    setTauriFlag(true);
    getVersionMock.mockResolvedValue("1.0.1");
    let savedSeen: string | undefined = "1.0.0";
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") return { state: "signed_out" };
        if (action === "login") return { state: "signed_in", username: "shen" };
        return [];
      }
      if (cmd === "get_settings") {
        return { language: "zh", whatsNewSeenVersion: savedSeen };
      }
      if (cmd === "save_settings") {
        savedSeen = (args as { settings: Settings }).settings
          .whatsNewSeenVersion;
        return true;
      }
      return null;
    });

    function SimulatedMainApp() {
      useSettingsQuery();
      return (
        <div data-testid="main-ui">
          <OfflineBanner />
          <MituanWhatsNewNotice
            waitForSettingsCache
            entriesOverride={SAMPLE_ENTRIES}
          />
          主界面内容
        </div>
      );
    }

    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <AuthGate>
          <SimulatedMainApp />
        </AuthGate>
      </QueryClientProvider>,
    );

    // 1. 未登录停在登录页：不弹窗，且不调 get_settings / save_settings
    expect(
      await screen.findByRole("heading", { name: "登录米团账号" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "get_settings")).toBe(
      false,
    );

    // 2. 登录成功后进入主界面：立即弹出 v1.0.1 升级公告
    fireEvent.change(screen.getByLabelText("账号"), {
      target: { value: "shen" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

    expect(await screen.findByTestId("main-ui")).toBeInTheDocument();
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "已更新到 v1.0.1" }),
    ).toBeInTheDocument();
  });

  it("升级与跨多版本：按新到旧列出有内容的版本、跳过空版本、超过 3 版折叠、无任何外链、底部显示 package.json 的 CC Switch 版本", async () => {
    setTauriFlag(true);
    getVersionMock.mockResolvedValue("1.0.4");
    let savedSeen: string | undefined = "0.9.0";
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "get_settings") {
        return { language: "zh", whatsNewSeenVersion: savedSeen };
      }
      if (cmd === "save_settings") {
        savedSeen = (args as { settings: Settings }).settings
          .whatsNewSeenVersion;
        return true;
      }
      return null;
    });

    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <MituanWhatsNewNotice entriesOverride={SAMPLE_ENTRIES} />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "已更新到 v1.0.4" }),
    ).toBeInTheDocument();

    // 默认展开最新 3 个有内容的版本（1.0.4, 1.0.2, 1.0.1），跳过空 items 的 1.0.3、未来的 1.0.5 与已看过的 0.9.0
    const initialVersionHeadings = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(initialVersionHeadings).toEqual(["v1.0.4", "v1.0.2", "v1.0.1"]);
    expect(dialog).not.toHaveTextContent("v1.0.3");
    expect(dialog).not.toHaveTextContent("v1.0.5");
    expect(dialog).not.toHaveTextContent("v0.9.0");

    // 超过 3 个版本时折叠更早的 2 个版本（1.0.0 与 0.9.5），点开后完整显示
    const expandBtn = within(dialog).getByRole("button", {
      name: "还有 2 个更早的版本",
    });
    fireEvent.click(expandBtn);
    const allVersionHeadings = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(allVersionHeadings).toEqual([
      "v1.0.4",
      "v1.0.2",
      "v1.0.1",
      "v1.0.0",
      "v0.9.5",
    ]);

    // 底部小字取自 package.json 的 version，无任何外链或 ccswitch.io，底部动作区只有「知道了」一个按钮
    expect(CC_SWITCH_BASE_VERSION).toBe(pkg.version);
    expect(dialog).toHaveTextContent(`基于 CC Switch ${pkg.version}`);
    expect(dialog.querySelectorAll("a")).toHaveLength(0);
    expect(dialog.textContent).not.toContain("ccswitch.io");
    expect(dialog.textContent).not.toContain("查看完整更新内容");
    expect(dialog.textContent).not.toContain("详情");
    const buttonsAfterExpand = within(dialog).getAllByRole("button");
    expect(buttonsAfterExpand).toHaveLength(1);
    expect(buttonsAfterExpand[0]).toHaveTextContent("知道了");

    // 点击「知道了」关闭弹窗并持久化当前版本 1.0.4
    fireEvent.click(buttonsAfterExpand[0]);
    await waitFor(() => {
      expect(savedSeen).toBe("1.0.4");
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("空 items 版本升级：不弹窗，静默推进 whatsNewSeenVersion", async () => {
    setTauriFlag(true);
    getVersionMock.mockResolvedValue("1.0.3"); // SAMPLE_ENTRIES 中 1.0.3 的 items 为 []
    let savedSeen: string | undefined = "1.0.2";
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "get_settings") {
        return { language: "zh", whatsNewSeenVersion: savedSeen };
      }
      if (cmd === "save_settings") {
        savedSeen = (args as { settings: Settings }).settings
          .whatsNewSeenVersion;
        return true;
      }
      return null;
    });

    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <MituanWhatsNewNotice entriesOverride={SAMPLE_ENTRIES} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(savedSeen).toBe("1.0.3");
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("降级后再升回来：已看过的版本不降回旧值，也不重复弹出", async () => {
    let savedSeen: string | undefined = "1.0.2";
    let saveCalls = 0;
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "get_settings") {
        return { language: "zh", whatsNewSeenVersion: savedSeen };
      }
      if (cmd === "save_settings") {
        saveCalls += 1;
        savedSeen = (args as { settings: Settings }).settings
          .whatsNewSeenVersion;
        return true;
      }
      return null;
    });

    const client = makeTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <MituanWhatsNewNotice
          entriesOverride={SAMPLE_ENTRIES}
          currentVersionOverride="1.0.1"
        />
      </QueryClientProvider>,
    );

    // 1. 降级到 1.0.1：不弹窗，不把已看版本改回 1.0.1
    await waitFor(() => {
      expect(
        invokeMock.mock.calls.some(([cmd]) => cmd === "get_settings"),
      ).toBe(true);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(saveCalls).toBe(0);
    expect(savedSeen).toBe("1.0.2");

    // 2. 重新升回 1.0.2：因为 1.0.2 已看过，仍不重复弹窗
    rerender(
      <QueryClientProvider client={client}>
        <MituanWhatsNewNotice
          entriesOverride={SAMPLE_ENTRIES}
          currentVersionOverride="1.0.2"
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(saveCalls).toBe(0);

    // 3. 继续升级到 1.0.4：只弹 1.0.2 之后的 1.0.4，不重复列出 1.0.2 / 1.0.1
    rerender(
      <QueryClientProvider client={client}>
        <MituanWhatsNewNotice
          entriesOverride={SAMPLE_ENTRIES}
          currentVersionOverride="1.0.4"
        />
      </QueryClientProvider>,
    );
    const dialog = await screen.findByRole("dialog");
    const headings = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(headings).toEqual(["v1.0.4"]);
  });

  it("米团账号页底部入口：显示「Mituan Switch vX.Y.Z · 近期更新」，点击打开同一弹窗并列出不超过当前版本的全部公告", async () => {
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <AccountSignedInView
          username="shen"
          pools={[]}
          busy={false}
          error={null}
          notice=""
          onSyncAllCards={vi.fn()}
          onApplyDefaults={vi.fn()}
          onReload={vi.fn()}
          onOpenLogout={vi.fn()}
          appVersionOverride="1.0.2"
          whatsNewEntriesOverride={SAMPLE_ENTRIES}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Mituan Switch v1.0.2")).toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "近期更新" });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "近期更新" }),
    ).toBeInTheDocument();

    // 列出 <= 1.0.2 的所有非空版本（1.0.2, 1.0.1, 1.0.0 先展开，0.9.5 和 0.9.0 折叠），不包含 > 1.0.2 的 1.0.4 / 1.0.5
    const visibleVersions = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(visibleVersions).toEqual(["v1.0.2", "v1.0.1", "v1.0.0"]);
    expect(dialog).not.toHaveTextContent("v1.0.4");
    expect(
      within(dialog).getByRole("button", { name: "还有 2 个更早的版本" }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent(`基于 CC Switch ${pkg.version}`);
  });
});
