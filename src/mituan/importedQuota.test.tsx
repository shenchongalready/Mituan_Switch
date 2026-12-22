import { renderWithQueryClient } from "../../tests/utils/testQueryClient";
import { ProviderCard } from "@/components/providers/ProviderCard";
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import SubscriptionQuotaFooter from "@/components/SubscriptionQuotaFooter";

const quota = vi.hoisted(() => vi.fn());
vi.mock("@/lib/query/subscription", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/query/subscription")>()),
  useSubscriptionQuota: quota,
  useClaudeDefaultPlan: () => ({ data: undefined }),
}));
vi.mock("@/components/quota/useQuotaDisplay", () => ({
  useQuotaDisplay: () => "left",
}));

it.each(["codex", "claude"] as const)(
  "silently hides a failed subscription query on the imported %s login",
  (appId) => {
    quota.mockReturnValue({
      data: { success: false, credentialStatus: "expired", tiers: [] },
      isFetching: false,
    });
    const view = render(
      <SubscriptionQuotaFooter appId={appId} quiet isCurrent inline />,
    );
    expect(quota).toHaveBeenCalledWith(appId, true, true, 5);
    expect(view.container).toBeEmptyDOMElement();
    quota.mockReturnValue({
      data: { success: true, tiers: [] },
      isError: true,
    });
    view.rerender(
      <SubscriptionQuotaFooter appId={appId} quiet isCurrent inline />,
    );
    expect(view.container).toBeEmptyDOMElement();
  },
);

it.each(["codex", "claude"] as const)(
  "only silences default quota failures if the backend recognized an original %s login",
  (appId) => {
    quota.mockReturnValue({
      data: { success: false, error: "quota-error-fixture", tiers: [] },
      isFetching: false,
    });
    const card = (mituanOrigin?: "official_original" | "legacy_mituan") => (
      <ProviderCard
        appId={appId}
        provider={{
          id: "default",
          name: "default",
          settingsConfig: {},
          meta: {
            mituanOrigin,
            usage_script: {
              enabled: true,
              language: "javascript",
              code: "",
              templateType: "official_subscription",
            },
          },
        }}
        isCurrent
        presentation={{ chips: [], buttons: [] }}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onConfigureUsage={vi.fn()}
        onOpenWebsite={vi.fn()}
        onDuplicate={vi.fn()}
      />
    );
    const view = renderWithQueryClient(card());
    expect(view.container).toHaveTextContent("quota-error-fixture");
    view.rerender(card("official_original"));
    expect(view.container).not.toHaveTextContent("quota-error-fixture");
    view.rerender(card("legacy_mituan"));
    expect(view.container).toHaveTextContent("quota-error-fixture");
  },
);
