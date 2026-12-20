import { useMemo, useState } from "react";
import { Layers, Loader2, RefreshCw } from "lucide-react";
import mituanLogo from "@/assets/icons/logo.svg";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import { TONE_FILL, TONE_TEXT } from "@/components/quota/QuotaLines";
import { QuotaMeter } from "@/components/quota/QuotaMeter";
import {
  SettingsBlock,
  SettingsBody,
  SettingsCard,
  SettingsRow,
} from "@/components/settings/SettingsLayout";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { cn } from "@/lib/utils";
import { PoolGlyph } from "./appGroups";
import {
  MituanWhatsNewDialog,
  useMituanAppVersion,
} from "./MituanWhatsNewDialog";
import {
  MITUAN_WHATS_NEW_ENTRIES,
  filterMituanEntriesUpTo,
  type MituanWhatsNewEntry,
} from "./whatsNew";
import {
  formatSummaryQuota,
  formatSummaryQuotaWithUnit,
  resolveCurrencyConfig,
  wholePercentFromPercent,
} from "./currency";
import {
  computePoolQuota,
  formatResetTime,
  isPoolProvisionable,
  resolvePoolStatusChip,
  resolvePoolUnavailableHint,
  type FriendlyError,
} from "./errors";
import type { Pool } from "./types";

interface AccountSignedInViewProps {
  username?: string;
  pools: Pool[];
  busy: boolean;
  error: FriendlyError | null;
  notice: string;
  onSyncAllCards: () => void;
  onApplyDefaults: () => void;
  onReload: () => void;
  onOpenLogout: () => void;
  /** 仅测试覆盖使用 */
  whatsNewEntriesOverride?: readonly MituanWhatsNewEntry[];
  /** 仅测试覆盖使用 */
  appVersionOverride?: string;
}

