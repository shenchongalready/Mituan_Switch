import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CardChip } from "@/components/providers/presentation";
import { useMituanAuth } from "./AuthGate";
import type { Session } from "./types";

export const MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY =
  "mituan-announcements-seen-id";
export const MITUAN_ANNOUNCEMENTS_CHANGED_EVENT =
  "mituan-announcements-changed";

export const ANNOUNCEMENT_MAX_DISPLAY_ITEMS = 5;
export const ANNOUNCEMENTS_STALE_TIME_MS = 10 * 60_000;
const ANNOUNCEMENT_MAX_CONTENT_CODEPOINTS = 4000;
const ANNOUNCEMENT_MAX_VERSION_TAG_CODEPOINTS = 20;

export const ANNOUNCEMENT_KINDS = [
  "default",
  "ongoing",
  "success",
  "warning",
  "error",
] as const;

export type AnnouncementKind = (typeof ANNOUNCEMENT_KINDS)[number];

export interface AnnouncementLine {
  text: string;
  isList: boolean;
}

export interface AnnouncementItem {
  id: number;
  kind: AnnouncementKind;
  publishedAt: number;
  title: string;
  summary: string | null;
  lines: AnnouncementLine[];
  versionTag: string | null;
}

export interface AnnouncementsPayload {
  enabled: boolean;
  items: AnnouncementItem[];
}

export const EMPTY_ANNOUNCEMENTS: AnnouncementsPayload = {
  enabled: false,
  items: [],
};

const KNOWN_KIND_SET = new Set<string>(ANNOUNCEMENT_KINDS);

function normalizeKind(raw: unknown): AnnouncementKind {
  if (typeof raw === "string" && KNOWN_KIND_SET.has(raw)) {
    return raw as AnnouncementKind;
  }
  return "default";
}

function decodeBasicHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (full, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    })
    .replace(/&#(\d{1,7});/g, (full, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    })
    .replace(/&amp;/gi, "&");
}

function stripHtmlToPlainText(input: string): string {
  const withoutTags = input
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(?:p|div|li|ul|ol|h[1-6]|blockquote|tr)>/gi, "\n")
    .replace(/<\/?[A-Za-z!][A-Za-z0-9:-]*(?:\s[^<>]*?)?>/g, "");
  return decodeBasicHtmlEntities(withoutTags);
}

function stripInlineMarkdown(input: string): string {
  let out = input;
  out = out.replace(/!\[([^\]]*)\]\((?:[^()\s]+|\([^)]*\))*\)/g, "$1");
  out = out.replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^)]*\))*\)/g, "$1");
  out = out.replace(/<(https?:\/\/[^>\s]+)>/gi, "$1");
  out = out.replace(/`([^`]+)`/g, "$1");
  out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
  out = out.replace(/__([^_]+)__/g, "$1");
  out = out.replace(/~~([^~]+)~~/g, "$1");
  out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "$1");
  out = out.replace(
    /(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])/g,
    "$1",
  );
  return out.replace(/\s+/g, " ").trim();
}

/** 整行只有站内路径（以 /mituan/ 开头）的行不展示。 */
export function isStandaloneMituanSitePath(text: string): boolean {
  const trimmed = text.trim();
  return /^\/mituan\/[^\s]*$/.test(trimmed);
}

/**
 * 将不受信任的服务端公告正文清洗为纯文本行结构（绝不写日志、不输出 HTML、不保留可点击链接）。
 */
export function sanitizeAnnouncementLines(rawContent: string): AnnouncementLine[] {
  const bounded =
    rawContent.length > ANNOUNCEMENT_MAX_CONTENT_CODEPOINTS
      ? [...rawContent].slice(0, ANNOUNCEMENT_MAX_CONTENT_CODEPOINTS).join("")
      : rawContent;
  const plain = stripHtmlToPlainText(bounded).replace(/\r\n?/g, "\n");
  const result: AnnouncementLine[] = [];

  for (const rawLine of plain.split("\n")) {
    if (/^\s*(`{3,}|~{3,})/.test(rawLine)) continue;
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(rawLine)) continue;

    let isList = false;
    let body = rawLine;

    const unorderedMatch = body.match(
      /^\s*(?:[-*+•])\s+(?:\[[ xX]\]\s+)?(.+)$/,
    );
    const orderedMatch = !unorderedMatch
      ? body.match(/^\s*\d+[.)、]\s+(.+)$/)
      : null;

    if (unorderedMatch) {
      isList = true;
      body = unorderedMatch[1];
    } else if (orderedMatch) {
      isList = true;
      body = orderedMatch[1];
    } else {
      body = body
        .replace(/^\s*(?:>\s*)+/, "")
        .replace(/^\s*#{1,6}\s+/, "");
    }

    const cleaned = stripInlineMarkdown(body);
    if (!cleaned || isStandaloneMituanSitePath(cleaned)) continue;

    result.push({ text: cleaned, isList });
  }

  return result;
}

