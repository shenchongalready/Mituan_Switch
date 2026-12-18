import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { WindowControlsContext } from "@/components/shell/AppPageHeader";
import { WindowControls } from "@/components/shell/WindowControls";
import { Button } from "@/components/ui/button";
import {
  DRAG_REGION_ATTR,
  DRAG_REGION_STYLE,
  isLinux,
  isWindows,
} from "@/lib/platform";
import { AutoSetupResultView } from "./AutoSetupResultView";
import {
  formatMituanError,
  type FriendlyError,
  type MituanErrorContext,
} from "./errors";
import { LoginCard } from "./LoginCard";
import type { AutoSetupReport, LogoutResult, Session } from "./types";

function hasTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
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
  const [linuxCustomControls, setLinuxCustomControls] = useState(false);

  const inTauri = hasTauriRuntime();
  const useCustomWindowControls =
    inTauri && (isWindows() || (isLinux() && linuxCustomControls));

  const canEnterMain =
    !autoSetupState &&
    (session?.state === "signed_in" || session?.state === "offline");

  useEffect(() => {
    if (!inTauri || canEnterMain) return;
    let active = true;
    void (async () => {
      try {
        let shouldUseControls = isWindows();
        if (isLinux()) {
          const settings = await invoke<{ useAppWindowControls?: boolean }>(
            "get_settings",
          ).catch(() => null);
          shouldUseControls = Boolean(settings?.useAppWindowControls);
          if (active) setLinuxCustomControls(shouldUseControls);
        }
        await getCurrentWindow().setDecorations(!shouldUseControls);
      } catch {
        // ignore window decoration sync errors outside native window
      }
    })();
    return () => {
      active = false;
    };
  }, [inTauri, canEnterMain]);

  const refreshCards = useCallback(async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["providers"] }),
      cache.invalidateQueries({ queryKey: ["opencodeLiveProviderIds"] }),
      invoke("update_tray_menu").catch(() => false),
    ]);
  }, [cache]);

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
        await refreshCards();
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
      await refreshCards();
    });
  };

  const handleLocalRestoreLogout = () => {
    void runTask("logout", async () => {
      await call<LogoutResult>("logout", {
        disableTokens: false,
      }).finally(refreshCards);
      setAutoSetupState(null);
      setSession({ state: "signed_out" });
      cache.clear();
      setNotice("已退出当前账号，并在本机切回原有工具配置。");
    });
  };

  const notifySignedOut = useCallback((nextNotice?: string) => {
    setAutoSetupState(null);
    setError(null);
    setSession({ state: "signed_out" });
    setNotice(nextNotice ?? "");
  }, []);

  const contextValue = useMemo<MituanAuthContextValue>(
    () => ({
      session,
      busy,
      setSession,
      reloadSession,
      notifySignedOut,
    }),
    [session, busy, reloadSession, notifySignedOut],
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
              onContinue={() => setAutoSetupState(null)}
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

  if (!auth || auth.session?.state !== "offline") {
    return null;
  }

  const dragAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;

  return (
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
  );
}
