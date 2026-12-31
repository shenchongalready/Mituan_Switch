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
import { afterEach, describe, expect, it, vi } from "vitest";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { AutoUpdatePrompt } from "@/components/AutoUpdatePrompt";
import { UpdateProvider } from "@/contexts/UpdateContext";
import i18n, { i18nReady } from "@/i18n";
import { settingsApi } from "@/lib/api/settings";
import { useSettingsQuery } from "@/lib/query/settings";
import type { AutoUpdateStatus, ReadyUpdate } from "@/lib/updater";
import pkg from "../../package.json";
import { AccountSignedInView } from "./AccountSignedInView";
import { AuthGate, OfflineBanner, resetGateReadyForTest } from "./AuthGate";
import { MituanWhatsNewNotice } from "./MituanWhatsNewDialog";
import * as whatsNewModule from "./whatsNew";
import {
  CC_SWITCH_BASE_VERSION,
  MITUAN_WHATS_NEW_SEEN_STORAGE_KEY,
  WHATS_NEW_ITEM_TYPES,
  parseMituanWhatsNewEntry,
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

vi.mock("@/lib/updater", () => ({
  checkForUpdate: vi.fn(),
  UPDATE_READY_EVENT: "app-update-ready",
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setDecorations: vi.fn(async () => undefined),
  }),
}));

const RAW_WHATS_NEW_FILES = import.meta.glob<unknown>("./whats-new/*.json", {
  eager: true,
  import: "default",
});

const MAX_ITEMS = 4;
const MAX_TEXT_LENGTH = 40;
const MAX_RAW_CODEPOINTS = 80;
const FILE_NAME_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?\.json$/;
const HAN_CHAR_RE = /[\u4e00-\u9fff]/;
const URL_RE = /https?:\/\//i;

/** 按中文阅读口径计字数：连续英文词或文件名（如 Windows、VCRUNTIME140.dll）计 1 字，忽略半角空格 */
function countWhatsNewUnits(text: string): number {
  const collapsed = text.replace(/[A-Za-z0-9._-]+/g, "W").replace(/ /g, "");
  return [...collapsed].length;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 详细公告文件格式检查（条数、字数、类型、中文、无外链、文件名一致） */
function validateWhatsNewFile(path: string, data: unknown): string[] {
  const name = path.split("/").pop() ?? path;
  const problems: string[] = [];

  if (!FILE_NAME_RE.test(name)) {
    problems.push(`${name}: file name must be <version>.json`);
  }
  if (!isPlainObject(data)) {
    return [...problems, `${name}: must be a JSON object`];
  }
  for (const key of Object.keys(data)) {
    if (key !== "version" && key !== "items") {
      problems.push(`${name}: unexpected top-level field "${key}"`);
    }
  }
  if (typeof data.version !== "string" || `${data.version}.json` !== name) {
    problems.push(`${name}: "version" must match the file name`);
  }
  if (!Array.isArray(data.items)) {
    return [...problems, `${name}: "items" must be an array`];
  }
  if (data.items.length > MAX_ITEMS) {
    problems.push(
      `${name}: at most ${MAX_ITEMS} items (got ${data.items.length})`,
    );
  }

  data.items.forEach((item: unknown, index: number) => {
    const where = `${name} items[${index}]`;
    if (!isPlainObject(item)) {
      problems.push(`${where}: must be an object`);
      return;
    }
    for (const key of Object.keys(item)) {
      if (key !== "type" && key !== "text") {
        problems.push(`${where}: unexpected field "${key}"`);
      }
    }
    if (!(WHATS_NEW_ITEM_TYPES as readonly unknown[]).includes(item.type)) {
      problems.push(`${where}: unknown type "${String(item.type)}"`);
    }
    if (typeof item.text !== "string" || item.text.trim() === "") {
      problems.push(`${where}: missing "text"`);
      return;
    }
    const charCount = countWhatsNewUnits(item.text);
    const rawCount = [...item.text].length;
    if (charCount > MAX_TEXT_LENGTH || rawCount > MAX_RAW_CODEPOINTS) {
      problems.push(
        `${where}: "text" exceeds ${MAX_TEXT_LENGTH} characters (got ${charCount})`,
      );
    }
    if (!HAN_CHAR_RE.test(item.text)) {
      problems.push(`${where}: "text" must be written in Chinese`);
    }
    if (URL_RE.test(item.text)) {
      problems.push(`${where}: "text" must not contain external URLs`);
    }
  });

  return problems;
}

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
    items: [],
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
    items: [
      { type: "new", text: "首次登录后，自动为已安装的工具添加可用号池卡片" },
    ],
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  invokeMock.mockReset();
  getVersionMock.mockReset();
  getVersionMock.mockResolvedValue("1.0.0");
  eventListeners.clear();
  try {
    window.localStorage.removeItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY);
    window.localStorage.removeItem(
      "ccswitch:autoUpdate:promptDismissedVersion",
    );
  } catch {
    // ignore if test replaced localStorage
  }
  resetGateReadyForTest();
});

