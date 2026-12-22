import { useCallback, useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { formatMituanError, type FriendlyError } from "./errors";
import type { Bill, Pool, Session } from "./types";

export const ledgerKeys = {
  all: ["mituan", "ledger"] as const,
  pools: (accountKey: string) =>
    ["mituan", "ledger", "pools", accountKey] as const,
  billsPrefix: (accountKey: string) =>
    ["mituan", "ledger", "bill", accountKey] as const,
  bill: (accountKey: string, planId: string) =>
    ["mituan", "ledger", "bill", accountKey, planId] as const,
};

export function resolveLedgerAccountKey(session?: Session): string {
  if (session?.state !== "signed_in") return "__locked__";
  return session.username?.trim() || "__signed_in__";
}

export function clearMituanLedgerCache(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: ledgerKeys.all });
}

export interface UseLedgerQueriesOptions {
  enabled: boolean;
  session?: Session;
  sessionLoading?: boolean;
  onTerminalAuthError?: (err: unknown) => void;
  onForceRestoreSession?: () => Promise<Session | undefined>;
}

export function useLedgerQueries({
  enabled,
  session,
  sessionLoading = false,
  onTerminalAuthError,
  onForceRestoreSession,
}: UseLedgerQueriesOptions) {
  const queryClient = useQueryClient();
  const signed = session?.state === "signed_in";
  const accountKey = resolveLedgerAccountKey(session);
  const lastSignedAccountRef = useRef<string | null>(
    signed ? accountKey : null,
  );

  // 退出登录、会话锁定或切换为其他账号时立即清掉账本缓存，绝不残留上一个账号的数据
  useEffect(() => {
    const prev = lastSignedAccountRef.current;
    if (!signed) {
      if (prev !== null) {
        clearMituanLedgerCache(queryClient);
      }
      lastSignedAccountRef.current = null;
      return;
    }
    if (prev !== null && prev !== accountKey) {
      clearMituanLedgerCache(queryClient);
    }
    lastSignedAccountRef.current = accountKey;
  }, [signed, accountKey, queryClient]);

  const poolsQuery = useQuery({
    queryKey: ledgerKeys.pools(accountKey),
    queryFn: async () => {
      try {
        const rows = await invoke<Pool[]>("mituan_account", {
          action: "pools",
          args: {},
        });
        return Array.isArray(rows) ? rows : [];
      } catch (err) {
        onTerminalAuthError?.(err);
        throw err;
      }
    },
    enabled: enabled && signed,
    staleTime: 0,
    gcTime: 30 * 60_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });

  const pools = useMemo(
    () => (signed ? (poolsQuery.data ?? []) : []),
    [signed, poolsQuery.data],
  );

  const planIds = useMemo(
    () =>
      Array.from(
        new Set(
          pools
            .map((pool) => pool.plan_id)
            .filter((id): id is string => Boolean(id)),
        ),
      ),
    [pools],
  );

  // 多号池并行请求：先到的先写入各自缓存并展示，单个号池失败不影响其他号池
  const billQueries = useQueries({
    queries: planIds.map((plan) => ({
      queryKey: ledgerKeys.bill(accountKey, plan),
      queryFn: async () => {
        try {
          return await invoke<Bill>("mituan_account", {
            action: "usage",
            args: { plan },
          });
        } catch (err) {
          onTerminalAuthError?.(err);
          throw err;
        }
      },
      enabled: enabled && signed,
      staleTime: 0,
      gcTime: 30 * 60_000,
      refetchOnMount: "always" as const,
      refetchOnWindowFocus: false,
      retry: false,
    })),
  });

  const { bills, billErrors, billLoading } = useMemo(() => {
    const nextBills: Record<string, Bill> = {};
    const nextErrors: Record<string, FriendlyError> = {};
    const nextLoading: Record<string, boolean> = {};
    planIds.forEach((plan, index) => {
      const q = billQueries[index];
      if (!q) return;
      if (q.data !== undefined) {
        nextBills[plan] = q.data;
      }
      if (q.error) {
        nextErrors[plan] = formatMituanError(q.error, "usage");
      }
      nextLoading[plan] = q.isFetching;
    });
    return {
      bills: nextBills,
      billErrors: nextErrors,
      billLoading: nextLoading,
    };
  }, [planIds, billQueries]);

  const anyBillFetching = billQueries.some((q) => q.isFetching);
  const busy = sessionLoading || poolsQuery.isFetching || anyBillFetching;
  const poolsError = poolsQuery.error
    ? formatMituanError(poolsQuery.error, "pools")
    : null;

  const reload = useCallback(async () => {
    if (!enabled) return;
    let activeSession = session;
    if (onForceRestoreSession) {
      activeSession = await onForceRestoreSession();
    }
    if (activeSession?.state !== "signed_in") return;
    const targetAccountKey = resolveLedgerAccountKey(activeSession);
    const knownPlans = new Set(planIds);
    const [poolsRes] = await Promise.all([
      poolsQuery.refetch(),
      ...planIds.map((plan) =>
        queryClient.refetchQueries({
          queryKey: ledgerKeys.bill(targetAccountKey, plan),
          exact: true,
        }),
      ),
    ]);
    const addedPlans = (poolsRes.data ?? [])
      .map((p) => p.plan_id)
      .filter(
        (id): id is string =>
          typeof id === "string" && id.length > 0 && !knownPlans.has(id),
      );
    if (addedPlans.length > 0) {
      await Promise.all(
        addedPlans.map((plan) =>
          queryClient.refetchQueries({
            queryKey: ledgerKeys.bill(targetAccountKey, plan),
            exact: true,
          }),
        ),
      );
    }
  }, [
    enabled,
    session,
    onForceRestoreSession,
    planIds,
    poolsQuery,
    queryClient,
  ]);

  const retryPlan = useCallback(
    async (planId: string) => {
      if (!enabled || !signed || !planId) return;
      await queryClient.refetchQueries({
        queryKey: ledgerKeys.bill(accountKey, planId),
        exact: true,
      });
    },
    [enabled, signed, queryClient, accountKey],
  );

  return {
    pools,
    hasCachedPools: signed && poolsQuery.data !== undefined,
    poolsError,
    bills,
    billErrors,
    billLoading,
    busy,
    reload,
    retryPlan,
  };
}
