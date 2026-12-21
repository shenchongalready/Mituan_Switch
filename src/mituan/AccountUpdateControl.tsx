import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Loader2 } from "lucide-react";
import { useUpdate } from "@/contexts/UpdateContext";
import { settingsApi } from "@/lib/api/settings";
import type { ReadyUpdate } from "@/lib/updater";

type ManualUpdatePhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up_to_date" }
  | { kind: "checked_available"; version: string }
  | { kind: "downloading"; version: string }
  | { kind: "installing" }
  | { kind: "install_failed" }
  | { kind: "failed" };

interface UpdateBridgeSnapshot {
  readyUpdate: ReadyUpdate | null;
  autoUpdateDownloading: boolean;
  autoUpdateSupported: boolean;
  refreshAutoUpdate?: () => Promise<void>;
  resetDismiss?: () => void;
}

const DEFAULT_BRIDGE: UpdateBridgeSnapshot = {
  readyUpdate: null,
  autoUpdateDownloading: false,
  autoUpdateSupported: false,
};

let currentPhase: ManualUpdatePhase = { kind: "idle" };
let checkInFlight = false;
let downloadInFlight = false;
let installInFlight = false;
let liveBridge: UpdateBridgeSnapshot = { ...DEFAULT_BRIDGE };
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getPhaseSnapshot(): ManualUpdatePhase {
  return currentPhase;
}

function setPhase(next: ManualUpdatePhase): void {
  currentPhase = next;
  for (const listener of listeners) {
    listener();
  }
}

function normalizeVersion(raw: string | null | undefined): string {
  return typeof raw === "string" ? raw.trim().replace(/^v/i, "") : "";
}

function useOptionalUpdate(): ReturnType<typeof useUpdate> | null {
  try {
    return useUpdate();
  } catch {
    return null;
  }
}

export function resetMituanUpdateStateForTest(): void {
  currentPhase = { kind: "idle" };
  checkInFlight = false;
  downloadInFlight = false;
  installInFlight = false;
  liveBridge = { ...DEFAULT_BRIDGE };
  for (const listener of listeners) {
    listener();
  }
}

function startMituanUpdateDownload(version: string): void {
  if (downloadInFlight) return;
  downloadInFlight = true;
  setPhase({ kind: "downloading", version });

  void (async () => {
    try {
      const downloaded = await settingsApi.downloadAppUpdate();
      await liveBridge.refreshAutoUpdate?.();
      await Promise.resolve();
      if (!downloaded && !liveBridge.readyUpdate) {
        if (liveBridge.autoUpdateDownloading) {
          // 后台循环正在下载同一更新，保留版本号直到下载完成事件到达
          return;
        }
        setPhase({ kind: "up_to_date" });
        return;
      }
      setPhase({ kind: "idle" });
    } catch {
      await liveBridge.refreshAutoUpdate?.();
      setPhase({ kind: "failed" });
    } finally {
      downloadInFlight = false;
    }
  })();
}

async function checkMituanAppUpdate(): Promise<void> {
  if (
    checkInFlight ||
    downloadInFlight ||
    installInFlight ||
    currentPhase.kind === "checking" ||
    currentPhase.kind === "downloading" ||
    liveBridge.autoUpdateDownloading
  ) {
    return;
  }

  checkInFlight = true;
  setPhase({ kind: "checking" });

  try {
    const [rawVersion] = await Promise.all([
      invoke<string | null>("check_app_update_available"),
      liveBridge.refreshAutoUpdate?.(),
    ]);
    const version = normalizeVersion(rawVersion);

    if (!version) {
      await liveBridge.refreshAutoUpdate?.();
      setPhase({ kind: "up_to_date" });
      return;
    }

    await Promise.resolve();
    if (normalizeVersion(liveBridge.readyUpdate?.version) === version) {
      setPhase({ kind: "idle" });
      return;
    }

    if (liveBridge.autoUpdateSupported) {
      startMituanUpdateDownload(version);
      return;
    }

    setPhase({ kind: "checked_available", version });
  } catch {
    setPhase({ kind: "failed" });
  } finally {
    checkInFlight = false;
  }
}

async function installMituanReadyUpdate(): Promise<void> {
  if (installInFlight) return;
  installInFlight = true;
  setPhase({ kind: "installing" });

  try {
    liveBridge.resetDismiss?.();
    const installed = await settingsApi.installUpdateAndRestart();
    if (!installed) {
      await liveBridge.refreshAutoUpdate?.();
      setPhase({ kind: "up_to_date" });
    }
  } catch {
    await liveBridge.refreshAutoUpdate?.();
    setPhase({ kind: "install_failed" });
  } finally {
    installInFlight = false;
  }
}

