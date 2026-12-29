import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { WindowControlsContext } from "@/components/shell/AppPageHeader";
import { WindowControls } from "@/components/shell/WindowControls";
import { Button } from "@/components/ui/button";
import { startOnboardingTour } from "@/lib/onboardingTour";
import { DRAG_REGION_ATTR, DRAG_REGION_STYLE, isWindows } from "@/lib/platform";
import { toast } from "@/lib/toast";
import { discardUnsavedChanges } from "@/lib/unsavedChanges";
import { AutoSetupResultView } from "./AutoSetupResultView";
import { usePreloadAnnouncements } from "./announcements";
import {
  formatMituanError,
  type FriendlyError,
  type MituanErrorContext,
} from "./errors";
import { LoginCard } from "./LoginCard";
import { MituanWhatsNewNotice } from "./MituanWhatsNewDialog";
import {
  clearMituanProviderCaches,
  invalidateMituanProviderCaches,
} from "./policy";
import { clearMituanLedgerCache } from "./useLedgerQueries";
import type { AutoSetupReport, LogoutResult, Session } from "./types";

function hasTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let resolveGateReady!: () => void;
let gateReleasedOnce = false;
let gateReadyPromise = new Promise<void>((resolve) => {
  resolveGateReady = resolve;
});

function markGateReady(): void {
  if (gateReleasedOnce) return;
  gateReleasedOnce = true;
  resolveGateReady();
}

/** 门禁首次放行进入主界面后兑现一次；后续会话重锁再登录不会重复触发。 */
export function gateReady(): Promise<void> {
  return gateReadyPromise;
}

export function resetGateReadyForTest(): void {
  gateReleasedOnce = false;
  gateReadyPromise = new Promise<void>((resolve) => {
    resolveGateReady = resolve;
  });
}

function call<T>(action: string, args: Record<string, unknown> = {}) {
  return invoke<T>("mituan_account", { action, args });
}

interface GateAutoSetupState {
  manual?: boolean;
  report?: AutoSetupReport | null;
  fallbackLines?: string[];
}

export interface MituanAuthContextValue {
  session: Session | undefined;
  busy: boolean;
  setSession: (next: Session) => void;
  reloadSession: () => Promise<Session | undefined>;
  setLoggingOut: (active: boolean) => void;
  notifySignedOut: (notice?: string) => void;
}

const MituanAuthContext = createContext<MituanAuthContextValue | null>(null);

export function useMituanAuth(): MituanAuthContextValue | null {
  return useContext(MituanAuthContext);
}

function FullWindowShell({
  windowControls,
  children,
}: {
  windowControls: ReactNode;
  children: ReactNode;
}) {
  const dragRegionAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-app text-fg-1 selection:bg-action/25">
      <style>{`[data-sonner-toaster] { display: none !important; }`}</style>
      <div
        {...dragRegionAttr}
        style={DRAG_REGION_STYLE as React.CSSProperties}
        className="flex h-[52px] shrink-0 items-center justify-end pe-4 ps-20"
      >
        {windowControls && (
          <div
            className="flex shrink-0 items-center gap-1"
            style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          >
            {windowControls}
          </div>
        )}
      </div>
      <main
        id="main-content"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto scroll-stable"
      >
        {children}
      </main>
    </div>
  );
}

