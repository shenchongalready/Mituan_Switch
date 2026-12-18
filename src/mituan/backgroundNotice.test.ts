import { beforeEach, expect, it, vi } from "vitest";

const warning = vi.fn();
const getModelsDevSyncConfig = vi.fn();
const invoke = vi.fn();
vi.mock("@/lib/toast", () => ({ toast: { warning } }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@/lib/api/usage", () => ({
  usageApi: { getModelsDevSyncConfig, recordModelsDevSyncResult: vi.fn() },
}));

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  localStorage.clear();
});

const detail = () => warning.mock.calls.at(-1)?.[1]?.description as string;

it("explains a session lock between a signed-in catalog fetch and the settings recheck", async () => {
  const { syncModelsDevPricingOnStartup } = await import(
    "@/lib/modelsDevAutoSync"
  );
  const { notifyBackgroundTaskFailed } = await import(
    "@/lib/backgroundTaskNotice"
  );
  getModelsDevSyncConfig
    .mockResolvedValueOnce({
      config: { autoSyncEnabled: true, lastSyncAt: null },
    })
    .mockRejectedValue({ code: "UNAUTHORIZED" });
  invoke.mockResolvedValue("{}");
  await syncModelsDevPricingOnStartup().catch((err) =>
    notifyBackgroundTaskFailed("modelsDevSync", err),
  );
  expect(invoke).toHaveBeenCalledWith("fetch_models_dev");
  expect(getModelsDevSyncConfig.mock.calls.length).toBeGreaterThan(1);
  expect(detail()).not.toContain("[object Object]");
  expect(detail()).toContain("登录状态已过期");
});

it("does not stringify an unrecognized IPC object", async () => {
  const { notifyBackgroundTaskFailed } = await import(
    "@/lib/backgroundTaskNotice"
  );
  notifyBackgroundTaskFailed("updateCheck", {
    code: "NEW_ERROR",
    token: "private-field",
  });
  expect(detail()).not.toMatch(/\[object Object\]|private-field|NEW_ERROR/);
  expect(detail()).toContain("请稍后重试");
});

it("keeps a normal backend string and a nested message readable", async () => {
  const { notifyBackgroundTaskFailed } = await import(
    "@/lib/backgroundTaskNotice"
  );
  notifyBackgroundTaskFailed("modelsDevSync", "价格文件暂不可用");
  expect(detail()).toContain("价格文件暂不可用");
  notifyBackgroundTaskFailed("updateCheck", {
    payload: { message: "版本信息无效" },
  });
  expect(detail()).toContain("版本信息无效");
});
