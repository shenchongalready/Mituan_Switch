import { Boxes } from "lucide-react";
import type { AppId } from "@/lib/api";
import { ProviderIcon } from "@/components/ProviderIcon";
import { orderAppIds } from "@/config/appConfig";
import { APP_IDS } from "@/config/appSpecs";
import { cn } from "@/lib/utils";

export type MituanAppGroupId =
  | "anthropic"
  | "openai"
  | "google"
  | "xai"
  | "cn"
  | "other";

export type CnGroupIconVariant =
  | "stack"
  | "ring4"
  | "ring6"
  | "ring4-lg"
  | "ring6-lg";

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

export const CN_RING_FILL_ORDER: readonly AppId[] = [
  "dsh",
  "kimi",
  "mcode",
  "zcode",
  "qoder",
  "workbuddy",
];

const CN_TOOL_ICON_NAME: Record<string, string> = {
  zcode: "zcode",
  qoder: "qoder",
  dsh: "deepseek",
  mcode: "minimax",
  kimi: "kimi",
  workbuddy: "workbuddy",
};

export const CN_ICON_VARIANT_STORAGE_KEY = "mituan-cn-group-icon-variant";

export function readCnGroupIconVariant(): CnGroupIconVariant {
  if (typeof window === "undefined") return "stack";
  try {
    const raw = window.localStorage.getItem(CN_ICON_VARIANT_STORAGE_KEY);
    if (
      raw === "stack" ||
      raw === "ring4" ||
      raw === "ring6" ||
      raw === "ring4-lg" ||
      raw === "ring6-lg"
    ) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return "stack";
}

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

/**
 * 国模组代表工具选取：
 * 优先取本机已安装的国模工具，不足时按 DeepSeek、Kimi、MiniMax、ZCode（及后续国模）顺序补齐。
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
    // 已安装工具优先（按补齐优先级或组顺序去重）
    for (const app of cnGroup.apps) {
      if (picked.length >= count) break;
      if (installedSet.has(app) && !picked.includes(app)) {
        picked.push(app);
      }
    }
  }

  for (const app of CN_RING_FILL_ORDER) {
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
 * 侧栏分组图标：
 * - Anthropic / OpenAI / Google / xAI：上游已有公司图标
 * - 其他：通用组合图标（Boxes）
 * - 国模：支持 A（横向叠放四成，带侧栏底色描边）与 B（4 图标 / 6 图标环形，含默认尺寸与放大一档）
 */
export function GroupHeaderIcon({
  groupId,
  cnVariant,
  installedApps,
  hasInstalledGrouping,
  cutoutBgClass = "border-sidebar bg-sidebar",
  railMode = false,
}: {
  groupId: MituanAppGroupId;
  cnVariant: CnGroupIconVariant;
  installedApps?: readonly AppId[];
  hasInstalledGrouping?: boolean;
  /** 横向叠放描边与遮罩底色，跟随所在行底色（侧栏底色 / 悬停底色 / 选中底色） */
  cutoutBgClass?: string;
  railMode?: boolean;
}) {
  const group = MITUAN_APP_GROUPS.find((g) => g.id === groupId)!;
  const isStackLayout = !railMode && cnVariant === "stack";
  const isLargeRing =
    !railMode && (cnVariant === "ring4-lg" || cnVariant === "ring6-lg");

  const slotClass = railMode
    ? "flex h-6 w-6 shrink-0 items-center justify-center"
    : isStackLayout
      ? "flex h-[18px] w-[33px] shrink-0 items-center justify-start"
      : isLargeRing
        ? "flex h-6 w-6 shrink-0 items-center justify-center"
        : "flex h-[18px] w-[18px] shrink-0 items-center justify-center";

  if (group.companyIcon) {
    return (
      <span aria-hidden="true" data-group-icon={group.id} className={slotClass}>
        <ProviderIcon
          icon={group.companyIcon}
          name=""
          size={railMode ? 17 : 15}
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
        className={cn(slotClass, "text-fg-2")}
      >
        <Boxes
          className={railMode ? "h-[17px] w-[17px]" : "h-[15px] w-[15px]"}
          strokeWidth={1.65}
        />
      </span>
    );
  }

  // 国模组图标：方案 A（横向叠放）
  if (cnVariant === "stack") {
    const stackApps = selectCnRepresentativeApps(
      3,
      installedApps,
      hasInstalledGrouping,
    );
    const discSize = railMode ? 13 : 15;
    const iconSize = railMode ? 8.5 : 9.5;
    const overlapPx = railMode ? 5.2 : 6; // 精确 40% 叠压（6 / 15 = 0.4）

    return (
      <span
        aria-hidden="true"
        data-group-icon="cn"
        data-cn-variant="stack"
        className={cn(slotClass, railMode && "w-[27px] justify-center")}
      >
        <span className="inline-flex items-center">
          {stackApps.map((app, index) => (
            <span
              key={app}
              style={{
                width: `${discSize}px`,
                height: `${discSize}px`,
                marginInlineStart: index === 0 ? "0px" : `-${overlapPx}px`,
                zIndex: index + 1,
              }}
              className={cn(
                "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border-[1.5px] transition-colors",
                cutoutBgClass,
              )}
            >
              <ProviderIcon
                icon={CN_TOOL_ICON_NAME[app]}
                name=""
                size={iconSize}
                showFallback={false}
              />
            </span>
          ))}
        </span>
      </span>
    );
  }

  // 国模组图标：方案 B（环形，沿圆周等距排成一圈，中间留空）
  const isSix = cnVariant === "ring6" || cnVariant === "ring6-lg";
  const ringApps = isSix
    ? (["zcode", "qoder", "dsh", "mcode", "kimi", "workbuddy"] as const)
    : selectCnRepresentativeApps(4, installedApps, hasInstalledGrouping);

  const boxSize = railMode
    ? 22
    : cnVariant === "ring6-lg"
      ? 24
      : cnVariant === "ring4-lg"
        ? 22
        : 18;
  const itemSize = isSix
    ? boxSize >= 24
      ? 7.4
      : boxSize >= 22
        ? 6.6
        : 5.3
    : boxSize >= 22
      ? 8.2
      : 6.6;
  // 沿圆周从 12 点钟方向（-90°）等距排列，中心留出清晰空洞
  const radius = (boxSize - itemSize) / 2;
  const startAngleDeg = -90;

  return (
    <span
      aria-hidden="true"
      data-group-icon="cn"
      data-cn-variant={cnVariant}
      className={slotClass}
    >
      <span
        className="relative inline-block shrink-0"
        style={{ width: `${boxSize}px`, height: `${boxSize}px` }}
      >
        {ringApps.map((app, index) => {
          const angleRad =
            ((startAngleDeg + (360 / ringApps.length) * index) * Math.PI) / 180;
          const cx = boxSize / 2 + radius * Math.cos(angleRad);
          const cy = boxSize / 2 + radius * Math.sin(angleRad);
          return (
            <span
              key={app}
              className="absolute inline-flex items-center justify-center"
              style={{
                width: `${itemSize}px`,
                height: `${itemSize}px`,
                left: `${cx - itemSize / 2}px`,
                top: `${cy - itemSize / 2}px`,
              }}
            >
              <ProviderIcon
                icon={CN_TOOL_ICON_NAME[app]}
                name=""
                size={itemSize}
                showFallback={false}
              />
            </span>
          );
        })}
      </span>
    </span>
  );
}
