import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FirstRunNoticeDialog } from "@/components/FirstRunNoticeDialog";
import { AboutSection } from "@/components/settings/AboutSection";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UpdateProvider } from "@/contexts/UpdateContext";
import i18n, { ensureLocaleLoaded, i18nReady } from "@/i18n";
import { settingsApi } from "@/lib/api/settings";
import { getMituanWhatsNewEntries } from "./whatsNew";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
}));
vi.mock("@/mituan/AuthGate", () => ({ gateReady: () => Promise.resolve() }));

const repo = "https://github.com/shenchongalready/Mituan_Switch";
const ipc = vi.mocked(invoke);
const save = vi.fn();
let next: string | null;
let supported: boolean;

function Installer() {
  const [enabled, setEnabled] = useState(true);
  return (
    <TooltipProvider>
      <UpdateProvider>
        <AboutSection
          isPortable={false}
          autoUpdateEnabled={enabled}
          onAutoSave={async (patch) => {
            save(patch);
            setEnabled(patch.autoUpdateEnabled);
            return true;
          }}
        />
      </UpdateProvider>
    </TooltipProvider>
  );
}

beforeEach(async () => {
  await i18nReady;
  await ensureLocaleLoaded("zh");
  await i18n.changeLanguage("zh");
  next = null;
  supported = true;
  ipc.mockImplementation(async (command) => {
    if (command === "check_app_update_available") return next;
    if (command === "get_auto_update_status")
      return {
        supported,
        enabled: true,
        downloading: false,
        ready: null,
        routingInUse: false,
      };
    return null;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
});

function click(key: string) {
  fireEvent.click(screen.getByRole("button", { name: i18n.t(key) }));
}

it("links both star states and the website, keeping release notes local", async () => {
  render(<Installer />);
  expect(screen.getByText("Mituan Switch")).toBeVisible();
  expect(await screen.findByText(/v1\.0\.0/)).toBeVisible();
  expect(screen.getByText(i18n.t("settings.starPrompt"))).toHaveTextContent(
    "Mituan Switch",
  );
  click("settings.starOnGithub");
  click("common.close");
  click("settings.github");
  click("settings.officialWebsite");
  expect(
    screen.queryByText(i18n.t("settings.releaseNotes")),
  ).not.toBeInTheDocument();
  expect(
    ipc.mock.calls
      .filter(([name]) => name === "open_external")
      .map(([, args]) => args),
  ).toEqual([repo, repo, "https://token.ai6xer.cc"].map((url) => ({ url })));
  expect(screen.getByText(i18n.t("tutorial.open"))).toBeVisible();
});

it("reopens the tutorial from About without changing any settings", async () => {
  localStorage.setItem("mituan.onboarding.seen", "1");
  const before = vi.fn();
  render(
    <>
      <Installer />
      <FirstRunNoticeDialog onBeforeOpen={before} />
    </>,
  );
  await screen.findByText(/v1\.0\.0/);
  for (let count = 1; count <= 2; count++) {
    click("tutorial.open");
    expect(before).toHaveBeenCalledTimes(count);
    expect(screen.getByText("欢迎使用 Mituan Switch")).toBeVisible();
    click("tutorial.skip");
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  expect(save).not.toHaveBeenCalled();
  expect(ipc).not.toHaveBeenCalledWith("save_settings", expect.anything());
});

it("renders the four shipped Mituan entries in the recent updates dialog", async () => {
  render(<Installer />);
  await screen.findByText(/v1\.0\.0/);
  click("whatsNew.recentTitle");
  const dialog = within(await screen.findByRole("dialog"));
  const entry = getMituanWhatsNewEntries().find(
    (item) => item.version === "1.0.0",
  )!;
  expect(entry.items).toHaveLength(4);
  for (const item of entry.items)
    expect(dialog.getByText(item.text)).toBeVisible();
});

it("checks the native mirror command on startup and when clicking About", async () => {
  vi.useFakeTimers();
  render(<Installer />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  const checks = () =>
    ipc.mock.calls.filter(([name]) => name === "check_app_update_available");
  expect(checks()).toHaveLength(1);
  next = "1.0.1";
  await act(async () => {
    click("settings.checkForUpdates");
  });
  expect(checks()).toHaveLength(2);
  expect(
    screen.getByText(i18n.t("settings.updateTo", { version: next })),
  ).toBeVisible();
  expect(screen.getAllByText(i18n.t("whatsNew.recentTitle"))).toHaveLength(1);
  expect(ipc).not.toHaveBeenCalledWith("open_external", expect.anything());
});

it("persists both automatic download states and only downloads when re-enabled", async () => {
  render(<Installer />);
  const toggle = screen.getByRole("switch");
  await waitFor(() => expect(toggle).toBeChecked());
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(ipc).not.toHaveBeenCalledWith("download_app_update");
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  expect(save.mock.calls).toEqual([
    [{ autoUpdateEnabled: false }],
    [{ autoUpdateEnabled: true }],
  ]);
  expect(ipc).toHaveBeenCalledWith("download_app_update");
});

it("does not present portable controls or warnings in installer builds even before support is confirmed", async () => {
  supported = false;
  next = "1.0.1";
  render(<Installer />);
  await screen.findByText(/v1\.0\.0/);
  click("settings.checkForUpdates");
  await screen.findByText(i18n.t("settings.updateTo", { version: next }));
  expect(document.body).not.toHaveTextContent(/便携|CC Switch|ccswitch\.io/i);
});

it("requests the registered release page fallback on installation failure", async () => {
  next = "1.0.1";
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(settingsApi, "installUpdateAndRestart").mockRejectedValue(
    new Error("install failed"),
  );
  render(<Installer />);
  click("settings.checkForUpdates");
  fireEvent.click(
    await screen.findByText(i18n.t("settings.updateTo", { version: next })),
  );
  await waitFor(() => expect(ipc).toHaveBeenCalledWith("check_for_updates"));
});
