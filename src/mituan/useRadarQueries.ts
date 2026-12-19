import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { formatMituanError, type FriendlyError } from "./errors";
import {
  parseRadarEffort,
  parseRadarIq,
  parseRadarMode,
  parseRadarReset,
  parseRadarSpeed,
  RADAR_REFRESH_MS,
  resolveActiveRadarModels,
  type ActivePoolScope,
  type RadarEffortData,
  type RadarEnvelope,
  type RadarIqData,
  type RadarModeData,
  type RadarResetData,
  type RadarSectionName,
  type RadarSnapshot,
  type RadarSpeedData,
  type RadarTab,
} from "./radarModel";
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

const INITIAL_SECTIONS: AllSectionStates = {
  iq: { loading: false, snapshot: null, error: null },
  speed: { loading: false, snapshot: null, error: null },
  effort: { loading: false, snapshot: null, error: null },
  mode: { loading: false, snapshot: null, error: null },
  reset: { loading: false, snapshot: null, error: null },
};

const SECTION_LABELS: Record<RadarSectionName, string> = {
  iq: "模型智商评测",
  speed: "实时响应速度",
  effort: "推理档位分布",
  mode: "付费模式提速",
  reset: "重置预告",
};

function parseSectionData<K extends RadarSectionName>(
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

function formatRadarSectionError(
  raw: unknown,
  section: RadarSectionName,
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

export function requiredSectionsForTab(
  tab: RadarTab,
): readonly RadarSectionName[] {
  switch (tab) {
    case "overview":
      return ["reset", "iq", "speed", "effort", "mode"];
    case "iq":
      return ["iq"];
    default:
      // 第二步再接入模型速度、档位选择与重置预告详情页的独立取数
      return [];
  }
}

function isPageVisible(): boolean {
  return (
    typeof document === "undefined" || document.visibilityState !== "hidden"
  );
}

export function useRadarQueries(options: {
  tab: RadarTab;
  sessionState: SessionState | undefined;
}) {
  const { tab, sessionState } = options;
  const online = sessionState === "signed_in";

  const [visible, setVisible] = useState<boolean>(() => isPageVisible());
  const [pools, setPools] = useState<Pool[] | null>(null);
  const [poolsLoading, setPoolsLoading] = useState<boolean>(false);
  const [poolsError, setPoolsError] = useState<FriendlyError | null>(null);
  const [sections, setSections] = useState<AllSectionStates>(INITIAL_SECTIONS);

  const mountedRef = useRef(true);
  const inFlightSectionsRef = useRef<Set<RadarSectionName>>(new Set());
  const lastLoadedAtRef = useRef<Partial<Record<RadarSectionName, number>>>({});
  const attemptedSectionsRef = useRef<Set<RadarSectionName>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      setVisible(isPageVisible());
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const loadPools = useCallback(async (): Promise<Pool[] | null> => {
    if (!online || !isPageVisible()) return null;
    setPoolsLoading(true);
    setPoolsError(null);
    try {
      const list = await invoke<Pool[]>("mituan_account", { action: "pools" });
      if (!mountedRef.current) return null;
      const safeList = Array.isArray(list) ? list : [];
      setPools(safeList);
      return safeList;
    } catch (err) {
      if (!mountedRef.current) return null;
      setPoolsError(formatMituanError(err, "pools"));
      return null;
    } finally {
      if (mountedRef.current) {
        setPoolsLoading(false);
      }
    }
  }, [online]);

  useEffect(() => {
    if (!online || !visible) return;
    if (pools === null && !poolsLoading && !poolsError) {
      void loadPools();
    }
  }, [online, visible, pools, poolsLoading, poolsError, loadPools]);

  const scope: ActivePoolScope = useMemo(
    () => resolveActiveRadarModels(pools ?? []),
    [pools],
  );

  const loadSection = useCallback(
    async <K extends RadarSectionName>(section: K) => {
      if (!online || !isPageVisible()) return;
      if (inFlightSectionsRef.current.has(section)) return;
      inFlightSectionsRef.current.add(section);
      attemptedSectionsRef.current.add(section);

      setSections((prev) => ({
        ...prev,
        [section]: {
          ...prev[section],
          loading: true,
          error: null,
        },
      }));

      try {
        const envelope = await invoke<RadarEnvelope>("mituan_account", {
          action: "radar",
          args: { section },
        });
        if (!mountedRef.current) return;
        const parsed =
          envelope &&
          typeof envelope === "object" &&
          typeof envelope.fetched_at === "number" &&
          typeof envelope.stale === "boolean"
            ? parseSectionData(section, envelope.data)
            : null;
        if (!parsed) {
          setSections((prev) => ({
            ...prev,
            [section]: {
              ...prev[section],
              loading: false,
              error: formatRadarSectionError({ code: "PROTOCOL" }, section),
            },
          }));
          return;
        }
        lastLoadedAtRef.current[section] = Date.now();
        setSections((prev) => ({
          ...prev,
          [section]: {
            loading: false,
            snapshot: {
              data: parsed,
              fetchedAt: envelope.fetched_at,
              stale: envelope.stale,
            },
            error: null,
          },
        }));
      } catch (err) {
        if (!mountedRef.current) return;
        setSections((prev) => ({
          ...prev,
          [section]: {
            ...prev[section],
            loading: false,
            error: formatRadarSectionError(err, section),
          },
        }));
      } finally {
        inFlightSectionsRef.current.delete(section);
      }
    },
    [online],
  );

  const activeSections = useMemo(() => requiredSectionsForTab(tab), [tab]);
  const modelsReady = pools !== null && scope.kind === "ready";

  // 进入标签或页面恢复可见时：补取尚未请求过或已超过刷新周期的板块，并启动定时刷新；隐藏或卸载时立即停止。
  useEffect(() => {
    if (!online || !visible || !modelsReady || activeSections.length === 0) {
      return;
    }

    const now = Date.now();
    for (const section of activeSections) {
      const last = lastLoadedAtRef.current[section];
      const attempted = attemptedSectionsRef.current.has(section);
      const interval = RADAR_REFRESH_MS[section];
      if (!attempted || (last != null && now - last >= interval)) {
        void loadSection(section);
      }
    }

    const timers = activeSections.map((section) =>
      window.setInterval(() => {
        if (isPageVisible()) {
          void loadSection(section);
        }
      }, RADAR_REFRESH_MS[section]),
    );

    return () => {
      for (const id of timers) {
        window.clearInterval(id);
      }
    };
  }, [online, visible, modelsReady, activeSections, loadSection]);

  const refreshActive = useCallback(async () => {
    if (!online) return;
    const loadedPools = await loadPools();
    const nextScope = resolveActiveRadarModels(loadedPools ?? pools ?? []);
    if (nextScope.kind !== "ready") return;
    await Promise.all(activeSections.map((section) => loadSection(section)));
  }, [online, loadPools, pools, activeSections, loadSection]);

  const anyRefreshing =
    poolsLoading || activeSections.some((section) => sections[section].loading);

  return {
    pools,
    poolsLoading,
    poolsError,
    scope,
    sections,
    anyRefreshing,
    loadPools,
    loadSection,
    refreshActive,
  };
}
