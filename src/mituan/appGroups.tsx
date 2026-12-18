import { Boxes } from "lucide-react";
import type { AppId } from "@/lib/api";
import { ProviderIcon } from "@/components/ProviderIcon";
import { orderAppIds } from "@/config/appConfig";
import { APP_IDS } from "@/config/appSpecs";
import { cn } from "@/lib/utils";
import { supported } from "./policy";

export type MituanAppGroupId =
  | "anthropic"
  | "openai"
  | "google"
  | "xai"
  | "cn"
  | "other";

export interface MituanAppGroupSpec {
  id: MituanAppGroupId;
  label: string;
  /** 上游 ProviderIcon 名称；null 表示使用自定义组图标（国模 / 其他） */
  companyIcon: string | null;
  apps: readonly AppId[];
}

export const MITUAN_APP_GROUPS: readonly MituanAppGroupSpec[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    companyIcon: "anthropic",
    apps: ["claude", "claude-desktop"],
  },
  {
    id: "openai",
    label: "OpenAI",
    companyIcon: "openai",
    apps: ["codex"],
  },
  {
    id: "google",
    label: "Google",
    companyIcon: "google",
    apps: ["gemini", "agy"],
  },
  {
    id: "xai",
    label: "xAI",
    companyIcon: "xai",
    apps: ["grokbuild"],
  },
  {
    id: "cn",
    label: "国模",
    companyIcon: null,
    apps: ["zcode", "qoder", "dsh", "mcode", "kimi", "workbuddy"],
  },
  {
    id: "other",
    label: "其他",
    companyIcon: null,
    apps: ["opencode"],
  },
] as const;

export const CN_STACK_FALLBACK_ORDER: readonly AppId[] = [
  "dsh",
  "kimi",
  "mcode",
];

const CN_TOOL_ICON_NAME: Record<string, string> = {
  zcode: "zcode",
  qoder: "qoder",
  dsh: "deepseek",
  mcode: "minimax",
  kimi: "kimi",
  workbuddy: "workbuddy",
};

/** 自带完整圆角方块底色的国模图标，无需再叠一层卡片浅底 */
const CN_NATIVE_TILE_APPS = new Set<AppId>(["zcode", "workbuddy"]);

const ALL_SUPPORTED_VISIBLE: Partial<Record<AppId, boolean>> =
  Object.fromEntries(APP_IDS.map((id) => [id, supported(id)]));

/**
 * 组内排序：
 * 1. 先按用户保存的拖动顺序 `savedAppOrder` 排本组工具（未出现过的按组内默认顺序补齐），严禁跨组；
 * 2. 若安装状态已解析（`hasInstalledGrouping`），组内已安装工具排前、未安装排后，各自保持组内拖动次序。
 */
export function orderGroupApps(
  groupApps: readonly AppId[],
  options: {
    visibleApps: Partial<Record<AppId, boolean>>;
    savedAppOrder?: readonly string[];
    installedApps?: readonly AppId[];
    hasInstalledGrouping?: boolean;
  },
): AppId[] {
  const groupSet = new Set<string>(groupApps);
  const supportedSet = new Set<string>(APP_IDS);
  const allowedDefaults = groupApps.filter(
    (app) => supportedSet.has(app) && options.visibleApps[app] !== false,
  );
  if (allowedDefaults.length === 0) return [];

  const filteredSaved = options.savedAppOrder?.filter(
    (id) => groupSet.has(id) && options.visibleApps[id as AppId] !== false,
  );
  const baseInGroup = orderAppIds(filteredSaved, allowedDefaults).filter(
    (app) => groupSet.has(app) && options.visibleApps[app] !== false,
  );

  if (!options.hasInstalledGrouping || !options.installedApps) {
    return baseInGroup;
  }

  const installedSet = new Set<AppId>(options.installedApps);
  const installed = baseInGroup.filter((app) => installedSet.has(app));
  const notInstalled = baseInGroup.filter((app) => !installedSet.has(app));
  return [...installed, ...notInstalled];
}

export interface MituanAppPageSection<TRow> {
  key: MituanAppGroupId;
  title: string;
  apps: AppId[];
  installedIds: AppId[];
  rows: TRow[];
}

/**
 * 「应用」页按六组构建分区（不受侧栏隐藏开关影响，保证被隐藏的应用仍可在「应用」页重新打开开关）。
 */
export function buildMituanAppSections<TRow>(options: {
  appOrder?: readonly string[];
  installedApps?: readonly AppId[];
  hasInstalledGrouping?: boolean;
  toRow: (app: AppId) => TRow;
}): MituanAppPageSection<TRow>[] {
  const installedSet = new Set<AppId>(
    options.hasInstalledGrouping && options.installedApps
      ? options.installedApps
      : [],
  );
  return MITUAN_APP_GROUPS.map((group) => {
    const apps = orderGroupApps(group.apps, {
      visibleApps: ALL_SUPPORTED_VISIBLE,
      savedAppOrder: options.appOrder,
      installedApps: options.installedApps,
      hasInstalledGrouping: options.hasInstalledGrouping,
    });
    return {
      key: group.id,
      title: group.label,
      apps,
      installedIds: options.hasInstalledGrouping
        ? apps.filter((id) => installedSet.has(id))
        : [],
      rows: apps.map(options.toRow),
    };
  }).filter((section) => section.rows.length > 0);
}

/**
 * 国模组代表工具选取：
 * 优先取本机已安装的国模工具，不足时按 DeepSeek、Kimi、MiniMax 顺序补齐。
 */
