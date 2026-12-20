import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { settingsApi } from "@/lib/api/settings";
import type { Settings } from "@/types";
import {
  CC_SWITCH_BASE_VERSION,
  DEFAULT_MITUAN_APP_VERSION,
  MITUAN_WHATS_NEW_ENTRIES,
  MITUAN_WHATS_NEW_TYPE_LABELS,
  fetchMituanAppVersion,
  filterMituanEntriesSince,
  isNewerThanSeen,
  markSeen,
  normalizeAppVersion,
  type MituanWhatsNewEntry,
} from "./whatsNew";

/** 默认展开最新 3 个版本，更早的版本折叠 */
const EXPANDED_VERSIONS = 3;

export interface MituanWhatsNewDialogProps {
  open: boolean;
  onClose: () => void;
  /** 按版本从新到旧排列 */
  entries: readonly MituanWhatsNewEntry[];
  /** 升级自动弹出时传当前版本，标题显示「已更新到 vX.Y.Z」；手动点开不传，标题显示「近期更新」 */
  updatedTo?: string;
}

export function MituanWhatsNewDialog({
  open,
  onClose,
  entries,
  updatedTo,
}: MituanWhatsNewDialogProps) {
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!open) {
      setShowAll(false);
    }
  }, [open]);

  const visible = showAll ? entries : entries.slice(0, EXPANDED_VERSIONS);
  const hiddenCount = Math.max(0, entries.length - visible.length);
  const normalizedUpdatedTo = updatedTo
    ? normalizeAppVersion(updatedTo)
    : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        className="max-w-md"
        zIndex="top"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles
              aria-hidden="true"
              className="h-5 w-5 shrink-0 text-fg-1"
            />
            <span className="tabular-nums">
              {normalizedUpdatedTo
                ? `已更新到 v${normalizedUpdatedTo}`
                : "近期更新"}
            </span>
          </DialogTitle>
        </DialogHeader>

        {/* flex-auto + min-h-0：兼容 macOS / Linux WebKit 下 h-fit DialogContent 的滚动高度计算 */}
        <div className="min-h-0 flex-auto space-y-5 overflow-y-auto px-6 py-4">
          {visible.length === 0 ? (
            <p className="m-0 py-4 text-center text-body text-fg-3">
              当前版本暂无更新公告。
            </p>
          ) : (
            visible.map((entry) => (
              <section key={entry.version}>
                <h3 className="m-0 text-strong tabular-nums text-fg-1">
                  v{entry.version}
                </h3>
                <ul className="mt-2 space-y-1.5">
                  {entry.items.map((item, index) => (
                    <li
                      key={index}
                      className="flex items-start gap-2 text-body text-fg-1"
                    >
                      <span className="mt-0.5 shrink-0 rounded-control bg-subtle px-1.5 text-badge text-fg-2">
                        {MITUAN_WHATS_NEW_TYPE_LABELS[item.type]}
                      </span>
                      <span className="min-w-0">{item.text}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}

          {hiddenCount > 0 && (
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 text-caption text-fg-2 transition-colors hover:text-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setShowAll(true)}
            >
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
              还有 {hiddenCount} 个更早的版本
            </button>
          )}
        </div>

        <DialogFooter className="items-center justify-between gap-3">
          <span className="text-caption tabular-nums text-fg-3">
            基于 CC Switch {CC_SWITCH_BASE_VERSION}
          </span>
          <Button type="button" onClick={onClose}>
            知道了
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

let cachedMituanAppVersion: string | null = null;

export function resetMituanAppVersionCacheForTest(): void {
  cachedMituanAppVersion = null;
}

export function useMituanAppVersion(versionOverride?: string): string {
  const inTauri =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const [loadedVersion, setLoadedVersion] = useState<string>(() => {
    if (versionOverride) return normalizeAppVersion(versionOverride);
    if (!inTauri) return normalizeAppVersion(DEFAULT_MITUAN_APP_VERSION);
    return cachedMituanAppVersion ?? "";
  });

  useEffect(() => {
    if (versionOverride) {
      setLoadedVersion(normalizeAppVersion(versionOverride));
      return;
    }
    if (!inTauri) {
      setLoadedVersion(normalizeAppVersion(DEFAULT_MITUAN_APP_VERSION));
      return;
    }
    let active = true;
    void fetchMituanAppVersion().then((resolved) => {
      cachedMituanAppVersion = resolved;
      if (active) {
        setLoadedVersion(resolved);
      }
    });
    return () => {
      active = false;
    };
  }, [versionOverride, inTauri]);

  if (versionOverride) {
    return normalizeAppVersion(versionOverride);
  }
  if (!inTauri) {
    return normalizeAppVersion(DEFAULT_MITUAN_APP_VERSION);
  }
  return loadedVersion;
}

export interface MituanWhatsNewNoticeProps {
  /** 是否已完成登录放行（未登录或门禁锁定期间为 false，不查询也不弹窗） */
  active?: boolean;
  /**
   * 挂在主界面常驻节点（OfflineBanner）内时设为 true：
   * 复用 App 顶层已发起的 ["settings"] 查询结果，避免在孤立门禁测试中额外发起 get_settings。
   */
  waitForSettingsCache?: boolean;
  /** 仅测试覆盖使用 */
  entriesOverride?: readonly MituanWhatsNewEntry[];
  /** 仅测试覆盖使用 */
  currentVersionOverride?: string;
}

export function MituanWhatsNewNotice({
  active = true,
  waitForSettingsCache = false,
  entriesOverride,
  currentVersionOverride,
}: MituanWhatsNewNoticeProps) {
  const queryClient = useQueryClient();
  const { data: settings } = useQuery<Settings>({
    queryKey: ["settings"],
    queryFn: () => settingsApi.get(),
    enabled: active && !waitForSettingsCache,
  });

  const inTauri =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const { data: queriedVersion } = useQuery({
    queryKey: ["mituan-app-version"],
    queryFn: fetchMituanAppVersion,
    enabled: active && !currentVersionOverride && settings != null && inTauri,
    staleTime: Infinity,
  });

  const currentVersion = useMemo(() => {
    if (!active) return "";
    if (currentVersionOverride !== undefined) {
      return normalizeAppVersion(currentVersionOverride);
    }
    if (settings == null) return "";
    if (!inTauri) {
      return normalizeAppVersion(DEFAULT_MITUAN_APP_VERSION);
    }
    return queriedVersion ? normalizeAppVersion(queriedVersion) : "";
  }, [active, currentVersionOverride, settings, inTauri, queriedVersion]);

  const entries = entriesOverride ?? MITUAN_WHATS_NEW_ENTRIES;
  const seen = settings?.whatsNewSeenVersion?.trim() || undefined;
  const due =
    active &&
    settings != null &&
    Boolean(currentVersion) &&
    isNewerThanSeen(currentVersion, seen);

  const dueEntries = useMemo(
    () =>
      due && currentVersion
        ? filterMituanEntriesSince(entries, seen, currentVersion)
        : [],
    [due, entries, seen, currentVersion],
  );

  const [shown, setShown] = useState<{
    targetVersion: string;
    entries: MituanWhatsNewEntry[];
  } | null>(null);
  const [closedForVersion, setClosedForVersion] = useState<string | null>(null);
  const stampedVersionRef = useRef<string | null>(null);

  if (
    due &&
    dueEntries.length > 0 &&
    stampedVersionRef.current !== currentVersion &&
    shown?.targetVersion !== currentVersion
  ) {
    setShown({
      targetVersion: currentVersion,
      entries: dueEntries,
    });
  }

  const acknowledge = useCallback(
    async (versionToMark: string) => {
      stampedVersionRef.current = versionToMark;
      setClosedForVersion(versionToMark);
      if (!settings || !versionToMark) return;
      const nextSeen = markSeen(settings.whatsNewSeenVersion, versionToMark);
      if (nextSeen === settings.whatsNewSeenVersion) return;
      try {
        const { webdavSync: _, ...rest } = settings;
        const updatedSettings: Settings = {
          ...rest,
          whatsNewSeenVersion: nextSeen,
        };
        await settingsApi.save(updatedSettings);
        queryClient.setQueryData<Settings>(["settings"], (prev) =>
          prev ? { ...prev, whatsNewSeenVersion: nextSeen } : updatedSettings,
        );
      } catch {
        // 保存失败不阻断用户继续使用主界面
      }
    },
    [settings, queryClient],
  );

  // 全新安装（!seen）或中间版本 items 全空（dueEntries.length === 0）：不弹窗，静默记下当前版本
  const shouldStampSilently = due && (!seen || dueEntries.length === 0);
  useEffect(() => {
    if (
      !shouldStampSilently ||
      !currentVersion ||
      stampedVersionRef.current === currentVersion
    ) {
      return;
    }
    void acknowledge(currentVersion);
  }, [shouldStampSilently, currentVersion, acknowledge]);

  if (!active || !shown) return null;

  const isOpen = closedForVersion !== shown.targetVersion;

  return (
    <MituanWhatsNewDialog
      open={isOpen}
      onClose={() => void acknowledge(shown.targetVersion)}
      entries={shown.entries}
      updatedTo={shown.targetVersion}
    />
  );
}
