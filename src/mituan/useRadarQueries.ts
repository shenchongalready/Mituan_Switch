import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { formatMituanError, type FriendlyError } from "./errors";
import {
  parseRadarCurve,
  parseRadarEffort,
  parseRadarIq,
  parseRadarMode,
  parseRadarReset,
  parseRadarSpeed,
  RADAR_REFRESH_MS,
  resolveActiveRadarModels,
  type RadarCurveData,
  type RadarEffortData,
  type RadarIqData,
  type RadarModeData,
  type RadarResetData,
  type RadarSectionName,
  type RadarSnapshot,
  type RadarSpeedData,
  type RadarTab,
} from "./radarModel";
import { radarEnvelopeSchema } from "./radarSchemas";
import type { Pool, SessionState } from "./types";

export interface SectionQueryState<T> {
  loading: boolean;
  snapshot: RadarSnapshot<T> | null;
  error: FriendlyError | null;
}

export interface RadarSectionsMap {
  iq: RadarIqData;
  speed: RadarSpeedData;
  effort: RadarEffortData;
  mode: RadarModeData;
  reset: RadarResetData;
}

type AllSectionStates = {
  [K in RadarSectionName]: SectionQueryState<RadarSectionsMap[K]>;
};

const SECTION_LABELS: Record<RadarSectionName | "curve", string> = {
  iq: "模型智商评测",
  speed: "实时响应速度",
  curve: "24 小时速度曲线",
  effort: "推理档位分布",
  mode: "付费模式提速",
  reset: "重置预告",
};

export const radarKeys = {
  all: ["mituan", "radar"] as const,
  pools: () => [...radarKeys.all, "pools"] as const,
  section: (section: RadarSectionName) =>
    [...radarKeys.all, "section", section] as const,
  curve: (model: string) => [...radarKeys.all, "curve", model] as const,
};

function parseSectionPayload<K extends RadarSectionName>(
  section: K,
  raw: unknown,
): RadarSectionsMap[K] | null {
  switch (section) {
    case "iq":
      return parseRadarIq(raw) as RadarSectionsMap[K] | null;
    case "speed":
      return parseRadarSpeed(raw) as RadarSectionsMap[K] | null;
    case "effort":
      return parseRadarEffort(raw) as RadarSectionsMap[K] | null;
    case "mode":
      return parseRadarMode(raw) as RadarSectionsMap[K] | null;
    case "reset":
      return parseRadarReset(raw) as RadarSectionsMap[K] | null;
  }
}

export function formatRadarQueryError(
  raw: unknown,
  section: RadarSectionName | "curve",
): FriendlyError {
  const code =
    raw && typeof raw === "object" && "code" in raw ? raw.code : undefined;
  if (
    code === "UNAUTHORIZED" ||
    code === "ACCOUNT_DISABLED" ||
    code === "RATE_LIMITED"
  ) {
    return formatMituanError(raw, "pools");
  }
  const label = SECTION_LABELS[section];
  if (code === "NETWORK") {
    return {
      title: `暂时无法获取${label}`,
      detail: "网络连接异常，不影响本机工具正常使用。请稍后点击重试。",
    };
  }
  return {
    title: `${label}暂时取不到`,
    detail: "社区源站暂未响应或板块尚未开放，本机 AI 工具可照常使用。",
  };
}

async function fetchRadarSection<K extends RadarSectionName>(
  section: K,
): Promise<RadarSnapshot<RadarSectionsMap[K]>> {
  const rawEnvelope = await invoke<unknown>("mituan_account", {
    action: "radar",
    args: { section },
  });
  const envParsed = radarEnvelopeSchema.safeParse(rawEnvelope);
  if (!envParsed.success) {
    throw { code: "PROTOCOL" };
  }
  const parsed = parseSectionPayload(section, envParsed.data.data);
  if (!parsed) {
    throw { code: "PROTOCOL" };
  }
  return {
    data: parsed,
    fetchedAt: envParsed.data.fetched_at,
    stale: envParsed.data.stale,
  };
}

async function fetchRadarCurve(
  model: string,
): Promise<RadarSnapshot<RadarCurveData>> {
  const rawEnvelope = await invoke<unknown>("mituan_account", {
    action: "radar",
    args: { section: "curve", model },
  });
  const envParsed = radarEnvelopeSchema.safeParse(rawEnvelope);
  if (!envParsed.success) {
    throw { code: "PROTOCOL" };
  }
  const parsed = parseRadarCurve(envParsed.data.data);
  if (!parsed) {
    throw { code: "PROTOCOL" };
  }
  return {
    data: parsed,
    fetchedAt: envParsed.data.fetched_at,
    stale: envParsed.data.stale,
  };
}

