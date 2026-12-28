import { useState } from "react";
import { OnboardingTour, type TourPage } from "@/components/OnboardingTour";
import { useOnboardingTourRequest } from "@/lib/onboardingTour";
import { claimTour } from "@/mituan/onboarding"; // MITUAN

interface FirstRunNoticeDialogProps {
  /** 手动重看前把界面切到供应商页：要圈的侧栏、按钮、卡片都在这一页上 */
  onBeforeOpen?: () => void;
  onSetupPreview?: (preview: import("@/lib/initialSetup").SetupChoices | null) => void; // MITUAN: accept upstream callers, never preview a setup list.
  disabledFeatures?: string[]; // MITUAN
  /** MITUAN: 仅应用和用量步骤需要切换页面。 */
  onNavigatePage?: (page: TourPage) => void;
}

// MITUAN: a settings read must never start a tour or mark any announcement read.
export function FirstRunNoticeDialog({
  disabledFeatures, // MITUAN
  onBeforeOpen,
  onNavigatePage,
}: FirstRunNoticeDialogProps = {}) {
  const [open, setOpen] = useState(false);

  useOnboardingTourRequest((replay) => {
    if (open || !claimTour(replay)) return;
    onBeforeOpen?.();
    setOpen(true);
  });

  return (
    <OnboardingTour
      disabledFeatures={disabledFeatures} // MITUAN
      open={open}
      onClose={() => setOpen(false)}
      onNavigatePage={onNavigatePage}
    />
  );
}