export function selectCnRepresentativeApps(
  count: number,
  installedApps?: readonly AppId[],
  hasInstalledGrouping?: boolean,
): AppId[] {
  const cnGroup = MITUAN_APP_GROUPS.find((g) => g.id === "cn")!;
  const cnSet = new Set<AppId>(cnGroup.apps);
  const picked: AppId[] = [];

  if (hasInstalledGrouping && installedApps) {
    const installedSet = new Set<AppId>(installedApps);
    for (const app of cnGroup.apps) {
      if (picked.length >= count) break;
      if (installedSet.has(app) && !picked.includes(app)) {
        picked.push(app);
      }
    }
  }

  for (const app of CN_STACK_FALLBACK_ORDER) {
    if (picked.length >= count) break;
    if (cnSet.has(app) && !picked.includes(app)) {
      picked.push(app);
    }
  }

  return picked.slice(0, count);
}

export function groupOfApp(app: AppId): MituanAppGroupId | null {
  for (const group of MITUAN_APP_GROUPS) {
    if (group.apps.includes(app)) {
      return group.id;
    }
  }
  return null;
}

/**
 * 号池图标：GPT 池使用 OpenAI 图标，MiniMax（claude）池使用 MiniMax 图标。
 */
export function poolIconName(poolType?: string): "openai" | "minimax" | null {
  if (poolType === "gpt") return "openai";
  if (poolType === "claude" || poolType === "minimax") return "minimax";
  return null;
}

export function PoolGlyph({
  poolType,
  size = 16,
  className,
}: {
  poolType?: string;
  size?: number;
  className?: string;
}) {
  const icon = poolIconName(poolType);
  if (!icon) return null;
  return (
    <span
      aria-hidden="true"
      data-pool-icon={icon}
      className={cn(
        "inline-flex shrink-0 items-center justify-center text-fg-1",
        className,
      )}
    >
      <ProviderIcon icon={icon} name="" size={size} showFallback={false} />
    </span>
  );
}

/**
 * 侧栏与应用页分组图标：
 * - Anthropic / OpenAI / Google / xAI：上游已有公司图标，固定 18px 槽位
 * - 其他：通用组合图标（Boxes），固定 18px 槽位
 * - 国模：
 *   - 展开态：三个与侧栏工具同尺寸（16px 级）的圆角底块图标横向叠放，后一个压住前一个 40%（8/20），
 *     带与所在行底色一致的描边；仅国模这一行图标区自然加宽，其他五组位置不变。
 *   - 窄条态（railMode）：只显示 1 个代表工具图标。
 */
export function GroupHeaderIcon({
  groupId,
  installedApps,
  hasInstalledGrouping,
  railMode = false,
}: {
  groupId: MituanAppGroupId;
  installedApps?: readonly AppId[];
  hasInstalledGrouping?: boolean;
  railMode?: boolean;
}) {
  const group = MITUAN_APP_GROUPS.find((g) => g.id === groupId)!;
  const standardSlotClass = railMode
    ? "flex h-6 w-6 shrink-0 items-center justify-center"
    : "flex h-[18px] w-[18px] shrink-0 items-center justify-center";

  if (group.companyIcon) {
    return (
      <span
        aria-hidden="true"
        data-group-icon={group.id}
        className={standardSlotClass}
      >
        <ProviderIcon
          icon={group.companyIcon}
          name=""
          size={railMode ? 17 : 16}
          showFallback={false}
        />
      </span>
    );
  }

  if (groupId === "other") {
    return (
      <span
        aria-hidden="true"
        data-group-icon="other"
        className={cn(standardSlotClass, "text-fg-2")}
      >
        <Boxes
          className={railMode ? "h-[17px] w-[17px]" : "h-4 w-4"}
          strokeWidth={1.65}
        />
      </span>
    );
  }

  if (railMode) {
    const [singleApp] = selectCnRepresentativeApps(
      1,
      installedApps,
      hasInstalledGrouping,
    );
    return (
      <span
        aria-hidden="true"
        data-group-icon="cn"
        data-cn-stack-count="1"
        className={standardSlotClass}
      >
        <ProviderIcon
          icon={CN_TOOL_ICON_NAME[singleApp]}
          name=""
          size={17}
          showFallback={false}
        />
      </span>
    );
  }

  const stackApps = selectCnRepresentativeApps(
    3,
    installedApps,
    hasInstalledGrouping,
  );
  const tileSize = 20;
  const overlapPx = 8; // 8 / 20 = 40% 横向叠压

  return (
    <span
      aria-hidden="true"
      data-group-icon="cn"
      data-cn-stack-count={stackApps.length}
      className="inline-flex h-5 shrink-0 items-center"
    >
      {stackApps.map((app, index) => {
        const isNativeTile = CN_NATIVE_TILE_APPS.has(app);
        return (
          <span
            key={app}
            data-cn-stack-app={app}
            style={{
              width: `${tileSize}px`,
              height: `${tileSize}px`,
              marginInlineStart: index === 0 ? "0px" : `-${overlapPx}px`,
              zIndex: index + 1,
              boxShadow:
                app === "workbuddy"
                  ? "0 0 0 1.75px var(--group-cutout-bg, var(--bg-sidebar))"
                  : "inset 0 0 0 1px hsl(var(--border)), 0 0 0 1.75px var(--group-cutout-bg, var(--bg-sidebar))",
            }}
            className={cn(
              "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[5px]",
              !isNativeTile && "bg-surface",
            )}
          >
            <ProviderIcon
              icon={CN_TOOL_ICON_NAME[app]}
              name=""
              size={isNativeTile ? tileSize : 15}
              showFallback={false}
            />
          </span>
        );
      })}
    </span>
  );
}
