import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { FirstRunNoticeDialog } from "@/components/FirstRunNoticeDialog";
import { TOUR_STEPS } from "@/components/OnboardingTour";
import { ProviderCard } from "@/components/providers/ProviderCard";
import { ProviderEmptyState } from "@/components/providers/ProviderEmptyState";
import i18n, { ensureLocaleLoaded, i18nReady } from "@/i18n";
import { LANGUAGES } from "@/i18n/languages";
import { startOnboardingTour } from "@/lib/onboardingTour";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Account, Usage } from "./Account";
import { AuthGate, OfflineBanner, resetGateReadyForTest } from "./AuthGate";
import { resetOnboardingSeenForTest } from "./onboarding";
import { MITUAN_WHATS_NEW_SEEN_STORAGE_KEY } from "./whatsNew";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
}));

beforeEach(async () => {
  await i18nReady;
  await ensureLocaleLoaded("zh");
  await i18n.changeLanguage("zh");
});

afterEach(() => {
  cleanup();
  resetGateReadyForTest();
  resetOnboardingSeenForTest();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset();
});

it("keeps custom providers after cards, drops authorization and targets both Mituan entries", () => {
  expect(TOUR_STEPS).toHaveLength(11);
  expect(TOUR_STEPS.every((s) => s.choice === undefined)).toBe(true);
  expect(TOUR_STEPS.map((s) => s.id)).toEqual([
    "welcome",
    "apps",
    "providers",
    "add",
    "modes",
    "account",
    "radar",
    "shared",
    "appsPage",
    "usage",
    "more",
  ]);
  expect(TOUR_STEPS.map((s) => s.page).filter(Boolean)).toEqual([
    "apps",
    "usage",
  ]);
  expect(TOUR_STEPS[3].targets[0].groups).toEqual([["add-provider"]]);
  expect(TOUR_STEPS[5].targets[0].groups).toEqual([["nav-auth"]]);
  expect(TOUR_STEPS[6].targets[0].groups).toEqual([["nav-radar"]]);
});

it("only accepts a request after the login result closes, then skips repeat requests", async () => {
  const seen = "mituan.onboarding.seen";
  const client = new QueryClient();
  const ipc = vi.mocked(invoke);
  ipc.mockResolvedValueOnce({ state: "signed_out" }).mockResolvedValueOnce({
    state: "signed_in",
    username: "demo",
    setup: ["配置已准备好"],
  });
  render(
    <QueryClientProvider client={client}>
      <AuthGate>
        <FirstRunNoticeDialog />
      </AuthGate>
    </QueryClientProvider>,
  );
  await screen.findByPlaceholderText("用户名或邮箱");
  act(() => startOnboardingTour());
  expect(localStorage.getItem(seen)).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("用户名或邮箱"), {
    target: { value: "demo" },
  });
  fireEvent.change(screen.getByPlaceholderText("密码"), {
    target: { value: "example" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));
  const finish = await screen.findByRole("button", { name: "完成" });
  act(() => startOnboardingTour());
  expect(localStorage.getItem(seen)).toBeNull();
  fireEvent.click(finish);
  expect(await screen.findByText("欢迎使用 Mituan Switch")).toBeVisible();
  expect(localStorage.getItem(seen)).toBe("1");
  fireEvent.keyDown(window, { key: "Escape" });
  act(() => startOnboardingTour());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem(seen)).toBe("1");
  expect(ipc.mock.calls.every(([cmd]) => cmd === "mituan_account")).toBe(true);
});

