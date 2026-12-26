import { TOUR_STEPS, type TourAnchor } from "@/components/OnboardingTour";

type TourTarget = (typeof TOUR_STEPS)[number]["targets"][number];

export const MANAGED_CARD_EDIT_REASON = "请从米团账号刷新卡片";

// Keep the Mituan instructions next to the account flow. Unchanged steps and
// navigation labels still come from the active upstream language.
export const mituanTour = {
  welcome:
    "登录后，Mituan Switch 会为检测到的工具自动添加可用号池的卡片。用一分钟看看常用功能在哪里。",
  apps: "侧栏按厂商分组。点一个工具，右侧就会显示它的卡片。找不到工具时，可到「应用」查看。",
  cardsTitle: "切换与管理卡片",
  cards:
    "每张米团卡片对应一个号池。有「切换」按钮时，点它写入配置，重开工具后生效。可同时接入多家供应商的工具，还要在工具里选择模型。",
  synced: "米团卡片由账号同步，不能手动编辑。",
  noMituanCards:
    "当前工具还没有米团卡片，这里显示的是预置的官方或原有卡片。装好工具后，到「米团账号」点「同步全部卡片」，米团卡片就会出现在这里，切换后重开工具生效。",
  empty:
    "当前工具还没有卡片。装好工具后，到「米团账号」点「同步全部卡片」，米团卡片就会出现在这里。",
  add: "米团卡片会自动生成，不用手动添加。想接入自己的服务商，点「添加供应商」，按提示填写名称、请求地址等信息。",
  minimax:
    "用 MiniMax 池时，Codex 和 Claude Desktop 用路由或聚合，Antigravity 用直连，Grok Build 需手动开启路由、选择 MiniMax 卡片并重开工具。",
  accountTitle: "米团账号",
  account:
    "在这里查看各号池的剩余额度。号池或模型有变化时，点「同步全部卡片」，不会切换你正在用的卡片。",
  radarTitle: "雷达",
  radar: "在这里查看各模型的评测、速度、推理档位和提速情况，以及额度重置预告。",
  settingsTitle: "设置",
  settings:
    "在「设置 → 关于」可以检查更新，开启或关闭「自动下载更新」，也可以点「使用教程」重看这份引导。",
};

export function hasMituanCardOnPage(): boolean {
  if (typeof document === "undefined") return false;
  const cards = document.querySelectorAll<HTMLElement>(
    '[data-tour="provider-card"]',
  );
  for (const card of cards) {
    const srOnly = card.querySelectorAll(".sr-only");
    for (const node of srOnly) {
      if (node.textContent === MANAGED_CARD_EDIT_REASON) return true;
    }
  }
  return false;
}

// 在 src/mituan/ 内就地改写步骤表，避免改动 OnboardingTour.tsx 与 ProviderCard.tsx 增加上游合并触点；
// 卡片是否为米团受管卡依赖 protectCard 注入、经 DisabledReason 渲染进 .sr-only 的不可编辑提示（MANAGED_CARD_EDIT_REASON）。
function configureProvidersTourStep(): void {
  const step = TOUR_STEPS.find((item) => item.id === "providers");
  if (!step) return;

  const managedTarget: TourTarget = { groups: [] };
  Object.defineProperty(managedTarget, "groups", {
    enumerable: true,
    configurable: true,
    get(): TourAnchor[][] {
      return hasMituanCardOnPage() ? [["provider-card"]] : [];
    },
  });

  step.targets = [
    managedTarget,
    {
      groups: [["provider-card"]],
      bodyKeys: ["mituanTour.noMituanCards"],
      calloutKey: null,
    },
    {
      groups: [["provider-empty"]],
      bodyKeys: ["mituanTour.empty"],
      calloutKey: null,
    },
  ];
}

configureProvidersTourStep();

const seenKey = "mituan.onboarding.seen";
let seenInMemory = false;

// Claim the automatic display only after the unlocked host receives it. Skips,
// interruptions and repeated requests must not bring it back on the next login.
export function claimTour(replay: boolean): boolean {
  configureProvidersTourStep();
  try {
    if (!replay && (seenInMemory || localStorage.getItem(seenKey) === "1"))
      return false;
    localStorage.setItem(seenKey, "1");
  } catch {
    if (!replay && seenInMemory) return false;
    seenInMemory = true;
  }
  return true;
}

export function resetOnboardingSeenForTest(): void {
  seenInMemory = false;
}
