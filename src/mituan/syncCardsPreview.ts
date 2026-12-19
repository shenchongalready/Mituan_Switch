import { MITUAN_APP_GROUPS } from "./appGroups";
import { isPoolProvisionable } from "./errors";
import { connectionLabel, tools, type MituanToolId } from "./policy";
import type {
  AutoSetupConflictItem,
  AutoSetupReport,
  AutoSetupSkippedItem,
  AutoSetupToolItem,
  Pool,
} from "./types";

/**
 * 按当前展示的允许模型白名单下标生成 WorkBuddy 同名模型冲突说明，不拼入不可信的原始异常消息。
 */
export function formatWorkBuddyConflictReason(
  allowedModels: readonly string[],
  index: unknown,
): string {
  const matchedModel =
    typeof index === "number" &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < allowedModels.length
      ? allowedModels[index]?.trim()
      : undefined;

  if (matchedModel) {
    return `已有同名模型「${matchedModel}」，原配置已保留。需先在工具里登录厂商自己的账号，核对或重命名同名模型后再同步。`;
  }
  return "存在同名自定义模型冲突，原配置已保留。需先在工具里登录厂商自己的账号，核对同名模型后再同步。";
}

function orderedMituanTools(): MituanToolId[] {
  const ordered: MituanToolId[] = [];
  for (const group of MITUAN_APP_GROUPS) {
    for (const app of group.apps) {
      if (
        tools.some((id) => id === app) &&
        !ordered.includes(app as MituanToolId)
      ) {
        ordered.push(app as MituanToolId);
      }
    }
  }
  for (const app of tools) {
    if (!ordered.includes(app)) {
      ordered.push(app);
    }
  }
  return ordered;
}

/**
 * 后端 `sync_cards` 动作定稿接入前的前端模拟同步数据生成器。
 * 不发起循环 `add` 请求，也不改动本机真实工具配置，仅按当前可用号池生成「已更新 / 跳过及原因 / 冲突」完整预览结果。
 */
export function buildSimulatedSyncCardsReport(
  pools: readonly Pool[],
): AutoSetupReport {
  const activePools = pools.filter(isPoolProvisionable);
  const allTools = orderedMituanTools();

  if (activePools.length === 0) {
    return {
      enabled: [],
      updated: [],
      skipped: allTools.map((app) => ({
        app,
        reason: "当前没有处于可用状态的号池，已跳过卡片生成。",
        retryable: false,
      })),
      conflicts: [],
    };
  }

  const updated: AutoSetupToolItem[] = [];
  const skipped: AutoSetupSkippedItem[] = [];
  const conflicts: AutoSetupConflictItem[] = [];

  for (const app of allTools) {
    if (app === "mcode") {
      skipped.push({
        app,
        reason: "未在本机检测到安装或配置目录，已跳过写入。",
        retryable: false,
      });
      continue;
    }

    if (app === "workbuddy") {
      const conflictPool = activePools[0];
      conflicts.push({
        app,
        pool_title: conflictPool.title,
        reason: formatWorkBuddyConflictReason(conflictPool.allowed_models, 0),
      });
      continue;
    }

    const compatiblePools = activePools.filter(
      (pool) => connectionLabel(app, pool.pool_type) !== null,
    );
    if (compatiblePools.length === 0) {
      skipped.push({
        app,
        reason: "当前可用号池暂不支持该工具的协议类型，已跳过。",
        retryable: false,
      });
      continue;
    }

    for (const pool of compatiblePools) {
      updated.push({
        app,
        pool_title: pool.title,
        pool_type: pool.pool_type,
        plan_id: pool.plan_id ?? undefined,
        model: pool.allowed_models[0],
        mituan_card_name: `米团 · ${pool.title}`,
        restart_required: false,
      });
    }
  }

  return {
    enabled: [],
    updated,
    skipped,
    conflicts,
  };
}
