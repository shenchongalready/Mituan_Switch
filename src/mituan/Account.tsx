import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, RefreshCw, WifiOff } from "lucide-react";
import { SettingsBody } from "@/components/settings/SettingsLayout";
import {
  AppPageHeader,
  WindowControlsContext,
} from "@/components/shell/AppPageHeader";
import { Button } from "@/components/ui/button";
import { HelpTip } from "@/components/ui/help-tip";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { DRAG_REGION_ATTR, DRAG_REGION_STYLE } from "@/lib/platform";
import { AccountSignedInView } from "./AccountSignedInView";
import { AuthGate, gateReady, OfflineBanner, useMituanAuth } from "./AuthGate";
import { AutoSetupResultView } from "./AutoSetupResultView";
import {
  formatMituanError,
  type FriendlyError,
  type MituanErrorContext,
} from "./errors";
import { LedgerView } from "./LedgerView";
import { LoginCard } from "./LoginCard";
import { LogoutDialog } from "./LogoutDialog";
import { needsModelChoice, toolNames, type MituanToolId } from "./policy";
import type {
  AutoSetupReport,
  Bill,
  LogoutResult,
  Pool,
  Session,
} from "./types";
import { useDeviceToolConnections } from "./useDeviceToolConnections";

export { AuthGate, gateReady, OfflineBanner };

function call<T>(action: string, args: Record<string, unknown> = {}) {
  return invoke<T>("mituan_account", { action, args });
}

interface AccountProps {
  billing?: boolean;
  modeSwitcher?: ReactNode;
  onOpenTool?: (app: MituanToolId) => void;
}

interface ActiveAutoSetupState {
  manual?: boolean;
  report?: AutoSetupReport | null;
  fallbackLines?: string[];
}

