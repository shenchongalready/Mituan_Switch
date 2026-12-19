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
  formatBeijingFullDateTime,
  formatRelativeUpdatedLabel,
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
  /** 页头或其他同屏位置已展示相同的相对更新时间时不再重复显示（旧数据除外） */
  suppressIfRelativeEquals?: string | null;
}) {
  if (!fetchedAt) return null;
  const relative = formatRelativeUpdatedLabel(fetchedAt, nowSeconds);
  const fullBeijing = formatBeijingFullDateTime(fetchedAt);
  const isDuplicateTime =
    Boolean(suppressIfRelativeEquals) && relative === suppressIfRelativeEquals;
  if (!stale && isDuplicateTime) {
    return null;
  }
  if (stale) {
    return (
      <HoverTip
        content={`源站暂未连通，当前展示北京时间 ${fullBeijing} 的上次数据`}
      >
        <span className="inline-flex cursor-default flex-wrap items-center gap-1.5 text-caption tabular-nums text-warning-text">
          <CardChipBadge
            chip={{ key: "stale", label: "旧数据", tone: "warning" }}
          />
          {!isDuplicateTime && (
            <span>{relative || `北京时间 ${fullBeijing}`}</span>
          )}
        </span>
      </HoverTip>
    );
  }
  return (
    <HoverTip content={`北京时间 ${fullBeijing}`}>
      <span className="cursor-default whitespace-nowrap text-caption tabular-nums text-fg-3">
        {relative}
      </span>
    </HoverTip>
  );
}

export function RadarPanel({
  title,
  subtitle,
  titleId,
  headerRight,
  footerLeft,
  footerAction,
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  titleId?: string;
  headerRight?: ReactNode;
  footerLeft?: ReactNode;
  footerAction?: { label: string; onClick: () => void };
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-surface",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2
            id={titleId}
            className="m-0 text-body font-semibold leading-5 text-fg-1"
          >
            {title}
          </h2>
          {subtitle && (
            <p className="m-0 mt-0.5 text-caption text-fg-3">{subtitle}</p>
          )}
        </div>
        {headerRight && (
          <div className="flex flex-wrap items-center gap-2">{headerRight}</div>
        )}
      </div>

      <div className={cn("flex-1", bodyClassName)}>{children}</div>

      {(footerLeft || footerAction) && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-border bg-subtle/50 px-4 py-2 text-caption text-fg-3">
          <div className="min-w-0">{footerLeft}</div>
          {footerAction && (
            <button
              type="button"
              onClick={footerAction.onClick}
              className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-control px-1.5 py-0.5 text-caption font-medium text-action-text transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {footerAction.label}
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function RadarSectionLoading({
  heightClass = "h-[168px]",
}: {
  heightClass?: string;
}) {
  return (
    <div
      role="status"
      aria-label="加载中"
      className={cn(
        "flex w-full items-center justify-center gap-2 text-caption text-fg-3",
        heightClass,
      )}
    >
      <Loader2 className="h-4 w-4 animate-spin text-fg-3" />
      <span>正在读取社区数据…</span>
    </div>
  );
}

export function RadarSectionError({
  error,
  onRetry,
  loading,
}: {
  error: FriendlyError;
  onRetry: () => void;
  loading?: boolean;
}) {
  return (
    <div className="p-4">
      <Notice
        tone="warning"
        title={error.title}
        actions={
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
        }
      >
        {error.detail}
      </Notice>
    </div>
  );
}
