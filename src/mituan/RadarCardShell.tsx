import type { ReactNode } from "react";
import { ArrowRight, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { Notice } from "@/components/ui/notice";
import { settingsApi } from "@/lib/api/settings";
import { cn } from "@/lib/utils";
import type { FriendlyError } from "./errors";
import {
  formatLocalFullDateTime,
  formatRelativeUpdatedLabel,
  getTimeZoneLabel,
  RADAR_SITE_NAME,
  RADAR_SITE_URL,
  RESET_SITE_NAME,
  RESET_SITE_URL,
} from "./radarModel";

export function RadarExternalLink({
  href,
  children,
  className,
  showIcon = false,
}: {
  href: string;
  children: ReactNode;
  className?: string;
  showIcon?: boolean;
}) {
  return (
    <a
      href={href}
      rel="noopener noreferrer"
      onClick={(event) => {
        event.preventDefault();
        void settingsApi.openExternal(href).catch(() => undefined);
      }}
      onAuxClick={(event) => event.preventDefault()}
      className={cn(
        "inline-flex items-center gap-1 underline decoration-border-strong underline-offset-2 transition-colors hover:text-fg-1",
        className,
      )}
    >
      {children}
      {showIcon && (
        <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
      )}
    </a>
  );
}

export function RadarFreshnessTag({
  fetchedAt,
  stale,
  nowSeconds,
  suppressIfRelativeEquals,
}: {
  fetchedAt?: number | null;
  stale?: boolean;
  nowSeconds: number;
  suppressIfRelativeEquals?: string | null;
}) {
  if (!fetchedAt) return null;
  const tzLabel = getTimeZoneLabel();
  const relative = formatRelativeUpdatedLabel(fetchedAt, nowSeconds);
  const fullLocalTime = formatLocalFullDateTime(fetchedAt);
  const isDuplicateTime =
    Boolean(suppressIfRelativeEquals) && relative === suppressIfRelativeEquals;
  if (!stale && isDuplicateTime) {
    return null;
  }
  if (stale) {
    return (
      <HoverTip
        content={`源站暂未连通，当前展示${tzLabel} ${fullLocalTime} 的上次数据`}
      >
        <span className="inline-flex cursor-default flex-wrap items-center gap-1.5 text-caption tabular-nums text-warning-text">
          <CardChipBadge
            chip={{ key: "stale", label: "旧数据", tone: "warning" }}
          />
          {!isDuplicateTime && (
            <span>{relative || `${tzLabel} ${fullLocalTime}`}</span>
          )}
        </span>
      </HoverTip>
    );
  }
  return (
    <HoverTip content={`${tzLabel} ${fullLocalTime}`}>
      <span className="cursor-default whitespace-nowrap text-caption tabular-nums text-fg-3">
        {relative}
      </span>
    </HoverTip>
  );
}

export type RadarSourceKind = "radar" | "reset" | null;

export interface RadarCardShellProps {
  title: ReactNode;
  subtitle?: ReactNode;
  titleId?: string;
  headerActions?: ReactNode;
  fetchedAt?: number | null;
  stale?: boolean;
  nowSeconds?: number;
  suppressIfRelativeEquals?: string | null;
  source?: RadarSourceKind;
  footerNote?: ReactNode;
  detailLink?: { label: string; onClick: () => void };
  loading?: boolean;
  hasData?: boolean;
  error?: FriendlyError | null;
  onRetry?: () => void;
  loadingHeightClass?: string;
  className?: string;
  bodyClassName?: string;
  children?: ReactNode;
}

/**
 * 五个雷达视图共用的卡片外壳：统一承载标题、说明、相对更新时间（悬停显示完整本机时间）、
 * 数据来源署名链接、详情跳转入口，以及首次加载中 / 取数失败（无缓存时）的状态回退。
 */
export function RadarCardShell({
  title,
  subtitle,
  titleId,
  headerActions,
  fetchedAt,
  stale,
  nowSeconds,
  suppressIfRelativeEquals,
  source = "radar",
  footerNote,
  detailLink,
  loading = false,
  hasData = true,
  error = null,
  onRetry,
  loadingHeightClass = "h-[168px]",
  className,
  bodyClassName,
  children,
}: RadarCardShellProps) {
  const freshnessNode =
    fetchedAt != null && nowSeconds != null ? (
      <RadarFreshnessTag
        fetchedAt={fetchedAt}
        stale={stale}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={suppressIfRelativeEquals}
      />
    ) : null;

  const sourceNode =
    source === "radar" ? (
      <span>
        数据来源：
        <RadarExternalLink href={RADAR_SITE_URL}>
          {RADAR_SITE_NAME}
        </RadarExternalLink>
      </span>
    ) : source === "reset" ? (
      <span>
        数据来源：
        <RadarExternalLink href={RESET_SITE_URL}>
          {RESET_SITE_NAME}
        </RadarExternalLink>
      </span>
    ) : null;

  const hasFooterLeft = Boolean(sourceNode || footerNote);
  const showFooter = hasFooterLeft || Boolean(detailLink);

  const renderContent = () => {
    if (!hasData && loading) {
      return (
        <div
          role="status"
          aria-label="加载中"
          className={cn(
            "flex w-full items-center justify-center gap-2 text-caption text-fg-3",
            loadingHeightClass,
          )}
        >
          <Loader2 className="h-4 w-4 animate-spin text-fg-3" />
          <span>正在读取社区数据…</span>
        </div>
      );
    }
    if (!hasData && error) {
      return (
        <div className="p-4">
          <Notice
            tone="warning"
            title={error.title}
            actions={
              onRetry ? (
                <Button
                  type="button"
                  variant="neutral"
                  size="compact"
                  disabled={loading}
                  onClick={onRetry}
                >
                  {loading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  重试
                </Button>
              ) : undefined
            }
          >
            {error.detail}
          </Notice>
        </div>
      );
    }
    return children;
  };

  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-surface",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <h2
            id={titleId}
            className="m-0 text-body font-semibold leading-5 text-fg-1"
          >
            {title}
          </h2>
          {subtitle && (
            <div className="m-0 mt-0.5 text-caption text-fg-3">{subtitle}</div>
          )}
        </div>
        {(headerActions || freshnessNode) && (
          <div className="flex flex-wrap items-center gap-2">
            {headerActions}
            {freshnessNode}
          </div>
        )}
      </div>

      <div className={cn("flex-1", bodyClassName)}>{renderContent()}</div>

      {showFooter && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border bg-subtle/50 px-4 py-1.5 text-caption text-fg-3">
          <div className="inline-flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
            {sourceNode}
            {footerNote}
          </div>
          {detailLink && (
            <button
              type="button"
              onClick={detailLink.onClick}
              className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-control px-1.5 py-0.5 text-caption font-medium text-action-text transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {detailLink.label}
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </section>
  );
}
