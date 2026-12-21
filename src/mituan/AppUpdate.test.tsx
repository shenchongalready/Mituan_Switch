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
import { TooltipProvider } from "@/components/ui/tooltip";
import { UpdateProvider } from "@/contexts/UpdateContext";
import i18n, { i18nReady } from "@/i18n";
import { settingsApi } from "@/lib/api/settings";
import { toast } from "@/lib/toast";
import type { AutoUpdateStatus, ReadyUpdate } from "@/lib/updater";
import { AccountSignedInView } from "./AccountSignedInView";
import { resetMituanUpdateStateForTest } from "./AccountUpdateControl";
import { AuthGate, OfflineBanner, resetGateReadyForTest } from "./AuthGate";
import * as whatsNewModule from "./whatsNew";
import { MITUAN_WHATS_NEW_SEEN_STORAGE_KEY } from "./whatsNew";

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

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setDecorations: vi.fn(async () => undefined),
  }),
}));

const legacyUpdateCheck = vi.hoisted(() => vi.fn());
vi.mock("@/lib/updater", () => ({
  checkForUpdate: legacyUpdateCheck,
  UPDATE_READY_EVENT: "app-update-ready",
}));

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderAccountWithUpdater(
  client = makeQueryClient(),
  extra?: React.ReactNode,
) {
  return render(
    <QueryClientProvider client={client}>
      <UpdateProvider>
        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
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
          {extra}
        </TooltipProvider>
      </UpdateProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  invokeMock.mockReset();
  legacyUpdateCheck.mockReset();
  getVersionMock.mockReset();
  getVersionMock.mockResolvedValue("1.0.0");
  eventListeners.clear();
  window.localStorage.removeItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY);
  window.localStorage.removeItem("ccswitch:autoUpdate:promptDismissedVersion");
  resetMituanUpdateStateForTest();
  resetGateReadyForTest();
});

