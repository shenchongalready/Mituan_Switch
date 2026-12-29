import { useEffect, useState, type ReactNode } from "react";
import {
  ChartColumn,
  CircleAlert,
  KeyRound,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import { TONE_FILL, TONE_TEXT } from "@/components/quota/QuotaLines";
import { QuotaMeter } from "@/components/quota/QuotaMeter";
import {
  SettingsBlock,
  SettingsBody,
} from "@/components/settings/SettingsLayout";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { usageTable } from "@/components/usage/usageTable";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";
import { PoolGlyph } from "./appGroups";
import {
  formatDetailQuota,
  formatDetailQuotaWithUnit,
  formatSummaryQuota,
  formatSummaryQuotaWithUnit,
  resolveCurrencyConfig,
  wholePercentFromPercent,
} from "./currency";
import {
  computePoolQuota,
  formatResetTime,
  resolvePoolStatusChip,
  units,
  type FriendlyError,
} from "./errors";
import type { Bill, Pool, Session } from "./types";

interface LedgerViewProps {
  session?: Session;
  pools: Pool[];
  hasCachedPools?: boolean;
  bills: Record<string, Bill>;
  billErrors: Record<string, FriendlyError>;
  billLoading?: Record<string, boolean>;
  busy: boolean;
  error: FriendlyError | null;
  onReload: () => void;
  onRetryPlan?: (planId: string) => void;
  modeSwitcher?: ReactNode;
}

/** 网关按北京时间自然日分桶，按天表日期固定按北京时间格式化。 */
function formatLedgerBeijingDate(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "—";
  return new Date(unixSeconds * 1000).toLocaleDateString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function formatShare(part: number, total: number): string {
  if (!Number.isFinite(part) || part < 0) {
    return "—";
  }
  if (!Number.isFinite(total) || total <= 0 || part === 0) {
    return "0.0%";
  }
  const pct = Math.min(100, (part / total) * 100);
  return `${pct.toFixed(1)}%`;
}

export function LedgerView({
  session,
  pools,
  hasCachedPools = false,
  bills,
  billErrors,
  billLoading,
  busy,
  error,
  onReload,
  onRetryPlan,
  modeSwitcher,
}: LedgerViewProps) {
  const [selectedKey, setSelectedKey] = useState<string>("");

  const poolKeys = pools.map((p, idx) => p.plan_id || `pool-${idx}`);

  useEffect(() => {
    if (poolKeys.length === 0) {
      setSelectedKey("");
      return;
    }
    if (!selectedKey || !poolKeys.includes(selectedKey)) {
      setSelectedKey(poolKeys[0]);
    }
  }, [poolKeys, selectedKey]);

  const activeIndex = Math.max(0, poolKeys.indexOf(selectedKey));
  const activePool: Pool | undefined = pools[activeIndex];
  const activePlanId = activePool?.plan_id ?? undefined;
  const activeBill = activePlanId ? bills[activePlanId] : undefined;
  const activeBillError = activePlanId ? billErrors[activePlanId] : undefined;
  const activeBillLoading = activePlanId
    ? (billLoading?.[activePlanId] ?? (!activeBill && !activeBillError && busy))
    : false;

  const signed = session?.state === "signed_in";
  const isOffline = session?.state === "offline";
  const initialLoading =
    busy &&
    (!session || (signed && !hasCachedPools && pools.length === 0 && !error));
  const pageReadError = pools.length === 0 ? error : null;

  const headerActions = (
    <div className="flex items-center gap-2">
      {modeSwitcher}
      <Button
        type="button"
        variant="neutral"
        size="compact"
        data-ledger-refreshing={busy ? "true" : "false"}
        disabled={busy}
        onClick={onReload}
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
    </div>
  );

  const renderBody = () => {
    if (initialLoading) {
      return (
        <SettingsBody className="max-w-[860px]">
          <div role="status" className={usageTable.skeleton} />
        </SettingsBody>
      );
    }

    if (isOffline || pageReadError) {
      const failureTitle = isOffline
        ? "暂时无法连接米团账本"
        : (pageReadError?.title ?? "读取账本数据失败");
      const failureDetail = isOffline
        ? "当前网络无法连接米团服务。离线时不显示本地估算金额，请检查网络连接后重试。"
        : `${pageReadError?.detail ?? "请求账本数据时出现异常，请稍后重试。"}离线或读取失败时不显示本地推算金额。`;

      return (
        <SettingsBody className="max-w-[860px]">
          <div
            role="alert"
            className="flex flex-col items-center justify-center rounded-panel border border-border bg-surface px-6 py-14 text-center"
          >
            <span
              aria-hidden="true"
              className={cn(
                "mb-3 flex h-11 w-11 items-center justify-center rounded-full",
                isOffline
                  ? "bg-warning-soft text-warning-text"
                  : "bg-danger-soft text-danger-text",
              )}
            >
              <CircleAlert className="h-5 w-5" strokeWidth={1.5} />
            </span>
            <h2 className="m-0 text-section text-fg-1">{failureTitle}</h2>
            <p className="mt-1.5 max-w-md text-body text-fg-2">
              {failureDetail}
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
              重新读取
            </Button>
          </div>
        </SettingsBody>
      );
    }

    if (!signed) {
      const stateTitle =
        session?.state === "expired"
          ? "登录已过期，暂无法查看账本"
          : session?.state === "account_disabled"
            ? "当前账号已停用"
            : "请先登录米团账号";
      const stateDesc =
        session?.state === "account_disabled"
          ? "账号停用期间无法读取服务端账本，请联系管理员或在「米团账号」页退出本机账号。"
          : "请先前往侧栏「米团账号」完成登录。未登录或离线时不显示本地推算金额，实际扣费以米团账本为准。";

      return (
        <SettingsBody className="max-w-[860px]">
          <div className="flex flex-col items-center justify-center rounded-panel border border-border bg-surface px-6 py-14 text-center">
            <span
              aria-hidden="true"
              className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-fg-2"
            >
              <KeyRound className="h-5 w-5" strokeWidth={1.5} />
            </span>
            <h2 className="m-0 text-section text-fg-1">{stateTitle}</h2>
            <p className="mt-1.5 max-w-md text-body text-fg-2">{stateDesc}</p>
          </div>
        </SettingsBody>
      );
    }

    if (pools.length === 0 || !activePool) {
      return (
        <SettingsBody className="max-w-[860px]">
          <div className="flex flex-col items-center justify-center rounded-panel border border-border bg-surface px-6 py-14 text-center">
            <span
              aria-hidden="true"
              className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-fg-2"
            >
              <ChartColumn className="h-5 w-5" strokeWidth={1.5} />
            </span>
            <h2 className="m-0 text-section text-fg-1">暂无账本数据</h2>
            <p className="mt-1.5 max-w-md text-body text-fg-2">
              当前账号尚未分配可用号池，请联系管理员开通后刷新。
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
              刷新账本
            </Button>
          </div>
        </SettingsBody>
      );
    }

    const usedQuota = activeBill?.used_quota ?? activePool.used_quota ?? 0;
    const totalQuota = activeBill?.total_quota ?? activePool.total_quota ?? 0;
    const detailsUnavailable = Boolean(activeBill?.details_unavailable);
    const unattributedQuota = activeBill?.unattributed_quota ?? 0;
    const overAttributedQuota = activeBill?.over_attributed_quota ?? 0;

    // 仅展示实际有扣费或有调用的记录；按天用 !== 0 以保留负数冲正记录；顶部总额与占比仍按接口返回总数算
    const modelRows = (activeBill?.models ?? [])
      .filter((m) => m.quota !== 0 || m.count !== 0)
      .sort((a, b) => b.quota - a.quota || b.count - a.count);
    const dayRows = (activeBill?.days ?? [])
      .filter((d) => d.quota !== 0)
      .sort((a, b) => b.start - a.start);
    const totalRequests = (activeBill?.models ?? []).reduce(
      (sum, m) => sum + m.count,
      0,
    );

    const currency =
      resolveCurrencyConfig(activeBill) ?? resolveCurrencyConfig(activePool);
    const poolQuota = computePoolQuota({
      ...activePool,
      used_quota: usedQuota,
      total_quota: totalQuota,
      remaining_quota: activeBill ? undefined : activePool.remaining_quota,
      remaining_percent: activeBill ? undefined : activePool.remaining_percent,
    });
    const leftPctText = wholePercentFromPercent(poolQuota.leftPercent);
    const resetLabel = formatResetTime(activePool.reset_at);

    const billPendingFirstLoad = Boolean(
      activePlanId && !activeBill && !activeBillError && activeBillLoading,
    );
    const billFailedWithoutCache = Boolean(
      activePlanId && !activeBill && activeBillError,
    );

    const isCycleEmpty =
      !billPendingFirstLoad &&
      !billFailedWithoutCache &&
      (!activePlanId ||
        (!detailsUnavailable &&
          usedQuota === 0 &&
          modelRows.length === 0 &&
          dayRows.length === 0));

    return (
      <SettingsBody className="max-w-[860px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-caption text-fg-2">
            {session?.username && (
              <span className="font-medium text-fg-1">{session.username}</span>
            )}
            <span>·</span>
            <span>含所有设备 · 以米团账本为准</span>
          </div>
          {pools.length > 1 ? (
            <SegmentedControl<string>
              size="sm"
              aria-label="选择号池账本"
              value={poolKeys[activeIndex]}
              onValueChange={setSelectedKey}
              items={pools.map((pool, idx) => ({
                value: poolKeys[idx],
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <PoolGlyph poolType={pool.pool_type} size={14} />
                    <span>{pool.title}</span>
                  </span>
                ),
              }))}
            />
          ) : (
            <div className="flex min-w-0 max-w-full items-center gap-1.5">
              <PoolGlyph poolType={activePool.pool_type} size={16} />
              <span
                className="max-w-full truncate text-caption font-medium text-fg-1 sm:max-w-[420px]"
                title={activePool.title}
              >
                {activePool.title}
              </span>
              <CardChipBadge chip={resolvePoolStatusChip(activePool)} />
            </div>
          )}
        </div>

        {/* 第一块：总额 */}
        <SettingsBlock title="账本总额">
          <div className="overflow-hidden rounded-panel border border-border bg-surface">
            <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              <div className="px-4 py-3.5">
                <div className="text-caption text-fg-2">
                  {poolQuota.unlimited ? "周期额度上限" : "周期剩余额度"}
                </div>
                <div className="mt-1 text-metric tabular-nums text-fg-1">
                  {poolQuota.unlimited
                    ? "不限额"
                    : formatSummaryQuota(poolQuota.remaining, currency)}
                </div>
                <div className="mt-0.5 text-caption tabular-nums text-fg-3">
                  {poolQuota.unlimited
                    ? "当前号池不设总额上限"
                    : `总额度 ${formatSummaryQuotaWithUnit(poolQuota.total, currency)} · 剩余 ${leftPctText}%`}
                </div>
              </div>
              <div className="px-4 py-3.5">
                <div className="text-caption text-fg-2">本周期已扣总额</div>
                <div className="mt-1 text-metric tabular-nums text-fg-1">
                  {formatSummaryQuota(usedQuota, currency)}
                </div>
                <div className="mt-0.5 text-caption text-fg-3">
                  {!currency
                    ? "额度单位"
                    : currency.quotaDisplayType === "TOKENS"
                      ? "Token 额度"
                      : resetLabel
                        ? `${resetLabel} 重置`
                        : "当前周期累计扣费"}
                </div>
              </div>
              <div className="px-4 py-3.5">
                <div className="text-caption text-fg-2">计费请求次数</div>
                <div className="mt-1 text-metric tabular-nums text-fg-1">
                  {billPendingFirstLoad ||
                  billFailedWithoutCache ||
                  detailsUnavailable
                    ? "—"
                    : units(totalRequests)}
                </div>
                <div className="mt-0.5 text-caption tabular-nums text-fg-3">
                  {billPendingFirstLoad ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      正在加载明细…
                    </span>
                  ) : billFailedWithoutCache ? (
                    "明细读取失败"
                  ) : detailsUnavailable ? (
                    "分项明细暂不可用"
                  ) : (
                    `涉及 ${modelRows.length} 个模型 · ${dayRows.length} 个计费日`
                  )}
                </div>
              </div>
            </div>

            {!poolQuota.unlimited && (
              <div className="border-t border-border bg-subtle px-4 py-2.5">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-caption tabular-nums text-fg-2">
                  <span>
                    剩余{" "}
                    <span className="font-medium text-fg-1">
                      {formatSummaryQuota(poolQuota.remaining, currency)}
                    </span>
                    {" / "}
                    <span>
                      {formatSummaryQuotaWithUnit(poolQuota.total, currency)}
                    </span>
                    {" · "}
                    <span
                      className={cn("font-medium", TONE_TEXT[poolQuota.tone])}
                    >
                      {leftPctText}%
                    </span>
                  </span>
                  <span className="text-fg-3">
                    已用 {formatSummaryQuotaWithUnit(poolQuota.used, currency)}
                    {resetLabel ? ` · ${resetLabel} 重置` : ""}
                  </span>
                </div>
                <QuotaMeter
                  percent={poolQuota.leftPercent}
                  display="left"
                  tone={poolQuota.tone}
                  fillClassName={TONE_FILL[poolQuota.tone]}
                  ariaLabel={`${activePool.title} 周期剩余额度`}
                  className="w-full"
                />
              </div>
            )}
          </div>

          {detailsUnavailable && (
            <Notice tone="neutral" title="明细暂不可用，以上为账本总额">
              服务端当前仅返回周期账本总额，按模型与按天拆分稍后同步。
            </Notice>
          )}
          {unattributedQuota > 0 && (
            <Notice
              tone="neutral"
              title={`暂未归到具体模型的额度：${formatDetailQuotaWithUnit(unattributedQuota, currency)}`}
            >
              部分请求仍在汇总归集，本周期扣费以账本总额为准。
            </Notice>
          )}
          {overAttributedQuota > 0 && (
            <Notice
              tone="neutral"
              title={`分项明细比账本总额多 ${formatDetailQuotaWithUnit(overAttributedQuota, currency)}，以总额为准`}
            >
              存在跨窗口重算或额度冲正记录，实际扣费以账本总额为准。
            </Notice>
          )}
        </SettingsBlock>

        {activeBill && (error || activeBillError) && (
          <div role="alert">
            <Notice
              tone="warning"
              title={
                (activeBillError ?? error)?.title ??
                "后台刷新未成功，当前显示上次记录"
              }
            >
              {(activeBillError ?? error)?.detail}
            </Notice>
          </div>
        )}

        {billPendingFirstLoad ? (
          <div
            role="status"
            aria-label="正在加载账本明细"
            className={usageTable.skeleton}
          />
        ) : billFailedWithoutCache && activeBillError ? (
          <div
            role="alert"
            className="flex flex-col items-center justify-center rounded-panel border border-border bg-surface px-6 py-12 text-center"
          >
            <span
              aria-hidden="true"
              className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-danger-soft text-danger-text"
            >
              <CircleAlert className="h-5 w-5" strokeWidth={1.5} />
            </span>
            <h3 className="m-0 text-section text-fg-1">
              {activeBillError.title || "读取账本数据失败"}
            </h3>
            <p className="mt-1.5 max-w-md text-body text-fg-2">
              {`${activeBillError.detail ?? "请求账本数据时出现异常，请稍后重试。"}离线或读取失败时不显示本地推算金额。`}
            </p>
            <Button
              type="button"
              variant="neutral"
              size="compact"
              className="mt-4"
              disabled={activeBillLoading}
              onClick={() =>
                activePlanId && onRetryPlan
                  ? onRetryPlan(activePlanId)
                  : onReload()
              }
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新读取
            </Button>
          </div>
        ) : isCycleEmpty ? (
          <div className="flex flex-col items-center justify-center rounded-panel border border-border bg-surface px-6 py-12 text-center">
            <span
              aria-hidden="true"
              className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-fg-2"
            >
              <ChartColumn className="h-5 w-5" strokeWidth={1.5} />
            </span>
            <h3 className="m-0 text-section text-fg-1">本周期暂无扣费记录</h3>
            <p className="mt-1.5 max-w-md text-body text-fg-2">
              {activePlanId
                ? `「${activePool.title}」本周期暂无额度消耗。`
                : `「${activePool.title}」当前未关联计费计划，暂无账单明细。`}
            </p>
          </div>
        ) : !detailsUnavailable ? (
          <>
            {/* 第二块：按模型 */}
            <SettingsBlock title="按模型">
              <div className="overflow-hidden rounded-panel border border-border bg-surface">
                <div className={usageTable.scroller}>
                  <table
                    className={usageTable.table}
                    aria-label="按模型扣费明细"
                  >
                    <thead>
                      <tr className={usageTable.headRow}>
                        <th className={usageTable.th}>模型</th>
                        <th className={usageTable.th}>请求次数</th>
                        <th className={usageTable.th}>
                          {currency ? "已扣额度" : "已扣额度（额度单位）"}
                        </th>
                        <th className={usageTable.th}>占总额比例</th>
                      </tr>
                    </thead>
                    <tbody>
                      {modelRows.length === 0 ? (
                        <tr>
                          <td colSpan={4} className={usageTable.empty}>
                            当前周期暂无按模型明细
                          </td>
                        </tr>
                      ) : (
                        modelRows.map((row) => (
                          <tr key={row.model} className={usageTable.row}>
                            <td className={cn(usageTable.td, usageTable.mono)}>
                              <span title={row.model}>{row.model}</span>
                            </td>
                            <td className={usageTable.td}>
                              {units(row.count)}
                            </td>
                            <td className={cn(usageTable.td, "font-medium")}>
                              {formatDetailQuota(row.quota, currency)}
                            </td>
                            <td className={cn(usageTable.td, "text-fg-2")}>
                              {formatShare(row.quota, usedQuota)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </SettingsBlock>

            {/* 第三块：按天（北京时间） */}
            <SettingsBlock title="按天（北京时间）">
              <div className="overflow-hidden rounded-panel border border-border bg-surface">
                <div className={usageTable.scroller}>
                  <table className={usageTable.table} aria-label="按天扣费明细">
                    <thead>
                      <tr className={usageTable.headRow}>
                        <th className={usageTable.th}>日期（北京时间）</th>
                        <th className={usageTable.th}>
                          {currency
                            ? "当日已扣额度"
                            : "当日已扣额度（额度单位）"}
                        </th>
                        <th className={usageTable.th}>占总额比例</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dayRows.length === 0 ? (
                        <tr>
                          <td colSpan={3} className={usageTable.empty}>
                            当前周期暂无按天记录
                          </td>
                        </tr>
                      ) : (
                        dayRows.map((day) => (
                          <tr key={day.start} className={usageTable.row}>
                            <td className={cn(usageTable.td, usageTable.mono)}>
                              {formatLedgerBeijingDate(day.start)}
                            </td>
                            <td className={cn(usageTable.td, "font-medium")}>
                              {formatDetailQuota(day.quota, currency)}
                            </td>
                            <td className={cn(usageTable.td, "text-fg-2")}>
                              {formatShare(day.quota, usedQuota)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </SettingsBlock>
          </>
        ) : null}
      </SettingsBody>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <AppPageHeader
        icon={<ChartColumn className="h-5 w-5" strokeWidth={1.5} />}
        title="米团账本"
        actions={headerActions}
      />
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        {renderBody()}
      </div>
    </div>
  );
}
