import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useSettings } from "@/hooks/useSettings";
import { settingsApi } from "@/lib/api";
import { useMituanBackupDir } from "./paths";

const createWrapper = (skills?: string) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (skills) client.setQueryData(["skills", "ccSwitchDir"], skills);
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
      expect(view.result.current.resolvedDirs.appConfig).toBe("/home/mock/.mituan-switch");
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
])("resolves the backup path from %s", (dir, expected) => {
  const view = renderHook(useMituanBackupDir, { wrapper: createWrapper(dir) });
  expect(view.result.current).toBe(expected);
});
