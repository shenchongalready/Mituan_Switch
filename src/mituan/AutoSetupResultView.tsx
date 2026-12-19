import { CheckCircle2, Info, Loader2 } from "lucide-react";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import {
  SettingsBlock,
  SettingsBody,
  SettingsCard,
  SettingsRow,
} from "@/components/settings/SettingsLayout";
import { AppGlyph } from "@/components/shell/AppGlyph";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import type { FriendlyError } from "./errors";
import {
  nextStep,
  connectionLabel,
  needsModelChoice,
  toolNames,
  type MituanToolId,
} from "./policy";
import type { AutoSetupReport, AutoSetupToolItem } from "./types";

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

function ensureVendorLoginNotice(app: MituanToolId, text: string): string {
  if (
    VENDOR_LOGIN_TOOLS.includes(app) &&
    !text.includes("需先在工具里登录厂商自己的账号")
  ) {
    const trimmed = text.trim();
    const sep = !trimmed || /[。！？.!?]$/.test(trimmed) ? "" : "。";
    return `${trimmed}${sep}需先在工具里登录厂商自己的账号。`;
  }
  return text;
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

function formatSyncedToolNextStep(group: GroupedToolItems): string {
  const firstKind = group.items[0]?.pool_type ?? "";
  if (VENDOR_LOGIN_TOOLS.includes(group.app)) {
    return `保留原有默认模型；${nextStep(group.app, firstKind)}`;
  }
  if (group.app === "grokbuild") {
    const hasGpt = group.items.some((item) => item.pool_type === "gpt");
    const hasClaude = group.items.some((item) => item.pool_type === "claude");
    if (hasGpt && hasClaude) {
      return "当前配置未改动；到工具页可切到 GPT 卡片直连，或开启路由选择 MiniMax，重开 Grok Build 后生效。";
    }
    return `当前配置未改动；${nextStep(group.app, firstKind)}`;
  }
  if (needsModelChoice(group.app) || group.app === "opencode") {
    return `保留原有默认模型；${nextStep(group.app, firstKind)}`;
  }
  return `当前配置未改动；${nextStep(group.app, firstKind)}`;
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

  const noneEnabled = syncOnly
    ? !!report && (syncedUpdated.length === 0 || conflicts.length > 0)
    : !!report && groupedEnabled.length === 0;
  const canRetry =
    !syncOnly && skippedList.some((item) => item.retryable !== false);
  const StatusIcon = noneEnabled ? Info : CheckCircle2;
  const derivedRestartTools: MituanToolId[] =
    !syncOnly && report
      ? report.restart_tools
        ? Array.from(new Set(report.restart_tools))
        : groupedEnabled.filter((g) => g.restartRequired).map((g) => g.app)
      : [];

  const restartNames = derivedRestartTools
    .map((app) => toolNames[app] ?? app)
    .join("、");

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
                {syncOnly
                  ? "卡片同步结果"
                  : manual
                    ? "默认配置结果"
                    : noneEnabled
                      ? prepared.length
                        ? "已登录，卡片已准备好"
                        : "已登录，工具还没有接入"
                      : "登录成功，已完成首次自动加载"}
              </h2>
              <p className="mt-1 text-body text-fg-2">
                {syncOnly ? (
                  <>
                    只生成和更新卡片，不改当前正在用的配置。已更新{" "}
                    {syncedUpdated.length} 款工具，跳过 {skippedList.length} 款
                    {conflicts.length > 0
                      ? `，冲突 ${conflicts.length} 款`
                      : ""}
                    。
                  </>
                ) : noneEnabled ? (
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
          syncOnly ? (
            <>
              {syncedUpdated.length > 0 && (
                <SettingsBlock title="已更新">
                  <SettingsCard>
                    {syncedUpdated.map((group) => (
                      <div key={group.app} className="space-y-2 px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <AppGlyph
                            app={group.app}
                            size={18}
                            badgeClassName="bg-surface"
                          />
                          <span className="text-body font-medium text-fg-1">
                            {toolNames[group.app]}
                          </span>
                          <CardChipBadge
                            chip={{
                              key: "updated",
                              label: "已更新",
                              tone: "success",
                            }}
                          />
                        </div>

                        <div className="ms-6 flex flex-wrap items-center gap-1.5 text-caption">
                          {group.items.map((item, idx) => {
                            const mode = connectionLabel(
                              group.app,
                              item.pool_type ?? "",
                            );
                            return (
                              <span
                                key={`${item.plan_id ?? item.pool_title}-${idx}`}
                                className="inline-flex items-center gap-1.5 rounded-control bg-subtle px-2 py-0.5 text-fg-1"
                              >
                                <span className="font-medium">
                                  {item.pool_title}
                                </span>
                                {item.model && (
                                  <code className="font-mono text-fg-2">
                                    {item.model}
                                  </code>
                                )}
                                {mode && (
                                  <span className="text-fg-3">· {mode}</span>
                                )}
                              </span>
                            );
                          })}
                        </div>

                        <p className="m-0 ms-6 text-caption text-fg-2">
                          {formatSyncedToolNextStep(group)}
                        </p>
                      </div>
                    ))}
                  </SettingsCard>
                </SettingsBlock>
              )}

              {conflicts.length > 0 && (
                <SettingsBlock title="冲突">
                  <SettingsCard>
                    {conflicts.map((conflict, idx) => (
                      <SettingsRow
                        key={`${conflict.app}-${idx}`}
                        label={
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <AppGlyph
                              app={conflict.app}
                              size={16}
                              badgeClassName="bg-surface"
                            />
                            <span>{toolNames[conflict.app]}</span>
                            <CardChipBadge
                              chip={{
                                key: "conflict",
                                label: "冲突",
                                tone: "warning",
                              }}
                            />
                            {conflict.pool_title && (
                              <span className="text-caption font-normal text-fg-3">
                                · {conflict.pool_title}
                              </span>
                            )}
                          </span>
                        }
                        description={ensureVendorLoginNotice(
                          conflict.app,
                          conflict.reason,
                        )}
                      />
                    ))}
                  </SettingsCard>
                </SettingsBlock>
              )}

              {skippedList.length > 0 && (
                <SettingsBlock title="跳过及原因">
                  <SettingsCard>
                    {skippedList.map((skipped) => (
                      <SettingsRow
                        key={skipped.app}
                        label={
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <AppGlyph
                              app={skipped.app}
                              size={16}
                              badgeClassName="bg-surface"
                            />
                            <span>{toolNames[skipped.app]}</span>
                            <CardChipBadge
                              chip={{
                                key: "skipped",
                                label: "已跳过",
                                tone: "outline",
                              }}
                            />
                          </span>
                        }
                        description={skipped.reason}
                      />
                    ))}
                  </SettingsCard>
                </SettingsBlock>
              )}
            </>
          ) : (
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
                          <CardChipBadge
                            chip={modeChipForItem(group.items[0])}
                          />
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

              {conflicts.length > 0 && (
                <SettingsBlock title="冲突">
                  <SettingsCard>
                    {conflicts.map((conflict, idx) => (
                      <SettingsRow
                        key={`${conflict.app}-${idx}`}
                        label={
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <AppGlyph
                              app={conflict.app}
                              size={16}
                              badgeClassName="bg-surface"
                            />
                            <span>{toolNames[conflict.app]}</span>
                            <CardChipBadge
                              chip={{
                                key: "conflict",
                                label: "冲突",
                                tone: "warning",
                              }}
                            />
                          </span>
                        }
                        description={ensureVendorLoginNotice(
                          conflict.app,
                          conflict.reason,
                        )}
                      />
                    ))}
                  </SettingsCard>
                </SettingsBlock>
              )}

              {skippedList.length > 0 && (
                <SettingsBlock title="未自动切换的工具">
                  <SettingsCard>
                    {skippedList.map((skipped) => (
                      <SettingsRow
                        key={skipped.app}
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
          )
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
          variant={noneEnabled && !syncOnly ? "neutral" : "solid"}
          size="regular"
          disabled={busy}
          onClick={onContinue}
        >
          {finishLabel ??
            (syncOnly
              ? "返回米团账号"
              : fullWindow
                ? "完成"
                : "完成，进入米团账号")}
        </Button>
      </div>
    </SettingsBody>
  );
}
