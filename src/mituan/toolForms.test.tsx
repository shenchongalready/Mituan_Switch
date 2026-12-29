import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";
import { useDshAccountStatus } from "@/components/providers/DshAccount";
import { dshApi } from "@/lib/api/dsh";
import { AddProviderDialog } from "@/components/providers/AddProviderDialog";
import { EditProviderDialog } from "@/components/providers/EditProviderDialog";
import { ProviderCard } from "@/components/providers/ProviderCard";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n, { ensureLocaleLoaded, i18nReady } from "@/i18n";
import type { Provider } from "@/types";
import { renderWithQueryClient } from "../../tests/utils/testQueryClient";
import { displayTools } from "./policy";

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

it.each(
  displayTools.filter((app) => !["claude", "codex", "opencode"].includes(app)),
)("%s opens a custom card without a path back to presets", async (appId) => {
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
});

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

it("blocks Mituan Grok Build cards from entering GrokBuildProviderForm and hides desktop sync chip, while keeping third-party Grok Build cards unchanged", async () => {
  await i18nReady;
  await ensureLocaleLoaded("zh");
  await i18n.changeLanguage("zh");

  const onEditMituan = vi.fn();
  const onDuplicateMituan = vi.fn();
  const mituanGrokCard: Provider = {
    id: "mituan-device-7-grokbuild-gpt-17",
    name: "米团 · GPT",
    settingsConfig: { env: { XAI_API_KEY: "sk-mituan" } },
    meta: {
      grokDesktopSync: true,
    },
  };

  // 1) 米团受管卡：不显示「同步桌面端」标签；编辑按钮被 protectCard 禁用，复制入口隐藏，因此无法进入 GrokBuildProviderForm
  const mituanView = renderWithQueryClient(
    <TooltipProvider>
      <ProviderCard
        provider={mituanGrokCard}
        presentation={{ buttons: [], chips: [] }}
        isCurrent={false}
        appId="grokbuild"
        onEdit={onEditMituan}
        onDelete={vi.fn()}
        onDuplicate={onDuplicateMituan}
        onOpenWebsite={vi.fn()}
      />
    </TooltipProvider>,
  );

  expect(mituanView.container).not.toHaveTextContent("同步桌面端");
  const disabledEditBtn = mituanView.container.querySelector(
    'button[aria-disabled="true"]',
  ) as HTMLButtonElement | null;
  expect(disabledEditBtn).not.toBeNull();
  fireEvent.click(disabledEditBtn!);
  expect(onEditMituan).not.toHaveBeenCalled();
  mituanView.unmount();

  // 2) 第三方 Grok Build 卡片：保留「同步桌面端」标签，可点击编辑并在表单里看到「同步到 Grok Build Desktop」开关
  const onEditThirdParty = vi.fn();
  const thirdPartyGrokCard: Provider = {
    id: "custom-grok-third-party",
    name: "My Grok Relay",
    settingsConfig: {
      base_url: "https://api.example.com/v1",
      api_key: "xai-third-party",
    },
    meta: {
      grokDesktopSync: true,
    },
  };

  const thirdPartyView = renderWithQueryClient(
    <TooltipProvider>
      <ProviderCard
        provider={thirdPartyGrokCard}
        presentation={{ buttons: [], chips: [] }}
        isCurrent={false}
        appId="grokbuild"
        onEdit={onEditThirdParty}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
        onOpenWebsite={vi.fn()}
      />
      <EditProviderDialog
        open
        provider={thirdPartyGrokCard}
        onOpenChange={vi.fn()}
        onSubmit={vi.fn()}
        appId="grokbuild"
      />
    </TooltipProvider>,
  );

  expect(thirdPartyView.container).toHaveTextContent("同步桌面端");
  expect(
    await screen.findByText("同步到 Grok Build Desktop"),
  ).toBeInTheDocument();
  thirdPartyView.unmount();
});
