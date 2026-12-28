import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolVersion } from "@/components/apps/useToolManagement";
import type { ToolInstallationReport } from "@/lib/api/settings";
import { createTestQueryClient } from "../utils/testQueryClient";

const api = vi.hoisted(() => ({
  getToolVersions: vi.fn(),
  listToolInstallations: vi.fn(),
  probeToolInstallations: vi.fn(),
  runToolLifecycleAction: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ settingsApi: api }));
vi.mock("@/lib/toast", () => ({
  toast: { info: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function version(name: string, found = true): ToolVersion {
  return {
    name,
    version: found ? "1.0.0" : null,
    latest_version: "1.0.0",
    error: found ? null : "not installed or not executable",
    installed_but_broken: false,
    env_type: "windows",
    wsl_distro: null,
    update_blocked_by_node: null,
  };
}

function installationReport(
  overrides: Partial<ToolInstallationReport> = {},
): ToolInstallationReport {
  return {
    tool: "codex",
    installs: [
      {
        path: "E:/tools/codex.exe",
        version: "1.0.0",
        runnable: true,
        error: null,
        source: "system",
        is_path_default: true,
      },
    ],
    is_conflict: false,
    needs_confirmation: false,
    command: "npm install -g @openai/codex",
    anchored: true,
    unmanaged: false,
    ...overrides,
  };
}

async function mountTools() {
  const { useToolManagement } = await import(
    "@/components/apps/useToolManagement"
  );
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  const view = renderHook(() => useToolManagement(), { wrapper });
  await act(async () => {});
  return view;
}

async function advance(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

// MITUAN: exercise retry and recovery with the tools available in this build.
describe("tool detection recovery", () => {
  let toolCount: number;

  beforeEach(async () => {
    vi.resetModules();
    const { TOOL_NAMES } = await import("@/components/apps/useToolManagement");
    toolCount = TOOL_NAMES.length;
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-16T12:00:00Z"));
    api.getToolVersions
      .mockReset()
      .mockImplementation(async (names: string[]) =>
        names.map((name) => version(name, name !== "codex")),
      );
    api.listToolInstallations.mockReset().mockResolvedValue([]);
    api.probeToolInstallations.mockReset().mockResolvedValue([]);
    api.runToolLifecycleAction.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("retries once, then rechecks only the expired failure when focused", async () => {
    await mountTools();
    await advance(1999);
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount);
    await advance(1);
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 1);
    await advance(29_999);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 1);
    await advance(1);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 2);
    expect(api.getToolVersions).toHaveBeenLastCalledWith(["codex"], {});
    await advance(60_000);
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 2);
  });

  it("rechecks an inaccessible installation report when the version probe recovers", async () => {
    const error = "Failed to inspect .grok/bin/grok.exe: os error 448";
    api.listToolInstallations.mockResolvedValue([
      { tool: "grok", installs: [], error },
    ]);
    const view = await mountTools();
    expect(view.result.current.overviews?.grok?.error).toBe(error);
    api.listToolInstallations.mockResolvedValue([
      { tool: "grok", installs: [], error: null },
    ]);
    api.getToolVersions.mockImplementation(async (names: string[]) =>
      names.map((name) => version(name)),
    );
    await advance(2_000);
    expect(view.result.current.toolVersionByName.get("grok")?.version).toBe(
      "1.0.0",
    );
    expect(view.result.current.overviews?.grok?.error).toBeNull();
    expect(api.listToolInstallations).toHaveBeenLastCalledWith(["grok"]);
  });

  it("rechecks failed installation scans on remount even with a healthy cached version", async () => {
    api.getToolVersions.mockImplementation(async (names: string[]) =>
      names.map((name) => version(name)),
    );
    api.listToolInstallations.mockResolvedValue([
      { tool: "grok", installs: [], error: "os error 448" },
    ]);
    const first = await mountTools();
    first.unmount();
    api.listToolInstallations
      .mockClear()
      .mockResolvedValue([{ tool: "grok", installs: [], error: null }]);
    const second = await mountTools();
    expect(api.listToolInstallations).toHaveBeenCalledTimes(1);
    expect(api.listToolInstallations).toHaveBeenCalledWith(["grok"]);
    expect(second.result.current.overviews?.grok?.error).toBeNull();
  });

  it("cleans up its retry and focus listeners when the page unmounts", async () => {
    const view = await mountTools();
    view.unmount();
    await advance(31_000);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount);
  });

  it("does not overlap an automatic or focus retry with a pending manual probe", async () => {
    const view = await mountTools();
    const pending = deferred<ToolVersion[]>();
    api.getToolVersions.mockImplementationOnce(() => pending.promise);
    let manual!: Promise<ToolVersion[]>;
    act(() => {
      manual = view.result.current.retryToolDetection("codex");
    });
    await advance(31_000);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 1);
    await act(async () => {
      pending.resolve([version("codex")]);
      await manual;
    });
    expect(view.result.current.toolVersionByName.get("codex")?.version).toBe(
      "1.0.0",
    );
  });

  it("defers the short retry while hidden and resumes it when visible", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await mountTools();
    await advance(5000);
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount);
    hidden.mockReturnValue(false);
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await advance(0);
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 1);
  });

  it("recovers failures cached by the startup background check", async () => {
    const { checkToolUpdatesInBackground } = await import(
      "@/components/apps/useToolManagement"
    );
    await checkToolUpdatesInBackground();
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount);
    api.getToolVersions.mockImplementation(async (names: string[]) =>
      names.map((name) => version(name)),
    );
    const view = await mountTools();
    await advance(2000);
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 1);
    expect(api.getToolVersions).toHaveBeenLastCalledWith(["codex"], {});
    expect(view.result.current.toolVersionByName.get("codex")?.version).toBe(
      "1.0.0",
    );
  });

  it("does not extend healthy caches when a failed tool recovers", async () => {
    await mountTools();
    await advance(2000);
    api.getToolVersions.mockImplementation(async (names: string[]) =>
      names.map((name) => version(name)),
    );
    await advance(31_000);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 2);
    await advance(10 * 60_000 - 33_000);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(api.getToolVersions).toHaveBeenCalledTimes(2 * toolCount + 2);
  });

  it("allows one new automatic retry after success ends a previous failure episode", async () => {
    const view = await mountTools();
    api.getToolVersions.mockResolvedValueOnce([version("codex")]);
    await advance(2000);
    expect(view.result.current.toolVersionByName.get("codex")?.version).toBe(
      "1.0.0",
    );
    api.getToolVersions.mockResolvedValueOnce([version("codex", false)]);
    await act(async () => view.result.current.retryToolDetection("codex"));
    api.getToolVersions.mockResolvedValueOnce([version("codex")]);
    await advance(2000);
    expect(view.result.current.toolVersionByName.get("codex")?.version).toBe(
      "1.0.0",
    );
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 3);
  });

  it("ignores a late failure after a newer probe has recovered the tool", async () => {
    const view = await mountTools();
    const oldProbe = deferred<ToolVersion[]>();
    api.getToolVersions.mockImplementationOnce(() => oldProbe.promise);
    let old!: Promise<ToolVersion[]>;
    act(() => {
      old = view.result.current.retryToolDetection("codex");
    });
    api.getToolVersions.mockResolvedValueOnce([version("codex")]);
    await act(async () => view.result.current.retryToolDetection("codex"));
    await act(async () => {
      oldProbe.resolve([version("codex", false)]);
      await old;
    });
    expect(view.result.current.toolVersionByName.get("codex")?.version).toBe(
      "1.0.0",
    );
    await advance(2000);
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 2);
  });

  it("rechecks an expired failed tool while a different focus probe is pending", async () => {
    api.getToolVersions.mockImplementation(async (names: string[]) =>
      names.map((name) => version(name, name !== "codex" && name !== "claude")),
    );
    const view = await mountTools();
    await advance(2000);
    const pendingClaude = deferred<ToolVersion[]>();
    api.getToolVersions.mockImplementation((names: string[]) =>
      names[0] === "claude"
        ? pendingClaude.promise
        : Promise.resolve(names.map((name) => version(name, name !== "codex"))),
    );
    await advance(30_000);
    await act(async () => window.dispatchEvent(new Event("focus")));
    const codexCalls = () =>
      api.getToolVersions.mock.calls.filter(([names]) =>
        (names as string[]).includes("codex"),
      ).length;
    const beforeRefocus = codexCalls();
    await advance(31_000);
    await act(async () => window.dispatchEvent(new Event("focus")));
    const afterRefocus = codexCalls();
    expect(view.result.current.isLoadingTools).toBe(true);
    await act(async () => pendingClaude.resolve([version("claude")]));
    expect(afterRefocus).toBe(beforeRefocus + 1);
    expect(view.result.current.isLoadingTools).toBe(false);
  });

  it("allows a recovered tool to settle while another automatic retry is slow", async () => {
    api.getToolVersions.mockImplementation(async (names: string[]) =>
      names.map((name) =>
        version(name, name !== "opencode" && name !== "codex"),
      ),
    );
    const view = await mountTools();
    const pendingOpenCode = deferred<void>();
    api.getToolVersions.mockImplementation(async (names: string[]) => {
      const result: ToolVersion[] = [];
      for (const name of names) {
        if (name === "opencode") await pendingOpenCode.promise;
        result.push(version(name));
      }
      return result;
    });
    await advance(2000);
    const codexWhileOpenCodePending =
      view.result.current.toolVersionByName.get("codex")?.version;
    await act(async () => pendingOpenCode.resolve());
    expect(codexWhileOpenCodePending).toBe("1.0.0");
  });

  it("schedules recovery after a pending manual probe finishes on an unmounted page", async () => {
    const first = await mountTools();
    const pending = deferred<ToolVersion[]>();
    api.getToolVersions.mockImplementationOnce(() => pending.promise);
    let manual!: Promise<ToolVersion[]>;
    act(() => {
      manual = first.result.current.retryToolDetection("codex");
    });
    first.unmount();
    const second = await mountTools();
    expect(api.getToolVersions).toHaveBeenCalledTimes(toolCount + 1);
    await act(async () => {
      pending.resolve([version("codex", false)]);
      await manual;
    });
    api.getToolVersions.mockResolvedValueOnce([version("codex")]);
    await advance(2000);
    expect(second.result.current.toolVersionByName.get("codex")?.version).toBe(
      "1.0.0",
    );
  });

  it("keeps newer installation reports when earlier scans arrive late", async () => {
    const initialScan = deferred<ToolInstallationReport[]>();
    api.listToolInstallations.mockImplementationOnce(() => initialScan.promise);
    const view = await mountTools();
    const recovered = installationReport({ installs: [] });
    api.listToolInstallations.mockResolvedValueOnce([recovered]);
    api.getToolVersions.mockResolvedValueOnce([version("codex")]);
    await advance(2000);
    expect(view.result.current.installReports?.codex).toEqual(recovered);

    await act(async () =>
      initialScan.resolve([
        installationReport({ command: "", anchored: false }),
      ]),
    );
    expect(view.result.current.installReports?.codex).toEqual(recovered);

    const freshDiagnostic = installationReport({
      is_conflict: true,
      needs_confirmation: true,
    });
    const slowRecovery = deferred<ToolInstallationReport[]>();
    api.getToolVersions.mockResolvedValueOnce([version("codex", false)]);
    await act(async () => view.result.current.retryToolDetection("codex"));
    api.listToolInstallations.mockImplementationOnce(
      () => slowRecovery.promise,
    );
    api.getToolVersions.mockResolvedValueOnce([version("codex")]);
    await advance(2000);
    api.probeToolInstallations.mockResolvedValueOnce([freshDiagnostic]);
    await act(async () => view.result.current.handleDiagnoseAll());
    await act(async () => slowRecovery.resolve([installationReport()]));
    expect(view.result.current.installReports?.codex).toEqual(freshDiagnostic);
  });

  it("keeps the last conflict until a successful diagnosis clears it", async () => {
    const view = await mountTools();
    const conflict = installationReport({ is_conflict: true });
    api.probeToolInstallations.mockResolvedValueOnce([conflict]);
    await act(async () => view.result.current.handleDiagnoseAll());

    api.probeToolInstallations.mockImplementation(async (names: string[]) => {
      if (names.includes("grok")) throw new Error("os error 448");
      return names.map((tool) => installationReport({ tool, installs: [] }));
    });
    await act(async () => view.result.current.handleDiagnoseAll());
    expect(view.result.current.toolDiagnostics.grok).toEqual(conflict.installs);
    expect(view.result.current.installReports?.grok).toEqual(conflict);

    api.probeToolInstallations.mockResolvedValueOnce([installationReport()]);
    await act(async () => view.result.current.handleDiagnoseAll());
    expect(view.result.current.toolDiagnostics.grok).toBeUndefined();
    expect(view.result.current.installReports?.grok?.is_conflict).toBe(false);
  });

  it("retains an initial scan when automatic retry or a newer diagnostic fails", async () => {
    const initialScan = deferred<ToolInstallationReport[]>();
    api.listToolInstallations.mockImplementationOnce(() => initialScan.promise);
    const view = await mountTools();
    await advance(2000);
    api.probeToolInstallations.mockRejectedValueOnce(new Error("scan failed"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => view.result.current.handleDiagnoseAll());
    const report = installationReport();
    await act(async () => initialScan.resolve([report]));
    expect(view.result.current.installReports?.codex).toEqual(report);
    expect(log).toHaveBeenCalled();
  });

  it.each(["present", "scan failure"])(
    "retains a cached path when failed detection is followed by %s",
    async (result) => {
      api.getToolVersions.mockImplementation(async (names: string[]) =>
        names.map((name) => version(name)),
      );
      const report = installationReport();
      api.listToolInstallations.mockResolvedValueOnce([report]);
      const view = await mountTools();
      api.getToolVersions.mockResolvedValueOnce([version("codex", false)]);
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      if (result === "present") {
        api.listToolInstallations.mockResolvedValueOnce([report]);
      } else {
        api.listToolInstallations.mockRejectedValueOnce(
          new Error("scan failed"),
        );
      }
      await act(async () => view.result.current.retryToolDetection("codex"));
      expect(
        view.result.current.toolVersionByName.get("codex")?.version,
      ).toBeNull();
      expect(view.result.current.installReports?.codex).toEqual(report);
      expect(api.listToolInstallations).toHaveBeenLastCalledWith(["codex"]);
      expect(view.result.current.loadingTools.codex).toBe(false);
      if (result === "scan failure") expect(log).toHaveBeenCalled();
    },
  );

  it("refreshes a stale installation path when background detection loses the version", async () => {
    api.getToolVersions.mockImplementation(async (names: string[]) =>
      names.map((name) => version(name)),
    );
    api.listToolInstallations.mockResolvedValueOnce([installationReport()]);
    const view = await mountTools();
    await advance(600_001);
    api.getToolVersions.mockImplementation(async (names: string[]) =>
      names.map((name) => version(name, name !== "codex")),
    );
    api.listToolInstallations.mockResolvedValueOnce([
      installationReport({ installs: [] }),
    ]);
    const { checkToolUpdatesInBackground } = await import(
      "@/components/apps/useToolManagement"
    );
    await act(async () => checkToolUpdatesInBackground());
    expect(
      view.result.current.toolVersionByName.get("codex")?.version,
    ).toBeNull();
    expect(view.result.current.installReports?.codex?.installs).toEqual([]);
    expect(api.listToolInstallations).toHaveBeenLastCalledWith(["codex"]);
    await advance(3000);
    expect(api.getToolVersions).toHaveBeenCalledTimes(2 * toolCount + 1);
  });

  it("does not resurrect an uninstalled path from an earlier scan", async () => {
    api.getToolVersions.mockImplementation(async (names: string[]) =>
      names.map((name) => version(name)),
    );
    const initialScan = deferred<ToolInstallationReport[]>();
    api.listToolInstallations.mockImplementationOnce(() => initialScan.promise);
    const view = await mountTools();
    const versionRefresh = deferred<ToolVersion[]>();
    api.getToolVersions.mockImplementationOnce(() => versionRefresh.promise);
    let uninstall!: Promise<void>;
    await act(async () => {
      uninstall = view.result.current.handleRunToolAction(
        ["codex"],
        "uninstall",
      );
    });
    await act(async () => initialScan.resolve([installationReport()]));
    expect(view.result.current.installReports?.codex).toBeUndefined();
    await act(async () => {
      versionRefresh.resolve([version("codex", false)]);
      await uninstall;
    });
    expect(view.result.current.installReports?.codex).toBeUndefined();
    expect(view.result.current.busyTools.has("codex")).toBe(false);
  });

  it.each(["mounted", "remounted"])(
    "schedules short retry after a background failure and delayed scan (%s)",
    async (mode) => {
      api.getToolVersions.mockImplementation(async (names: string[]) =>
        names.map((name) => version(name)),
      );
      api.listToolInstallations.mockResolvedValueOnce([installationReport()]);
      const first = await mountTools();
      if (mode === "remounted") first.unmount();
      await advance(600_001);
      api.getToolVersions.mockImplementation(async (names: string[]) =>
        names.map((name) => version(name, name !== "codex")),
      );
      const pendingScan = deferred<ToolInstallationReport[]>();
      api.listToolInstallations.mockImplementationOnce(
        () => pendingScan.promise,
      );
      const { checkToolUpdatesInBackground } = await import(
        "@/components/apps/useToolManagement"
      );
      let background!: Promise<void>;
      await act(async () => {
        background = checkToolUpdatesInBackground();
      });
      const active = mode === "remounted" ? await mountTools() : first;
      expect(
        active.result.current.toolVersionByName.get("codex")?.version,
      ).toBeNull();
      if (mode === "mounted") await advance(3000);
      expect(api.getToolVersions).toHaveBeenCalledTimes(2 * toolCount);
      await act(async () => {
        pendingScan.resolve([installationReport()]);
        await background;
      });
      await advance(3000);
      expect(api.getToolVersions).toHaveBeenCalledTimes(2 * toolCount + 1);
    },
  );

  it("does not suppress reinstall with an initial scan older than the latest failed retry", async () => {
    const initialScan = deferred<ToolInstallationReport[]>();
    api.listToolInstallations.mockImplementationOnce(() => initialScan.promise);
    const view = await mountTools();
    await advance(2000);
    api.listToolInstallations.mockResolvedValueOnce([
      installationReport({ installs: [] }),
    ]);
    await act(async () => view.result.current.retryToolDetection("codex"));
    await act(async () => initialScan.resolve([installationReport()]));
    expect(view.result.current.installReports?.codex?.installs).toEqual([]);
    expect(api.listToolInstallations).toHaveBeenLastCalledWith(["codex"]);
  });
});
