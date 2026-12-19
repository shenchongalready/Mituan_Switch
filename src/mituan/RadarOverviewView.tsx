import { useMemo } from "react";
import { cn } from "@/lib/utils";
import {
  computeKnownEffortShares,
  formatRelativeUpdatedLabel,
  rankModelsByBestIq,
  summarizeModelModes,
  type RadarEffortData,
  type RadarIqData,
  type RadarModeData,
  type RadarResetData,
  type RadarSectionName,
  type RadarSpeedData,
  type RadarTab,
} from "./radarModel";
import {
  OverviewEffortCard,
  OverviewHeroGrid,
  OverviewIqCard,
  OverviewModeCard,
  OverviewSpeedCard,
  ResetForecastStrip,
} from "./RadarOverviewCards";
import type { SectionQueryState } from "./useRadarQueries";

interface RadarOverviewViewProps {
  allowedModels: ReadonlySet<string>;
  compact: boolean;
  iqState: SectionQueryState<RadarIqData>;
  speedState: SectionQueryState<RadarSpeedData>;
  effortState: SectionQueryState<RadarEffortData>;
  modeState: SectionQueryState<RadarModeData>;
  resetState: SectionQueryState<RadarResetData>;
  onRetrySection: (section: RadarSectionName) => void;
  onNavigate: (tab: RadarTab) => void;
  nowSeconds: number;
  sharedRelativeUpdate: string | null;
}

export function RadarOverviewView({
  allowedModels,
  compact,
  iqState,
  speedState,
  effortState,
  modeState,
  resetState,
  onRetrySection,
  onNavigate,
  nowSeconds,
  sharedRelativeUpdate,
}: RadarOverviewViewProps) {
  const suppressBySection = useMemo(() => {
    const seen = new Set<string>();
    if (sharedRelativeUpdate) seen.add(sharedRelativeUpdate);
    const map: Partial<Record<RadarSectionName, string | null>> = {};
    const order: [RadarSectionName, SectionQueryState<unknown>][] = [
      ["reset", resetState],
      ["iq", iqState],
      ["speed", speedState],
      ["effort", effortState],
      ["mode", modeState],
    ];
    for (const [sec, st] of order) {
      const snap = st.snapshot;
      if (!snap || !snap.fetchedAt) {
        map[sec] = sharedRelativeUpdate;
        continue;
      }
      const rel = formatRelativeUpdatedLabel(snap.fetchedAt, nowSeconds);
      if (rel && seen.has(rel)) {
        map[sec] = rel;
      } else {
        if (rel) seen.add(rel);
        map[sec] = sharedRelativeUpdate;
      }
    }
    return map;
  }, [
    sharedRelativeUpdate,
    nowSeconds,
    resetState,
    iqState,
    speedState,
    effortState,
    modeState,
  ]);

  const iqRanked = useMemo(() => {
    const data = iqState.snapshot?.data;
    if (!data) return [];
    const listed = data.models
      .map((m) => m.id)
      .filter((id) => allowedModels.has(id));
    return rankModelsByBestIq(data.rows, listed);
  }, [iqState.snapshot, allowedModels]);

  const effortModels = useMemo(() => {
    const data = effortState.snapshot?.data;
    if (!data) return [];
    return data.models.filter((m) => allowedModels.has(m.model));
  }, [effortState.snapshot, allowedModels]);

  const modeModels = useMemo(() => {
    const data = modeState.snapshot?.data;
    if (!data) return [];
    const names = [...new Set(data.rows.map((r) => r.model))].filter((m) =>
      allowedModels.has(m),
    );
    return names.map((model) => ({
      model,
      ...summarizeModelModes(data, model),
    }));
  }, [modeState.snapshot, allowedModels]);

  const fastestItem = useMemo(() => {
    const data = speedState.snapshot?.data;
    if (!data) return undefined;
    return data.items
      .filter((item) => allowedModels.has(item.model) && item.tok_s != null)
      .sort((a, b) => (b.tok_s ?? 0) - (a.tok_s ?? 0))[0];
  }, [speedState.snapshot, allowedModels]);

  const topEffortSummary = useMemo(() => {
    const lead = effortModels[0];
    if (!lead) return undefined;
    const { identifiedRequests, shares } = computeKnownEffortShares(lead);
    if (!shares[0]) return undefined;
    return {
      model: lead.model,
      effort: shares[0].effort,
      pct: Math.round(shares[0].share * 100),
      identifiedRequests,
    };
  }, [effortModels]);

  const topFastMode = useMemo(() => {
    return modeModels
      .filter((m) => m.fast?.available && m.fast.ratio != null)
      .sort((a, b) => (b.fast?.ratio ?? 0) - (a.fast?.ratio ?? 0))[0];
  }, [modeModels]);

  return (
    <div className="flex flex-col gap-4">
      <ResetForecastStrip
        state={resetState}
        nowSeconds={nowSeconds}
        suppressIfRelativeEquals={suppressBySection.reset ?? null}
        onRetry={() => onRetrySection("reset")}
        onOpenResetTab={() => onNavigate("reset")}
      />

      <OverviewHeroGrid
        compact={compact}
        iqState={iqState}
        speedState={speedState}
        effortState={effortState}
        modeState={modeState}
        topIq={iqRanked[0]}
        fastestItem={fastestItem}
        topEffortSummary={topEffortSummary}
        topFastMode={topFastMode}
        onNavigate={onNavigate}
      />

      <div
        className={cn(
          "grid gap-4",
          compact ? "grid-cols-1" : "grid-cols-12 items-stretch",
        )}
      >
        <OverviewIqCard
          iqState={iqState}
          iqRanked={iqRanked}
          nowSeconds={nowSeconds}
          suppressIfRelativeEquals={suppressBySection.iq}
          onRetry={() => onRetrySection("iq")}
          onOpenIq={() => onNavigate("iq")}
          className={compact ? undefined : "col-span-6"}
        />
        <OverviewSpeedCard
          speedState={speedState}
          allowedModels={allowedModels}
          nowSeconds={nowSeconds}
          suppressIfRelativeEquals={suppressBySection.speed}
          onRetry={() => onRetrySection("speed")}
          onOpenSpeed={() => onNavigate("speed")}
          className={compact ? undefined : "col-span-6"}
        />
      </div>

      <div
        className={cn(
          "grid gap-4",
          compact ? "grid-cols-1" : "grid-cols-12 items-stretch",
        )}
      >
        <OverviewEffortCard
          effortState={effortState}
          effortModels={effortModels}
          nowSeconds={nowSeconds}
          suppressIfRelativeEquals={suppressBySection.effort}
          onRetry={() => onRetrySection("effort")}
          onOpenEffort={() => onNavigate("effort")}
          className={compact ? undefined : "col-span-5"}
        />
        <OverviewModeCard
          modeState={modeState}
          modeModels={modeModels}
          nowSeconds={nowSeconds}
          suppressIfRelativeEquals={suppressBySection.mode}
          onRetry={() => onRetrySection("mode")}
          onOpenMode={() => onNavigate("effort")}
          className={compact ? undefined : "col-span-7"}
        />
      </div>
    </div>
  );
}
