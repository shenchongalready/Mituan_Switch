import { ArrowUpRight, Layers, Loader2, Plus, RefreshCw } from "lucide-react";
import mituanLogo from "@/assets/icons/logo.svg";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import type { CardChip } from "@/components/providers/presentation";
import { TONE_FILL, TONE_TEXT } from "@/components/quota/QuotaLines";
import { QuotaMeter } from "@/components/quota/QuotaMeter";
import {
  SettingsBlock,
  SettingsBody,
  SettingsCard,
  SettingsRow,
} from "@/components/settings/SettingsLayout";
import { AppGlyph } from "@/components/shell/AppGlyph";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { cn } from "@/lib/utils";
import { PoolGlyph, MITUAN_APP_GROUPS } from "./appGroups";
import {
  formatSummaryQuota,
  formatSummaryQuotaWithUnit,
  resolveCurrencyConfig,
  wholePercentFromPercent,
} from "./currency";
import {
  computePoolQuota,
  formatResetTime,
  resolvePoolStatusChip,
  resolvePoolUnavailableHint,
  type FriendlyError,
} from "./errors";
import {
  toolNames,
  tools,
  connectionLabel,
  nextStep,
  type MituanToolId,
} from "./policy";
import type { Pool, ToolConnectionInfo } from "./types";

interface AccountSignedInViewProps {
  username?: string;
  pools: Pool[];
  busy: boolean;
  busyToolKey: string | null;
  error: FriendlyError | null;
  notice: string;
  resolveConnection: (pool: Pool, app: MituanToolId) => ToolConnectionInfo;
  onProvision: (pool: Pool, app: MituanToolId) => void;
  onOpenTool: (app: MituanToolId) => void;
  onApplyDefaults: () => void;
  onReload: () => void;
  onOpenLogout: () => void;
}

function connectionChip(info: ToolConnectionInfo): CardChip | null {
  switch (info.kind) {
    case "active_direct":
      return { key: "conn", label: "直连使用中", tone: "direct" };
    case "active_route":
      return { key: "conn", label: "路由使用中", tone: "route" };
    case "active_stack":
      return { key: "conn", label: "聚合使用中", tone: "stack" };
    case "active_additive":
      return { key: "conn", label: "已接入配置", tone: "success" };
    case "card_ready":
      return { key: "conn", label: "已添加卡片", tone: "outline" };
    case "not_added":
      return null;
  }
}