export function Account({
  billing = false,
  modeSwitcher,
  onOpenTool,
}: AccountProps) {
  const cache = useQueryClient();
  const auth = useMituanAuth();
  const [localSession, setLocalSession] = useState<Session | undefined>(
    auth?.session,
  );
  const session = auth ? auth.session : localSession;

  const updateSession = (next: Session) => {
    setLocalSession(next);
    auth?.setSession(next);
  };

  const [pools, setPools] = useState<Pool[]>([]);
  const [bills, setBills] = useState<Record<string, Bill>>({});
  const [billErrors, setBillErrors] = useState<Record<string, FriendlyError>>(
    {},
  );
  const [busy, setBusy] = useState(() =>
    auth ? auth.session?.state === "signed_in" : true,
  );
  const [busyToolKey, setBusyToolKey] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<FriendlyError | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [disableTokens, setDisableTokens] = useState(true);
  const [autoSetupState, setAutoSetupState] =
    useState<ActiveAutoSetupState | null>(null);
  const [sessionProvisioned, setSessionProvisioned] = useState<Set<string>>(
    () => new Set(),
  );

  const signed = session?.state === "signed_in";
  const isOffline = session?.state === "offline";
  const resolveConnection = useDeviceToolConnections(
    signed && !billing,
    sessionProvisioned,
  );

  const syncTerminalAuthError = (err: unknown) => {
    if (!auth || !err || typeof err !== "object" || !("code" in err)) return;
    const code = (err as { code?: unknown }).code;
    if (code === "ACCOUNT_DISABLED") {
      auth.setSession({ state: "account_disabled" });
    } else if (code === "UNAUTHORIZED" || code === "SESSION_CHANGED") {
      auth.setSession({ state: "expired" });
    }
  };

  const refreshCards = async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["providers"] }),
      cache.invalidateQueries({ queryKey: ["opencodeLiveProviderIds"] }),
      cache.invalidateQueries({ queryKey: ["zcode", "liveProviderIds"] }),
      invoke("update_tray_menu").catch(() => false),
    ]);
  };

  const refresh = async () => {
    setPools([]);
    setBills({});
    setBillErrors({});
    const rows = await call<Pool[]>("pools");
    setPools(rows);
    if (billing) {
      for (const pool of rows) {
        if (pool.plan_id) {
          const plan = pool.plan_id;
          try {
            const bill = await call<Bill>("usage", { plan });
            setBills((prev) => ({ ...prev, [plan]: bill }));
          } catch (err) {
            syncTerminalAuthError(err);
            setBillErrors((prev) => ({
              ...prev,
              [plan]: formatMituanError(err, "usage"),
            }));
          }
        }
      }
    }
  };

  const runTask = async (
    context: MituanErrorContext,
    fn: () => Promise<void>,
  ) => {
    setBusy(true);
    setError(null);
    setNotice("");
    try {
      await fn();
    } catch (err) {
      syncTerminalAuthError(err);
      setError(formatMituanError(err, context));
    } finally {
      setBusy(false);
    }
  };

  const applySessionAction = async (
    action: "restore" | "login" | "verify",
    args?: Record<string, unknown>,
  ) => {
    const next = await call<Session>(action, args);
    updateSession(next);
    if (next.state === "signed_in") {
      const hasFirstLoginPayload =
        (action === "login" || action === "verify") &&
        Boolean(next.auto_setup || next.setup?.length);
      if (hasFirstLoginPayload) {
        setAutoSetupState({
          report: next.auto_setup,
          fallbackLines: next.setup,
        });
        await refreshCards();
      }
      await refresh();
    }
  };

  const reload = () =>
    runTask(billing ? "usage" : "restore", () => applySessionAction("restore"));

  const prevAuthStateRef = useRef(auth?.session?.state);

  useEffect(() => {
    if (!auth) {
      void reload();
      return;
    }
    if (auth.session?.state === "signed_in") {
      void runTask(billing ? "usage" : "pools", () => refresh());
    } else {
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!auth) return;
    const prev = prevAuthStateRef.current;
    const curr = auth.session?.state;
    prevAuthStateRef.current = curr;
    if (prev !== "signed_in" && curr === "signed_in") {
      void runTask(billing ? "usage" : "pools", () => refresh());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth?.session?.state]);

  const handleLogin = (username: string, password: string) => {
    void runTask("login", () =>
      applySessionAction("login", { username, password }),
    );
  };

  const handleVerify = (code: string) => {
    void runTask("verify", () => applySessionAction("verify", { code }));
  };

  const handleCancelVerify = () => {
    void runTask("restore", async () => {
      await call("cancel");
      await applySessionAction("restore");
    });
  };

  const handleProvision = (pool: Pool, app: MituanToolId) => {
    if (!pool.plan_id) return;
    const planId = pool.plan_id;
    const rowKey = `${planId}:${app}`;
    setBusyToolKey(rowKey);
    void runTask("add", async () => {
      try {
        await call("add", {
          plan: planId,
          app,
          models: pool.allowed_models,
        });
      } catch (error) {
        if (
          app === "workbuddy" &&
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "WORK_BUDDY_MODEL_CONFLICT" &&
          "index" in error &&
          typeof error.index === "number" &&
          Number.isInteger(error.index) &&
          pool.allowed_models[error.index]
        ) {
          setError({
            title: `WorkBuddy 已有同名模型「${pool.allowed_models[error.index]}」`,
            detail: "请先在工具内核对同名模型。原配置已保留。",
          });
          return;
        }
        throw error;
      }
      setSessionProvisioned((prev) => {
        const next = new Set(prev);
        next.add(rowKey);
        return next;
      });
      await refreshCards();
      setNotice(
        needsModelChoice(app)
          ? `${toolNames[app]} 卡片已写入，请重启工具并在工具中选择模型。`
          : `${toolNames[app]} 卡片已更新，可点击「前往工具页启用」或到对应工具页切换连接模式。`,
      );
    }).finally(() => {
      setBusyToolKey(null);
    });
  };

  const handleOpenTool = (app: MituanToolId) => {
    if (onOpenTool) {
      onOpenTool(app);
      return;
    }
    const navButton = document
      .querySelector(`[data-tour="apps"] [data-app-glyph="${app}"]`)
      ?.closest("button");
    if (navButton instanceof HTMLButtonElement) {
      navButton.click();
      return;
    }
    try {
      localStorage.setItem("cc-switch-last-app", app);
      localStorage.setItem("cc-switch-last-view", "providers");
    } catch {
      // ignore storage write failures
    }
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      void (async () => {
        try {
          const current = await invoke<Record<string, unknown>>("get_settings");
          const visible =
            current &&
            typeof current.visibleApps === "object" &&
            current.visibleApps !== null
              ? (current.visibleApps as Record<string, boolean>)
              : {};
          if (visible[app] === false) {
            await invoke("save_settings", {
              settings: {
                ...current,
                visibleApps: { ...visible, [app]: true },
              },
            });
            await cache.invalidateQueries({ queryKey: ["settings"] });
            requestAnimationFrame(() => {
              document
                .querySelector(`[data-tour="apps"] [data-app-glyph="${app}"]`)
                ?.closest("button")
                ?.click();
            });
          }
        } catch {
          // ignore fallback settings read failures
        }
      })();
    }
  };

  const applyDefaults = () =>
    runTask("add", async () => {
      const next =
        await call<Pick<Session, "auto_setup" | "setup">>("apply_defaults");
      setAutoSetupState({
        manual: true,
        report: next.auto_setup,
        fallbackLines: next.setup,
      });
      await refreshCards();
      await refresh();
    });

  const openLogoutDialog = () => {
    setError(null);
    setDisableTokens(true);
    setConfirmOpen(true);
  };

  const closeLogoutDialog = () => {
    setError(null);
    setDisableTokens(true);
    setConfirmOpen(false);
  };

  const finishSignOut = (nextNotice: string) => {
    setPools([]);
    setBills({});
    setBillErrors({});
    setAutoSetupState(null);
    setSessionProvisioned(new Set());
    setLocalSession({ state: "signed_out" });
    setConfirmOpen(false);
    setDisableTokens(true);
    cache.clear();
    if (auth) {
      auth.notifySignedOut(nextNotice);
    } else {
      setNotice(nextNotice);
    }
  };

  const handleLogout = () => {
    auth?.setLoggingOut(true);
    return runTask("logout", async () => {
      let receipt: LogoutResult;
      try {
        receipt = await call<LogoutResult>("logout", {
          disableTokens,
        });
      } catch (err) {
        await refreshCards();
        throw err;
      }
      if (!auth) {
        await refreshCards();
      }
      const nextNotice =
        receipt.remote === "unconfirmed"
          ? "本机已退出并恢复原配置。服务器尚未确认会话注销，请到网页登录设备里核对会话。"
          : disableTokens
            ? "已退出米团账号，本机绑定的设备令牌均已停用。"
            : "已退出米团账号，未要求停用设备令牌。请妥善保管旧备份。";
      finishSignOut(nextNotice);
    }).finally(() => {
      auth?.setLoggingOut(false);
    });
  };

  const handleLocalRestoreLogout = () => {
    auth?.setLoggingOut(true);
    return runTask("logout", async () => {
      try {
        await call<LogoutResult>("logout", {
          disableTokens: false,
        });
      } catch (err) {
        await refreshCards();
        throw err;
      }
      if (!auth) {
        await refreshCards();
      }
      finishSignOut("已退出当前账号，并在本机切回原有工具配置。");
    }).finally(() => {
      auth?.setLoggingOut(false);
    });
  };

  if (billing) {
    return (
      <LedgerView
        session={session}
        pools={pools}
        bills={bills}
        billErrors={billErrors}
        busy={busy}
        error={error}
        onReload={() => void reload()}
        modeSwitcher={modeSwitcher}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <AppPageHeader
        icon={<KeyRound className="h-5 w-5" strokeWidth={1.5} />}
        title="米团账号"
        titleExtra={
          <HelpTip title="米团账号">
            首次登录会为本机已安装的工具自动添加可用号池卡片；日常可在此查看各池剩余额度、同步卡片或退出恢复原配置。
          </HelpTip>
        }
        actions={
          (signed && !autoSetupState) || isOffline || error ? (
            <Button
              type="button"
              variant="neutral"
              size="compact"
              disabled={busy}
              onClick={() => void reload()}
            >
              {busy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  刷新中…
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  刷新
                </>
              )}
            </Button>
          ) : null
        }
      />

      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        {signed ? (
          autoSetupState ? (
            <AutoSetupResultView
              username={session?.username}
              manual={autoSetupState.manual}
              report={autoSetupState.report}
              fallbackLines={autoSetupState.fallbackLines}
              busy={busy}
              onRetry={() => void applyDefaults()}
              error={confirmOpen ? null : error}
              onContinue={() => setAutoSetupState(null)}
            />
          ) : (
            <AccountSignedInView
              username={session?.username}
              pools={pools}
              busy={busy}
              busyToolKey={busyToolKey}
              error={confirmOpen ? null : error}
              notice={notice}
              resolveConnection={resolveConnection}
              onApplyDefaults={() => void applyDefaults()}
              onProvision={handleProvision}
              onOpenTool={handleOpenTool}
              onReload={() => void reload()}
              onOpenLogout={openLogoutDialog}
            />
          )
        ) : isOffline ? (
          <SettingsBody>
            {error && (
              <div role="alert">
                <Notice tone="danger" title={error.title}>
                  {error.detail}
                </Notice>
              </div>
            )}
            <div className="flex flex-col items-center justify-center rounded-panel border border-border bg-surface px-6 py-14 text-center">
              <span
                aria-hidden="true"
                className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-warning-soft text-warning-text"
              >
                <WifiOff className="h-5 w-5" strokeWidth={1.5} />
              </span>
              <h2 className="m-0 text-section text-fg-1">暂时无法连接米团</h2>
              <p className="mt-1.5 max-w-md text-body text-fg-2">
                当前网络无法连接米团面板读取号池与额度；本机已接入的 AI
                工具配置仍可照常使用。如需停用米团，也可直接在本地切回原有配置。
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <Button
                  type="button"
                  variant="solid"
                  size="compact"
                  disabled={busy}
                  onClick={() => void reload()}
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      正在重连…
                    </>
                  ) : (
                    <>
                      <RefreshCw className="h-3.5 w-3.5" />
                      重新连接
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="neutral"
                  size="compact"
                  disabled={busy}
                  onClick={() => void handleLocalRestoreLogout()}
                >
                  退出并恢复原配置
                </Button>
              </div>
            </div>
          </SettingsBody>
        ) : (
          <LoginCard
            session={session}
            busy={busy}
            error={confirmOpen ? null : error}
            notice={notice}
            onLogin={handleLogin}
            onVerify={handleVerify}
            onCancelVerify={handleCancelVerify}
            onReload={() => void reload()}
            onLocalRestoreLogout={() => void handleLocalRestoreLogout()}
          />
        )}
      </div>

      <LogoutDialog
        open={confirmOpen}
        disableTokens={disableTokens}
        busy={busy}
        error={confirmOpen ? error : null}
        onDisableTokensChange={setDisableTokens}
        onConfirm={() => void handleLogout()}
        onCancel={closeLogoutDialog}
      />
    </div>
  );
}

type UsageViewMode = "ledger" | "local";

export function Usage({ children }: { children: ReactNode }) {
  const [viewMode, setViewMode] = useState<UsageViewMode>("ledger");
  const windowControls = useContext(WindowControlsContext);

  const switcher = (
    <SegmentedControl<UsageViewMode>
      size="sm"
      aria-label="用量统计来源"
      value={viewMode}
      onValueChange={setViewMode}
      items={[
        { value: "ledger", label: "米团账本" },
        { value: "local", label: "本机统计" },
      ]}
    />
  );

  if (viewMode === "ledger") {
    return <Account billing modeSwitcher={switcher} />;
  }

  const dragAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div
        {...dragAttr}
        style={DRAG_REGION_STYLE as React.CSSProperties}
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-subtle py-2 pe-4 ps-6"
      >
        <p {...dragAttr} className="m-0 text-caption text-fg-2">
          本机金额按官方标价估算，受本地价格和倍率影响；实际扣费请看米团账本。
        </p>
        <div
          className="flex shrink-0 items-center gap-2"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          {switcher}
          {windowControls}
        </div>
      </div>
      <WindowControlsContext.Provider value={null}>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </WindowControlsContext.Provider>
    </div>
  );
}