export function AccountSignedInView({
  username,
  pools,
  busy,
  error,
  notice,
  onSyncAllCards,
  onApplyDefaults,
  onReload,
  onOpenLogout,
  whatsNewEntriesOverride,
  appVersionOverride,
}: AccountSignedInViewProps) {
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const appVersion = useMituanAppVersion(appVersionOverride);
  const recentEntries = useMemo(() => {
    if (!appVersion) return [];
    return filterMituanEntriesUpTo(
      whatsNewEntriesOverride ?? MITUAN_WHATS_NEW_ENTRIES,
      appVersion,
    );
  }, [appVersion, whatsNewEntriesOverride]);

  const primaryBundle = pools.find((p) => p.bundles && p.bundles.length > 0)
    ?.bundles?.[0];
  const provisionableCount = pools.filter(isPoolProvisionable).length;
  const pausedCount = pools.filter((p) => p.status === "paused").length;

  return (
    <SettingsBody className="max-w-[820px] space-y-6 pb-8 pt-5">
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

      <SettingsBlock title="账号与卡片同步">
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
            label={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>卡片同步</span>
                {pausedCount > 0 && (
                  <CardChipBadge
                    chip={{
                      key: "paused-skip",
                      label: `自动跳过 ${pausedCount} 个暂停池`,
                      tone: "outline",
                    }}
                  />
                )}
              </span>
            }
            description="生成和更新米团卡片，不切换你当前的卡片和模式。"
            control={
              <Button
                type="button"
                variant="solid"
                size="compact"
                disabled={busy || provisionableCount === 0}
                onClick={onSyncAllCards}
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                同步全部卡片
              </Button>
            }
          />

          <div className="flex flex-wrap items-center justify-between gap-3 bg-subtle/70 px-4 py-2 text-caption text-fg-2">
            <span>
              默认接入辅助：会把符合条件的工具切到米团卡片（正在路由或已有外部改动的工具自动跳过）。
            </span>
            <Button
              type="button"
              variant="quiet"
              size="compact"
              className="h-7 px-2 text-caption text-fg-2 hover:text-fg-1"
              disabled={busy}
              onClick={onApplyDefaults}
            >
              启用默认配置
            </Button>
          </div>
        </SettingsCard>
      </SettingsBlock>

      <SettingsBlock
        title={pools.length > 0 ? `可用号池（${pools.length}）` : "可用号池"}
        actions={
          pools.length > 0 ? (
            <span className="text-caption text-fg-3">
              切换卡片或开启路由、聚合请在左侧各工具页操作
            </span>
          ) : undefined
        }
      >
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
          <div
            data-mituan-pool-grid
            className="grid grid-cols-1 gap-3 md:grid-cols-2"
          >
            {pools.map((pool, index) => {
              const quota = computePoolQuota(pool);
              const currency = resolveCurrencyConfig(pool);
              const leftPctText = wholePercentFromPercent(quota.leftPercent);
              const statusChip = resolvePoolStatusChip(pool);
              const resetLabel = formatResetTime(pool.reset_at);
              const defaultModel = pool.allowed_models[0];
              const extraModels = Math.max(0, pool.allowed_models.length - 1);
              const canProvisionPool = isPoolProvisionable(pool);

              const badgeNode = <CardChipBadge chip={statusChip} />;

              return (
                <article
                  key={pool.plan_id || `${pool.title}-${index}`}
                  data-mituan-pool-card={pool.plan_id || index}
                  className="flex flex-col justify-between gap-2 rounded-panel border border-border bg-surface px-3.5 py-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <PoolGlyph poolType={pool.pool_type} size={16} />
                      <h3
                        className="m-0 min-w-0 truncate text-body font-semibold text-fg-1"
                        title={pool.title}
                      >
                        {pool.title}
                      </h3>
                      {!canProvisionPool ? (
                        <HoverTip content={resolvePoolUnavailableHint(pool)}>
                          <span className="inline-flex shrink-0 cursor-default">
                            {badgeNode}
                          </span>
                        </HoverTip>
                      ) : (
                        badgeNode
                      )}
                    </div>

                    <div className="shrink-0 text-caption">
                      {defaultModel ? (
                        extraModels > 0 ? (
                          <HoverTip content={pool.allowed_models.join("、")}>
                            <code className="cursor-default rounded-[4px] bg-subtle px-1.5 py-0.5 font-mono text-caption text-fg-2">
                              {defaultModel} +{extraModels}
                            </code>
                          </HoverTip>
                        ) : (
                          <code className="rounded-[4px] bg-subtle px-1.5 py-0.5 font-mono text-caption text-fg-2">
                            {defaultModel}
                          </code>
                        )
                      ) : (
                        <span className="text-fg-3">未配置模型</span>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-caption tabular-nums">
                      {quota.unlimited ? (
                        <span className="text-fg-2">
                          剩余{" "}
                          <span className="font-medium text-fg-1">不限额</span>
                        </span>
                      ) : (
                        <span className="text-fg-2">
                          剩余{" "}
                          <span className="font-medium text-fg-1">
                            {formatSummaryQuota(quota.remaining, currency)}
                          </span>
                          {" / "}
                          <span>
                            {formatSummaryQuotaWithUnit(quota.total, currency)}
                          </span>
                          {" · "}
                          <span
                            className={cn(
                              "font-medium",
                              !canProvisionPool
                                ? "text-fg-3"
                                : TONE_TEXT[quota.tone],
                            )}
                          >
                            {leftPctText}%
                          </span>
                        </span>
                      )}

                      <span className="text-fg-3">
                        已用 {formatSummaryQuotaWithUnit(quota.used, currency)}
                        {pool.status === "paused"
                          ? " · 暂停同步"
                          : resetLabel
                            ? ` · ${resetLabel}`
                            : ""}
                      </span>
                    </div>

                    <QuotaMeter
                      percent={quota.unlimited ? 100 : quota.leftPercent}
                      display="left"
                      tone={quota.tone}
                      fillClassName={
                        !canProvisionPool
                          ? "bg-control-off"
                          : quota.unlimited
                            ? "bg-chart-1"
                            : TONE_FILL[quota.tone]
                      }
                      ariaLabel={`${pool.title} 剩余额度`}
                      className="w-full"
                    />
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </SettingsBlock>

      <footer
        data-mituan-version-footer
        className="flex flex-wrap items-center gap-1.5 pt-1 text-caption tabular-nums text-fg-3"
      >
        <span>
          {appVersion ? `Mituan Switch v${appVersion}` : "Mituan Switch"}
        </span>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          onClick={() => setWhatsNewOpen(true)}
          className="cursor-pointer text-caption text-fg-3 underline-offset-4 transition-colors hover:text-fg-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          近期更新
        </button>
      </footer>

      <MituanWhatsNewDialog
        open={whatsNewOpen}
        onClose={() => setWhatsNewOpen(false)}
        entries={recentEntries}
      />
    </SettingsBody>
  );
}
