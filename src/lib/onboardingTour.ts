import { useLayoutEffect, useRef } from "react"; // MITUAN
import type { Settings } from "@/types";

const START_EVENT = "cc-switch:onboarding-tour-start";

// MITUAN: the result page requests the first tour, only About may replay it.
export function startOnboardingTour(mode: "first" | "replay" = "first") {
  window.dispatchEvent(new CustomEvent(START_EVENT, { detail: mode }));
}

/**
 * 教程该不该自动弹出：从没看过，或者只看过还不能选应用和功能的旧教程（`setupTourSeen` 是后加的，
 * 看过旧教程的老用户也要再看一次）。教程结束时两个标记一起写。
 */
export function isTourPending(settings: Settings): boolean {
  return (
    settings.onboardingTourSeen !== true || settings.setupTourSeen !== true
  );
}

/**
 * 自动弹出的教程结束时，要不要把这一版的更新摘要一并记成已看：
 * - 新装用户、从 3.x 升上来的用户（newLayoutNoticeConfirmed 不是 true）：要。
 *   整个 4.x 界面对他们都是新的，教程就是完整介绍，摘要里相对上一个 4.x 版本的改动没意义。
 * - 已经在用 4.x 的老用户：不要。看完教程后接着弹这一版的更新摘要。
 * 必须在教程写入设置之前判断：教程结束时会把 newLayoutNoticeConfirmed 写成 true。
 */
export function tourReplacesWhatsNew(settings: Settings): boolean {
  return settings.newLayoutNoticeConfirmed !== true;
}

// MITUAN: subscribe before the parent login gate runs its post-commit effect.
export function useOnboardingTourRequest(onRequest: (replay: boolean) => void) {
  const ref = useRef(onRequest);
  ref.current = onRequest;
  useLayoutEffect(() => {
    const handler = (event: Event) =>
      ref.current((event as CustomEvent).detail === "replay");
    window.addEventListener(START_EVENT, handler);
    return () => window.removeEventListener(START_EVENT, handler);
  }, []);
}
