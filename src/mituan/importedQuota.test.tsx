import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import SubscriptionQuotaFooter from "@/components/SubscriptionQuotaFooter";

const quota = vi.hoisted(() => vi.fn());
vi.mock("@/lib/query/subscription", () => ({ useSubscriptionQuota: quota }));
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
