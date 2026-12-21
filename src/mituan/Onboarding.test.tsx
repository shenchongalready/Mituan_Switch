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
import i18n, { ensureLocaleLoaded, i18nReady } from "@/i18n";
import { startOnboardingTour } from "@/lib/onboardingTour";
import { Usage } from "./Account";
import { AuthGate, resetGateReadyForTest } from "./AuthGate";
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
  localStorage.clear();
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset();
});

it("keeps custom providers after cards, drops authorization and targets both Mituan entries", () => {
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
  expect(screen.queryByText("欢迎使用 Mituan Switch")).toBeNull();
  act(() => startOnboardingTour());
  expect(screen.getByText("欢迎使用 Mituan Switch")).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  act(() => startOnboardingTour());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem(seen)).toBe("1");
  expect(ipc.mock.calls.every(([cmd]) => cmd === "mituan_account")).toBe(true);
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
  for (const lng of [
    "zh",
    "zh-TW",
    "de",
    "en",
    "ja",
    "ko",
    "ru",
    "tr",
  ] as const) {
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