export function sanitizeAnnouncementVersionTag(rawExtra: unknown): string | null {
  if (typeof rawExtra !== "string" || !rawExtra.trim()) return null;
  const plain = stripHtmlToPlainText(rawExtra).replace(/\r\n?/g, "\n");
  const joined = plain
    .split("\n")
    .map((line) =>
      stripInlineMarkdown(
        line.replace(/^\s*(?:>\s*)+/, "").replace(/^\s*#{1,6}\s+/, ""),
      ),
    )
    .filter(Boolean)
    .join(" ")
    .trim();
  if (!joined || isStandaloneMituanSitePath(joined)) return null;
  if ([...joined].length > ANNOUNCEMENT_MAX_VERSION_TAG_CODEPOINTS) {
    return null;
  }
  return joined;
}

export function resolveAnnouncementCategory(kind: AnnouncementKind): CardChip {
  if (kind === "warning" || kind === "error") {
    return { key: "category", label: "维护", tone: "warning" };
  }
  if (kind === "ongoing") {
    return { key: "category", label: "模型", tone: "outline" };
  }
  return { key: "category", label: "功能", tone: "outline" };
}

export function parseAnnouncementsResponse(raw: unknown): AnnouncementsPayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return EMPTY_ANNOUNCEMENTS;
  }
  const { enabled, items } = raw as { enabled?: unknown; items?: unknown };
  if (enabled !== true || !Array.isArray(items)) {
    return EMPTY_ANNOUNCEMENTS;
  }

  const parsedItems: AnnouncementItem[] = [];
  for (const entry of items) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const { id, kind, content, publishedAt, extra } = entry as {
      id?: unknown;
      kind?: unknown;
      content?: unknown;
      publishedAt?: unknown;
      extra?: unknown;
    };
    if (typeof id !== "number" || !Number.isSafeInteger(id)) continue;
    if (
      typeof publishedAt !== "number" ||
      !Number.isFinite(publishedAt) ||
      publishedAt <= 0
    ) {
      continue;
    }
    if (typeof content !== "string" || !content.trim()) continue;

    const lines = sanitizeAnnouncementLines(content);
    if (lines.length === 0) continue;

    parsedItems.push({
      id,
      kind: normalizeKind(kind),
      publishedAt,
      title: lines[0].text,
      summary: lines.length > 1 ? lines[1].text : null,
      lines,
      versionTag: sanitizeAnnouncementVersionTag(extra),
    });
  }

  return {
    enabled: true,
    items: parsedItems,
  };
}

function isValidAnnouncementsEnvelope(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const { enabled, items } = raw as { enabled?: unknown; items?: unknown };
  if (typeof enabled !== "boolean") return false;
  if (enabled && !Array.isArray(items)) return false;
  return true;
}

/**
 * 请求服务端公告。读取失败或返回结构非法时直接抛出错误交由 React Query 处理：
 * 首次失败时 data 为空（界面静默隐藏），刷新失败时保留上一次成功的数据不被空结果覆盖。
 */
