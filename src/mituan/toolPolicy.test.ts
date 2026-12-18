import { describe, expect, it } from "vitest";
import { KNOWN_APP_TYPES } from "@/types/usage";
import { APP_IDS, APP_IDS_WITH } from "@/config/appSpecs";
import { DEFAULT_VISIBLE_APPS, orderAppIds } from "@/config/appConfig";
import { TOOL_APP_IDS, TOOL_NAMES } from "@/components/apps/useToolManagement";
import { canConnect, displayTools, tools } from "./policy";

describe("visible tools are independent of Mituan device cards", () => {
  it("includes the 13 tools, supported usage filters and both Qoder installers", () => {
    expect([...APP_IDS].sort()).toEqual([...displayTools].sort());
    expect(Object.keys(DEFAULT_VISIBLE_APPS).sort()).toEqual(
      [...displayTools].sort(),
    );
    expect(KNOWN_APP_TYPES).toEqual(
      APP_IDS.filter((id) => id !== "claude-desktop"),
    );
    expect(TOOL_NAMES).toEqual(
      expect.arrayContaining(["grok", "qoder", "qodercn"]),
    );
    const installers = TOOL_NAMES.map((t) => TOOL_APP_IDS[t]);
    expect(
      new Set([...installers, "claude-desktop", "workbuddy", "zcode"]),
    ).toEqual(new Set(displayTools));
    expect(APP_IDS_WITH.localProxy).toEqual(
      expect.arrayContaining(["gemini", "grokbuild", "agy"]),
    );
  });

  it("restricts each tool to its supported transports", () => {
    expect(tools).toEqual(displayTools);
    for (const kind of ["claude", "gpt"]) {
      expect(canConnect("claude-desktop", kind, "direct")).toBe(false);
      expect(canConnect("grokbuild", kind, "stack")).toBe(false);
      expect(canConnect("grokbuild", kind, "route")).toBe(kind === "claude");
      expect(canConnect("grokbuild", kind, "direct")).toBe(kind === "gpt");
      for (const mode of ["direct", "route", "stack"]) {
        expect(canConnect("claude-desktop", kind, mode)).toBe(
          mode !== "direct",
        );
        expect(canConnect("gemini", kind, mode)).toBe(
          kind === "gpt" && mode === "direct",
        );
      }
    }
    for (const app of [
      "qoder",
      "mcode",
      "zcode",
      "dsh",
      "kimi",
      "workbuddy",
      "agy",
    ])
      for (const kind of ["gpt", "claude"]) {
        expect(canConnect(app, kind, "direct")).toBe(true);
        for (const mode of ["route", "stack"])
          expect(canConnect(app, kind, mode)).toBe(false);
      }
    const excluded = [
      "openclaw",
      "hermes",
      "pi",
      "omp",
      "copilot",
      "codebuddy",
    ];
    expect(orderAppIds(excluded).sort()).toEqual([...displayTools].sort());
    for (const app of [...displayTools, ...excluded]) {
      if (tools.some((id) => id === app)) continue;
      for (const kind of ["gpt", "claude"])
        for (const mode of ["direct", "route", "stack"])
          expect(canConnect(app, kind, mode)).toBe(false);
    }
  });
});
