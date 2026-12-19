import { useEffect, useMemo, useState } from "react";
import { KeyRound, Loader2, Radar, RefreshCw, Users } from "lucide-react";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { useElementWidth } from "@/components/usage/usageTable";
import { Button } from "@/components/ui/button";
import { HelpTip } from "@/components/ui/help-tip";
import { HoverTip } from "@/components/ui/hover-tip";
import { Notice } from "@/components/ui/notice";
import { PageTabs } from "@/components/ui/page-tabs";
import { cn } from "@/lib/utils";
import { useMituanAuth } from "./AuthGate";
import { RadarEffortView } from "./RadarEffortView";
import { RadarIqView } from "./RadarIqView";
import {
  formatBeijingFullDateTime,
  formatRelativeUpdatedLabel,
  RADAR_SITE_NAME,
  RADAR_SITE_URL,
  RADAR_TAB_LABELS,
  RADAR_TABS,
  RESET_SITE_NAME,
  RESET_SITE_URL,
  type RadarTab,
} from "./radarModel";
import { RADAR_PALETTE_STYLE_CSS } from "./radarPalette";
import { RadarOverviewView } from "./RadarOverviewView";
import { RadarResetView } from "./RadarResetView";
import { RadarSpeedView } from "./RadarSpeedView";
import { RadarExternalLink } from "./RadarCardShell";
import { requiredSectionsForTab, useRadarQueries } from "./useRadarQueries";

export interface RadarPageProps {
  /** 可选受控初始子页签（用于单元测试与截图走查） */
  initialTab?: RadarTab;
  /** 可选固定当前秒数（用于稳定校验倒计时与相对更新时间） */
  nowOverrideSeconds?: number;
}