export function AccountSignedInView({
  username,
  pools,
  busy,
  busyToolKey,
  error,
  notice,
  resolveConnection,
  onApplyDefaults,
  onProvision,
  onOpenTool,
  onReload,
  onOpenLogout,
}: AccountSignedInViewProps) {
  const primaryBundle = pools.find((p) => p.bundles && p.bundles.length > 0)
    ?.bundles?.[0];

  return (
    <SettingsBody>
      {(notice || error) && (
        <div className="space-y-2">
          {error && (
            <div role="alert">
              <Notice tone="danger" title={error.title}>
                {error.detail}
              </Notice>
            </div>
          )}
          {notice && (
            <NoticeSlot>
              <Notice tone="neutral" title={notice} />
            </NoticeSlot>
          )}
        </div>
      )}

      <SettingsBlock title="账号信息">
        <SettingsCard>
          <SettingsRow
            label={
              <span className="inline-flex flex-wrap items-center gap-2">
                <img
                  src={mituanLogo}
                  alt=""
                  draggable={false}
                  className="h-6 w-6 shrink-0 rounded-control border border-border bg-subtle p-0.5"
                />
                <span className="text-strong font-semibold text-fg-1">
                  {username || "米团成员"}
                </span>
                <CardChipBadge
                  chip={{ key: "signed", label: "已登录", tone: "success" }}
                />
                {primaryBundle && (
                  <CardChipBadge
                    chip={{
                      key: "bundle",
                      label: primaryBundle,
                      tone: "outline",
                    }}
                  />
                )}
              </span>
            }
            description="退出账号时会移除米团卡片并恢复原配置，默认停用本机设备令牌。"
            control={
              <Button
                type="button"
                variant="neutral"
                size="compact"
                disabled={busy}
                onClick={onOpenLogout}
              >
                退出米团账号
              </Button>
            }
          />
          <SettingsRow
            label="工具默认配置"
            description="Codex 和 Grok Build 优先直连 GPT。Grok Build 没有 GPT 权限时只生成 MiniMax 卡片。Claude Code 优先直连 MiniMax，无权限时用 GPT。Claude Desktop、Gemini 和 Antigravity 只生成卡片。其余工具保留原有默认模型，请在工具内选用。路由和聚合需手动开启。"
            control={
              <Button
                type="button"
                variant="neutral"
                size="compact"
                disabled={busy}
                onClick={onApplyDefaults}
              >
                启用默认配置
              </Button>
            }
          />
        </SettingsCard>
      </SettingsBlock>

      <SettingsBlock title="可用号池">
        {busy && pools.length === 0 ? (
          <div
            role="status"
            className="flex h-[180px] items-center justify-center gap-2 rounded-panel border border-border bg-surface text-body text-fg-2"
          >
            <Loader2 className="h-4 w-4 animate-spin text-fg-2" />
            <span>正在加载可用号池…</span>
          </div>
        ) : pools.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-panel border border-border bg-surface px-6 py-12 text-center">
            <span
              aria-hidden="true"
              className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-fg-2"
            >
              <Layers className="h-5 w-5" strokeWidth={1.5} />
            </span>
            <h3 className="m-0 text-section text-fg-1">暂无可用号池</h3>
            <p className="mt-1.5 max-w-md text-body text-fg-2">
              当前账号下还没有分配有效的桌面号池订阅。请联系管理员开通权益后点击刷新。
            </p>
            <Button
              type="button"
              variant="neutral"
              size="compact"
              className="mt-4"
              disabled={busy}
              onClick={onReload}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新查询
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {pools.map((pool, index) => {
              const quota = computePoolQuota(pool);
              const currency = resolveCurrencyConfig(pool);
              const leftPctText = wholePercentFromPercent(quota.leftPercent);
              const statusChip = resolvePoolStatusChip(pool);
              const resetLabel = formatResetTime(pool.reset_at);
              const defaultModel = pool.allowed_models[0];
              const canProvisionPool =
                pool.authorized &&
                Boolean(pool.plan_id) &&
                pool.allowed_models.length > 0;

              return (
                <SettingsCard key={pool.plan_id || `${pool.title}-${index}`}>
                  <div className="space-y-3 px-4 py-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <PoolGlyph poolType={pool.pool_type} size={18} />
                        <h3 className="m-0 min-w-0 break-words text-strong font-semibold text-fg-1">
                          {pool.title}
                        </h3>
                        <CardChipBadge chip={statusChip} />
                        {pool.bundles?.[0] && (
                          <span className="min-w-0 break-words text-caption text-fg-3">
                            {pool.bundles[0]}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-caption text-fg-2">
                        {defaultModel ? (
                          <>
                            <span>默认模型</span>
                            <code className="rounded-[4px] bg-subtle px-1.5 py-0.5 font-mono text-caption text-fg-1">
                              {defaultModel}
                            </code>
                            {pool.allowed_models.length > 1 && (
                              <HoverTip
                                content={pool.allowed_models.join("、")}
                              >
                                <span className="cursor-default text-fg-3 underline decoration-dotted underline-offset-4">
                                  · 共 {pool.allowed_models.length} 个模型
                                </span>
                              </HoverTip>
                            )}
                          </>
                        ) : (
                          <span className="text-fg-3">未配置默认模型</span>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-caption tabular-nums">
                        {quota.unlimited ? (
                          <span className="text-fg-2">
                            剩余{" "}
                            <span className="font-medium text-fg-1">
                              不限额
                            </span>
                          </span>
                        ) : (
                          <span className="text-fg-2">
                            剩余{" "}
                            <span className="font-medium text-fg-1">
                              {formatSummaryQuota(quota.remaining, currency)}
                            </span>
                            {" / "}
                            <span>
                              {formatSummaryQuotaWithUnit(
                                quota.total,
                                currency,
                              )}
                            </span>
                            {" · "}
                            <span
                              className={cn(
                                "font-medium",
                                TONE_TEXT[quota.tone],
                              )}
                            >
                              {leftPctText}%
                            </span>
                          </span>
                        )}
                        <span className="flex flex-wrap items-center gap-1.5 text-fg-3">
                          <span>
                            已用{" "}
                            {formatSummaryQuotaWithUnit(quota.used, currency)}
                          </span>
                          {resetLabel && <span>· {resetLabel} 重置</span>}
                        </span>
                      </div>
                      <QuotaMeter
                        percent={quota.unlimited ? 100 : quota.leftPercent}
                        display="left"
                        tone={quota.tone}
                        fillClassName={
                          quota.unlimited ? "bg-chart-1" : TONE_FILL[quota.tone]
                        }
                        ariaLabel={`${pool.title} 剩余额度`}
                        className="w-full"
                      />
                    </div>
                  </div>

                  {canProvisionPool ? (
                    <div className="divide-y divide-border">
                      <div className="flex items-center justify-between bg-subtle px-4 py-1.5 text-caption text-fg-2">
                        <span className="font-medium">
                          这台电脑上的工具接入
                        </span>
                        <span className="text-fg-3">路由和聚合需手动开启</span>
                      </div>
                      {MITUAN_APP_GROUPS.map((group) => (
                        <section key={group.id} aria-label={group.label}>
                          <h4 className="bg-subtle/50 px-4 py-1.5 text-caption font-semibold text-fg-2">
                            {group.label}
                          </h4>
                          <div className="divide-y divide-border">
                            {group.apps
                              .filter((app): app is MituanToolId =>
                                tools.some((id) => id === app),
                              )
                              .map((app) => {
                                const label = connectionLabel(
                                  app,
                                  pool.pool_type,
                                );
                                if (!label)
                                  return (
                                    <div
                                      key={app}
                                      className="flex items-center gap-2 px-4 py-3 text-body text-fg-2"
                                    >
                                      <AppGlyph
                                        app={app}
                                        size={16}
                                        badgeClassName="bg-surface"
                                      />
                                      {toolNames[app]}
                                      <span className="text-caption text-fg-3">
                                        网关暂不支持
                                      </span>
                                    </div>
                                  );

                                const conn = resolveConnection(pool, app);
                                const chip = connectionChip(conn);
                                const rowKey = `${pool.plan_id}:${app}`;
                                const isRowBusy = busyToolKey === rowKey;
                                const isConnected = conn.kind !== "not_added";
                                const isActiveNow =
                                  conn.kind.startsWith("active_");

                                return (
                                  <div
                                    key={app}
                                    className="flex min-h-[44px] flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <AppGlyph
                                          app={app}
                                          size={16}
                                          badgeClassName="bg-surface"
                                        />
                                        <span className="text-body font-medium text-fg-1">
                                          {toolNames[app]}
                                        </span>
                                        {chip ? (
                                          <CardChipBadge chip={chip} />
                                        ) : (
                                          <span className="text-caption text-fg-3">
                                            未接入
                                          </span>
                                        )}
                                        <span
                                          className={cn(
                                            "text-caption",
                                            conn.directSupported
                                              ? "text-fg-3"
                                              : "font-medium text-fg-2",
                                          )}
                                        >
                                          {label}
                                        </span>
                                      </div>
                                      <p className="ml-6 mt-1 text-caption text-fg-2">
                                        {nextStep(app, pool.pool_type)}
                                      </p>
                                    </div>

                                    <div className="flex shrink-0 items-center gap-2">
                                      {isConnected ? (
                                        <>
                                          {!isActiveNow && (
                                            <Button
                                              type="button"
                                              variant="neutral"
                                              size="compact"
                                              disabled={busy}
                                              onClick={() => onOpenTool(app)}
                                            >
                                              <span>
                                                前往工具页启用
                                                <span className="sr-only">
                                                  {" "}
                                                  {toolNames[app]}
                                                </span>
                                              </span>
                                              <ArrowUpRight className="h-3.5 w-3.5" />
                                            </Button>
                                          )}
                                          <HoverTip
                                            content={`重新同步 ${toolNames[app]} 的米团卡片与模型列表`}
                                          >
                                            <Button
                                              type="button"
                                              variant="quiet"
                                              size="compact"
                                              className="px-2 text-caption text-fg-2"
                                              disabled={busy}
                                              onClick={() =>
                                                onProvision(pool, app)
                                              }
                                            >
                                              <RefreshCw
                                                className={cn(
                                                  "h-3.5 w-3.5",
                                                  isRowBusy && "animate-spin",
                                                )}
                                              />
                                              <span>
                                                更新卡片
                                                <span className="sr-only">
                                                  {" "}
                                                  {toolNames[app]}
                                                </span>
                                              </span>
                                            </Button>
                                          </HoverTip>
                                        </>
                                      ) : (
                                        <Button
                                          type="button"
                                          variant="neutral"
                                          size="compact"
                                          disabled={busy}
                                          onClick={() => onProvision(pool, app)}
                                        >
                                          {isRowBusy ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                          ) : (
                                            <Plus className="h-3.5 w-3.5" />
                                          )}
                                          <span>
                                            添加 {toolNames[app]}
                                            {!conn.directSupported && (
                                              <span className="sr-only">
                                                （{label}）
                                              </span>
                                            )}
                                          </span>
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                          </div>
                        </section>
                      ))}
                    </div>
                  ) : (
                    <div className="bg-subtle px-4 py-2.5 text-caption text-fg-2">
                      {resolvePoolUnavailableHint(pool)}
                    </div>
                  )}
                </SettingsCard>
              );
            })}
          </div>
        )}
      </SettingsBlock>
    </SettingsBody>
  );
}
