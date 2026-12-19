import {
  CheckCircle2,
  ChevronRight,
  Info,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import type { CardChip } from "@/components/providers/presentation";
import {
  SettingsBlock,
  SettingsBody,
  SettingsCard,
  SettingsRow,
} from "@/components/settings/SettingsLayout";
import { AppGlyph } from "@/components/shell/AppGlyph";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { PoolGlyph } from "./appGroups";
import type { FriendlyError } from "./errors";
import {
  nextStep,
  connectionLabel,
  needsModelChoice,
  toolNames,
  type MituanToolId,
} from "./policy";
import type {
  AutoSetupConflictItem,
  AutoSetupReport,
  AutoSetupSkippedItem,
  AutoSetupToolItem,
} from "./types";

interface AutoSetupResultViewProps {
  manual?: boolean;
  syncOnly?: boolean;
  fullWindow?: boolean;
  finishLabel?: string;
  username?: string;
  report?: AutoSetupReport | null;
  fallbackLines?: string[];
  error?: FriendlyError | null;
  busy: boolean;
  onRetry: () => void;
  onContinue: () => void;
}

interface GroupedToolItems {
  app: MituanToolId;
  items: AutoSetupToolItem[];
  restartRequired: boolean;
}

const VENDOR_LOGIN_TOOLS: readonly MituanToolId[] = [
  "qoder",
  "zcode",
  "workbuddy",
];

const POOL_WIDE_SKIP_CODES = new Set([
  "POOL_PAUSED",
  "POOL_UNAUTHORIZED",
  "MODELS_UNAVAILABLE",
  "POOL_CHANGED",
  "PROVISION_FAILED",
]);

function isUnchangedCard(item: AutoSetupToolItem): boolean {
  return item.status === "unchanged" || item.code === "UP_TO_DATE";
}

function isCreatedCard(item: AutoSetupToolItem): boolean {
  return item.status === "created" || item.code === "CARD_CREATED";
}

interface PoolTag {
  key: string;
  poolTitle: string;
  poolType?: string;
}

interface VerbatimReasonEntry {
  reason: string;
  pools: PoolTag[];
}

function groupVerbatimReasons(
  items: ReadonlyArray<{
    pool_title?: string;
    pool_type?: string;
    plan_id?: string | null;
    reason: string;
  }>,
): VerbatimReasonEntry[] {
  const byReason = new Map<string, PoolTag[]>();
  for (const item of items) {
    // 原样保留后端返回的 reason 字符串，不做任何截断、正则解析或拼接
    const rawReason = item.reason;
    const pools = byReason.get(rawReason) ?? [];
    if (item.pool_title) {
      const poolKey = `${item.plan_id ?? ""}::${item.pool_type ?? ""}::${item.pool_title}`;
      if (!pools.some((p) => p.key === poolKey)) {
        pools.push({
          key: poolKey,
          poolTitle: item.pool_title,
          poolType: item.pool_type,
        });
      }
    }
    byReason.set(rawReason, pools);
  }
  return Array.from(byReason.entries()).map(([reason, pools]) => ({
    reason,
    pools,
  }));
}

function VerbatimReasonBlocks({
  entries,
}: {
  entries: readonly VerbatimReasonEntry[];
}) {
  return (
    <div className="space-y-1">
      {entries.map((entry, idx) => (
        <div key={idx} className="space-y-0.5">
          {entry.pools.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-caption text-fg-3">
              {entry.pools.map((p) => (
                <span
                  key={p.key}
                  className="inline-flex items-center gap-1 rounded-[4px] bg-subtle px-1.5 py-0.5 text-fg-2"
                >
                  {p.poolType && <PoolGlyph poolType={p.poolType} size={12} />}
                  <span>{p.poolTitle}</span>
                </span>
              ))}
            </div>
          )}
          <div className="break-words text-caption text-fg-2">
            {entry.reason}
          </div>
        </div>
      ))}
    </div>
  );
}

interface DisplayConflictRow {
  key: string;
  app: MituanToolId;
  entries: VerbatimReasonEntry[];
}

