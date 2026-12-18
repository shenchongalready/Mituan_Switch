import { useCallback } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { providersApi } from "@/lib/api/providers";
import { proxyApi } from "@/lib/api/proxy";
import {
  providersQueryOptions,
  type ProvidersQueryData,
} from "@/lib/query/queries";
import type { AppModeView, ProxyStack } from "@/types/proxy";
import { canConnect, matchesPoolCardId, type MituanToolId } from "./policy";
import type { Pool, ToolConnectionInfo } from "./types";

function hasTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

/**
 * 读取这台电脑上 Claude Code、Codex、OpenCode 当前的供应商列表与生效模式，
 * 用于在米团号池卡片上准确展示每个工具的接入状态（直连 / 路由 / 聚合 / 已接入 / 已添加卡片 / 未接入）。
 */
export function useDeviceToolConnections(
  enabled: boolean,
  sessionProvisioned: ReadonlySet<string>,
) {
  const fetchEnabled = enabled && hasTauriRuntime();

  const providerQueries = useQueries({
    queries: (["claude", "codex", "opencode"] as const).map((app) => ({
      ...providersQueryOptions(app),
      enabled: fetchEnabled,
    })),
  });

  const modeQueries = useQueries({
    queries: (["claude", "codex"] as const).map((app) => ({
      queryKey: ["providers", app, "mode"] as const,
      queryFn: () => proxyApi.getAppMode(app),
      staleTime: 30_000,
      enabled: fetchEnabled,
    })),
  });

  const claudeMode = modeQueries[0]?.data;
  const codexMode = modeQueries[1]?.data;

  const stackQueries = useQueries({
    queries: [
      {
        queryKey: ["providers", "claude", "stack"] as const,
        queryFn: () => proxyApi.getProxyStack("claude"),
        enabled: fetchEnabled && claudeMode?.mode === "stack",
      },
      {
        queryKey: ["providers", "codex", "stack"] as const,
        queryFn: () => proxyApi.getProxyStack("codex"),
        enabled: fetchEnabled && codexMode?.mode === "stack",
      },
    ],
  });

  const { data: opencodeLiveIds } = useQuery({
    queryKey: ["opencodeLiveProviderIds"] as const,
    queryFn: () => providersApi.getOpenCodeLiveProviderIds(),
    enabled: fetchEnabled,
  });

  const claudeProviders = providerQueries[0]?.data;
  const codexProviders = providerQueries[1]?.data;
  const opencodeProviders = providerQueries[2]?.data;
  const claudeStack = stackQueries[0]?.data;
  const codexStack = stackQueries[1]?.data;

  return useCallback(
    (pool: Pool, app: MituanToolId): ToolConnectionInfo => {
      const directSupported = canConnect(app, pool.pool_type, "direct");
      const planId = pool.plan_id;
      if (!planId) {
        return { kind: "not_added", directSupported };
      }

      const dataMap: Record<MituanToolId, ProvidersQueryData | undefined> = {
        claude: claudeProviders,
        codex: codexProviders,
        opencode: opencodeProviders,
      };
      const providersRecord = dataMap[app]?.providers ?? {};
      const matchingId = Object.keys(providersRecord).find((id) =>
        matchesPoolCardId(id, app, pool.pool_type, planId),
      );
      const provisionedKey = `${planId}:${app}`;

      if (app === "opencode") {
        const liveList = Array.isArray(opencodeLiveIds) ? opencodeLiveIds : [];
        if (matchingId && liveList.includes(matchingId)) {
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

      const modeMap: Record<"claude" | "codex", AppModeView | undefined> = {
        claude: claudeMode,
        codex: codexMode,
      };
      const stackMap: Record<"claude" | "codex", ProxyStack | undefined> = {
        claude: claudeStack,
        codex: codexStack,
      };

      const modeView = modeMap[app];
      const currentId = dataMap[app]?.currentProviderId ?? "";

      if (matchingId) {
        if (modeView?.mode === "stack") {
          const inStack =
            modeView.routeProviderId === matchingId ||
            Boolean(
              stackMap[app]?.members?.some(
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
          if (activeDirectId === matchingId) {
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
      claudeMode,
      claudeProviders,
      claudeStack,
      codexMode,
      codexProviders,
      codexStack,
      opencodeLiveIds,
      opencodeProviders,
      sessionProvisioned,
    ],
  );
}
