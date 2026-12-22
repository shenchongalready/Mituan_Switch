import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useSettings } from "@/hooks/useSettings";
import { skillsApi } from "@/lib/api/skills";
import { settingsApi } from "@/lib/api";
import { useMituanBackupDir } from "./paths";

const createWrapper = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: React.PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
};

it("shows the default path but saves no override when left unchanged", async () => {
  const save = vi.spyOn(settingsApi, "setAppConfigDirOverride");
  try {
    const view = renderHook(() => useSettings({ loadMetadata: false }), {
      wrapper: createWrapper(),
    });
    await waitFor(() => {
      expect(view.result.current.resolvedDirs.appConfig).toBe(
        "/home/mock/.mituan-switch",
      );
      expect(view.result.current.settings).toBeTruthy();
    });
    expect(view.result.current.appConfigDir).toBeUndefined();
    await act(async () => {
      expect(await view.result.current.saveSettings()).toBeTruthy();
    });
    expect(save.mock.calls).toEqual([[null]]);
  } finally {
    save.mockRestore();
  }
});

it.each([
  ["/Users/fixture/.mituan-switch/skills", "~/.mituan-switch/skill-backups"],
  ["D:\\Managed\\skills", "D:\\Managed\\skill-backups"],
])("resolves the backup path from %s", async (dir, expected) => {
  const get = vi
    .spyOn(skillsApi, "getCcSwitchSkillsDir")
    .mockResolvedValue(dir);
  try {
    const view = renderHook(useMituanBackupDir);
    await waitFor(() => expect(view.result.current).toBe(expected));
  } finally {
    get.mockRestore();
  }
});
