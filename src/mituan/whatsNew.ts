import { getVersion } from "@tauri-apps/api/app";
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
import tauriConf from "../../src-tauri/tauri.conf.json";

export { WHATS_NEW_ITEM_TYPES, isNewerThanSeen, markSeen };
export type { WhatsNewItemType };

export const MITUAN_WHATS_NEW_MAX_ITEMS = 4;
export const MITUAN_WHATS_NEW_MAX_TEXT_LENGTH = 40;

/** 弹窗底部展示的上游底座版本（取自 package.json 的 version） */
export const CC_SWITCH_BASE_VERSION: string = pkg.version;

/** 非 Tauri 环境（如纯浏览器预览或单元测试未注入 Tauri 运行时）下的默认应用版本 */
export const DEFAULT_MITUAN_APP_VERSION: string = tauriConf.version;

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
  /** 空数组表示这一版不自动弹窗 */
  items: MituanWhatsNewItem[];
}

const FILE_NAME_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?\.json$/;
const HAN_CHAR_RE = /[\u4e00-\u9fff]/;
const URL_RE = /https?:\/\//i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 校验单个 `src/mituan/whats-new/<版本>.json` 文件是否符合约定格式。
 * 返回问题列表；空数组代表合法。永不抛错，便于测试与发版前静态检查复用。
 */
export function validateMituanWhatsNewFile(
  path: string,
  data: unknown,
): string[] {
  const name = path.split("/").pop() ?? path;
  const problems: string[] = [];

  if (!FILE_NAME_RE.test(name)) {
    problems.push(`${name}: file name must be <version>.json`);
  }
  if (!isPlainObject(data)) {
    return [...problems, `${name}: must be a JSON object`];
  }

  for (const key of Object.keys(data)) {
    if (key !== "version" && key !== "items") {
      problems.push(`${name}: unexpected top-level field "${key}"`);
    }
  }

  if (typeof data.version !== "string" || `${data.version}.json` !== name) {
    problems.push(`${name}: "version" must match the file name`);
  }

  if (!Array.isArray(data.items)) {
    return [...problems, `${name}: "items" must be an array`];
  }

  if (data.items.length > MITUAN_WHATS_NEW_MAX_ITEMS) {
    problems.push(
      `${name}: at most ${MITUAN_WHATS_NEW_MAX_ITEMS} items (got ${data.items.length})`,
    );
  }

  data.items.forEach((item: unknown, index: number) => {
    const where = `${name} items[${index}]`;
    if (!isPlainObject(item)) {
      problems.push(`${where}: must be an object`);
      return;
    }
    for (const key of Object.keys(item)) {
      if (key !== "type" && key !== "text") {
        problems.push(`${where}: unexpected field "${key}"`);
      }
    }
    if (!(WHATS_NEW_ITEM_TYPES as readonly unknown[]).includes(item.type)) {
      problems.push(`${where}: unknown type "${String(item.type)}"`);
    }
    if (typeof item.text !== "string" || item.text.trim() === "") {
      problems.push(`${where}: missing "text"`);
      return;
    }
    const charCount = [...item.text].length;
    if (charCount > MITUAN_WHATS_NEW_MAX_TEXT_LENGTH) {
      problems.push(
        `${where}: "text" exceeds ${MITUAN_WHATS_NEW_MAX_TEXT_LENGTH} characters (got ${charCount})`,
      );
    }
    if (!HAN_CHAR_RE.test(item.text)) {
      problems.push(`${where}: "text" must be written in Chinese`);
    }
    if (URL_RE.test(item.text)) {
      problems.push(`${where}: "text" must not contain external URLs`);
    }
  });

  return problems;
}

function parseValidEntry(
  path: string,
  raw: unknown,
): MituanWhatsNewEntry | null {
  if (validateMituanWhatsNewFile(path, raw).length > 0) return null;
  const obj = raw as {
    version: string;
    items: Array<{ type: WhatsNewItemType; text: string }>;
  };
  return {
    version: obj.version,
    items: obj.items.map((item) => ({
      type: item.type,
      text: item.text.trim(),
    })),
  };
}

export const RAW_MITUAN_WHATS_NEW_FILES = import.meta.glob<unknown>(
  "./whats-new/*.json",
  {
    eager: true,
    import: "default",
  },
);

/** 所有合法的版本公告，按版本号从新到旧排列 */
export const MITUAN_WHATS_NEW_ENTRIES: MituanWhatsNewEntry[] = Object.entries(
  RAW_MITUAN_WHATS_NEW_FILES,
)
  .map(([path, raw]) => parseValidEntry(path, raw))
  .filter((entry): entry is MituanWhatsNewEntry => entry !== null)
  .sort((a, b) => compareVersions(b.version, a.version));

function toUpstreamEntryShape(entry: MituanWhatsNewEntry): WhatsNewEntry {
  return {
    version: entry.version,
    items: entry.items.map((item) => ({
      type: item.type,
      zh: item.text,
      "zh-TW": item.text,
      en: item.text,
      ja: item.text,
    })),
  };
}

function sortEntriesDesc(
  entries: readonly MituanWhatsNewEntry[],
): MituanWhatsNewEntry[] {
  return [...entries].sort((a, b) => compareVersions(b.version, a.version));
}

/**
 * 升级后需要弹出的公告列表：复用上游 `entriesSince` 筛选 `(seen, current]` 区间内有内容的版本（新到旧）。
 * 全新安装（`!seen`）时返回空数组，不弹窗。
 */
export function filterMituanEntriesSince(
  entries: readonly MituanWhatsNewEntry[],
  seen: string | undefined,
  current: string,
): MituanWhatsNewEntry[] {
  const cleanSeen = seen?.trim();
  if (!cleanSeen) return [];
  const sorted = sortEntriesDesc(entries);
  const byVersion = new Map(sorted.map((entry) => [entry.version, entry]));
  return entriesSince(sorted.map(toUpstreamEntryShape), cleanSeen, current)
    .map((entry) => byVersion.get(entry.version))
    .filter((entry): entry is MituanWhatsNewEntry => Boolean(entry));
}

/**
 * 账号页「近期更新」手动查看：复用上游 `entriesUpTo` 筛选不超过当前版本且有内容的全部公告（新到旧）。
 */
export function filterMituanEntriesUpTo(
  entries: readonly MituanWhatsNewEntry[],
  current: string,
): MituanWhatsNewEntry[] {
  const sorted = sortEntriesDesc(entries);
  const byVersion = new Map(sorted.map((entry) => [entry.version, entry]));
  return entriesUpTo(sorted.map(toUpstreamEntryShape), current)
    .map((entry) => byVersion.get(entry.version))
    .filter((entry): entry is MituanWhatsNewEntry => Boolean(entry));
}

export function normalizeAppVersion(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/^v/i, "");
}

function hasTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function fetchMituanAppVersion(): Promise<string> {
  if (hasTauriRuntime()) {
    try {
      const raw = await getVersion();
      const normalized = normalizeAppVersion(raw);
      if (normalized) return normalized;
    } catch {
      // ignore and fall back to bundled config version
    }
  }
  return normalizeAppVersion(DEFAULT_MITUAN_APP_VERSION);
}