export function AccountUpdateControl() {
  const updateCtx = useOptionalUpdate();
  const phase = useSyncExternalStore(
    subscribe,
    getPhaseSnapshot,
    getPhaseSnapshot,
  );

  const readyUpdate = updateCtx?.readyUpdate ?? null;
  const autoUpdateDownloading = updateCtx?.autoUpdateDownloading ?? false;
  const autoUpdateSupported = updateCtx?.autoUpdateSupported ?? false;

  if (updateCtx) {
    liveBridge = {
      readyUpdate: updateCtx.readyUpdate,
      autoUpdateDownloading: updateCtx.autoUpdateDownloading,
      autoUpdateSupported: updateCtx.autoUpdateSupported,
      refreshAutoUpdate: updateCtx.refreshAutoUpdate,
      resetDismiss: updateCtx.resetDismiss,
    };
  }

  useEffect(() => {
    if (
      phase.kind === "checked_available" &&
      autoUpdateSupported &&
      !readyUpdate
    ) {
      startMituanUpdateDownload(phase.version);
    } else if (
      phase.kind === "downloading" &&
      !downloadInFlight &&
      !autoUpdateDownloading
    ) {
      setPhase({ kind: "idle" });
    }
  }, [autoUpdateDownloading, autoUpdateSupported, phase, readyUpdate]);

  const readyVersion =
    normalizeVersion(readyUpdate?.version) || readyUpdate?.version;

  if (readyVersion) {
    const installing = phase.kind === "installing";
    return (
      <>
        <span role="status" className="whitespace-nowrap text-fg-2">
          {`v${readyVersion} 已下载完成`}
        </span>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          disabled={installing}
          onClick={() => void installMituanReadyUpdate()}
          className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap text-caption font-medium text-action-text underline-offset-4 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
        >
          {installing && (
            <Loader2
              aria-hidden="true"
              className="h-3 w-3 shrink-0 animate-spin"
            />
          )}
          <span>安装并重启</span>
        </button>
        {phase.kind === "install_failed" && (
          <>
            <span aria-hidden="true">·</span>
            <span role="status" className="whitespace-nowrap text-fg-3">
              暂时无法安装更新
            </span>
          </>
        )}
      </>
    );
  }

  const isDownloading =
    phase.kind === "downloading" ||
    (phase.kind === "checked_available" && autoUpdateSupported) ||
    autoUpdateDownloading;

  if (isDownloading) {
    const downloadingVersion =
      phase.kind === "downloading" || phase.kind === "checked_available"
        ? phase.version
        : "";
    return (
      <button
        type="button"
        disabled
        aria-busy="true"
        className="inline-flex items-center gap-1 whitespace-nowrap text-caption text-fg-3 disabled:cursor-not-allowed"
      >
        <Loader2 aria-hidden="true" className="h-3 w-3 shrink-0 animate-spin" />
        <span>
          {downloadingVersion
            ? `正在下载 v${downloadingVersion}`
            : "正在下载更新"}
        </span>
      </button>
    );
  }

  if (phase.kind === "checking") {
    return (
      <button
        type="button"
        disabled
        aria-busy="true"
        className="inline-flex items-center gap-1 whitespace-nowrap text-caption text-fg-3 disabled:cursor-not-allowed"
      >
        <Loader2 aria-hidden="true" className="h-3 w-3 shrink-0 animate-spin" />
        <span>正在检查</span>
      </button>
    );
  }

  if (phase.kind === "checked_available" && !autoUpdateSupported) {
    return (
      <span role="status" className="whitespace-nowrap text-fg-2">
        {`有新版本 v${phase.version}，请重新下载便携版`}
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void checkMituanAppUpdate()}
        className="cursor-pointer whitespace-nowrap text-caption text-fg-3 underline-offset-4 transition-colors hover:text-fg-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        检查更新
      </button>
      {phase.kind === "up_to_date" && (
        <>
          <span aria-hidden="true">·</span>
          <span role="status" className="whitespace-nowrap text-fg-3">
            已是最新版本
          </span>
        </>
      )}
      {phase.kind === "failed" && (
        <>
          <span aria-hidden="true">·</span>
          <span role="status" className="whitespace-nowrap text-fg-3">
            暂时无法检查更新
          </span>
        </>
      )}
    </>
  );
}