it("does not trigger onboarding tour when locked/unauthenticated or when restoring an already signed-in session", async () => {
  const seen = "mituan.onboarding.seen";
  const ipc = vi.mocked(invoke);

  for (const lockedSession of [
    { state: "signed_out" as const },
    { state: "expired" as const, username: "member" },
    { state: "account_disabled" as const, username: "member" },
  ]) {
    ipc.mockResolvedValueOnce(lockedSession);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthGate>
          <FirstRunNoticeDialog />
        </AuthGate>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading");
    expect(screen.queryByText("欢迎使用 Mituan Switch")).toBeNull();
    expect(localStorage.getItem(seen)).toBeNull();
    view.unmount();
    resetGateReadyForTest();
  }

  // 直接恢复已登录会话（非首次登录结果页关闭）同样不自动弹引导
  ipc.mockResolvedValueOnce({ state: "signed_in", username: "member" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthGate>
        <div data-testid="restored-main">主界面</div>
        <FirstRunNoticeDialog />
      </AuthGate>
    </QueryClientProvider>,
  );
  expect(await screen.findByTestId("restored-main")).toBeInTheDocument();
  expect(screen.queryByText("欢迎使用 Mituan Switch")).toBeNull();
  expect(localStorage.getItem(seen)).toBeNull();
});

it("triggers onboarding once on first-login result close and does not trigger again on re-login", async () => {
  const seen = "mituan.onboarding.seen";
  const ipc = vi.mocked(invoke);
  const autoSetupReport = {
    enabled: [
      {
        app: "codex" as const,
        pool_title: "GPT",
        pool_type: "gpt",
        plan_id: "10",
        model: "gpt-6.2-sol",
        restart_required: true,
      },
    ],
    skipped: [],
    conflicts: [],
  };

  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "mituan_account") {
      const action = (args as { action?: string } | undefined)?.action;
      if (action === "restore") return { state: "signed_out" };
      if (action === "login") {
        return {
          state: "signed_in",
          username: "member",
          auto_setup: autoSetupReport,
        };
      }
      if (action === "pools") return [];
      if (action === "logout") return { remote: "confirmed" };
    }
    return null;
  });

  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        <AuthGate>
          <OfflineBanner />
          <Account />
          <FirstRunNoticeDialog />
        </AuthGate>
      </TooltipProvider>
    </QueryClientProvider>,
  );

  // 1) 首次登录 -> 结果页 -> 点击「完成」后引导弹出一次
  await screen.findByPlaceholderText("用户名或邮箱");
  fireEvent.change(screen.getByPlaceholderText("用户名或邮箱"), {
    target: { value: "member" },
  });
  fireEvent.change(screen.getByPlaceholderText("密码"), {
    target: { value: "secret" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

  const finishFirst = await screen.findByRole("button", { name: "完成" });
  expect(screen.queryByText("欢迎使用 Mituan Switch")).toBeNull();
  fireEvent.click(finishFirst);

  expect(await screen.findByText("欢迎使用 Mituan Switch")).toBeVisible();
  expect(localStorage.getItem(seen)).toBe("1");

  // 关闭引导后无其他弹窗跟出来
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();

  // 2) 退出账号后重新登录 -> 再次出现结果页 -> 点击「完成」后不再弹引导
  fireEvent.click(await screen.findByRole("button", { name: "退出米团账号" }));
  const logoutDialog = await screen.findByRole("dialog");
  fireEvent.click(
    Array.from(logoutDialog.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("确认退出"),
    )!,
  );

  await screen.findByPlaceholderText("用户名或邮箱");
  fireEvent.change(screen.getByPlaceholderText("用户名或邮箱"), {
    target: { value: "member" },
  });
  fireEvent.change(screen.getByPlaceholderText("密码"), {
    target: { value: "secret" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录米团" }));

  const finishSecond = await screen.findByRole("button", { name: "完成" });
  fireEvent.click(finishSecond);

  expect(
    await screen.findByRole("button", { name: "退出米团账号" }),
  ).toBeVisible();
  expect(screen.queryByText("欢迎使用 Mituan Switch")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("does not trigger onboarding when closing manual sync or apply-defaults result view on Account page", async () => {
  const seen = "mituan.onboarding.seen";
  const tourSpy = vi.fn();
  window.addEventListener("cc-switch:onboarding-tour-start", tourSpy);

  const ipc = vi.mocked(invoke);
  const samplePool = {
    plan_id: "10",
    pool_type: "gpt",
    authorized: true,
    title: "主力开发池",
    status: "active",
    total_quota: 250_000_000,
    used_quota: 60_000_000,
    allowed_models: ["gpt-6.2-sol"],
  };
  const syncReport = {
    enabled: [],
    updated: [
      {
        app: "codex" as const,
        pool_title: "主力开发池",
        pool_type: "gpt",
        plan_id: "10",
        model: "gpt-6.2-sol",
        status: "updated" as const,
        restart_required: false,
      },
    ],
    skipped: [],
    conflicts: [],
  };

  ipc.mockImplementation(async (cmd, args) => {
    if (cmd === "mituan_account") {
      const action = (args as { action?: string } | undefined)?.action;
      if (action === "restore")
        return { state: "signed_in", username: "member" };
      if (action === "pools") return [samplePool];
      if (action === "sync_cards" || action === "apply_defaults") {
        return { auto_setup: syncReport };
      }
    }
    return null;
  });

  try {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
          <AuthGate>
            <Account />
            <FirstRunNoticeDialog />
          </AuthGate>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    // 1) 手动点「同步全部卡片」并关闭结果页：不触发引导
    fireEvent.click(
      await screen.findByRole("button", { name: "同步全部卡片" }),
    );
    const backFromSync = await screen.findByRole("button", {
      name: /返回米团账号/,
    });
    fireEvent.click(backFromSync);
    expect(
      await screen.findByRole("button", { name: "同步全部卡片" }),
    ).toBeVisible();
    expect(tourSpy).not.toHaveBeenCalled();
    expect(screen.queryByText("欢迎使用 Mituan Switch")).toBeNull();
    expect(localStorage.getItem(seen)).toBeNull();

    // 2) 手动点「启用默认配置」并关闭结果页：同样不触发引导
    fireEvent.click(screen.getByRole("button", { name: "启用默认配置" }));
    const backFromDefaults = await screen.findByRole("button", {
      name: "完成，进入米团账号",
    });
    fireEvent.click(backFromDefaults);
    expect(
      await screen.findByRole("button", { name: "同步全部卡片" }),
    ).toBeVisible();
    expect(tourSpy).not.toHaveBeenCalled();
    expect(screen.queryByText("欢迎使用 Mituan Switch")).toBeNull();
    expect(localStorage.getItem(seen)).toBeNull();
  } finally {
    window.removeEventListener("cc-switch:onboarding-tour-start", tourSpy);
  }
});

it("walks the complete tour on a parent post-login request without queuing an announcement", () => {
  const navigate = vi.fn();
  const targets = ["mode-tabs", "nav-auth", "nav-radar"];
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const index = targets.indexOf(this.dataset.tour ?? "");
      return index === -1
        ? new DOMRect()
        : new DOMRect(20, 80 + index * 60, 120, 28);
    },
  );
  function ResultClosed() {
    useEffect(() => startOnboardingTour(), []);
    return (
      <>
        {targets.map((id) => (
          <button key={id} data-tour={id} />
        ))}
        <FirstRunNoticeDialog onNavigatePage={navigate} />
      </>
    );
  }
  localStorage.setItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY, "0.9.0");
  const view = render(<ResultClosed />);
  for (let i = 0; i < TOUR_STEPS.length; i++) {
    expect(screen.getByText(i18n.t(TOUR_STEPS[i].titleKey))).toBeVisible();
    expect(screen.queryByText("授权中心")).toBeNull();
    expect(screen.queryByText("管理哪些应用")).toBeNull();
    expect(screen.queryByText("开启哪些功能")).toBeNull();
    expect(screen.queryByText("保存并开始使用")).toBeNull();
    if (i === 3) expect(screen.getByText(/自己的服务商/)).toBeVisible();
    if (i === 4) expect(screen.getByText(/Grok Build 需手动/)).toBeVisible();
    if (i === 5 || i === 6) {
      const spot = screen.getByTestId("tour-spotlight");
      const y = 80 + (i - 4) * 60;
      expect(parseFloat(spot.style.top)).toBeLessThanOrEqual(y);
      expect(
        parseFloat(spot.style.top) + parseFloat(spot.style.height),
      ).toBeGreaterThanOrEqual(y + 28);
    }
    fireEvent.keyDown(window, { key: "ArrowRight" });
  }
  expect(navigate.mock.calls.flat()).toEqual(["apps", "usage", "providers"]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY)).toBe("0.9.0");
  expect(invoke).not.toHaveBeenCalled();
  view.unmount();
  render(<ResultClosed />);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("retains translated controls and original shared steps while providing Chinese Mituan copy", async () => {
  for (const { id: lng } of LANGUAGES) {
    await ensureLocaleLoaded(lng);
    const t = i18n.getFixedT(lng);
    for (const step of TOUR_STEPS) {
      for (const key of [step.titleKey, ...step.bodyKeys, step.calloutKey]) {
        if (key) expect(t(key)).not.toBe(key);
      }
    }
    const original = await import(`../i18n/locales/${lng}.json`);
    expect(t(TOUR_STEPS[4].titleKey)).toBe(
      lng === "zh" ? "连接模式" : original.default.tutorial.modes.title,
    );
    expect(t(TOUR_STEPS[7].titleKey)).toBe(
      lng === "zh"
        ? "共享配置、插件与会话"
        : original.default.tutorial.shared.title,
    );
    expect(t("mituanTour.account")).toContain("同步全部卡片");
    expect(t("mituanTour.noModes")).toContain(t("tutorial.modes.unavailable"));
    expect(t("mituanTour.noModes")).toContain("MiniMax");
    expect(t("tutorial.next")).not.toBe("tutorial.next");
    expect(t("firstRunNotice.title")).not.toContain("CC Switch");
  }
});

it("shows local usage controls during the walkthrough without requesting ledger data", () => {
  render(<Usage initialView="local">本机筛选栏</Usage>);
  expect(screen.getByText("本机筛选栏")).toBeVisible();
  expect(screen.getByText(/实际扣费请看米团账本/)).toBeVisible();
  expect(invoke).not.toHaveBeenCalled();
});

it("explains hidden-by-default uninstalled tools in step 9 (appsPage) and avoids promotional buzzwords across Chinese tour steps", async () => {
  await ensureLocaleLoaded("zh");
  const t = i18n.getFixedT("zh");
  const step9 = TOUR_STEPS[8];
  expect(step9.id).toBe("appsPage");
  expect(t(step9.titleKey)).toBe("管理应用与侧栏");
  expect(t(step9.bodyKeys[0])).toContain(
    `没安装的工具默认在侧栏隐藏，把状态从「${t("appsPage.stateHidden")}」改为「${t("appsPage.stateEnabled")}」即可显示`,
  );
  expect(t(step9.bodyKeys[0])).toContain("一款都没检测到时，会先全部显示。");
  expect(t(step9.bodyKeys[0])).toContain(
    `选「${t("appsPage.stateDisabled")}」后，登录和同步都会跳过这款工具。`,
  );

  for (const step of TOUR_STEPS) {
    const targetKeys = step.targets.flatMap((target) => [
      ...(target.bodyKeys ?? []),
      target.calloutKey ?? undefined,
    ]);
    for (const key of [
      step.titleKey,
      ...step.bodyKeys,
      step.calloutKey,
      step.missingCalloutKey,
      ...targetKeys,
    ]) {
      if (!key) continue;
      const text = t(key);
      expect(text).not.toMatch(/一键|轻松|随时|集中管理|为你|帮助你/);
    }
  }
});

it("replaces gear icon wording with settings icon in step 10 (usage) callout across Simplified and Traditional Chinese", async () => {
  await ensureLocaleLoaded("zh");
  await ensureLocaleLoaded("zh-TW");
  const tZh = i18n.getFixedT("zh");
  const tZhTw = i18n.getFixedT("zh-TW");
  const step10 = TOUR_STEPS[9];
  expect(step10.id).toBe("usage");
  expect(step10.calloutKey).toBeTruthy();

  const zhCallout = tZh(step10.calloutKey!);
  expect(zhCallout).not.toContain("齿轮");
  expect(zhCallout).toContain("设置图标");

  const zhTwCallout = tZhTw(step10.calloutKey!);
  expect(zhTwCallout).not.toContain("齒輪");
  expect(zhTwCallout).toContain("設定圖示");
});

it("spotlights the Mituan card on step 3 when an official card precedes it, falls back to the first card without Mituan cards, and spotlights the empty state when empty", async () => {
  expect(TOUR_STEPS).toHaveLength(11);
  // SPOT_PADDING = 6 in OnboardingTour.tsx
  const padRect = (x: number, y: number, w: number, h: number) => ({
    top: `${y - 6}px`,
    left: `${x - 6}px`,
    width: `${w + 12}px`,
    height: `${h + 12}px`,
  });

  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (
        this.dataset.tour === "provider-card" ||
        this.dataset.tour === "mituan-card"
      ) {
        const allCards = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-tour="provider-card"], [data-tour="mituan-card"]',
          ),
        );
        const cardIndex = allCards.indexOf(this);
        if (cardIndex !== -1) {
          return new DOMRect(260, 120 + cardIndex * 100, 680, 68);
        }
      }
      if (this.dataset.tour === "provider-empty") {
        return new DOMRect(310, 180, 480, 220);
      }
      return new DOMRect();
    },
  );

  // 1) 官方卡在前（y=120）、米团卡在后（y=220）：亮框落到米团卡片位置
  const officialFirstView = render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        <ProviderCard
          appId="claude"
          provider={{
            id: "claude-official",
            name: "Claude Official",
            category: "official",
            websiteUrl: "https://www.anthropic.com/claude-code",
            settingsConfig: { env: {} },
          }}
          isCurrent
          presentation={{
            tone: "direct",
            status: { label: "使用中", dot: "direct" },
            chips: [{ key: "official", label: "官方", tone: "outline" }],
            buttons: [],
          }}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onOpenWebsite={vi.fn()}
        />
        <ProviderCard
          appId="claude"
          provider={{
            id: "mituan-device-4-claude-gpt-10",
            name: "米团 · GPT",
            settingsConfig: {
              env: {
                ANTHROPIC_BASE_URL: "https://gateway.mituan.example",
                ANTHROPIC_AUTH_TOKEN: "demo",
              },
            },
          }}
          isCurrent={false}
          presentation={{
            chips: [],
            buttons: [{ key: "switch", label: "切换", onClick: vi.fn() }],
          }}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onOpenWebsite={vi.fn()}
        />
        <FirstRunNoticeDialog />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  expect(document.querySelectorAll('[data-tour="provider-card"]')).toHaveLength(
    1,
  );
  expect(document.querySelectorAll('[data-tour="mituan-card"]')).toHaveLength(
    1,
  );

  act(() => startOnboardingTour());
  fireEvent.keyDown(window, { key: "ArrowRight" });
  fireEvent.keyDown(window, { key: "ArrowRight" });

  expect(await screen.findByText("切换与管理卡片")).toBeVisible();
  const mituanSpot = screen.getByTestId("tour-spotlight");
  expect({
    top: mituanSpot.style.top,
    left: mituanSpot.style.left,
    width: mituanSpot.style.width,
    height: mituanSpot.style.height,
  }).toEqual(padRect(260, 220, 680, 68));
  expect(
    screen.getByText(
      "每张米团卡片对应一个号池。有「切换」按钮时，点它写入配置，重开工具后生效。可同时接入多家供应商的工具，还要在工具里选择模型。",
    ),
  ).toBeVisible();
  expect(screen.getByText("米团卡片由账号同步，不能手动编辑。")).toBeVisible();
  expect(screen.queryByText(/当前工具还没有米团卡片/)).toBeNull();

  officialFirstView.unmount();
  resetOnboardingSeenForTest();
  localStorage.clear();

  // 2) 没有米团卡片（两张普通卡片：第一张 y=120，第二张 y=220）：亮框落到第一张卡片位置
  const noMituanView = render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        <ProviderCard
          appId="claude"
          provider={{
            id: "claude-official",
            name: "Claude Official",
            category: "official",
            websiteUrl: "https://www.anthropic.com/claude-code",
            settingsConfig: { env: {} },
          }}
          isCurrent={false}
          presentation={{
            chips: [{ key: "official", label: "官方", tone: "outline" }],
            buttons: [{ key: "switch", label: "切换", onClick: vi.fn() }],
          }}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onOpenWebsite={vi.fn()}
        />
        <ProviderCard
          appId="claude"
          provider={{
            id: "custom-relay",
            name: "Custom Relay",
            websiteUrl: "https://relay.example.com",
            settingsConfig: { env: {} },
          }}
          isCurrent={false}
          presentation={{
            chips: [],
            buttons: [{ key: "switch", label: "切换", onClick: vi.fn() }],
          }}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onOpenWebsite={vi.fn()}
        />
        <FirstRunNoticeDialog />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  expect(document.querySelectorAll('[data-tour="provider-card"]')).toHaveLength(
    2,
  );
  expect(document.querySelectorAll('[data-tour="mituan-card"]')).toHaveLength(
    0,
  );

  act(() => startOnboardingTour());
  fireEvent.keyDown(window, { key: "ArrowRight" });
  fireEvent.keyDown(window, { key: "ArrowRight" });

  expect(await screen.findByText("切换与管理卡片")).toBeVisible();
  const firstCardSpot = screen.getByTestId("tour-spotlight");
  expect({
    top: firstCardSpot.style.top,
    left: firstCardSpot.style.left,
    width: firstCardSpot.style.width,
    height: firstCardSpot.style.height,
  }).toEqual(padRect(260, 120, 680, 68));
  expect(
    screen.getByText(
      "当前工具还没有米团卡片，这里显示的是预置的官方或原有卡片。装好工具后，到「米团账号」点「同步全部卡片」，米团卡片就会出现在这里，切换后重开工具生效。",
    ),
  ).toBeVisible();
  expect(screen.queryByText(/每张米团卡片对应一个号池/)).toBeNull();
  expect(screen.queryByText("米团卡片由账号同步，不能手动编辑。")).toBeNull();

  noMituanView.unmount();
  resetOnboardingSeenForTest();
  localStorage.clear();

  // 3) 空列表：亮框圈住空状态（provider-empty）
  const emptyListView = render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        <ProviderEmptyState appId="claude" />
        <FirstRunNoticeDialog />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  act(() => startOnboardingTour());
  fireEvent.keyDown(window, { key: "ArrowRight" });
  fireEvent.keyDown(window, { key: "ArrowRight" });

  expect(await screen.findByText("切换与管理卡片")).toBeVisible();
  const emptySpot = screen.getByTestId("tour-spotlight");
  expect({
    top: emptySpot.style.top,
    left: emptySpot.style.left,
    width: emptySpot.style.width,
    height: emptySpot.style.height,
  }).toEqual(padRect(310, 180, 480, 220));
  expect(
    screen.getByText(
      "当前工具还没有卡片。装好工具后，到「米团账号」点「同步全部卡片」，米团卡片就会出现在这里。",
    ),
  ).toBeVisible();
  expect(screen.queryByText(/每张米团卡片对应一个号池/)).toBeNull();
  expect(screen.queryByText(/当前工具还没有米团卡片/)).toBeNull();
  expect(screen.queryByText("米团卡片由账号同步，不能手动编辑。")).toBeNull();

  emptyListView.unmount();
});
