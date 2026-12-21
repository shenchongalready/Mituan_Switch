import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import type { AppId } from "@/lib/api";
import type { VisibleApps } from "@/types";
import { useAppDisplayOrder } from "@/hooks/useAppDisplayOrder";
import type { AppNavStatus } from "@/hooks/useSidebarStatus";
import { useSettingsQuery } from "@/lib/query";
import { HoverTip } from "@/components/ui/hover-tip";
import { cn } from "@/lib/utils";
import {
  GroupHeaderIcon,
  groupOfApp,
  MITUAN_APP_GROUPS,
  orderGroupApps,
  type MituanAppGroupId,
} from "./appGroups";

export const SIDEBAR_GROUP_OPEN_STORAGE_KEY = "mituan-sidebar-group-open";

type ManualGroupState = Partial<Record<MituanAppGroupId, boolean>>;

function readManualGroupState(): ManualGroupState {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SIDEBAR_GROUP_OPEN_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const result: ManualGroupState = {};
    for (const group of MITUAN_APP_GROUPS) {
      const val = (parsed as Record<string, unknown>)[group.id];
      if (typeof val === "boolean") {
        result[group.id] = val;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function writeManualGroupState(state: ManualGroupState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      SIDEBAR_GROUP_OPEN_STORAGE_KEY,
      JSON.stringify(state),
    );
  } catch {
    // ignore storage write failures
  }
}

export interface SidebarAppItemProps {
  app: AppId;
  collapsed: boolean;
  selected: boolean;
  status: AppNavStatus;
  onSelect: () => void;
}

export interface SidebarAppGroupsProps {
  apps?: readonly AppId[];
  collapsed: boolean;
  activeApp: AppId;
  onAppPage: boolean;
  visibleApps: VisibleApps;
  appOrder?: readonly string[];
  installedApps?: readonly AppId[];
  hasInstalledGrouping?: boolean;
  appStatus: (app: AppId) => AppNavStatus;
  onSelectApp?: (app: AppId) => void;
  Item?: ComponentType<SidebarAppItemProps>;
  renderItem?: (app: AppId) => ReactNode;
}

export function SidebarAppGroups({
  collapsed,
  activeApp,
  onAppPage,
  visibleApps,
  appOrder: appOrderProp,
  installedApps: installedAppsProp,
  hasInstalledGrouping: hasInstalledGroupingProp,
  appStatus,
  onSelectApp,
  Item,
  renderItem,
}: SidebarAppGroupsProps) {
  const renderApp = (app: AppId): ReactNode => {
    if (renderItem) return renderItem(app);
    if (Item) {
      return (
        <Item
          key={app}
          app={app}
          collapsed={collapsed}
          selected={onAppPage && activeApp === app}
          status={appStatus(app)}
          onSelect={() => onSelectApp?.(app)}
        />
      );
    }
    return null;
  };
  const { i18n } = useTranslation();
  const { data: settings } = useSettingsQuery();
  const detectedOrder = useAppDisplayOrder(settings, i18n?.language);
  const appOrder = appOrderProp ?? settings?.appOrder;
  const installedApps = installedAppsProp ?? detectedOrder.installedApps;
  const hasInstalledGrouping =
    hasInstalledGroupingProp ?? detectedOrder.hasInstalledGrouping;
  // Installation reports are hints. Rust confirms with the exact same detector as provisioning.
  const cache = useQueryClient();
  const detected = hasInstalledGrouping ? installedApps.join(",") : "";
  useEffect(() => {
    if (!detected || !isTauri()) return;
    const timer = setTimeout(() => {
      void invoke<boolean>("mituan_account", {
        action: "detect_apps",
        args: {},
      })
        .then((changed) => {
          if (changed)
            return cache.invalidateQueries({ queryKey: ["settings"] });
        })
        .catch(() => {});
    }, 750);
    return () => clearTimeout(timer);
  }, [cache, detected]);
  const idPrefix = useId();
  const [manualOpen, setManualOpen] =
    useState<ManualGroupState>(readManualGroupState);
  const installedSet = new Set<AppId>(
    hasInstalledGrouping ? installedApps : [],
  );

  // 切换到其他组的工具（例如从米团账号页跳转启用或托盘导航）时，若目标组曾被手动折叠则自动展开
  const prevActiveKeyRef = useRef(onAppPage ? activeApp : null);
  useEffect(() => {
    const currKey = onAppPage ? activeApp : null;
    const prevKey = prevActiveKeyRef.current;
    prevActiveKeyRef.current = currKey;
    if (currKey && currKey !== prevKey) {
      const targetGroup = groupOfApp(currKey);
      if (targetGroup && manualOpen[targetGroup] === false) {
        setManualOpen((prev) => {
          const next = { ...prev, [targetGroup]: true };
          writeManualGroupState(next);
          return next;
        });
      }
    }
  }, [activeApp, onAppPage, manualOpen]);

  const setGroupOpen = (groupId: MituanAppGroupId, nextOpen: boolean) => {
    setManualOpen((prev) => {
      const next = { ...prev, [groupId]: nextOpen };
      writeManualGroupState(next);
      return next;
    });
  };

  const visibleGroups = MITUAN_APP_GROUPS.map((group) => {
    const apps = orderGroupApps(group.apps, {
      visibleApps,
      savedAppOrder: appOrder,
      installedApps,
      hasInstalledGrouping,
    });
    return { group, apps };
  }).filter(({ apps }) => apps.length > 0);

  if (visibleGroups.length === 0) {
    return null;
  }

  const autoExpandSparse = visibleGroups.length <= 2;

  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1.5 py-0.5">
        {visibleGroups.map(({ group, apps }) => {
          const hasInstalled =
            hasInstalledGrouping && apps.some((app) => installedSet.has(app));
          const hasActive = onAppPage && apps.includes(activeApp);
          const isOpen =
            manualOpen[group.id] ??
            (hasInstalled || hasActive || autoExpandSparse);
          const hasAlert = apps.some((app) => appStatus(app).alert);
          const panelId = `${idPrefix}-rail-${group.id}`;

          if (!isOpen) {
            const collapsedTip = `${group.label} · 已折叠 ${apps.length} 项（点击展开）`;
            return (
              <div key={group.id} className="flex flex-col items-center">
                <HoverTip
                  content={collapsedTip}
                  side="right"
                  disableHoverableContent
                >
                  <button
                    type="button"
                    data-sidebar-group={group.id}
                    aria-expanded={false}
                    aria-controls={panelId}
                    aria-label={collapsedTip}
                    onClick={() => setGroupOpen(group.id, true)}
                    className={cn(
                      "group/rail relative mx-auto flex h-8 w-rail-item shrink-0 items-center justify-center rounded-[10px] border border-dashed border-border-strong transition-colors hover:bg-subtle",
                      hasActive
                        ? "border-solid bg-selected hover:bg-selected"
                        : "bg-sidebar",
                    )}
                  >
                    <GroupHeaderIcon
                      groupId={group.id}
                      installedApps={installedApps}
                      hasInstalledGrouping={hasInstalledGrouping}
                      railMode
                    />
                    {hasAlert && (
                      <span
                        aria-hidden="true"
                        className="absolute -end-0.5 -top-0.5 h-2 w-2 rounded-full bg-danger"
                      />
                    )}
                  </button>
                </HoverTip>
                <div id={panelId} hidden className="hidden">
                  {onSelectApp &&
                    apps.map((app) => (
                      <button
                        key={app}
                        type="button"
                        tabIndex={-1}
                        onClick={() => onSelectApp(app)}
                      >
                        <span data-app-glyph={app} />
                      </button>
                    ))}
                </div>
              </div>
            );
          }

          return (
            <div
              key={group.id}
              id={panelId}
              role="group"
              aria-label={group.label}
              data-sidebar-group={group.id}
              className="mx-auto flex flex-col items-center gap-0.5 rounded-[10px] border border-border bg-subtle p-[2px] [&_[data-app-glyph-badge]>span]:bg-subtle [&_[aria-current=page]_[data-app-glyph-badge]>span]:bg-selected"
            >
              {apps.map((app) => renderApp(app))}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-0.5">
      {visibleGroups.map(({ group, apps }) => {
        const hasInstalled =
          hasInstalledGrouping && apps.some((app) => installedSet.has(app));
        const hasActive = onAppPage && apps.includes(activeApp);
        const isOpen =
          manualOpen[group.id] ??
          (hasInstalled || hasActive || autoExpandSparse);
        const hasAlert = apps.some((app) => appStatus(app).alert);
        const panelId = `${idPrefix}-group-${group.id}`;
        const highlightCollapsedHeader = !isOpen && hasActive;

        return (
          <div
            key={group.id}
            data-sidebar-group={group.id}
            className="flex flex-col"
          >
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId}
              onClick={() => setGroupOpen(group.id, !isOpen)}
              className={cn(
                "mx-2 flex h-nav-row w-[184px] shrink-0 items-center gap-2 rounded-control px-2 text-start text-caption font-medium transition-colors hover:bg-subtle",
                highlightCollapsedHeader
                  ? "bg-selected font-semibold text-fg-1 [--group-cutout-bg:var(--bg-selected)] hover:bg-selected hover:[--group-cutout-bg:var(--bg-selected)]"
                  : "text-fg-2 [--group-cutout-bg:var(--bg-sidebar)] hover:text-fg-1 hover:[--group-cutout-bg:var(--bg-subtle)]",
              )}
            >
              <GroupHeaderIcon
                groupId={group.id}
                installedApps={installedApps}
                hasInstalledGrouping={hasInstalledGrouping}
              />
              <span className="min-w-0 flex-1 truncate">{group.label}</span>
              {!isOpen && hasAlert && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-danger"
                />
              )}
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  "h-3.5 w-3.5 shrink-0 text-fg-3 transition-transform duration-150 motion-reduce:transition-none",
                  isOpen && "rotate-90",
                )}
                strokeWidth={1.75}
              />
            </button>

            {isOpen ? (
              <div
                id={panelId}
                role="group"
                aria-label={group.label}
                className="flex flex-col pb-0.5 [&>button]:ps-5"
              >
                {apps.map((app) => renderApp(app))}
              </div>
            ) : (
              <div id={panelId} hidden className="hidden">
                {onSelectApp &&
                  apps.map((app) => (
                    <button
                      key={app}
                      type="button"
                      tabIndex={-1}
                      onClick={() => onSelectApp(app)}
                    >
                      <span data-app-glyph={app} />
                    </button>
                  ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
