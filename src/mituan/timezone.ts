export type TimeZoneResolver = () => string | undefined;

function defaultTimeZoneResolver(): string | undefined {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof resolved === "string" && resolved.trim().length > 0
      ? resolved.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

let activeTimeZoneResolver: TimeZoneResolver = defaultTimeZoneResolver;

/** 统一读取电脑当前时区；单元测试通过 setTimeZoneResolverForTest 覆盖，不依赖宿主机时区。 */
export function getLocalTimeZone(): string | undefined {
  return activeTimeZoneResolver();
}

export function setTimeZoneResolverForTest(
  resolver: TimeZoneResolver | null,
): void {
  activeTimeZoneResolver = resolver ?? defaultTimeZoneResolver;
}

export interface LocalTimeParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
}

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string | undefined): Intl.DateTimeFormat {
  const cacheKey = timeZone ?? "__runtime__";
  let formatter = partsFormatterCache.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("zh-CN", {
      ...(timeZone ? { timeZone } : {}),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    partsFormatterCache.set(cacheKey, formatter);
  }
  return formatter;
}

export function getLocalTimeParts(unixSeconds: number): LocalTimeParts | null {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return null;
  const parts = getPartsFormatter(getLocalTimeZone()).formatToParts(
    new Date(unixSeconds * 1000),
  );
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  if (!map.year || !map.month || !map.day || !map.hour || !map.minute) {
    return null;
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour,
    minute: map.minute,
    second: map.second ?? "00",
  };
}

export function getTimeZoneOffsetMinutes(
  atUnixSeconds: number = Math.floor(Date.now() / 1000),
): number {
  const sec =
    Number.isFinite(atUnixSeconds) && atUnixSeconds > 0
      ? Math.floor(atUnixSeconds)
      : Math.floor(Date.now() / 1000);
  const parts = getLocalTimeParts(sec);
  if (!parts) return 0;
  const localAsUtcMs = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((localAsUtcMs - sec * 1000) / 60_000);
}

/** 电脑当前时区与北京时间相同（偏移 +8 小时）时返回"北京时间"，否则返回"本地时间"。 */
export function getTimeZoneLabel(): "北京时间" | "本地时间" {
  return getTimeZoneOffsetMinutes() === 480 ? "北京时间" : "本地时间";
}