export function requiredSectionsForTab(
  tab: RadarTab,
): readonly RadarSectionName[] {
  switch (tab) {
    case "overview":
      return ["reset", "iq", "speed", "effort", "mode"];
    case "iq":
      return ["iq"];
    case "speed":
      return ["speed"];
    case "effort":
      return ["effort", "mode"];
    case "reset":
      return ["reset"];
  }
}

export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(
    () =>
      typeof document === "undefined" || document.visibilityState !== "hidden",
  );
  useEffect(() => {
    const onChange = () => {
      setVisible(document.visibilityState !== "hidden");
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

export function useRadarCurveQuery(model: string | null, online: boolean) {
  const visible = useDocumentVisible();
  const query = useQuery({
    queryKey: radarKeys.curve(model ?? ""),
    queryFn: () => fetchRadarCurve(model!),
    enabled: online && visible && Boolean(model),
    staleTime: RADAR_REFRESH_MS.curve,
    refetchInterval: visible ? RADAR_REFRESH_MS.curve : false,
    refetchIntervalInBackground: false,
    retry: false,
  });

  return {
    loading: query.isFetching,
    snapshot: query.data ?? null,
    error: query.error ? formatRadarQueryError(query.error, "curve") : null,
    refetch: query.refetch,
  };
}

export function useRadarQueries(options: {
  tab: RadarTab;
  sessionState: SessionState | undefined;
}) {
  const { tab, sessionState } = options;
  const online = sessionState === "signed_in";
  const visible = useDocumentVisible();
  const queryClient = useQueryClient();

  const poolsQuery = useQuery({
    queryKey: radarKeys.pools(),
    queryFn: async () => {
      const list = await invoke<Pool[]>("mituan_account", { action: "pools" });
      return Array.isArray(list) ? list : [];
    },
    enabled: online && visible,
    staleTime: 60_000,
    refetchInterval: visible ? 300_000 : false,
    refetchIntervalInBackground: false,
    retry: false,
  });

  const pools = poolsQuery.data ?? null;
  const scope = useMemo(() => resolveActiveRadarModels(pools ?? []), [pools]);
  const activeSections = useMemo(() => requiredSectionsForTab(tab), [tab]);
  const modelsReady = pools !== null && scope.kind === "ready";

  const makeSectionOptions = <K extends RadarSectionName>(section: K) => {
    const isRequired = activeSections.includes(section);
    return {
      queryKey: radarKeys.section(section),
      queryFn: () => fetchRadarSection(section),
      enabled: online && visible && modelsReady && isRequired,
      staleTime: RADAR_REFRESH_MS[section],
      refetchInterval:
        online && visible && modelsReady && isRequired
          ? RADAR_REFRESH_MS[section]
          : (false as const),
      refetchIntervalInBackground: false,
      retry: false,
    };
  };

  const iqQuery = useQuery(makeSectionOptions("iq"));
  const speedQuery = useQuery(makeSectionOptions("speed"));
  const effortQuery = useQuery(makeSectionOptions("effort"));
  const modeQuery = useQuery(makeSectionOptions("mode"));
  const resetQuery = useQuery(makeSectionOptions("reset"));

  const toState = <K extends RadarSectionName>(
    section: K,
    q: {
      isFetching: boolean;
      data: RadarSnapshot<RadarSectionsMap[K]> | undefined;
      error: Error | null;
    },
  ): SectionQueryState<RadarSectionsMap[K]> => ({
    loading: q.isFetching,
    snapshot: q.data ?? null,
    error: q.error ? formatRadarQueryError(q.error, section) : null,
  });

  const sections: AllSectionStates = {
    iq: toState("iq", iqQuery),
    speed: toState("speed", speedQuery),
    effort: toState("effort", effortQuery),
    mode: toState("mode", modeQuery),
    reset: toState("reset", resetQuery),
  };

  const loadSection = async (section: RadarSectionName) => {
    if (!online) return;
    await queryClient.refetchQueries({
      queryKey: radarKeys.section(section),
      exact: true,
    });
  };

  const refreshActive = async () => {
    if (!online) return;
    const res = await poolsQuery.refetch();
    const nextScope = resolveActiveRadarModels(res.data ?? pools ?? []);
    if (nextScope.kind !== "ready") return;
    await Promise.all(
      activeSections.map((sec) =>
        queryClient.refetchQueries({
          queryKey: radarKeys.section(sec),
          exact: true,
        }),
      ),
    );
  };

  const queryMap = {
    iq: iqQuery,
    speed: speedQuery,
    effort: effortQuery,
    mode: modeQuery,
    reset: resetQuery,
  };
  const anyRefreshing =
    poolsQuery.isFetching ||
    activeSections.some((sec) => queryMap[sec].isFetching);

  return {
    pools,
    poolsLoading: poolsQuery.isFetching,
    poolsError: poolsQuery.error
      ? formatMituanError(poolsQuery.error, "pools")
      : null,
    scope,
    sections,
    anyRefreshing,
    loadPools: () => poolsQuery.refetch(),
    loadSection,
    refreshActive,
  };
}
