import type { ComponentType } from "react";
import { useMituanAuth } from "./AuthGate";

// The page is delivered separately. Keep the host buildable while it is absent.
const RadarPage = import.meta.glob<ComponentType>("./RadarPage.tsx", {
  import: "RadarPage",
  eager: true,
})["./RadarPage.tsx"];

export function RadarSlot() {
  const auth = useMituanAuth();
  if (auth?.session?.state !== "signed_in") {
    return <p className="p-6 text-sm">连接米团后即可查看雷达。</p>;
  }
  return RadarPage ? (
    <RadarPage />
  ) : (
    <p className="p-6 text-sm">雷达页面尚未接入。</p>
  );
}