describe("Mituan 版本公告（WhatsNew）", () => {
  it("公告文件格式检查：仓库内所有 whats-new/*.json 合规，运行时最小判断自动跳过损坏条目", () => {
    const repoProblems = Object.entries(RAW_WHATS_NEW_FILES).flatMap(
      ([path, raw]) => validateWhatsNewFile(path, raw),
    );
    expect(repoProblems).toEqual([]);

    // 校验 1.0.0.json 四条定稿内容均已加载且句末无句号
    const v100 = whatsNewModule
      .getMituanWhatsNewEntries()
      .find((e) => e.version === "1.0.0");
    expect(v100?.items).toEqual([
      {
        type: "new",
        text: "首次登录后，自动为已安装的工具添加可用号池卡片",
      },
      {
        type: "new",
        text: "支持 Claude Code、Codex 等 13 款工具，侧栏按厂商分组",
      },
      {
        type: "new",
        text: "新增雷达页，可查看模型评测、速度、推理档位和重置预告",
      },
      {
        type: "new",
        text: "在米团账号页一键同步全部卡片，不切换正在用的卡片",
      },
    ]);

    // 校验 1.0.4.json 仅收录后端实测通过项，不含未证实的 Codex 修复或已关闭的授权中心切号
    const v104 = whatsNewModule
      .getMituanWhatsNewEntries()
      .find((e) => e.version === "1.0.4");
    expect(v104?.items).toEqual([
      {
        type: "new",
        text: "Claude Code 聚合模式可以给四个档位分别选模型",
      },
      {
        type: "new",
        text: "识别 OpenCode 桌面版，只装了桌面版也会显示在侧边栏",
      },
      {
        type: "improve",
        text: "Skills 页可以清理文件已经被删掉的记录",
      },
      {
        type: "fix",
        text: "其他应用全屏时，托盘面板可以正常打开（macOS）",
      },
    ]);
    for (const item of v104?.items ?? []) {
      expect(item.text).not.toMatch(/Codex|Antigravity/i);
    }

    // 校验 1.0.5.json 仅含 1 条 Windows VCRUNTIME140.dll 修复公告
    const v105 = whatsNewModule
      .getMituanWhatsNewEntries()
      .find((e) => e.version === "1.0.5");
    expect(v105?.items).toEqual([
      {
        type: "fix",
        text: "修复部分 Windows 电脑提示缺少 VCRUNTIME140.dll、打不开客户端",
      },
    ]);

    // 校验 1.0.7.json 4 条修复公告均为动词开头、句末无句号
    const v107 = whatsNewModule
      .getMituanWhatsNewEntries()
      .find((e) => e.version === "1.0.7");
    expect(v107?.items).toEqual([
      {
        type: "fix",
        text: "修复 Windows 应用内更新后工具显示为未安装",
      },
      {
        type: "fix",
        text: "修复 Codex 经路由调整推理强度不生效",
      },
      {
        type: "fix",
        text: "修复重启客户端后 Codex 首条请求报 401",
      },
      {
        type: "fix",
        text: "修复退出账号后 Codex 模型目录设置未恢复，重新登录后生效",
      },
    ]);
    for (const item of v107?.items ?? []) {
      expect(item.text).toMatch(/^修复/);
      expect(item.text).not.toMatch(/[。.]$/);
    }

    // 校验 1.0.8.json 四条定稿公告（含本机用量导出 Excel 与请求日志导出 CSV，不含 Codex 生图工具）
    const v108 = whatsNewModule
      .getMituanWhatsNewEntries()
      .find((e) => e.version === "1.0.8");
    expect(v108?.items).toEqual([
      {
        type: "new",
        text: "新增服务公告，可在「米团账号」页查看",
      },
      {
        type: "improve",
        text: "改为按本机时区显示时间，账本按天仍为北京时间",
      },
      {
        type: "fix",
        text: "修复 Windows 安装时更改目录未自动建立独立文件夹",
      },
      {
        type: "new",
        text: "新增本机用量统计导出 Excel，请求日志导出 CSV",
      },
    ]);
    for (const item of v108?.items ?? []) {
      expect(item.text).not.toMatch(/生图/);
    }

    const v109 = whatsNewModule
      .getMituanWhatsNewEntries()
      .find((e) => e.version === "1.0.9");
    expect(v109?.items).toEqual([
      {
        type: "new",
        text: "新增 Codex 对话生图和改图，使用米团 GPT 卡时默认可用",
      },
      {
        type: "new",
        text: "新增维护公告系统通知，后台每 10 分钟检查一次",
      },
      {
        type: "improve",
        text: "改为用红色数字显示未读公告条数",
      },
      {
        type: "fix",
        text: "修复网络异常时服务公告暂时消失",
      },
    ]);

    const v110 = whatsNewModule
      .getMituanWhatsNewEntries()
      .find((e) => e.version === "1.0.10");
    expect(v110?.items).toEqual([
      {
        type: "new",
        text: "新增米团 MiniMax 卡的 Codex 对话生图，路由和聚合下可用",
      },
      {
        type: "fix",
        text: "修复退出账号后 Codex 目录残留多余的模型目录文件",
      },
    ]);

    const v111 = whatsNewModule
      .getMituanWhatsNewEntries()
      .find((e) => e.version === "1.0.11");
    expect(v111?.items).toEqual([
      {
        type: "new",
        text: "新增 Windows 一键恢复会话，在会话管理里点恢复即可继续",
      },
      {
        type: "new",
        text: "新增自定义隐私过滤规则，可按关键词或正则表达式过滤",
      },
      {
        type: "fix",
        text: "修复数据库损坏后无法启动的问题，有备份时可按提示恢复",
      },
      {
        type: "improve",
        text: "改进应用页，可直接选择启用、仅隐藏或停用工具",
      },
    ]);

    // 超过 4 条、超过 40 字、未知 type、文件名与 version 不符、非中文、带外链均能检出
    expect(
      validateWhatsNewFile("x/1.0.2.json", {
        version: "1.0.2",
        items: Array.from({ length: 5 }, (_, idx) => ({
          type: "new",
          text: `第 ${idx + 1} 条改动说明`,
        })),
      }),
    ).toEqual(["1.0.2.json: at most 4 items (got 5)"]);

    expect(
      validateWhatsNewFile("x/1.0.3.json", {
        version: "1.0.9",
        items: [
          { type: "feature", text: "测".repeat(41) },
          { type: "new", text: "English only" },
          { type: "fix", text: "详见 https://ccswitch.io/zh/changelog" },
        ],
      }),
    ).toEqual([
      '1.0.3.json: "version" must match the file name',
      '1.0.3.json items[0]: unknown type "feature"',
      '1.0.3.json items[0]: "text" exceeds 40 characters (got 41)',
      '1.0.3.json items[1]: "text" must be written in Chinese',
      '1.0.3.json items[2]: "text" must not contain external URLs',
    ]);

    // 运行时最小校验：损坏结构返回 null，跳过该版而不抛错
    expect(parseMituanWhatsNewEntry(null)).toBeNull();
    expect(
      parseMituanWhatsNewEntry({
        version: "1.0.9",
        items: [{ type: "unknown", text: "坏条目" }],
      }),
    ).toBeNull();
  });

  it("全新安装首次登录：不弹窗、把当前版本写入米团本地存储，且完全不调用设置保存", async () => {
    const saveSpy = vi.spyOn(settingsApi, "save");
    getVersionMock.mockResolvedValue("1.0.0");
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") return { state: "signed_out" };
        if (action === "login")
          return { state: "signed_in", username: "member" };
        return [];
      }
      if (cmd === "get_settings") {
        return { language: "zh" };
      }
      return null;
    });

    function MainShell() {
      useSettingsQuery();
      return (
        <div data-testid="main-ui">
          <OfflineBanner />
          主界面
        </div>
      );
    }

    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <AuthGate>
          <MainShell />
        </AuthGate>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole("heading", { name: "登录米团账号" }),
    ).toBeInTheDocument();
    expect(
      window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY),
    ).toBeNull();

    fireEvent.change(screen.getByLabelText("账号"), {
      target: { value: "member" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

    expect(await screen.findByTestId("main-ui")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY),
      ).toBe("1.0.0");
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(saveSpy).not.toHaveBeenCalled();
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "save_settings")).toBe(
      false,
    );
  });

  it("上游设置里有 4.0.59 的旧 whatsNewSeenVersion 记录时，升级到 1.0.1 仍然正常弹出，且不读写设置接口", async () => {
    vi.spyOn(whatsNewModule, "getMituanWhatsNewEntries").mockReturnValue(
      SAMPLE_ENTRIES,
    );
    const saveSpy = vi.spyOn(settingsApi, "save");
    window.localStorage.setItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY, "1.0.0");
    getVersionMock.mockResolvedValue("1.0.1");

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") return { state: "signed_out" };
        if (action === "login")
          return { state: "signed_in", username: "member" };
        return [];
      }
      if (cmd === "get_settings") {
        // 上游设置中残留 4.0.59 记录
        return { language: "zh", whatsNewSeenVersion: "4.0.59" };
      }
      return null;
    });

    function MainShell() {
      useSettingsQuery();
      return (
        <div data-testid="main-ui">
          <OfflineBanner />
          主界面
        </div>
      );
    }

    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <AuthGate>
          <MainShell />
        </AuthGate>
      </QueryClientProvider>,
    );

    // 未登录停在登录页时不弹
    expect(
      await screen.findByRole("heading", { name: "登录米团账号" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();

    // 登录后进入主界面：不受上游 4.0.59 影响，照常弹出 1.0.1 公告
    fireEvent.change(screen.getByLabelText("账号"), {
      target: { value: "member" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "已更新到 v1.0.1" }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      "卡片同步结果页将未安装工具合并折叠到底部",
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "知道了" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY)).toBe(
      "1.0.1",
    );
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it("本地存储不可用（读失败、写失败或 localStorage 访问抛错）时：当作全新安装，不弹、不报错", async () => {
    vi.spyOn(whatsNewModule, "getMituanWhatsNewEntries").mockReturnValue(
      SAMPLE_ENTRIES,
    );
    getVersionMock.mockResolvedValue("1.0.1");
    const origDesc = Object.getOwnPropertyDescriptor(window, "localStorage");

    try {
      // 1) getItem 抛异常
      const brokenReadGet = vi.fn(() => {
        throw new Error("SecurityError: storage disabled");
      });
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        value: {
          getItem: brokenReadGet,
          setItem: vi.fn(),
          removeItem: vi.fn(),
        },
      });
      const view1 = render(
        <QueryClientProvider client={makeTestQueryClient()}>
          <MituanWhatsNewNotice />
        </QueryClientProvider>,
      );
      await waitFor(() => {
        expect(brokenReadGet).toHaveBeenCalled();
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      view1.unmount();

      // 2) 能读到旧版本 1.0.0，但 setItem 写入抛异常（只读/配额满）：不弹、不报错
      const brokenWriteSet = vi.fn(() => {
        throw new Error("QuotaExceededError");
      });
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        value: {
          getItem: vi.fn(() => "1.0.0"),
          setItem: brokenWriteSet,
          removeItem: vi.fn(),
        },
      });
      const view2 = render(
        <QueryClientProvider client={makeTestQueryClient()}>
          <MituanWhatsNewNotice />
        </QueryClientProvider>,
      );
      await waitFor(() => {
        expect(brokenWriteSet).toHaveBeenCalled();
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      view2.unmount();

      // 3) window.localStorage getter 本身抛异常
      const brokenGetter = vi.fn(() => {
        throw new Error("SecurityError");
      });
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get: brokenGetter,
      });
      const view3 = render(
        <QueryClientProvider client={makeTestQueryClient()}>
          <MituanWhatsNewNotice />
        </QueryClientProvider>,
      );
      await waitFor(() => {
        expect(brokenGetter).toHaveBeenCalled();
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      view3.unmount();
    } finally {
      if (origDesc) {
        Object.defineProperty(window, "localStorage", origDesc);
      }
    }
  });

  it("跨多版本升级：按新到旧列出有内容的版本、跳过空版本、超过 3 版折叠、无外链且底部显示 package.json 版本", async () => {
    vi.spyOn(whatsNewModule, "getMituanWhatsNewEntries").mockReturnValue(
      SAMPLE_ENTRIES,
    );
    window.localStorage.setItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY, "0.9.0");
    getVersionMock.mockResolvedValue("1.0.4");

    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <MituanWhatsNewNotice />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "已更新到 v1.0.4" }),
    ).toBeInTheDocument();

    const initialVersionHeadings = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(initialVersionHeadings).toEqual(["v1.0.4", "v1.0.2", "v1.0.1"]);
    expect(dialog).not.toHaveTextContent("v1.0.3");
    expect(dialog).not.toHaveTextContent("v1.0.5");
    expect(dialog).not.toHaveTextContent("v0.9.0");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "还有 2 个更早的版本" }),
    );
    expect(
      within(dialog)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["v1.0.4", "v1.0.2", "v1.0.1", "v1.0.0", "v0.9.5"]);

    expect(CC_SWITCH_BASE_VERSION).toBe(pkg.version);
    expect(dialog).toHaveTextContent(`基于 CC Switch ${pkg.version}`);
    expect(dialog.querySelectorAll("a")).toHaveLength(0);
    expect(dialog.textContent).not.toContain("ccswitch.io");
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent("知道了");

    fireEvent.click(buttons[0]);
    await waitFor(() => {
      expect(
        window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY),
      ).toBe("1.0.4");
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("空 items 版本升级不弹且静默推进版本；降级后再升回来不重复弹出", async () => {
    vi.spyOn(whatsNewModule, "getMituanWhatsNewEntries").mockReturnValue(
      SAMPLE_ENTRIES,
    );

    // 1) 1.0.2 -> 1.0.3（空 items）：不弹，静默推进到 1.0.3
    window.localStorage.setItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY, "1.0.2");
    getVersionMock.mockResolvedValue("1.0.3");
    const step1 = render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <MituanWhatsNewNotice />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(
        window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY),
      ).toBe("1.0.3");
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    step1.unmount();

    // 2) 降级到 1.0.1：不弹，已看版本保持 1.0.3 不后退
    getVersionMock.mockResolvedValue("1.0.1");
    const step2 = render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <MituanWhatsNewNotice />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(getVersionMock).toHaveBeenCalled();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY)).toBe(
      "1.0.3",
    );
    step2.unmount();

    // 3) 重新升回 1.0.2：已看过（<= 1.0.3），不重复弹
    getVersionMock.mockResolvedValue("1.0.2");
    const step3 = render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <MituanWhatsNewNotice />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(getVersionMock).toHaveBeenCalled();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    step3.unmount();

    // 4) 继续升到 1.0.4：只弹 1.0.4，不重复带出 1.0.2
    getVersionMock.mockResolvedValue("1.0.4");
    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <MituanWhatsNewNotice />
      </QueryClientProvider>,
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["v1.0.4"]);
  });

  it("米团账号页底部「Mituan Switch v1.0.0 · 近期更新」点开展示定稿 1.0.0 四条公告", async () => {
    getVersionMock.mockResolvedValue("1.0.0");
    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <AccountSignedInView
          username="member"
          pools={[]}
          busy={false}
          error={null}
          notice=""
          onSyncAllCards={vi.fn()}
          onApplyDefaults={vi.fn()}
          onReload={vi.fn()}
          onOpenLogout={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Mituan Switch v1.0.0")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "近期更新" }));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "近期更新" }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      "首次登录后，自动为已安装的工具添加可用号池卡片",
    );
    expect(dialog).toHaveTextContent(
      "支持 Claude Code、Codex 等 13 款工具，侧栏按厂商分组",
    );
    expect(dialog).toHaveTextContent(
      "新增雷达页，可查看模型评测、速度、推理档位和重置预告",
    );
    expect(dialog).toHaveTextContent(
      "在米团账号页一键同步全部卡片，不切换正在用的卡片",
    );
    expect(dialog).toHaveTextContent(`基于 CC Switch ${pkg.version}`);
  });

  it("更新安装并重启后，版本公告弹窗在新版本登录后正常弹出新版本内容", async () => {
    await i18nReady;
    // 1) 当前运行 1.0.0，已读版本记录为 1.0.0
    window.localStorage.setItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY, "1.0.0");
    getVersionMock.mockResolvedValue("1.0.0");

    const ready: ReadyUpdate = { version: "1.0.1", notes: null };
    let statusSnapshot: AutoUpdateStatus = {
      supported: true,
      enabled: true,
      downloading: false,
      ready,
      routingInUse: false,
    };

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "mituan_account") {
        const action = (args as { action?: string } | undefined)?.action;
        if (action === "restore") {
          return { state: "signed_in", username: "member" };
        }
        return [];
      }
      if (cmd === "get_auto_update_status") {
        return statusSnapshot;
      }
      if (cmd === "install_update_and_restart") {
        return true;
      }
      return null;
    });

    const beforeRestart = render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <UpdateProvider>
          <AuthGate>
            <OfflineBanner />
            <AutoUpdatePrompt />
          </AuthGate>
        </UpdateProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      emitTauriEvent("app-update-ready", ready);
    });
    expect(
      await screen.findByText(i18n.t("autoUpdate.readyBody")),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: i18n.t("autoUpdate.installNow") }),
    );
    await waitFor(() => {
      expect(
        invokeMock.mock.calls.filter(
          ([cmd]) => cmd === "install_update_and_restart",
        ),
      ).toHaveLength(1);
    });
    // 安装重启前不应提前改写已看版本记录
    expect(window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY)).toBe(
      "1.0.0",
    );

    // 2) 模拟进程重启进入 v1.0.1
    beforeRestart.unmount();
    resetGateReadyForTest();
    statusSnapshot = {
      supported: true,
      enabled: true,
      downloading: false,
      ready: null,
      routingInUse: false,
    };
    getVersionMock.mockResolvedValue("1.0.1");
    const shipped = whatsNewModule
      .getMituanWhatsNewEntries()
      .find((entry) => entry.version === "1.0.1")!;
    expect(shipped.items).toHaveLength(4);

    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <UpdateProvider>
          <AuthGate>
            <OfflineBanner />
            <AutoUpdatePrompt />
          </AuthGate>
        </UpdateProvider>
      </QueryClientProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("已更新到 v1.0.1")).toBeInTheDocument();
    for (const item of shipped.items) {
      expect(within(dialog).getByText(item.text)).toBeInTheDocument();
    }

    fireEvent.click(within(dialog).getByRole("button", { name: "知道了" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY)).toBe(
      "1.0.1",
    );
  });
});
