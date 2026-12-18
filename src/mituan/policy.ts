// MITUAN: product entry points, kept separate from upstream capabilities.
export const tools = ["claude", "codex", "opencode"] as const;
export const upstreamExtras = false;
export function supported(id: string) {
  return tools.some((tool) => tool === id);
}
export function canConnect(app: string, kind: string, mode: string) {
  if (!supported(app) || !["gpt", "claude"].includes(kind)) return false;
  if (mode === "direct") return app !== "codex" || kind === "gpt";
  return app !== "opencode" && ["route", "stack"].includes(mode);
}
export const toolNames = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

import type { CardPresentation } from "@/components/providers/presentation";

export const managed = (id: string) => id.startsWith("mituan-device-");
export const routeOnly = (id: string) =>
  managed(id) && id.includes("-codex-claude-");

export function protectCard(
  id: string,
  data: CardPresentation,
): CardPresentation {
  if (!managed(id)) return data;
  return {
    ...data,
    editDisabledReason: "请从米团账号刷新卡片",
    buttons: routeOnly(id)
      ? data.buttons.filter(
          ({ key }) => key !== "switch" && key !== "exitAndUse",
        )
      : data.buttons,
  };
}
