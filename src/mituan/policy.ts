// MITUAN: product entry points, kept separate from upstream capabilities.
export const displayTools = [
  "claude",
  "claude-desktop",
  "codex",
  "gemini",
  "grokbuild",
  "opencode",
  "mcode",
  "kimi",
  "dsh",
  "agy",
  "workbuddy",
  "zcode",
  "qoder",
] as const;

// Account actions and card IDs use only this subset, even when more tools are installed.
export const tools = [
  "claude",
  "codex",
  "opencode",
  "qoder",
  "mcode",
  "zcode",
] as const;
export const needsModelChoice = (app: MituanToolId) =>
  app === "qoder" || app === "mcode" || app === "zcode";
export type MituanToolId = (typeof tools)[number];
export const upstreamExtras = false;

// Apply to translated values only. Leave upstream's lazy imports, keys and files intact.
export function brandLocale<T>(resource: T): T {
  return JSON.parse(
    JSON.stringify(resource, (_, value) =>
      typeof value === "string"
        ? value.replace(/CC Switch/g, "Mituan Switch")
        : value,
    ),
  );
}
export function supported(id: string) {
  // The installer uses binary names for Grok Build and Qoder CN.
  const app = id === "grok" ? "grokbuild" : id === "qodercn" ? "qoder" : id;
  return displayTools.some((tool) => tool === app);
}
export function canConnect(app: string, kind: string, mode: string) {
  if (!tools.some((tool) => tool === app) || !["gpt", "claude"].includes(kind))
    return false;
  if (mode === "direct") return app !== "codex" || kind === "gpt";
  return (
    (app === "claude" || app === "codex") && ["route", "stack"].includes(mode)
  );
}
export const toolNames = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  qoder: "Qoder CLI",
  mcode: "MiniMax Code",
  zcode: "ZCode",
};

import type { CardPresentation } from "@/components/providers/presentation";

export const managed = (id: string) => id.startsWith("mituan-device-");
export const routeOnly = (id: string) =>
  managed(id) && id.includes("-codex-claude-");

export function matchesPoolCardId(
  providerId: string,
  app: MituanToolId,
  poolType: string,
  planId: string,
): boolean {
  const suffix = `-${app}-${poolType}-${planId}`;
  if (!managed(providerId) || !providerId.endsWith(suffix)) return false;
  const uid = providerId.slice("mituan-device-".length, -suffix.length);
  return /^\d+$/.test(uid);
}

export function protectCard(
  id: string,
  data: CardPresentation,
): CardPresentation {
  if (!managed(id)) return data;
  return {
    ...data,
    editDisabledReason: "请从米团账号刷新卡片",
  };
}