export function AuthGate({ children }: { children: ReactNode }) {
  const cache = useQueryClient();
  const [session, setSession] = useState<Session | undefined>(undefined);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [notice, setNotice] = useState("");
  const [autoSetupState, setAutoSetupState] =
    useState<GateAutoSetupState | null>(null);
  const logoutInFlightRef = useRef(false);

  const inTauri = hasTauriRuntime();
  // 门禁与登录页不调用 get_settings 等业务命令：Windows 使用应用内窗口按钮，macOS/Linux 使用系统默认标题栏
  const useCustomWindowControls = inTauri && isWindows();

  const isBackendUnlocked =
    session?.state === "signed_in" || session?.state === "offline";
  const canEnterMain = !autoSetupState && isBackendUnlocked;
  const tourRequestedRef = useRef(false);

  usePreloadAnnouncements(session);

  useEffect(() => {
    if (!tourRequestedRef.current || !canEnterMain) return;
    tourRequestedRef.current = false;
    if (session?.state === "signed_in") {
      startOnboardingTour();
    }
  }, [canEnterMain, session?.state]);

  useEffect(() => {
    if (canEnterMain) {
      markGateReady();
    }
  }, [canEnterMain]);

  // 整窗登录页与门禁展示期间不弹出后台任务提示，回到门禁时立即清除已弹出的通知
  useLayoutEffect(() => {
    if (canEnterMain) return;
    toast.dismiss();
    if (
      typeof document === "undefined" ||
      typeof MutationObserver === "undefined"
    ) {
      return;
    }
    const observer = new MutationObserver((mutations) => {
      if (
        mutations.some((m) => m.addedNodes.length > 0) &&
        document.querySelector('[data-sonner-toast]:not([data-removed="true"])')
      ) {
        toast.dismiss();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      toast.dismiss();
    };
  }, [canEnterMain]);

  useEffect(() => {
    if (!inTauri || canEnterMain) return;
    void getCurrentWindow()
      .setDecorations(!useCustomWindowControls)
      .catch(() => undefined);
  }, [inTauri, canEnterMain, useCustomWindowControls]);

  const setLoggingOut = useCallback((active: boolean) => {
    logoutInFlightRef.current = active;
  }, []);

  const handleSessionLocked = useCallback(() => {
    tourRequestedRef.current = false;
    discardUnsavedChanges();
    toast.dismiss();
    clearMituanLedgerCache(cache);
    clearMituanProviderCaches(cache);
    setAutoSetupState(null);
    setError(null);
    setBusy(false);
    const explicitLogout = logoutInFlightRef.current;
    setSession((prev) => {
      if (explicitLogout) {
        return { state: "signed_out" };
      }
      if (prev && prev.state !== "signed_in" && prev.state !== "offline") {
        return prev;
      }
      return prev ? { state: "expired" } : { state: "signed_out" };
    });
  }, [cache]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const off = await listen("mituan-session-locked", () => {
          if (!disposed) {
            handleSessionLocked();
          }
        });
        if (disposed) {
          off();
        } else {
          unlisten = off;
        }
      } catch {
        // ignore outside Tauri event runtime
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [handleSessionLocked]);

  const invalidateProviderCaches = useCallback(
    () => invalidateMituanProviderCaches(cache),
    [cache],
  );

  const prevGateSessionRef = useRef<Session | undefined>(undefined);
  useEffect(() => {
    const prev = prevGateSessionRef.current;
    prevGateSessionRef.current = session;
    if (
      prev !== undefined &&
      prev.state !== "signed_in" &&
      session?.state === "signed_in"
    ) {
      void invalidateProviderCaches();
    }
  }, [session, invalidateProviderCaches]);

  const runTask = useCallback(
    async <T,>(
      context: MituanErrorContext,
      fn: () => Promise<T>,
    ): Promise<T | undefined> => {
      setBusy(true);
      setError(null);
      setNotice("");
      try {
        return await fn();
      } catch (err) {
        setError(formatMituanError(err, context));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const reloadSession = useCallback(
    () =>
      runTask("restore", async () => {
        const next = await call<Session>("restore");
        setSession(next);
        return next;
      }),
    [runTask],
  );

  useEffect(() => {
    void reloadSession();
  }, [reloadSession]);

  const applyAuthAction = async (
    action: "login" | "verify",
    args: Record<string, unknown>,
  ) => {
    await runTask(action, async () => {
      const next = await call<Session>(action, args);
      if (next.state === "signed_in") {
        if (session?.username !== next.username) {
          clearMituanLedgerCache(cache);
        }
        const hasAutoSetup = Boolean(next.auto_setup || next.setup?.length);
        if (hasAutoSetup) {
          setAutoSetupState({
            report: next.auto_setup,
            fallbackLines: next.setup,
          });
        } else {
          setAutoSetupState(null);
        }
        setSession(next);
        await invalidateProviderCaches();
        return;
      }
      setSession(next);
    });
  };

  const handleLogin = (username: string, password: string) => {
    void applyAuthAction("login", { username, password });
  };

  const handleVerify = (code: string) => {
    void applyAuthAction("verify", { code });
  };

  const handleCancelVerify = () => {
    void runTask("restore", async () => {
      await call("cancel");
      const next = await call<Session>("restore");
      setSession(next);
    });
  };

  const handleRetryDefaults = () => {
    void runTask("add", async () => {
      const next =
        await call<Pick<Session, "auto_setup" | "setup">>("apply_defaults");
      setAutoSetupState({
        manual: true,
        report: next.auto_setup,
        fallbackLines: next.setup,
      });
      await invalidateProviderCaches();
    });
  };

  const handleLocalRestoreLogout = () => {
    tourRequestedRef.current = false;
    logoutInFlightRef.current = true;
    void runTask("logout", async () => {
      await call<LogoutResult>("logout", {
        disableTokens: false,
      });
      setAutoSetupState(null);
      setSession({ state: "signed_out" });
      cache.clear();
      setNotice("已退出当前账号，并在本机切回原有工具配置。");
    }).finally(() => {
      logoutInFlightRef.current = false;
    });
  };

  const notifySignedOut = useCallback(
    (nextNotice?: string) => {
      tourRequestedRef.current = false;
      discardUnsavedChanges();
      toast.dismiss();
      clearMituanLedgerCache(cache);
      clearMituanProviderCaches(cache);
      setAutoSetupState(null);
      setError(null);
      setSession({ state: "signed_out" });
      setNotice(nextNotice ?? "");
    },
    [cache],
  );

  const contextValue = useMemo<MituanAuthContextValue>(
    () => ({
      session,
      busy,
      setSession,
      reloadSession,
      setLoggingOut,
      notifySignedOut,
    }),
    [session, busy, reloadSession, setLoggingOut, notifySignedOut],
  );

  if (canEnterMain) {
    return (
      <MituanAuthContext.Provider value={contextValue}>
        {children}
      </MituanAuthContext.Provider>
    );
  }

  const gateWindowControls = useCustomWindowControls ? (
    <WindowControls />
  ) : null;

  return (
    <MituanAuthContext.Provider value={contextValue}>
      <WindowControlsContext.Provider value={gateWindowControls}>
        <FullWindowShell windowControls={gateWindowControls}>
          {session?.state === "signed_in" && autoSetupState ? (
            <AutoSetupResultView
              fullWindow
              finishLabel="完成"
              manual={autoSetupState.manual}
              username={session.username}
              report={autoSetupState.report}
              fallbackLines={autoSetupState.fallbackLines}
              busy={busy}
              error={error}
              onRetry={handleRetryDefaults}
              onContinue={() => {
                tourRequestedRef.current = true;
                setAutoSetupState(null);
                void invalidateProviderCaches();
              }}
            />
          ) : (
            <LoginCard
              session={session}
              busy={busy}
              error={error}
              notice={notice}
              onLogin={handleLogin}
              onVerify={handleVerify}
              onCancelVerify={handleCancelVerify}
              onReload={() => void reloadSession()}
              onLocalRestoreLogout={handleLocalRestoreLogout}
            />
          )}
        </FullWindowShell>
      </WindowControlsContext.Provider>
    </MituanAuthContext.Provider>
  );
}

export function OfflineBanner() {
  const auth = useMituanAuth();
  const windowControls = useContext(WindowControlsContext);

  const isUnlocked =
    auth?.session?.state === "signed_in" || auth?.session?.state === "offline";

  if (!auth || auth.session?.state !== "offline") {
    return isUnlocked ? <MituanWhatsNewNotice /> : null;
  }

  const dragAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;

  return (
    <>
      <MituanWhatsNewNotice />
      <div
        role="status"
        {...dragAttr}
        style={DRAG_REGION_STYLE as React.CSSProperties}
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-warning-soft py-2 pe-4 ps-6"
      >
        <div
          {...dragAttr}
          className="flex min-w-0 flex-wrap items-center gap-2 text-body text-fg-1"
        >
          <AlertTriangle
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-warning-text"
            strokeWidth={1.75}
          />
          <span className="font-medium text-warning-text">
            当前处于离线状态，无法连接米团面板
          </span>
          <span className="text-caption text-fg-2">
            账号与额度暂无法刷新，本机已配置的工具仍可照常使用。
          </span>
        </div>
        <div
          className="flex shrink-0 items-center gap-2"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          <Button
            type="button"
            variant="neutral"
            size="compact"
            disabled={auth.busy}
            onClick={() => void auth.reloadSession()}
          >
            {auth.busy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                重连中…
              </>
            ) : (
              <>
                <RefreshCw className="h-3.5 w-3.5" />
                重新连接
              </>
            )}
          </Button>
        </div>
      </div>
    </>
  );
}