function useNowTicker(override?: number): number {
  const [now, setNow] = useState(() =>
    override != null ? override : Math.floor(Date.now() / 1000),
  );
  useEffect(() => {
    if (override != null) {
      setNow(override);
      return;
    }
    const timer = window.setInterval(() => {
      setNow(Math.floor(Date.now() / 1000));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [override]);
  return now;
}

export function RadarPage({
  initialTab = "overview",
  nowOverrideSeconds,
}: RadarPageProps = {}) {
  const auth = useMituanAuth();
  // 未拿到明确登录态时一律按未登录处理，只有明确为 signed_in 才允许取数与渲染内容
  const sessionState = auth?.session?.state ?? "signed_out";
  const isSignedIn = sessionState === "signed_in";

  const [tab, setTab] = useState<RadarTab>(initialTab);
  const [containerRef, measuredWidth] = useElementWidth<HTMLDivElement>();
  const nowSeconds = useNowTicker(nowOverrideSeconds);

  const width = measuredWidth || 780;
  // 900×600 侧栏展开时内容区约 680px，保持桌面四格指标条与双列速览卡片；仅更窄容器才降为单列
  const compact = width < 640;

  const {
    pools,
    poolsLoading,
    poolsError,
    scope,
    sections,
    anyRefreshing,
    loadPools,
    loadSection,
    refreshActive,
  } = useRadarQueries({
    tab,
    sessionState,
  });

  // 统计当前标签页内最常出现的相对更新时间（含旧数据），放到页头刷新按钮统一显示一次，同屏不再重复出现相同时间文字
  const headerFreshness = useMemo(() => {
    const active = requiredSectionsForTab(tab);
    const counts = new Map<string, { count: number; fetchedAt: number }>();
    for (const sec of active) {
      const snap = sections[sec].snapshot;
      if (!snap || !snap.fetchedAt) continue;
      const rel = formatRelativeUpdatedLabel(snap.fetchedAt, nowSeconds);
      if (!rel) continue;
      const prev = counts.get(rel);
      if (prev) {
        prev.count += 1;
        prev.fetchedAt = Math.max(prev.fetchedAt, snap.fetchedAt);
      } else {
        counts.set(rel, { count: 1, fetchedAt: snap.fetchedAt });
      }
    }
    let bestRel: string | null = null;
    let bestEntry: { count: number; fetchedAt: number } | null = null;
    for (const [rel, entry] of counts.entries()) {
      if (
        !bestEntry ||
        entry.count > bestEntry.count ||
        (entry.count === bestEntry.count &&
          entry.fetchedAt > bestEntry.fetchedAt)
      ) {
        bestRel = rel;
        bestEntry = entry;
      }
    }
    return bestRel && bestEntry
      ? {
          relative: bestRel,
          fullBeijing: formatBeijingFullDateTime(bestEntry.fetchedAt),
        }
      : null;
  }, [tab, sections, nowSeconds]);

  const refreshTip = headerFreshness
    ? `北京时间 ${headerFreshness.fullBeijing} · 点击立即刷新`
    : "立即重新拉取当前视图数据（后台按板块周期自动刷新）";

  const headerActions = isSignedIn ? (
    <div className="flex h-8 shrink-0 items-stretch overflow-hidden rounded-control border border-border-strong bg-surface">
      <HoverTip content={refreshTip}>
        <button
          type="button"
          disabled={anyRefreshing}
          onClick={() => void refreshActive()}
          className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap px-3 text-body font-medium tabular-nums text-fg-1 transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:text-fg-3"
        >
          <RefreshCw
            aria-hidden="true"
            className={cn(
              "h-3.5 w-3.5 text-fg-2",
              anyRefreshing && "motion-safe:animate-spin",
            )}
          />
          {anyRefreshing ? "刷新中…" : (headerFreshness?.relative ?? "刷新")}
        </button>
      </HoverTip>
    </div>
  ) : null;

  const tabsBar = (
    <div className="shrink-0 overflow-x-auto px-6 pt-1">
      <PageTabs<RadarTab>
        aria-label="雷达视图"
        value={tab}
        onValueChange={setTab}
        idPrefix="radar-tab"
        controls="radar-tabpanel"
        items={RADAR_TABS.map((id) => ({
          value: id,
          label: RADAR_TAB_LABELS[id],
        }))}
      />
    </div>
  );

  const renderBody = () => {
    if (sessionState === "offline") {
      return (
        <div className="px-6 pt-4">
          <Notice tone="warning" title="当前未连接到米团面板">
            联网恢复会话后即可查看模型雷达与重置预告；本机已配置的 AI
            工具不受影响。
          </Notice>
        </div>
      );
    }

    if (!isSignedIn) {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto scroll-stable px-6 pb-6">
          <div className="mt-16 flex max-w-[420px] flex-col items-center gap-3 text-center">
            <span
              aria-hidden="true"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-fg-2"
            >
              <KeyRound className="h-5 w-5" strokeWidth={1.5} />
            </span>
            <div className="flex flex-col gap-1">
              <p className="m-0 text-section text-fg-1">请先登录米团账号</p>
              <p className="m-0 text-body text-fg-2">
                登录米团账号并同步号池名单后，即可查看对应模型的社区评测与速度表现。
              </p>
            </div>
          </div>
        </div>
      );
    }

    if (pools === null && poolsLoading) {
      return (
        <div
          role="status"
          aria-label="正在加载号池模型名单"
          className="flex flex-1 items-center justify-center gap-2 px-6 py-16 text-body text-fg-3"
        >
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>正在加载号池模型名单…</span>
        </div>
      );
    }

    if (pools === null && poolsError) {
      return (
        <div className="px-6 pt-4">
          <Notice
            tone="danger"
            title={poolsError.title}
            actions={
              <Button
                type="button"
                variant="neutral"
                size="compact"
                disabled={poolsLoading}
                onClick={() => void loadPools()}
              >
                重试
              </Button>
            }
          >
            {poolsError.detail}
          </Notice>
        </div>
      );
    }

    if (scope.kind !== "ready") {
      const emptyTitle =
        scope.kind === "all_paused"
          ? "当前所在号池已暂停"
          : scope.kind === "empty_models"
            ? "当前号池尚未配置可用模型名单"
            : "当前账号尚未加入可用号池";
      const emptyDesc =
        scope.kind === "all_paused"
          ? "暂停中的号池不计入模型雷达范围；号池恢复启用后即可查看对应模型的评测与速度数据。"
          : scope.kind === "empty_models"
            ? "请联系管理员核对计划的模型白名单配置。"
            : "雷达只展示你所在号池提供的模型数据，请联系管理员分配号池后再查看。";

      return (
        <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto scroll-stable px-6 pb-6">
          <div className="mt-16 flex max-w-[420px] flex-col items-center gap-3 text-center">
            <span
              aria-hidden="true"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-fg-2"
            >
              <Users className="h-5 w-5" strokeWidth={1.5} />
            </span>
            <div className="flex flex-col gap-1">
              <p className="m-0 text-section text-fg-1">{emptyTitle}</p>
              <p className="m-0 text-body text-fg-2">{emptyDesc}</p>
            </div>
            <Button
              type="button"
              variant="neutral"
              size="regular"
              disabled={poolsLoading}
              onClick={() => void loadPools()}
            >
              {poolsLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              重新检查号池
            </Button>
          </div>
        </div>
      );
    }

    return (
      <div
        role="tabpanel"
        id="radar-tabpanel"
        aria-labelledby={`radar-tab-${tab}`}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto scroll-stable px-6 pb-5 pt-3"
      >
        {tab === "overview" && (
          <RadarOverviewView
            allowedModels={scope.models}
            compact={compact}
            iqState={sections.iq}
            speedState={sections.speed}
            effortState={sections.effort}
            modeState={sections.mode}
            resetState={sections.reset}
            onRetrySection={(section) => void loadSection(section)}
            onNavigate={setTab}
            nowSeconds={nowSeconds}
            sharedRelativeUpdate={headerFreshness?.relative ?? null}
          />
        )}

        {tab === "iq" && (
          <RadarIqView
            allowedModels={scope.models}
            iqState={sections.iq}
            onRetry={() => void loadSection("iq")}
            nowSeconds={nowSeconds}
            sharedRelativeUpdate={headerFreshness?.relative ?? null}
          />
        )}

        {tab === "speed" && (
          <RadarSpeedView
            allowedModels={scope.models}
            compact={compact}
            online={isSignedIn}
            speedState={sections.speed}
            onRetrySpeed={() => void loadSection("speed")}
            nowSeconds={nowSeconds}
            sharedRelativeUpdate={headerFreshness?.relative ?? null}
          />
        )}

        {tab === "effort" && (
          <RadarEffortView
            allowedModels={scope.models}
            compact={compact}
            effortState={sections.effort}
            modeState={sections.mode}
            onRetrySection={(sec) => void loadSection(sec)}
            nowSeconds={nowSeconds}
            sharedRelativeUpdate={headerFreshness?.relative ?? null}
          />
        )}

        {tab === "reset" && (
          <RadarResetView
            compact={compact}
            resetState={sections.reset}
            onRetry={() => void loadSection("reset")}
            nowSeconds={nowSeconds}
            sharedRelativeUpdate={headerFreshness?.relative ?? null}
          />
        )}

        <footer className="flex flex-wrap items-center justify-between gap-2 pt-1 text-caption text-fg-3">
          <span>
            社区实测数据（非经米团网关采样）：速度每 30 秒刷新，其余每 5
            分钟刷新；窗口隐藏时自动暂停。
          </span>
          <span>
            评测与速度来源{" "}
            <RadarExternalLink href={RADAR_SITE_URL}>
              {RADAR_SITE_NAME}
            </RadarExternalLink>{" "}
            · 重置预告来源{" "}
            <RadarExternalLink href={RESET_SITE_URL}>
              {RESET_SITE_NAME}
            </RadarExternalLink>
          </span>
        </footer>
      </div>
    );
  };

  return (
    <div
      ref={containerRef}
      className="mituan-radar-scope flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <style>{RADAR_PALETTE_STYLE_CSS}</style>
      <AppPageHeader
        icon={<Radar className="h-5 w-5" strokeWidth={1.5} />}
        title="雷达"
        titleExtra={
          <HelpTip title="雷达">
            只展示你当前有效号池内的模型表现。评测、速度与档位数据来自{" "}
            {RADAR_SITE_NAME}，重置预告来自 {RESET_SITE_NAME}
            ，浏览此页不消耗你的米团额度。
          </HelpTip>
        }
        actions={headerActions}
      />
      {scope.kind === "ready" && isSignedIn && tabsBar}
      {renderBody()}
    </div>
  );
}
