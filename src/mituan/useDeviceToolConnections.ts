import { useZcodeLiveProviderIds } from "@/hooks/useZcode";
import { useCallback } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { providersApi } from "@/lib/api/providers";
import { proxyApi } from "@/lib/api/proxy";
import { providersQueryOptions } from "@/lib/query/queries";

import {
  tools,
  canConnect,
  matchesPoolCardId,
  type MituanToolId,
} from "./policy";
import type { Pool, ToolConnectionInfo } from "./types";

const modeTools = [
  "claude",
  "codex",
  "claude-desktop",
  "gemini",
  "agy",
  "grokbuild",
] as const;
function hasTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

/**
 * 读取这台电脑上 可接入米团工具 当前的供应商列表与生效模式，
 * 用于在米团号池卡片上准确展示每个工具的接入状态（直连 / 路由 / 聚合 / 已接入 / 已添加卡片 / 未接入）。
 */
export function useDeviceToolConnections(
  enabled: boolean,
  sessionProvisioned: ReadonlySet<string>,
) {
  const fetchEnabled = enabled && hasTauriRuntime();

  const providerQueries = useQueries({
    queries: tools.map((app) => ({
      ...providersQueryOptions(app),
      enabled: fetchEnabled,
    })),
  });

  const modeQueries = useQueries({
    queries: modeTools.map((app) => ({
      queryKey: ["providers", app, "mode"] as const,
      queryFn: () => proxyApi.getAppMode(app),
      staleTime: 30_000,
      enabled: fetchEnabled,
    })),
  });

  const stackQueries = useQueries({
    queries: modeTools.map((app, i) => ({
      queryKey: ["providers", app, "stack"] as const,
      queryFn: () => proxyApi.getProxyStack(app),
      enabled: fetchEnabled && modeQueries[i]?.data?.mode === "stack",
    })),
  });
  const { data: workModels } = useQuery({
    queryKey: ["providers", "workbuddy", "owners"] as const,
    queryFn: () => providersApi.getWorkBuddyModelOwners(),
    enabled: fetchEnabled,
  });

  const { data: opencodeLiveIds } = useQuery({
    queryKey: ["opencodeLiveProviderIds"] as const,
    queryFn: () => providersApi.getOpenCodeLiveProviderIds(),
    enabled: fetchEnabled,
  });

  const { data: zcodeLiveIds } = useZcodeLiveProviderIds(fetchEnabled);
  return useCallback(
    (pool: Pool, app: MituanToolId): ToolConnectionInfo => {
      const directSupported = canConnect(app, pool.pool_type, "direct");
      const planId = pool.plan_id;
      if (!planId) {
        return { kind: "not_added", directSupported };
      }

      const data = providerQueries[tools.indexOf(app)]?.data;
      const providersRecord = data?.providers ?? {};
      const matchingId = Object.keys(providersRecord).find((id) =>
        matchesPoolCardId(id, app, pool.pool_type, planId),
      );
      const provisionedKey = `${planId}:${app}`;

      const modeIndex = modeTools.findIndex((id) => id === app);
      if (modeIndex === -1) {
        const active =
          matchingId &&
          (app === "opencode"
            ? opencodeLiveIds?.includes(matchingId)
            : app === "zcode"
              ? zcodeLiveIds?.includes(matchingId)
              : app === "workbuddy"
                ? workModels?.some((model) => model.owner === matchingId)
                : providersRecord[matchingId]?.meta?.liveConfigManaged ===
                  true);
        if (active) {
          return {
            kind: "active_additive",
            cardId: matchingId,
            directSupported,
          };
        }
        if (matchingId || sessionProvisioned.has(provisionedKey)) {
          return {
            kind: "card_ready",
            cardId: matchingId,
            directSupported,
          };
        }
        return { kind: "not_added", directSupported };
      }

      const modeView = modeQueries[modeIndex]?.data;
      const currentId = data?.currentProviderId ?? "";

      if (matchingId) {
        if (modeView?.mode === "stack") {
          const inStack =
            modeView.routeProviderId === matchingId ||
            Boolean(
              stackQueries[modeIndex]?.data?.members?.some(
                (member) => member.providerId === matchingId,
              ),
            );
          if (inStack) {
            return {
              kind: "active_stack",
              cardId: matchingId,
              directSupported,
            };
          }
        } else if (modeView?.mode === "route") {
          if (modeView.routeProviderId === matchingId) {
            return {
              kind: "active_route",
              cardId: matchingId,
              directSupported,
            };
          }
        } else {
          const activeDirectId = modeView?.directProviderId ?? currentId;
          if (directSupported && activeDirectId === matchingId) {
            return {
              kind: "active_direct",
              cardId: matchingId,
              directSupported,
            };
          }
        }

        return {
          kind: "card_ready",
          cardId: matchingId,
          directSupported,
        };
      }

      if (sessionProvisioned.has(provisionedKey)) {
        return { kind: "card_ready", directSupported };
      }

      return { kind: "not_added", directSupported };
    },
    [
      modeQueries,
      stackQueries,
      providerQueries,
      workModels,
      zcodeLiveIds,
      opencodeLiveIds,
      sessionProvisioned,
    ],
  );
}