function groupConflictRows(
  conflicts: readonly AutoSetupConflictItem[],
): DisplayConflictRow[] {
  const byApp = new Map<MituanToolId, AutoSetupConflictItem[]>();
  for (const item of conflicts) {
    const list = byApp.get(item.app) ?? [];
    list.push(item);
    byApp.set(item.app, list);
  }
  return Array.from(byApp.entries()).map(([app, items]) => ({
    key: `conflict-${app}`,
    app,
    entries: groupVerbatimReasons(items),
  }));
}

interface DisplaySkipRow {
  key: string;
  kind: "pool" | "tool";
  app?: MituanToolId;
  poolTitle?: string;
  poolType?: string;
  toolCount?: number;
  chip: CardChip;
  entries: VerbatimReasonEntry[];
}

function resolveToolSkipChip(items: readonly AutoSetupSkippedItem[]): CardChip {
  if (items.some((i) => i.status === "failed")) {
    return { key: "failed", label: "写入失败", tone: "danger" };
  }
  if (items.some((i) => i.status === "deferred")) {
    return { key: "deferred", label: "暂缓", tone: "warning" };
  }
  return { key: "skipped", label: "已跳过", tone: "outline" };
}

function resolvePoolSkipChip(item: AutoSetupSkippedItem): CardChip {
  if (item.status === "failed") {
    return { key: "failed", label: "令牌未就绪", tone: "danger" };
  }
  if (item.code === "POOL_PAUSED") {
    return { key: "paused", label: "号池暂停", tone: "outline" };
  }
  return { key: "skipped", label: "已跳过", tone: "outline" };
}

function groupActionableSkipRows(
  actionableSkips: readonly AutoSetupSkippedItem[],
): DisplaySkipRow[] {
  const poolBuckets = new Map<string, AutoSetupSkippedItem[]>();
  const remaining: AutoSetupSkippedItem[] = [];

  for (const item of actionableSkips) {
    if (item.pool_title && item.code && POOL_WIDE_SKIP_CODES.has(item.code)) {
      const bucketKey = `${item.plan_id ?? ""}::${item.pool_type ?? ""}::${item.pool_title}::${item.status ?? ""}::${item.code}::${item.reason}`;
      const list = poolBuckets.get(bucketKey) ?? [];
      list.push(item);
      poolBuckets.set(bucketKey, list);
    } else {
      remaining.push(item);
    }
  }

  const rows: DisplaySkipRow[] = [];

  for (const [bucketKey, items] of poolBuckets.entries()) {
    const distinctApps = new Set(items.map((i) => i.app));
    if (distinctApps.size >= 2) {
      const first = items[0];
      rows.push({
        key: `pool-${bucketKey}`,
        kind: "pool",
        poolTitle: first.pool_title,
        poolType: first.pool_type,
        toolCount: distinctApps.size,
        chip: resolvePoolSkipChip(first),
        entries: [{ reason: first.reason, pools: [] }],
      });
    } else {
      remaining.push(...items);
    }
  }

  const byApp = new Map<MituanToolId, AutoSetupSkippedItem[]>();
  for (const item of remaining) {
    const list = byApp.get(item.app) ?? [];
    list.push(item);
    byApp.set(item.app, list);
  }

  for (const [app, items] of byApp.entries()) {
    rows.push({
      key: `skip-${app}`,
      kind: "tool",
      app,
      chip: resolveToolSkipChip(items),
      entries: groupVerbatimReasons(items),
    });
  }

  return rows;
}

function modeChipForItem(item: AutoSetupToolItem) {
  if (item.mode === "route") {
    return { key: "mode", label: "路由已启用", tone: "route" as const };
  }
  if (item.mode === "stack") {
    return { key: "mode", label: "聚合已启用", tone: "stack" as const };
  }
  return {
    key: "mode",
    label:
      item.app === "opencode" || needsModelChoice(item.app)
        ? "已添加至配置"
        : "直连已启用",
    tone: "direct" as const,
  };
}

