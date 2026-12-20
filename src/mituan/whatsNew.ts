import { compareVersions } from "@/lib/version";
import {
  WHATS_NEW_ITEM_TYPES,
  entriesSince,
  entriesUpTo,
  isNewerThanSeen,
  markSeen,
  type WhatsNewEntry,
  type WhatsNewItemType,
} from "@/lib/whatsNew";
import pkg from "../../package.json";

export { WHATS_NEW_ITEM_TYPES, isNewerThanSeen, markSeen };
export type { WhatsNewItemType };

export const MITUAN_WHATS_NEW_SEEN_STORAGE_KEY =
  "mituan-whats-new-seen-version";

/** 弹窗底部展示的上游底座版本（取自 package.json 的 version） */
export const CC_SWITCH_BASE_VERSION: string = pkg.version;

export const MITUAN_WHATS_NEW_TYPE_LABELS: Record<WhatsNewItemType, string> = {
  new: "新增",
  fix: "修复",
  improve: "改进",
};

export interface MituanWhatsNewItem {
  type: WhatsNewItemType;
  text: string;
}

export interface MituanWhatsNewEntry {
  version: string;
  items: MituanWhatsNewItem[];
}

/** 运行时最小格式判断：结构不合要求直接跳过该版，不崩溃 */
export function parseMituanWhatsNewEntry(
  raw: unknown,
): MituanWhatsNewEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { version, items } = raw as { version?: unknown; items?: unknown };
  if (typeof version !== "string" || !version.trim() || !Array.isArray(items)) {
    return null;
  }
  const parsedItems: MituanWhatsNewItem[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const { type, text } = item as { type?: unknown; text?: unknown };
    if (
      !(WHATS_NEW_ITEM_TYPES as readonly unknown[]).includes(type) ||
      typeof text !== "string" ||
      !text.trim()
    ) {
      return null;
    }
    parsedItems.push({ type: type as WhatsNewItemType, text: text.trim() });
  }
  return { version: version.trim(), items: parsedItems };
}

const rawFiles = import.meta.glob<unknown>("./whats-new/*.json", {
  eager: true,
  import: "default",
});

export function getMituanWhatsNewEntries(): MituanWhatsNewEntry[] {
  return MITUAN_WHATS_NEW_ENTRIES;
}

export const MITUAN_WHATS_NEW_ENTRIES: MituanWhatsNewEntry[] = Object.values(
  rawFiles,
)
  .map(parseMituanWhatsNewEntry)
  .filter((entry): entry is MituanWhatsNewEntry => entry !== null)
  .sort((a, b) => compareVersions(b.version, a.version));

function pickEntries(
  entries: readonly MituanWhatsNewEntry[],
  pick: (upstream: WhatsNewEntry[]) => WhatsNewEntry[],
): MituanWhatsNewEntry[] {
  const sorted = [...entries].sort((a, b) =>
    compareVersions(b.version, a.version),
  );
  const byVersion = new Map(sorted.map((e) => [e.version, e]));
  const upstream: WhatsNewEntry[] = sorted.map((e) => ({
    version: e.version,
    items: e.items.map((i) => ({
      type: i.type,
      zh: i.text,
      "zh-TW": i.text,
      en: i.text,
      ja: i.text,
    })),
  }));
  return pick(upstream)
    .map((e) => byVersion.get(e.version))
    .filter((e): e is MituanWhatsNewEntry => Boolean(e));
}

export function filterMituanEntriesSince(
  entries: readonly MituanWhatsNewEntry[],
  seen: string | undefined,
  current: string,
): MituanWhatsNewEntry[] {
  const cleanSeen = seen?.trim();
  if (!cleanSeen) return [];
  return pickEntries(entries, (list) => entriesSince(list, cleanSeen, current));
}

export function filterMituanEntriesUpTo(
  entries: readonly MituanWhatsNewEntry[],
  current: string,
): MituanWhatsNewEntry[] {
  return pickEntries(entries, (list) => entriesUpTo(list, current));
}

export function readMituanSeenVersion(): {
  writable: boolean;
  seen: string | undefined;
} {
  if (typeof window === "undefined") {
    return { writable: false, seen: undefined };
  }
  try {
    const storage = window.localStorage;
    const seen =
      storage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY)?.trim() || undefined;
    if (seen) {
      storage.setItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY, seen);
    }
    return { writable: true, seen };
  } catch {
    return { writable: false, seen: undefined };
  }
}

export function writeMituanSeenVersion(current: string): void {
  if (typeof window === "undefined" || !current) return;
  try {
    const storage = window.localStorage;
    const prev =
      storage.getItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY)?.trim() || undefined;
    const next = markSeen(prev, current);
    if (next) {
      storage.setItem(MITUAN_WHATS_NEW_SEEN_STORAGE_KEY, next);
    }
  } catch {
    // ignore storage write failures
  }
}
