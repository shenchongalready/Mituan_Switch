import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Sidebar } from "@/components/shell/Sidebar";
import { DEFAULT_VISIBLE_APPS } from "@/config/appConfig";
import { parseView } from "@/lib/navigation";
import { createTestQueryClient } from "../../tests/utils/testQueryClient";
import { RadarSlot } from "./RadarSlot";

vi.mock("./AuthGate", () => ({
  useMituanAuth: () => ({ session: { state: "offline" } }),
}));
vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => ({ hasUpdate: false, updateInfo: null }),
}));
vi.mock("@/hooks/useSidebarStatus", () => ({
  useSidebarStatus: () => ({
    appStatus: () => ({ mode: "direct", alert: false }),
    todayCost: 0,
    todayTokens: 0,
    todayRequests: 0,
    todayHitRate: 0,
    authNeedsAttention: false,
  }),
}));

it("opens the persistent radar view between the account and usage entries", () => {
  const client = createTestQueryClient();
  client.setQueryDefaults(["settings"], { staleTime: Infinity });
  client.setQueryData(["settings"], {});
  const select = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <Sidebar
        activeApp="claude"
        view="providers"
        visibleApps={DEFAULT_VISIBLE_APPS}
        settingsSection="general"
        onSelectApp={vi.fn()}
        onSelectPage={select}
        onSelectSettingsSection={vi.fn()}
        onExitSettings={vi.fn()}
      />
    </QueryClientProvider>,
  );
  const entries = screen.getAllByRole("button");
  const button = screen.getByRole("button", { name: "雷达" });
  const i = entries.indexOf(button);
  expect(entries[i - 1]).toHaveTextContent("米团账号");
  expect(entries[i + 1]).toHaveTextContent(/nav.usage|用量统计|Usage/);
  fireEvent.click(button);
  expect(select).toHaveBeenCalledWith("radar");
  expect(parseView("radar")).toBe("radar");
});

it("keeps the data page unmounted when the session is offline", () => {
  render(<RadarSlot />);
  expect(screen.getByText("连接米团后即可查看雷达。")).toBeInTheDocument();
});