export async function fetchMituanAnnouncements(): Promise<AnnouncementsPayload> {
  const raw = await invoke<unknown>("mituan_account", {
    action: "announcements",
  });
  if (!isValidAnnouncementsEnvelope(raw)) {
    throw new Error("Invalid announcements response");
  }
  return parseAnnouncementsResponse(raw);
}

export function getLatestAnnouncementId(
  payload?: AnnouncementsPayload | null,
): number | null {
  if (!payload || !payload.enabled || payload.items.length === 0) {
    return null;
  }
  const visibleItems = payload.items.slice(0, ANNOUNCEMENT_MAX_DISPLAY_ITEMS);
  return Math.max(...visibleItems.map((item) => item.id));
}

/**
 * 计算未读条数：只算账号页会显示的最新 5 条里 id 大于已读 id 的条目，最大 5。
 * 从未看过的成员（seenId === null）按当前展示的条数计算。
 */
export function computeUnreadAnnouncementCount(
  payload: AnnouncementsPayload | undefined,
  seenId: number | null,
): number {
  if (!payload || !payload.enabled || payload.items.length === 0) {
    return 0;
  }
  const visibleItems = payload.items.slice(0, ANNOUNCEMENT_MAX_DISPLAY_ITEMS);
  if (seenId === null) {
    return visibleItems.length;
  }
  return visibleItems.filter((item) => item.id > seenId).length;
}

export function computeHasUnreadAnnouncements(
  payload: AnnouncementsPayload | undefined,
  seenId: number | null,
): boolean {
  return computeUnreadAnnouncementCount(payload, seenId) > 0;
}

interface SeenAnnouncementSnapshot {
  writable: boolean;
  seenId: number | null;
}

const seenSubscribers = new Set<() => void>();
let cachedSnapshotKey = "";
let cachedSnapshot: SeenAnnouncementSnapshot = {
  writable: false,
  seenId: null,
};

function notifySeenSubscribers(): void {
  for (const listener of seenSubscribers) {
    listener();
  }
}

export function readSeenAnnouncementId(): SeenAnnouncementSnapshot {
  if (typeof window === "undefined") {
    return { writable: false, seenId: null };
  }
  try {
    const storage = window.localStorage;
    const raw = storage
      .getItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY)
      ?.trim();
    if (!raw) {
      return { writable: true, seenId: null };
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed)) {
      return { writable: true, seenId: null };
    }
    storage.setItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY, String(parsed));
    return { writable: true, seenId: parsed };
  } catch {
    return { writable: false, seenId: null };
  }
}

function getSeenSnapshot(): SeenAnnouncementSnapshot {
  const next = readSeenAnnouncementId();
  const nextKey = `${next.writable ? 1 : 0}:${next.seenId ?? "null"}`;
  if (nextKey !== cachedSnapshotKey) {
    cachedSnapshotKey = nextKey;
    cachedSnapshot = next;
  }
  return cachedSnapshot;
}

function subscribeSeenAnnouncementId(onStoreChange: () => void): () => void {
  seenSubscribers.add(onStoreChange);
  const handleStorage = (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY
    ) {
      onStoreChange();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", handleStorage);
  }
  return () => {
    seenSubscribers.delete(onStoreChange);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", handleStorage);
    }
  };
}

export function useSeenAnnouncementId(): SeenAnnouncementSnapshot {
  return useSyncExternalStore(
    subscribeSeenAnnouncementId,
    getSeenSnapshot,
    () => ({ writable: false, seenId: null }),
  );
}

export function writeSeenAnnouncementId(latestId: number): void {
  if (typeof window === "undefined" || !Number.isSafeInteger(latestId)) return;
  try {
    const storage = window.localStorage;
    const rawPrev = storage
      .getItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY)
      ?.trim();
    const prev =
      rawPrev && Number.isSafeInteger(Number(rawPrev)) ? Number(rawPrev) : null;
    const next = prev !== null ? Math.max(prev, latestId) : latestId;
    if (prev !== next) {
      storage.setItem(MITUAN_ANNOUNCEMENTS_SEEN_ID_STORAGE_KEY, String(next));
      notifySeenSubscribers();
    }
  } catch {
    // ignore storage write failures
  }
}