function formatOriginalCardSummary(group: GroupedToolItems): string {
  const named = group.items.find(
    (item) => item.original_card_name && item.original_card_name.trim(),
  )?.original_card_name;
  if (
    group.app === "grokbuild" &&
    group.items[0].original_card_id === "grokbuild-official"
  ) {
    return `切回「${named?.trim() || "Grok Official"}」会移除米团模型，保留 MCP 等原设置。`;
  }
  if (named) {
    return `保存在「${named.trim()}」卡片`;
  }
  if (needsModelChoice(group.app)) {
    const first = group.items[0];
    if (["dsh", "kimi", "workbuddy", "qoder", "zcode"].includes(group.app)) {
      return `保留原有默认模型。${nextStep(group.app, first.pool_type ?? "")}${first.model ? "推荐 " + first.model + "。" : ""}`;
    }
    return `原有默认选择不变。请在工具内选择 ${first.pool_type === "gpt" ? "GPT" : "MiniMax"} 池的 ${first.model}。`;
  }
  if (group.app === "opencode") {
    return "共存模式，已保留原有供应商与默认模型";
  }
  return "已记录启用前状态，退出时自动恢复原配置";
}

function formatSyncedToolNextStep(
  group: GroupedToolItems,
  restartRequired: boolean,
): string {
  const firstKind = group.items[0]?.pool_type ?? "";
  if (VENDOR_LOGIN_TOOLS.includes(group.app)) {
    const prefix = restartRequired
      ? "配置已更新，请重开工具；"
      : "保留原有默认模型；";
    return `${prefix}${nextStep(group.app, firstKind)}`;
  }
  if (restartRequired) {
    if (needsModelChoice(group.app) || group.app === "opencode") {
      return `配置已更新，请重开工具；${nextStep(group.app, firstKind)}`;
    }
    return "正在使用的米团卡片已更新，请重开该工具后生效。";
  }
  if (group.app === "grokbuild") {
    const hasGpt = group.items.some((item) => item.pool_type === "gpt");
    const hasClaude = group.items.some((item) => item.pool_type === "claude");
    if (hasGpt && hasClaude) {
      return "未切换当前卡片和模式；到工具页可切到 GPT 卡片直连，或开启路由选择 MiniMax，重开 Grok Build 后生效。";
    }
    return `未切换当前卡片和模式；${nextStep(group.app, firstKind)}`;
  }
  if (needsModelChoice(group.app) || group.app === "opencode") {
    return `保留原有默认模型；${nextStep(group.app, firstKind)}`;
  }
  return `未切换当前卡片和模式；${nextStep(group.app, firstKind)}`;
}

function groupEnabledByTool(items: AutoSetupToolItem[]): GroupedToolItems[] {
  const map = new Map<MituanToolId, GroupedToolItems>();
  for (const item of items) {
    const existing = map.get(item.app);
    if (existing) {
      existing.items.push(item);
      existing.restartRequired =
        existing.restartRequired || item.restart_required;
    } else {
      map.set(item.app, {
        app: item.app,
        items: [item],
        restartRequired: item.restart_required,
      });
    }
  }
  return Array.from(map.values());
}

function buildSyncHeadline(
  syncedGroups: readonly GroupedToolItems[],
  conflictRows: readonly DisplayConflictRow[],
  actionableSkipRows: readonly DisplaySkipRow[],
): string {
  let changedCards = 0;
  let unchangedCards = 0;
  for (const group of syncedGroups) {
    for (const item of group.items) {
      if (isUnchangedCard(item)) unchangedCards += 1;
      else changedCards += 1;
    }
  }

  let base: string;
  if (changedCards > 0 && unchangedCards > 0) {
    base = `已同步 ${syncedGroups.length} 款工具（${changedCards} 张已更新，${unchangedCards} 张已是最新）`;
  } else if (changedCards > 0) {
    base = `已为 ${syncedGroups.length} 款工具更新 ${changedCards} 张米团卡片`;
  } else if (unchangedCards > 0) {
    base = `${syncedGroups.length} 款工具的 ${unchangedCards} 张米团卡片均已是最新`;
  } else {
    base = "本次未生成或更新米团卡片";
  }

  // NOT_INSTALLED 与 UNSUPPORTED_POOL 均不计入顶部汇总的「跳过」数字
  const extras: string[] = [];
  if (conflictRows.length > 0) extras.push(`冲突 ${conflictRows.length}`);
  if (actionableSkipRows.length > 0)
    extras.push(`跳过 ${actionableSkipRows.length}`);
  return extras.length > 0 ? `${base} · ${extras.join(" · ")}` : base;
}

