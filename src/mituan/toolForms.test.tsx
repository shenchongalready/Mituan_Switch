import { waitFor } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";
import { useDshAccountStatus } from "@/components/providers/DshAccount";
import { dshApi } from "@/lib/api/dsh";
import { AddProviderDialog } from "@/components/providers/AddProviderDialog";
import { renderWithQueryClient } from "../../tests/utils/testQueryClient";
import { displayTools, tools } from "./policy";

vi.mock("@/lib/query/quotaPolicy", () => ({
  useQuotaPolicy: () => ({ autoAllowed: true, manualOnly: false }),
}));
vi.mock("@/components/JsonEditor", () => ({ default: () => null }));
vi.mock("@/lib/api/providers", async (original) => {
  const api = await original<typeof import("@/lib/api/providers")>();
  return {
    ...api,
    providersApi: {
      ...api.providersApi,
      getClaudeDesktopDefaultRoutes: vi.fn().mockResolvedValue([]),
      getZCodeLiveProviderIds: vi.fn().mockResolvedValue([]),
      getEditorView: vi.fn().mockResolvedValue({ settings: {}, inactive: [] }),
    },
  };
});

beforeAll(() => {
  Element.prototype.scrollIntoView ??= vi.fn();
  window.matchMedia ??= vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});

it.each(displayTools.filter((app) => !tools.some((id) => app === id)))(
  "%s opens a custom card without a path back to presets",
  async (appId) => {
    const { baseElement } = renderWithQueryClient(
      <AddProviderDialog
        open
        appId={appId}
        onOpenChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    await waitFor(() =>
      expect(
        baseElement.querySelector("#provider-form input"),
      ).toBeInTheDocument(),
    );
    expect(baseElement.querySelector("[data-preset-selector]")).toBeNull();
    expect(baseElement.textContent).not.toContain("providerPreset.change");
    expect(baseElement.textContent).not.toContain("providerPreset.backToPick");
  },
);

it("does not poll the removed DeepSeek account command on the provider page", () => {
  const status = vi
    .spyOn(dshApi, "accountStatus")
    .mockRejectedValue(new Error("unregistered"));
  function DshPage() {
    useDshAccountStatus(true);
    return null;
  }
  renderWithQueryClient(<DshPage />);
  expect(status).not.toHaveBeenCalled();
  status.mockRestore();
});