export const announcementsKeys = {
  byAccount: (accountKey: string) =>
    ["mituan", "announcements", accountKey] as const,
};

export function resolveAnnouncementsAccountKey(username?: string): string {
  return username?.trim() || "__default__";
}

function hasTauriRuntime(): boolean {
  return (
    isTauri() ||
    (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window)
  );
}

function buildSharedAnnouncementsQueryOptions(
  accountKey: string,
  enabled: boolean,
) {
  return {
    queryKey: announcementsKeys.byAccount(accountKey),
    queryFn: fetchMituanAnnouncements,
    enabled,
    staleTime: ANNOUNCEMENTS_STALE_TIME_MS,
    gcTime: 30 * 60_000,
    refetchOnMount: false as const,
    refetchOnWindowFocus: true as const,
    refetchOnReconnect: false as const,
    retry: false as const,
  };
}

/**
 * 登录在线后预拉服务公告，并在主窗口监听 mituan-announcements-changed 事件实时重取；
 * 窗口重新获得焦点且距上次读取满 10 分钟时也会重取；离线或未登录不请求，卸载时取消监听。
 */
export function usePreloadAnnouncements(session: Session | undefined): void {
  const queryClient = useQueryClient();
  const signedIn = hasTauriRuntime() && session?.state === "signed_in";
  const accountKey = resolveAnnouncementsAccountKey(session?.username);
  useQuery(buildSharedAnnouncementsQueryOptions(accountKey, signedIn));

  useEffect(() => {
    if (!signedIn) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const off = await listen(MITUAN_ANNOUNCEMENTS_CHANGED_EVENT, () => {
          if (disposed) return;
          void queryClient.invalidateQueries({
            queryKey: announcementsKeys.byAccount(accountKey),
          });
        });
        if (disposed) {
          off();
        } else {
          unlisten = off;
        }
      } catch {
        // ignore outside Tauri event runtime
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [signedIn, accountKey, queryClient]);
}

/** 侧栏「米团账号」入口读取未读条数（0–5）；与预拉共用同一查询键和配置。 */
export function useUnreadAnnouncementCount(): number {
  const auth = useMituanAuth();
  const signedIn = hasTauriRuntime() && auth?.session?.state === "signed_in";
  const accountKey = resolveAnnouncementsAccountKey(auth?.session?.username);
  const seenState = useSeenAnnouncementId();

  const { data } = useQuery(
    buildSharedAnnouncementsQueryOptions(accountKey, signedIn),
  );

  if (!signedIn || !seenState.writable) return 0;
  return computeUnreadAnnouncementCount(data, seenState.seenId);
}

export function useHasUnreadAnnouncements(): boolean {
  return useUnreadAnnouncementCount() > 0;
}

/** 打开「米团账号」页时必读一次；读取失败时保留上次成功数据与条数，无缓存时静默隐藏且不报错。 */
export function useAccountPageAnnouncements(username?: string): {
  payload: AnnouncementsPayload;
  unreadCount: number;
  hasUnread: boolean;
  latestId: number | null;
} {
  const auth = useMituanAuth();
  const enabled =
    hasTauriRuntime() && (auth ? auth.session?.state === "signed_in" : true);
  const accountKey = resolveAnnouncementsAccountKey(
    username ?? auth?.session?.username,
  );
  const seenState = useSeenAnnouncementId();

  const { data } = useQuery({
    ...buildSharedAnnouncementsQueryOptions(accountKey, enabled),
    refetchOnMount: "always",
  });

  const payload = enabled && data ? data : EMPTY_ANNOUNCEMENTS;
  const latestId = getLatestAnnouncementId(payload);
  const unreadCount =
    enabled && seenState.writable
      ? computeUnreadAnnouncementCount(payload, seenState.seenId)
      : 0;

  return {
    payload,
    unreadCount,
    hasUnread: unreadCount > 0,
    latestId,
  };
}
