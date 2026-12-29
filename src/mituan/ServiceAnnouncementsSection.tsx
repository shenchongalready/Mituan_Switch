import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { CardChipBadge } from "@/components/providers/ProviderCard";
import {
  SettingsBlock,
  SettingsCard,
} from "@/components/settings/SettingsLayout";
import { cn } from "@/lib/utils";
import {
  ANNOUNCEMENT_MAX_DISPLAY_ITEMS,
  resolveAnnouncementCategory,
  useAccountPageAnnouncements,
  writeSeenAnnouncementId,
  type AnnouncementItem,
  type AnnouncementLine,
} from "./announcements";
import { formatLocalDate } from "./errors";

const SEEN_DWELL_MS = 400;

type BodyBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: string[] };

function groupBodyBlocks(lines: readonly AnnouncementLine[]): BodyBlock[] {
  const blocks: BodyBlock[] = [];
  for (const line of lines) {
    if (line.isList) {
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === "list") {
        prev.items.push(line.text);
      } else {
        blocks.push({ kind: "list", items: [line.text] });
      }
    } else {
      blocks.push({ kind: "paragraph", text: line.text });
    }
  }
  return blocks;
}

function AnnouncementRow({
  item,
  expanded,
  onToggle,
}: {
  item: AnnouncementItem;
  expanded: boolean;
  onToggle: () => void;
}) {
  const categoryChip = resolveAnnouncementCategory(item.kind);
  const dateLabel = formatLocalDate(item.publishedAt);
  const bodyBlocks = expanded ? groupBodyBlocks(item.lines.slice(1)) : [];

  return (
    <div data-mituan-announcement-item={item.id}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full cursor-pointer flex-col gap-1 px-4 py-3 text-start transition-colors hover:bg-subtle/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div className="flex w-full items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <CardChipBadge chip={categoryChip} />
            {item.versionTag && (
              <CardChipBadge
                chip={{
                  key: "version",
                  label: item.versionTag,
                  tone: "outline",
                }}
              />
            )}
            <span
              className={cn(
                "min-w-0 flex-1 text-body font-medium text-fg-1",
                expanded ? "break-words whitespace-normal" : "truncate",
              )}
            >
              {item.title}
            </span>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 text-caption tabular-nums text-fg-3">
            <span>{dateLabel}</span>
            {expanded ? (
              <ChevronUp
                aria-hidden="true"
                className="h-3.5 w-3.5 text-fg-3"
              />
            ) : (
              <ChevronDown
                aria-hidden="true"
                className="h-3.5 w-3.5 text-fg-3"
              />
            )}
          </span>
        </div>

        {!expanded && item.summary && (
          <p className="m-0 w-full truncate text-caption text-fg-2">
            {item.summary}
          </p>
        )}
      </button>

      {expanded && bodyBlocks.length > 0 && (
        <div
          data-mituan-announcement-body={item.id}
          className="space-y-1.5 border-t border-border/60 bg-subtle/40 px-4 py-3 text-body leading-relaxed text-fg-2"
        >
          {bodyBlocks.map((block, index) =>
            block.kind === "list" ? (
              <ul
                key={`list-${index}`}
                className="m-0 list-disc space-y-1 ps-5 text-body text-fg-2"
              >
                {block.items.map((entry, itemIndex) => (
                  <li key={`li-${itemIndex}`} className="break-words">
                    {entry}
                  </li>
                ))}
              </ul>
            ) : (
              <p key={`p-${index}`} className="m-0 break-words">
                {block.text}
              </p>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function ServiceAnnouncementsSection({
  username,
}: {
  username?: string;
}) {
  const { payload, unreadCount, latestId } =
    useAccountPageAnnouncements(username);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (unreadCount <= 0 || latestId === null) return;
    const node = containerRef.current;
    if (!node) return;

    let dwellTimer: ReturnType<typeof setTimeout> | null = null;
    const clearDwell = () => {
      if (dwellTimer !== null) {
        clearTimeout(dwellTimer);
        dwellTimer = null;
      }
    };
    const startDwell = () => {
      if (dwellTimer !== null) return;
      dwellTimer = setTimeout(() => {
        dwellTimer = null;
        writeSeenAnnouncementId(latestId);
      }, SEEN_DWELL_MS);
    };

    if (typeof IntersectionObserver === "undefined") {
      startDwell();
      return clearDwell;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        if (visible) {
          startDwell();
        } else {
          clearDwell();
        }
      },
      { threshold: 0.2 },
    );
    observer.observe(node);

    return () => {
      observer.disconnect();
      clearDwell();
    };
  }, [unreadCount, latestId]);

  if (!payload.enabled || payload.items.length === 0) {
    return null;
  }

  const visibleItems = payload.items.slice(0, ANNOUNCEMENT_MAX_DISPLAY_ITEMS);

  const toggleExpanded = (id: number) => {
    setExpandedIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  return (
    <div ref={containerRef} data-mituan-announcements-section>
      <SettingsBlock
        title={
          <span className="inline-flex items-center gap-2">
            <span>服务公告</span>
            {unreadCount > 0 && (
              <span
                data-announcement-unread-count
                role="status"
                aria-label={`${unreadCount} 条未读服务公告`}
                className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-danger px-1 text-badge font-semibold tabular-nums leading-none text-action-fg"
              >
                {unreadCount}
              </span>
            )}
          </span>
        }
      >
        <SettingsCard>
          {visibleItems.map((item) => (
            <AnnouncementRow
              key={item.id}
              item={item}
              expanded={Boolean(expandedIds[item.id])}
              onToggle={() => toggleExpanded(item.id)}
            />
          ))}
        </SettingsCard>
      </SettingsBlock>
    </div>
  );
}