describe("Mituan 账号页底部检查更新与升级公告链路", () => {
  it("正在检查期间按钮禁用防重入、离开页面再回来状态不乱，无更新时显示「已是最新版本」且不读写整份设置", async () => {
    const checkDeferred = createDeferred<string | null>();
    const getSettingsSpy = vi.spyOn(settingsApi, "get");
    const saveSettingsSpy = vi.spyOn(settingsApi, "save");

    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "get_auto_update_status") {
        return {
          supported: true,
          enabled: true,
          downloading: false,
          ready: null,
          routingInUse: false,
        } satisfies AutoUpdateStatus;
      }
      if (cmd === "check_app_update_available") {
        return await checkDeferred.promise;
      }
      return null;
    });

    const client = makeQueryClient();
    const view = renderAccountWithUpdater(client);

    const footer = await screen.findByText("Mituan Switch v1.0.0");
    const footerEl = footer.closest("[data-mituan-version-footer]")!;
    expect(footerEl).toBeTruthy();
    expect(footerEl.querySelectorAll("a").length).toBe(0);

    const checkBtn = within(footerEl as HTMLElement).getByRole("button", {
      name: "检查更新",
    });
    fireEvent.click(checkBtn);

    const checkingBtn = await within(footerEl as HTMLElement).findByRole(
      "button",
      { name: "正在检查" },
    );
    expect(checkingBtn).toBeDisabled();

    // 重复点击不应再次发起 check_app_update_available
    fireEvent.click(checkingBtn);
    expect(
      invokeMock.mock.calls.filter(
        ([cmd]) => cmd === "check_app_update_available",
      ),
    ).toHaveLength(1);

    // 模拟长达 20 秒等待期间离开账号页、切换到其他页后再切回账号页
    view.unmount();
    const remounted = renderAccountWithUpdater(client);
    const remountedFooter = remounted.container.querySelector(
      "[data-mituan-version-footer]",
    ) as HTMLElement;
    const stillCheckingBtn = within(remountedFooter).getByRole("button", {
      name: "正在检查",
    });
    expect(stillCheckingBtn).toBeDisabled();
    fireEvent.click(stillCheckingBtn);
    expect(
      invokeMock.mock.calls.filter(
        ([cmd]) => cmd === "check_app_update_available",
      ),
    ).toHaveLength(1);

    // 检查完成且无新版本
    await act(async () => {
      checkDeferred.resolve(null);
      await checkDeferred.promise;
    });

    expect(
      await within(remountedFooter).findByText("已是最新版本"),
    ).toBeInTheDocument();
    expect(
      within(remountedFooter).getByRole("button", { name: "检查更新" }),
    ).toBeEnabled();

    // 不调用上游前端 checkForUpdate，不读写整份 settings
    expect(legacyUpdateCheck).not.toHaveBeenCalled();
    expect(getSettingsSpy).not.toHaveBeenCalled();
    expect(saveSettingsSpy).not.toHaveBeenCalled();
    expect(
      invokeMock.mock.calls.some(
        ([cmd]) => cmd === "get_settings" || cmd === "save_settings",
      ),
    ).toBe(false);
  });

  it("检查到新版本后自动进入「正在下载 vX.Y.Z」，下载完成后展示「已下载完成」与「安装并重启」并复用安装命令", async () => {
    await i18nReady;
    const checkDeferred = createDeferred<string | null>();
    const downloadDeferred = createDeferred<ReadyUpdate | null>();
    let statusSnapshot: AutoUpdateStatus = {
      supported: true,
      enabled: true,
      downloading: false,
      ready: null,
      routingInUse: false,
    };

    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "get_auto_update_status") {
        return statusSnapshot;
      }
      if (cmd === "check_app_update_available") {
        return await checkDeferred.promise;
      }
      if (cmd === "download_app_update") {
        statusSnapshot = { ...statusSnapshot, downloading: true };
        return await downloadDeferred.promise;
      }
      if (cmd === "install_update_and_restart") {
        return true;
      }
      return null;
    });

    const client = makeQueryClient();
    const view = renderAccountWithUpdater(client, <AutoUpdatePrompt />);
    const footerEl = (await screen.findByText("Mituan Switch v1.0.0")).closest(
      "[data-mituan-version-footer]",
    ) as HTMLElement;

    fireEvent.click(within(footerEl).getByRole("button", { name: "检查更新" }));
    expect(
      await within(footerEl).findByRole("button", { name: "正在检查" }),
    ).toBeDisabled();

    await act(async () => {
      checkDeferred.resolve("1.0.1");
      await checkDeferred.promise;
    });

    const downloadingBtn = await within(footerEl).findByRole("button", {
      name: "正在下载 v1.0.1",
    });
    expect(downloadingBtn).toBeDisabled();

    // 下载期间切页再回来状态不乱
    view.unmount();
    const remounted = renderAccountWithUpdater(client, <AutoUpdatePrompt />);
    const remountedFooter = remounted.container.querySelector(
      "[data-mituan-version-footer]",
    ) as HTMLElement;
    expect(
      within(remountedFooter).getByRole("button", {
        name: "正在下载 v1.0.1",
      }),
    ).toBeDisabled();

    // 下载完成：后端推送 app-update-ready 并缓存 readyUpdate
    const ready: ReadyUpdate = { version: "1.0.1", notes: null };
    statusSnapshot = {
      ...statusSnapshot,
      downloading: false,
      ready,
    };
    await act(async () => {
      emitTauriEvent("app-update-ready", ready);
      downloadDeferred.resolve(ready);
      await downloadDeferred.promise;
    });

    expect(
      await within(remountedFooter).findByText("v1.0.1 已下载完成"),
    ).toBeInTheDocument();
    const footerInstallBtn = within(remountedFooter).getByRole("button", {
      name: "安装并重启",
    });
    expect(footerInstallBtn).toBeEnabled();

    // 同时恢复后的 AutoUpdatePrompt 也正常展示米团品牌文案
    expect(
      screen.getByText(i18n.t("autoUpdate.readyBody")),
    ).toBeInTheDocument();

    fireEvent.click(footerInstallBtn);
    await waitFor(() => {
      expect(
        invokeMock.mock.calls.filter(
          ([cmd]) => cmd === "install_update_and_restart",
        ),
      ).toHaveLength(1);
    });
    expect(legacyUpdateCheck).not.toHaveBeenCalled();
  });

  it("检查失败或下载失败时只显示「暂时无法检查更新」，不弹错误堆栈、不暴露原始异常", async () => {
    const toastErrorSpy = vi.spyOn(toast, "error");
    const rawStack =
      "Error: error sending request for url\n    at mituan::updater::check (updater.rs:33:17)";
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "get_auto_update_status") {
        return {
          supported: true,
          enabled: true,
          downloading: false,
          ready: null,
          routingInUse: false,
        } satisfies AutoUpdateStatus;
      }
      if (cmd === "check_app_update_available") {
        throw new Error(rawStack);
      }
      return null;
    });

    const { container } = renderAccountWithUpdater();
    const footerEl = (await screen.findByText("Mituan Switch v1.0.0")).closest(
      "[data-mituan-version-footer]",
    ) as HTMLElement;

    fireEvent.click(within(footerEl).getByRole("button", { name: "检查更新" }));

    expect(
      await within(footerEl).findByText("暂时无法检查更新"),
    ).toBeInTheDocument();
    expect(
      within(footerEl).getByRole("button", { name: "检查更新" }),
    ).toBeEnabled();
    expect(container.textContent).not.toContain("updater.rs");
    expect(container.textContent).not.toContain("error sending request");
    expect(toastErrorSpy).not.toHaveBeenCalled();

    // 重试时检查成功但下载失败，同样只展示「暂时无法检查更新」
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "get_auto_update_status") {
        return {
          supported: true,
          enabled: true,
          downloading: false,
          ready: null,
          routingInUse: false,
        } satisfies AutoUpdateStatus;
      }
      if (cmd === "check_app_update_available") {
        return "1.0.1";
      }
      if (cmd === "download_app_update") {
        throw new Error(
          "Signature verification failed\n  at app_update.rs:221",
        );
      }
      return null;
    });

    fireEvent.click(within(footerEl).getByRole("button", { name: "检查更新" }));
    expect(
      await within(footerEl).findByText("暂时无法检查更新"),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain("app_update.rs");
    expect(container.textContent).not.toContain("Signature verification");
    expect(toastErrorSpy).not.toHaveBeenCalled();
  });

  it("不支持自动安装（便携版）时只显示「有新版本 vX.Y.Z，请重新下载便携版」，不下载、无安装按钮、无外链", async () => {
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "get_auto_update_status") {
        return {
          supported: false,
          enabled: true,
          downloading: false,
          ready: null,
          routingInUse: false,
        } satisfies AutoUpdateStatus;
      }
      if (cmd === "check_app_update_available") {
        return "1.0.1";
      }
      return null;
    });

    renderAccountWithUpdater();
    const footerEl = (await screen.findByText("Mituan Switch v1.0.0")).closest(
      "[data-mituan-version-footer]",
    ) as HTMLElement;

    fireEvent.click(within(footerEl).getByRole("button", { name: "检查更新" }));

    expect(
      await within(footerEl).findByText("有新版本 v1.0.1，请重新下载便携版"),
    ).toBeInTheDocument();

    // 不出现下载、安装、检查按钮，也没有任何外链或跳转命令
    expect(
      within(footerEl).queryByRole("button", { name: /下载|安装|检查更新/ }),
    ).toBeNull();
    expect(footerEl.querySelectorAll("a")).toHaveLength(0);
    expect(
      invokeMock.mock.calls.some(
        ([cmd]) =>
          cmd === "download_app_update" ||
          cmd === "install_update_and_restart" ||
          cmd === "open_portable_update_download" ||
          cmd === "open_external" ||
          cmd === "check_for_updates",
      ),
    ).toBe(false);
  });

  it("更新安装并重启后，版本公告弹窗在新版本登录后正常弹出新版本内容", async () => {
    // 1. 当前版本 1.0.0 已登录，已读版本记为 1.0.0
    window.localStorage.setItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY, "1.0.0");
    getVersionMock.mockResolvedValue("1.0.0");

    let statusSnapshot: AutoUpdateStatus = {
      supported: true,
      enabled: true,
      downloading: false,
      ready: null,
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
      if (cmd === "check_app_update_available") {
        return "1.0.1";
      }
      if (cmd === "download_app_update") {
        const ready: ReadyUpdate = { version: "1.0.1", notes: null };
        statusSnapshot = { ...statusSnapshot, downloading: false, ready };
        emitTauriEvent("app-update-ready", ready);
        return ready;
      }
      if (cmd === "install_update_and_restart") {
        return true;
      }
      return null;
    });

    // 在 1.0.0 会话中执行：检查更新 -> 下载 1.0.1 -> 点击「安装并重启」
    const beforeRestart = render(
      <QueryClientProvider client={makeQueryClient()}>
        <UpdateProvider>
          <AuthGate>
            <OfflineBanner />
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
          </AuthGate>
        </UpdateProvider>
      </QueryClientProvider>,
    );

    const footerEl = (await screen.findByText("Mituan Switch v1.0.0")).closest(
      "[data-mituan-version-footer]",
    ) as HTMLElement;
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(within(footerEl).getByRole("button", { name: "检查更新" }));
    const installBtn = await within(footerEl).findByRole("button", {
      name: "安装并重启",
    });
    fireEvent.click(installBtn);

    await waitFor(() => {
      expect(
        invokeMock.mock.calls.filter(
          ([cmd]) => cmd === "install_update_and_restart",
        ),
      ).toHaveLength(1);
    });
    // 安装重启前不应提前覆盖已看版本
    expect(window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY)).toBe(
      "1.0.0",
    );

    // 2. 模拟进程重启进入 v1.0.1
    beforeRestart.unmount();
    resetMituanUpdateStateForTest();
    resetGateReadyForTest();
    statusSnapshot = {
      supported: true,
      enabled: true,
      downloading: false,
      ready: null,
      routingInUse: false,
    };
    getVersionMock.mockResolvedValue("1.0.1");
    vi.spyOn(whatsNewModule, "getMituanWhatsNewEntries").mockReturnValue([
      {
        version: "1.0.1",
        items: [
          { type: "new", text: "米团账号页底部支持检查更新与一键安装重启" },
        ],
      },
      ...whatsNewModule.getMituanWhatsNewEntries(),
    ]);

    render(
      <QueryClientProvider client={makeQueryClient()}>
        <UpdateProvider>
          <AuthGate>
            <OfflineBanner />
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
          </AuthGate>
        </UpdateProvider>
      </QueryClientProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("已更新到 v1.0.1")).toBeInTheDocument();
    expect(
      within(dialog).getByText("米团账号页底部支持检查更新与一键安装重启"),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "知道了" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(window.localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY)).toBe(
      "1.0.1",
    );
  });

  it("账号页底部各更新状态所有片段均带防折行样式，在 1000×650 与 900×600 下保持紧凑单行结构", async () => {
    const ready: ReadyUpdate = { version: "1.0.1", notes: null };
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "get_auto_update_status") {
        return {
          supported: true,
          enabled: true,
          downloading: false,
          ready,
          routingInUse: false,
        } satisfies AutoUpdateStatus;
      }
      return null;
    });

    for (const [width, height] of [
      [1000, 650],
      [900, 600],
    ] as const) {
      window.innerWidth = width;
      window.innerHeight = height;
      const { unmount } = renderAccountWithUpdater();
      await act(async () => {
        emitTauriEvent("app-update-ready", ready);
      });

      const footerEl = (
        await screen.findByText("Mituan Switch v1.0.0")
      ).closest("[data-mituan-version-footer]") as HTMLElement;
      expect(
        await within(footerEl).findByText("v1.0.1 已下载完成"),
      ).toBeInTheDocument();

      const interactiveAndTextItems = Array.from(footerEl.children).filter(
        (el) => el.getAttribute("aria-hidden") !== "true",
      );
      expect(interactiveAndTextItems.length).toBeGreaterThanOrEqual(4);
      for (const item of interactiveAndTextItems) {
        expect(item.className).toContain("whitespace-nowrap");
      }
      unmount();
    }
  });
});