export function AutoSetupResultView({
  manual = false,
  syncOnly = false,
  fullWindow = false,
  finishLabel,
  username,
  report,
  fallbackLines,
  error,
  busy,
  onRetry,
  onContinue,
}: AutoSetupResultViewProps) {
  const groupedEnabled = report ? groupEnabledByTool(report.enabled) : [];
  const prepared = groupEnabledByTool(report?.prepared ?? []);
  const syncedUpdated = groupEnabledByTool(
    report?.updated ?? report?.prepared ?? [],
  );
  const conflicts = report?.conflicts ?? [];
  const skippedList = report?.skipped ?? [];

  // 拆分三类 skipped：未安装工具（沉底单行折叠）、固定不支持该池（仅展开明细附注）、真正需要关注的跳过/暂缓/失败
  const uninstalledApps: MituanToolId[] = [];
  const unsupportedByApp = new Map<MituanToolId, AutoSetupSkippedItem[]>();
  const actionableSkips: AutoSetupSkippedItem[] = [];

  for (const item of skippedList) {
    if (syncOnly && item.code === "NOT_INSTALLED") {
      if (!uninstalledApps.includes(item.app)) {
        uninstalledApps.push(item.app);
      }
    } else if (syncOnly && item.code === "UNSUPPORTED_POOL") {
      const list = unsupportedByApp.get(item.app) ?? [];
      list.push(item);
      unsupportedByApp.set(item.app, list);
    } else {
      actionableSkips.push(item);
    }
  }

  const groupedConflicts = groupConflictRows(conflicts);
  const groupedSkips = groupActionableSkipRows(actionableSkips);

  const hasSyncFailure = actionableSkips.some((i) => i.status === "failed");
  const noneEnabled = syncOnly
    ? !!report &&
      (syncedUpdated.length === 0 ||
        groupedConflicts.length > 0 ||
        hasSyncFailure)
    : !!report && groupedEnabled.length === 0;
  const canRetry = syncOnly
    ? actionableSkips.some((item) => item.retryable === true) ||
      conflicts.some((item) => item.retryable === true)
    : skippedList.some((item) => item.retryable !== false);
  const StatusIcon = noneEnabled ? Info : CheckCircle2;

  const derivedRestartTools: MituanToolId[] = report
    ? report.restart_tools
      ? Array.from(new Set(report.restart_tools))
      : (syncOnly ? syncedUpdated : groupedEnabled)
          .filter((g) => g.restartRequired)
          .map((g) => g.app)
    : [];
  const restartToolSet = new Set<MituanToolId>(derivedRestartTools);
  const restartNames = derivedRestartTools
    .map((app) => toolNames[app] ?? app)
    .join("、");

  if (syncOnly) {
    const headline = buildSyncHeadline(
      syncedUpdated,
      groupedConflicts,
      groupedSkips,
    );

    return (
      <SettingsBody className="max-w-[820px] space-y-4 pb-8 pt-0">
        {error && (
          <div role="alert" className="pt-3">
            <Notice tone="danger" title={error.title}>
              {error.detail}
            </Notice>
          </div>
        )}

        <div role="status" className="space-y-4">
          <div
            data-sync-sticky-summary
            className="sticky top-0 z-10 -mx-6 bg-app px-6 pb-2 pt-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-panel border border-border bg-surface px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-control ${
                    noneEnabled
                      ? "bg-warning-soft text-warning-text"
                      : "bg-success-soft text-success-text"
                  }`}
                >
                  <StatusIcon className="h-4 w-4" strokeWidth={1.85} />
                </span>
                <p className="m-0 text-body font-medium text-fg-1">
                  {headline}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {canRetry && (
                  <Button
                    type="button"
                    variant="neutral"
                    size="compact"
                    disabled={busy}
                    onClick={onRetry}
                  >
                    {busy && (
                      <Loader2
                        aria-hidden="true"
                        className="h-3.5 w-3.5 animate-spin"
                      />
                    )}
                    重新同步
                  </Button>
                )}
                <Button
                  type="button"
                  variant="solid"
                  size="compact"
                  disabled={busy}
                  onClick={onContinue}
                >
                  {finishLabel ?? "返回米团账号"}
                </Button>
              </div>
            </div>
          </div>

          {derivedRestartTools.length > 0 && (
            <div
              data-sync-restart-row
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-panel border border-warning/35 bg-warning-soft/50 px-3.5 py-2 text-caption"
            >
              <RotateCcw
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-warning-text"
              />
              <span className="font-semibold text-warning-text">
                需要重开的工具：
              </span>
              <span className="font-medium text-fg-1">{restartNames}</span>
              <span className="text-fg-2">
                （正在使用的米团卡片已更新，重开对应工具后生效）
              </span>
            </div>
          )}

          {groupedConflicts.length > 0 && (
            <SettingsBlock
              title={`冲突（${groupedConflicts.length}）`}
              className="space-y-2"
            >
              <SettingsCard>
                {groupedConflicts.map((row) => (
                  <SettingsRow
                    key={row.key}
                    className="py-2.5"
                    label={
                      <span className="inline-flex flex-wrap items-center gap-2">
                        <AppGlyph
                          app={row.app}
                          size={16}
                          badgeClassName="bg-surface"
                        />
                        <span>{toolNames[row.app]}</span>
                        <CardChipBadge
                          chip={{
                            key: "conflict",
                            label: "冲突",
                            tone: "warning",
                          }}
                        />
                      </span>
                    }
                    description={<VerbatimReasonBlocks entries={row.entries} />}
                  />
                ))}
              </SettingsCard>
            </SettingsBlock>
          )}

          {groupedSkips.length > 0 && (
            <SettingsBlock
              title={`跳过及原因（${groupedSkips.length}）`}
              className="space-y-2"
            >
              <SettingsCard>
                {groupedSkips.map((row) => (
                  <SettingsRow
                    key={row.key}
                    className="py-2.5"
                    label={
                      row.kind === "pool" ? (
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <PoolGlyph
                            poolType={row.poolType ?? "gpt"}
                            size={16}
                          />
                          <span>{row.poolTitle}</span>
                          <CardChipBadge chip={row.chip} />
                          {row.toolCount && (
                            <span className="text-caption font-normal text-fg-3">
                              涉及 {row.toolCount} 款已装工具
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <AppGlyph
                            app={row.app!}
                            size={16}
                            badgeClassName="bg-surface"
                          />
                          <span>{toolNames[row.app!]}</span>
                          <CardChipBadge chip={row.chip} />
                        </span>
                      )
                    }
                    description={<VerbatimReasonBlocks entries={row.entries} />}
                  />
                ))}
              </SettingsCard>
            </SettingsBlock>
          )}

          {syncedUpdated.length > 0 && (
            <SettingsBlock
              title={`已同步的工具（${syncedUpdated.length}）`}
              actions={
                <span className="text-caption text-fg-3">
                  点击工具行展开各池明细
                </span>
              }
              className="space-y-2"
            >
              <SettingsCard>
                {syncedUpdated.map((group) => {
                  const changedCount = group.items.filter(
                    (i) => !isUnchangedCard(i),
                  ).length;
                  const unchangedCount = group.items.length - changedCount;
                  const needsRestart =
                    group.restartRequired || restartToolSet.has(group.app);
                  const hasModelRestored = group.items.some(
                    (i) => i.model_restored === true,
                  );
                  const unsupportedPools =
                    unsupportedByApp.get(group.app) ?? [];

                  return (
                    <details
                      key={group.app}
                      data-sync-tool-row={group.app}
                      className="group"
                    >
                      <summary className="flex cursor-pointer select-none list-none items-center justify-between gap-3 px-3.5 py-2 hover:bg-subtle/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                        <div className="flex min-w-0 items-center gap-2">
                          <ChevronRight
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0 text-fg-3 transition-transform duration-150 group-open:rotate-90"
                          />
                          <AppGlyph
                            app={group.app}
                            size={16}
                            badgeClassName="bg-surface"
                          />
                          <span className="shrink-0 text-body font-medium text-fg-1">
                            {toolNames[group.app]}
                          </span>
                          {hasModelRestored && (
                            <CardChipBadge
                              chip={{
                                key: "model-restored",
                                label: "模型已恢复默认",
                                tone: "warning",
                              }}
                            />
                          )}
                          {VENDOR_LOGIN_TOOLS.includes(group.app) && (
                            <span className="hidden truncate text-caption text-fg-3 md:inline">
                              · 需先在工具里登录厂商自己的账号
                            </span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5 text-caption tabular-nums">
                          {needsRestart && (
                            <CardChipBadge
                              chip={{
                                key: "restart",
                                label: "需重开",
                                tone: "warning",
                              }}
                            />
                          )}
                          {changedCount > 0 && unchangedCount === 0 ? (
                            <CardChipBadge
                              chip={{
                                key: "updated",
                                label: `${changedCount} 张已更新`,
                                tone: "success",
                              }}
                            />
                          ) : changedCount === 0 ? (
                            <CardChipBadge
                              chip={{
                                key: "unchanged",
                                label: "已是最新",
                                tone: "outline",
                              }}
                            />
                          ) : (
                            <span className="inline-flex items-center gap-1.5">
                              <CardChipBadge
                                chip={{
                                  key: "updated",
                                  label: `${changedCount} 张已更新`,
                                  tone: "success",
                                }}
                              />
                              <span className="text-fg-3">
                                / {unchangedCount} 张已是最新
                              </span>
                            </span>
                          )}
                        </div>
                      </summary>

                      <div className="space-y-1.5 border-t border-border/60 bg-subtle/40 py-2.5 pe-3.5 ps-9 text-caption">
                        <div className="space-y-1">
                          {group.items.map((item, idx) => {
                            const mode = connectionLabel(
                              group.app,
                              item.pool_type ?? "",
                            );
                            const unchanged = isUnchangedCard(item);
                            const created = isCreatedCard(item);
                            return (
                              <div
                                key={`${item.plan_id ?? item.pool_title}-${idx}`}
                                data-sync-pool-row={`${group.app}-${item.plan_id ?? idx}`}
                                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
                              >
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  {item.pool_type && (
                                    <PoolGlyph
                                      poolType={item.pool_type}
                                      size={13}
                                    />
                                  )}
                                  <span className="font-medium text-fg-1">
                                    {item.pool_title}
                                  </span>
                                  {item.model && (
                                    <code className="rounded-[4px] bg-surface px-1.5 py-0.5 font-mono text-fg-2">
                                      {item.model}
                                    </code>
                                  )}
                                  {mode && (
                                    <span className="text-fg-3">· {mode}</span>
                                  )}
                                  {item.model_restored === true && (
                                    <span
                                      data-sync-pool-restored-reason
                                      className="rounded-[4px] bg-warning-soft px-1.5 py-0.5 font-medium text-warning-text"
                                    >
                                      {item.reason ?? "模型已恢复默认"}
                                    </span>
                                  )}
                                </div>
                                <span
                                  className={
                                    unchanged
                                      ? "text-fg-3"
                                      : "font-medium text-success-text"
                                  }
                                >
                                  {unchanged
                                    ? "已是最新"
                                    : created
                                      ? "新增卡片"
                                      : "已更新"}
                                  {item.restart_required
                                    ? " · 正在使用，需重开"
                                    : ""}
                                </span>
                              </div>
                            );
                          })}

                          {unsupportedPools.map((u, idx) => (
                            <div
                              key={`unsupported-${u.plan_id ?? idx}`}
                              className="flex flex-wrap items-center justify-between gap-2 text-fg-3"
                            >
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                {u.pool_type && (
                                  <PoolGlyph poolType={u.pool_type} size={13} />
                                )}
                                <span>{u.pool_title}</span>
                              </div>
                              <span>{u.reason}</span>
                            </div>
                          ))}
                        </div>
                        <p className="m-0 pt-0.5 text-fg-2">
                          {formatSyncedToolNextStep(group, needsRestart)}
                        </p>
                      </div>
                    </details>
                  );
                })}
              </SettingsCard>
            </SettingsBlock>
          )}

          {uninstalledApps.length > 0 && (
            <details
              data-sync-uninstalled-row
              className="group overflow-hidden rounded-panel border border-border bg-surface"
            >
              <summary className="flex cursor-pointer select-none list-none items-center gap-2 px-3.5 py-2 text-caption text-fg-2 hover:bg-subtle/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 text-fg-3 transition-transform duration-150 group-open:rotate-90"
                />
                <span>
                  未安装的工具 {uninstalledApps.length} 款，安装后再同步
                </span>
              </summary>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 bg-subtle/40 py-2.5 pe-3.5 ps-9 text-caption text-fg-2">
                {uninstalledApps.map((app) => (
                  <span key={app} className="inline-flex items-center gap-1.5">
                    <AppGlyph app={app} size={14} badgeClassName="bg-surface" />
                    <span>{toolNames[app] ?? app}</span>
                  </span>
                ))}
              </div>
            </details>
          )}
        </div>
      </SettingsBody>
    );
  }

  return (
    <SettingsBody className={fullWindow ? "my-auto" : undefined}>
      {error && (
        <div role="alert">
          <Notice tone="danger" title={error.title}>
            {error.detail}
          </Notice>
        </div>
      )}

      <div role="status" className="space-y-7">
        <section className="rounded-panel border border-border bg-surface p-5">
          <div className="flex items-start gap-3.5">
            <span
              aria-hidden="true"
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-panel ${
                noneEnabled
                  ? "bg-warning-soft text-warning-text"
                  : "bg-success-soft text-success-text"
              }`}
            >
              <StatusIcon className="h-5 w-5" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="m-0 text-title text-fg-1">
                {manual
                  ? "默认配置结果"
                  : noneEnabled
                    ? prepared.length
                      ? "已登录，卡片已准备好"
                      : "已登录，工具还没有接入"
                    : "登录成功，已完成首次自动加载"}
              </h2>
              <p className="mt-1 text-body text-fg-2">
                {noneEnabled ? (
                  canRetry ? (
                    "请先查看下方原因，处理后可以直接重试。"
                  ) : (
                    "原配置已保留，请按下方说明处理。"
                  )
                ) : (
                  <>
                    {username ? `账号 ${username} 已登录。` : "账号已登录。"}
                    下方列出已启用的号池、原配置和重启说明。
                  </>
                )}
              </p>
            </div>
            {canRetry && (
              <Button
                type="button"
                variant={noneEnabled ? "solid" : "neutral"}
                size="regular"
                disabled={busy}
                onClick={onRetry}
              >
                {busy && (
                  <Loader2
                    aria-hidden="true"
                    className="h-4 w-4 animate-spin"
                  />
                )}
                重试启用默认配置
              </Button>
            )}
          </div>
        </section>

        {report ? (
          <>
            {derivedRestartTools.length > 0 ? (
              <Notice
                tone="warning"
                title={`请完全退出并重启 ${restartNames} 后再开始使用`}
              >
                新配置写入后，需要重启上述工具以重新加载配置文件与模型目录。
              </Notice>
            ) : groupedEnabled.length > 0 ? (
              <Notice
                tone="neutral"
                title="已启用的工具配置均已就绪，无需额外重启"
              />
            ) : null}

            {groupedEnabled.length > 0 && (
              <SettingsBlock title="已自动启用的工具">
                <SettingsCard>
                  {groupedEnabled.map((group) => (
                    <div key={group.app} className="space-y-2.5 px-4 py-3.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <AppGlyph
                          app={group.app}
                          size={18}
                          badgeClassName="bg-surface"
                        />
                        <span className="text-strong font-medium text-fg-1">
                          {toolNames[group.app]}
                        </span>
                        <CardChipBadge chip={modeChipForItem(group.items[0])} />
                      </div>

                      <div className="grid gap-2 rounded-control bg-subtle px-3 py-2.5 text-caption sm:grid-cols-2">
                        <div className="min-w-0 space-y-1">
                          <div className="text-fg-3">
                            {needsModelChoice(group.app)
                              ? "可选号池与推荐模型"
                              : "启用的号池与默认模型"}
                          </div>
                          <div className="space-y-1 font-medium text-fg-1">
                            {group.items.map((item, idx) => {
                              const poolLabel =
                                item.mituan_card_name || item.pool_title;
                              return (
                                <div
                                  key={`${item.plan_id ?? item.pool_title}-${idx}`}
                                  className="flex min-w-0 items-center gap-1.5"
                                  title={
                                    item.model
                                      ? `${poolLabel} · ${item.model}`
                                      : poolLabel
                                  }
                                >
                                  <span className="min-w-0 truncate">
                                    {poolLabel}
                                  </span>
                                  {item.model ? (
                                    <>
                                      <span className="shrink-0 text-fg-3">
                                        ·
                                      </span>
                                      <code className="shrink-0 rounded-[4px] bg-surface px-1.5 py-0.5 font-mono text-caption text-fg-1">
                                        {item.model}
                                      </code>
                                    </>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="text-fg-3">
                            {needsModelChoice(group.app)
                              ? "选用模型"
                              : "原配置保存卡片"}
                          </div>
                          <div className="break-words font-medium text-fg-1">
                            {formatOriginalCardSummary(group)}
                            {group.app === "grokbuild" &&
                              group.items[0].pool_type === "gpt" && (
                                <div className="mt-1 font-normal text-fg-2">
                                  已直连 GPT，重开 Grok Build 后生效。
                                </div>
                              )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </SettingsCard>
              </SettingsBlock>
            )}

            {prepared.length > 0 && (
              <SettingsBlock title="已生成卡片，尚未切换">
                <SettingsCard>
                  {prepared.map((group) => (
                    <div key={group.app} className="space-y-2 px-4 py-3">
                      <div className="flex items-center gap-2 text-body font-medium text-fg-1">
                        <AppGlyph
                          app={group.app}
                          size={18}
                          badgeClassName="bg-surface"
                        />
                        {toolNames[group.app]}
                      </div>
                      {group.items.map((item, i) => (
                        <div
                          className="ml-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption"
                          key={item.plan_id ?? i}
                        >
                          <span className="font-medium text-fg-1">
                            {item.pool_title} ·{" "}
                            {connectionLabel(group.app, item.pool_type ?? "")}
                          </span>
                          <span className="text-fg-2">
                            {group.app === "grokbuild" &&
                            item.pool_type === "claude"
                              ? "MiniMax 不会自动启用。如需使用，请手动开启路由、选择 MiniMax 卡片并重开 Grok Build。"
                              : group.app === "grokbuild" &&
                                  item.pool_type === "gpt"
                                ? "当前配置未切换，手动切换后请重开 Grok Build。"
                                : nextStep(group.app, item.pool_type ?? "")}
                          </span>
                        </div>
                      ))}
                    </div>
                  ))}
                </SettingsCard>
              </SettingsBlock>
            )}

            {groupedConflicts.length > 0 && (
              <SettingsBlock title="冲突">
                <SettingsCard>
                  {groupedConflicts.map((row) => (
                    <SettingsRow
                      key={row.key}
                      label={
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <AppGlyph
                            app={row.app}
                            size={16}
                            badgeClassName="bg-surface"
                          />
                          <span>{toolNames[row.app]}</span>
                          <CardChipBadge
                            chip={{
                              key: "conflict",
                              label: "冲突",
                              tone: "warning",
                            }}
                          />
                        </span>
                      }
                      description={
                        <VerbatimReasonBlocks entries={row.entries} />
                      }
                    />
                  ))}
                </SettingsCard>
              </SettingsBlock>
            )}

            {skippedList.length > 0 && (
              <SettingsBlock title="未自动切换的工具">
                <SettingsCard>
                  {skippedList.map((skipped, idx) => (
                    <SettingsRow
                      key={`${skipped.app}-${skipped.plan_id ?? idx}`}
                      label={
                        <span className="inline-flex items-center gap-2">
                          <AppGlyph
                            app={skipped.app}
                            size={16}
                            badgeClassName="bg-surface"
                          />
                          <span>{toolNames[skipped.app]}</span>
                        </span>
                      }
                      description={skipped.reason}
                    />
                  ))}
                </SettingsCard>
              </SettingsBlock>
            )}
          </>
        ) : fallbackLines && fallbackLines.length > 0 ? (
          <>
            <Notice
              tone="warning"
              title="配置生效前，请完全退出并重开已接入的工具"
            />
            <SettingsBlock title="首次自动配置明细">
              <SettingsCard>
                {fallbackLines.map((line, index) => (
                  <div key={index} className="px-4 py-3 text-body text-fg-1">
                    {line}
                  </div>
                ))}
              </SettingsCard>
            </SettingsBlock>
          </>
        ) : null}
      </div>

      <div className="flex justify-end">
        <Button
          type="button"
          variant={noneEnabled ? "neutral" : "solid"}
          size="regular"
          disabled={busy}
          onClick={onContinue}
        >
          {finishLabel ?? (fullWindow ? "完成" : "完成，进入米团账号")}
        </Button>
      </div>
    </SettingsBody>
  );
}
