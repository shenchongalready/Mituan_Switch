import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { ChevronRight, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CC_SWITCH_BASE_VERSION,
  MITUAN_WHATS_NEW_TYPE_LABELS,
  filterMituanEntriesSince,
  getMituanWhatsNewEntries,
  isNewerThanSeen,
  readMituanSeenVersion,
  writeMituanSeenVersion,
  type MituanWhatsNewEntry,
} from "./whatsNew";

const EXPANDED_VERSIONS = 3;

export function useMituanAppVersion(): string | undefined {
  const { data } = useQuery({
    queryKey: ["app-version"],
    queryFn: () => getVersion(),
    staleTime: Infinity,
  });
  return typeof data === "string"
    ? data.trim().replace(/^v/i, "") || undefined
    : undefined;
}

export function MituanWhatsNewDialog({
  open,
  onClose,
  entries,
  updatedTo,
}: {
  open: boolean;
  onClose: () => void;
  entries: readonly MituanWhatsNewEntry[];
  updatedTo?: string;
}) {
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    if (!open) setShowAll(false);
  }, [open]);

  const visible = showAll ? entries : entries.slice(0, EXPANDED_VERSIONS);
  const hiddenCount = Math.max(0, entries.length - visible.length);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-w-md"
        zIndex="top"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles
              aria-hidden="true"
              className="h-5 w-5 shrink-0 text-fg-1"
            />
            <span className="tabular-nums">
              {updatedTo ? `已更新到 v${updatedTo}` : "近期更新"}
            </span>
          </DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-auto space-y-5 overflow-y-auto px-6 py-4">
          {visible.length === 0 ? (
            <p className="m-0 py-4 text-center text-body text-fg-3">
              当前版本暂无更新公告。
            </p>
          ) : (
            visible.map((entry) => (
              <section key={entry.version}>
                <h3 className="m-0 text-strong tabular-nums text-fg-1">
                  v{entry.version}
                </h3>
                <ul className="mt-2 space-y-1.5">
                  {entry.items.map((item, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 text-body text-fg-1"
                    >
                      <span className="mt-0.5 shrink-0 rounded-control bg-subtle px-1.5 text-badge text-fg-2">
                        {MITUAN_WHATS_NEW_TYPE_LABELS[item.type]}
                      </span>
                      <span className="min-w-0">{item.text}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
          {hiddenCount > 0 && (
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 text-caption text-fg-2 transition-colors hover:text-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setShowAll(true)}
            >
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
              还有 {hiddenCount} 个更早的版本
            </button>
          )}
        </div>
        <DialogFooter className="items-center justify-between gap-3">
          <span className="text-caption tabular-nums text-fg-3">
            基于 CC Switch {CC_SWITCH_BASE_VERSION}
          </span>
          <Button type="button" onClick={onClose}>
            知道了
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MituanWhatsNewNotice() {
  const currentVersion = useMituanAppVersion();
  const [shown, setShown] = useState<{
    targetVersion: string;
    entries: MituanWhatsNewEntry[];
  } | null>(null);
  const [closedVersion, setClosedVersion] = useState<string | null>(null);
  const handledVersionRef = useRef<string | null>(null);

  useEffect(() => {
    if (!currentVersion || handledVersionRef.current === currentVersion) return;
    handledVersionRef.current = currentVersion;

    const { writable, seen } = readMituanSeenVersion();
    if (!writable || !seen) {
      writeMituanSeenVersion(currentVersion);
      return;
    }
    if (!isNewerThanSeen(currentVersion, seen)) return;

    const dueEntries = filterMituanEntriesSince(
      getMituanWhatsNewEntries(),
      seen,
      currentVersion,
    );
    if (dueEntries.length === 0) {
      writeMituanSeenVersion(currentVersion);
      return;
    }
    setShown({ targetVersion: currentVersion, entries: dueEntries });
  }, [currentVersion]);

  if (!shown) return null;

  const handleClose = () => {
    setClosedVersion(shown.targetVersion);
    writeMituanSeenVersion(shown.targetVersion);
  };

  return (
    <MituanWhatsNewDialog
      open={closedVersion !== shown.targetVersion}
      onClose={handleClose}
      entries={shown.entries}
      updatedTo={shown.targetVersion}
    />
  );
}
