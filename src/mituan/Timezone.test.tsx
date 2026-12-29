import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AccountSignedInView } from "./AccountSignedInView";
import { formatLocalDate, formatResetTime } from "./errors";
import { LedgerView } from "./LedgerView";
import { poolQuotaLine } from "./poolQuota";
import { RadarCardShell } from "./RadarCardShell";
import { RadarIqView } from "./RadarIqView";
import {
  buildRecent24hCurveAxis,
  buildResetCalendar,
  computeHourlyDistribution,
  describeResetWaitDetail,
  formatLocalFullDateTime,
  formatLocalHourMinute,
  formatLocalHumanTime,
  formatLocalMonthDay,
  formatLocalStamp,
  getTimeZoneLabel,
  localDayKey,
  parseRadarIq,
  parseRadarReset,
  summarizeResetForecast,
} from "./radarModel";
import { RadarResetView } from "./RadarResetView";
import { setTimeZoneResolverForTest } from "./timezone";
import type { Bill, Pool } from "./types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(async () => "1.0.8"),
}));

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

afterEach(() => {
  cleanup();
  setTimeZoneResolverForTest(null);
});

/**
 * 选取东八区与美西不在同一自然日的时间点：
 * 2026-12-28 02:30:00 Asia/Shanghai (+08:00)
 * = 2026-12-27 18:30:00 UTC
 * = 2026-12-27 10:30:00 America/Los_Angeles (-08:00)
 */
const CROSS_DAY_TS = Date.UTC(2026, 11, 27, 18, 30, 0) / 1000;
const NOW_BEFORE_CROSS_DAY = CROSS_DAY_TS - 3600; // 1 小时前

describe("本机时区显示与东八区兼容（Timezone）", () => {
  it("时区标签函数：偏移 +8 小时（Asia/Shanghai、Asia/Taipei）返回“北京时间”，其他时区返回“本地时间”", () => {
    setTimeZoneResolverForTest(() => "Asia/Shanghai");
    expect(getTimeZoneLabel()).toBe("北京时间");

    setTimeZoneResolverForTest(() => "Asia/Taipei");
    expect(getTimeZoneLabel()).toBe("北京时间");

    setTimeZoneResolverForTest(() => "America/Los_Angeles");
    expect(getTimeZoneLabel()).toBe("本地时间");

    setTimeZoneResolverForTest(() => "UTC");
    expect(getTimeZoneLabel()).toBe("本地时间");
  });

  it("跨自然日时间点在 Asia/Shanghai 与 America/Los_Angeles 下：日期、重置时间、卡片悬停、雷达日历与小时分布均按本机时区切换", () => {
    // 构造 12 条均落在不同小时、其中最高频（5 次）都在 CROSS_DAY_TS 同一小时（东八区 02 点，美西前一天 10 点）的样本
    const coverageStart = 1_796_083_200; // 2026-12-01 00:00:00 UTC
    const resetTimes = [
      CROSS_DAY_TS,
      CROSS_DAY_TS - 86_400,
      CROSS_DAY_TS - 2 * 86_400,
      CROSS_DAY_TS - 3 * 86_400,
      CROSS_DAY_TS - 4 * 86_400,
      CROSS_DAY_TS + 3600,
      CROSS_DAY_TS + 2 * 3600,
      CROSS_DAY_TS + 3 * 3600,
      CROSS_DAY_TS + 4 * 3600,
      CROSS_DAY_TS + 5 * 3600,
    ];

    const resetFixture = parseRadarReset({
      updated_at: NOW_BEFORE_CROSS_DAY,
      last_reset_at: CROSS_DAY_TS - 86_400,
      waiting_days: 1.0,
      pace_days: 7.2,
      probabilities: {
        rounded_24h: 35,
        rounded_48h: 62,
        range_24h: { lower: 0.25, upper: 0.45 },
        range_48h: { lower: 0.5, upper: 0.72 },
        commitment_floor_percent: 93,
      },
      wait_comparison: {
        sample: 4,
        median_days: 7.4,
        mean_days: 7.3,
        longest_days: 13.3,
        shorter_share: 0.25,
      },
      history: {
        coverage_start: coverageStart,
        global: 7,
        banked: 3,
        times: resetTimes,
      },
      alert: {
        kind: "watch",
        state: "active",
        summary: "Reset before 18:30 UTC",
        localized_summary: null,
        translation_status: "none",
        url: "https://x.com/thsottiaux/status/1",
        window: {
          start_at: CROSS_DAY_TS - 7200,
          end_at: CROSS_DAY_TS,
        },
      },
    })!;

    const poolFixture: Pool = {
      plan_id: "17",
      pool_type: "gpt",
      authorized: true,
      title: "GPT",
      status: "active",
      total_quota: 1_000_000,
      used_quota: 250_000,
      remaining_quota: 750_000,
      reset_at: CROSS_DAY_TS,
      allowed_models: ["gpt-5.4"],
      quota_per_unit: 500_000,
      quota_display_type: "USD",
    };

    // ── 1) Asia/Shanghai：与原有东八区输出一字不差 ──
    setTimeZoneResolverForTest(() => "Asia/Shanghai");
    expect(formatLocalDate(CROSS_DAY_TS)).toBe("2026/12/28");
    expect(formatResetTime(CROSS_DAY_TS)).toBe("12/28 02:30");
    expect(formatLocalFullDateTime(CROSS_DAY_TS)).toBe("2026-12-28 02:30:00");
    expect(formatLocalHumanTime(CROSS_DAY_TS)).toBe("12 月 28 日 02:30");
    expect(formatLocalStamp(CROSS_DAY_TS)).toBe("12-28 02:30");
    expect(formatLocalHourMinute(CROSS_DAY_TS)).toBe("02:30");
    expect(formatLocalMonthDay(CROSS_DAY_TS)).toBe("12/28");
    expect(localDayKey(CROSS_DAY_TS)).toBe("2026-12-28");

    const cnQuotaLine = poolQuotaLine(
      {
        planName: "GPT",
        isValid: true,
        used: 250_000,
        total: 1_000_000,
        remaining: 750_000,
        extra: JSON.stringify({
          quota_per_unit: 500_000,
          quota_display_type: "USD",
          reset_at: CROSS_DAY_TS,
        }),
      },
      { now: NOW_BEFORE_CROSS_DAY * 1000 },
    );
    expect(cnQuotaLine.detail).toContain("12/28 02:30");

    const cnSummary = summarizeResetForecast(
      resetFixture,
      NOW_BEFORE_CROSS_DAY,
    );
    expect(cnSummary.headline).toBe(
      "Tibo 承诺重置 · 北京时间 12 月 28 日 02:30 前",
    );
    expect(describeResetWaitDetail(resetFixture).lastResetText).toBe(
      "北京时间 12 月 27 日 02:30",
    );

    const cnHourly = computeHourlyDistribution(resetTimes, coverageStart);
    expect(cnHourly.hours[2]).toBe(5);
    expect(cnHourly.hours[10]).toBe(0);
    expect(cnHourly.peakHours).toEqual([2]);

    const cnCal = buildResetCalendar(resetFixture.history!, CROSS_DAY_TS);
    const cnDec = cnCal.months.find((m) => m.key === "2026-12")!;
    expect(
      cnDec.days.find((d) => d.dateKey === "2026-12-28")?.events,
    ).toHaveLength(6);

    const cnCurve = buildRecent24hCurveAxis(
      [
        { at: CROSS_DAY_TS - 3 * 3600, tok_s: 42 }, // 12/27 23:30 北京时间
        { at: CROSS_DAY_TS, tok_s: 45 }, // 12/28 02:30 北京时间（跨日）
      ],
      CROSS_DAY_TS,
    );
    expect(cnCurve.points[1].isDayChange).toBe(true);
    expect(cnCurve.points[1].tooltipHeading).toBe("北京时间 12-28 02:30");

    const cnView = render(
      <QueryClientProvider client={makeQueryClient()}>
        <TooltipProvider>
          <RadarResetView
            compact={false}
            resetState={{
              loading: false,
              error: null,
              snapshot: {
                data: resetFixture,
                fetchedAt: NOW_BEFORE_CROSS_DAY,
                stale: false,
              },
            }}
            onRetry={() => {}}
            nowSeconds={NOW_BEFORE_CROSS_DAY}
            sharedRelativeUpdate={null}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(cnView.container).toHaveTextContent(
      "截止时间：北京时间 12 月 28 日 02:30",
    );
    expect(cnView.container).toHaveTextContent("出现最多的北京时间时段：02:00");
    expect(cnView.container).not.toHaveTextContent("本地时间");
    cnView.unmount();

    // ── 2) America/Los_Angeles：同一时间戳落在前一天 12/27 10:30，文字全部变为“本地时间” ──
    setTimeZoneResolverForTest(() => "America/Los_Angeles");
    expect(formatLocalDate(CROSS_DAY_TS)).toBe("2026/12/27");
    expect(formatResetTime(CROSS_DAY_TS)).toBe("12/27 10:30");
    expect(formatLocalFullDateTime(CROSS_DAY_TS)).toBe("2026-12-27 10:30:00");
    expect(formatLocalHumanTime(CROSS_DAY_TS)).toBe("12 月 27 日 10:30");
    expect(formatLocalStamp(CROSS_DAY_TS)).toBe("12-27 10:30");
    expect(formatLocalHourMinute(CROSS_DAY_TS)).toBe("10:30");
    expect(formatLocalMonthDay(CROSS_DAY_TS)).toBe("12/27");
    expect(localDayKey(CROSS_DAY_TS)).toBe("2026-12-27");

    const laQuotaLine = poolQuotaLine(
      {
        planName: "GPT",
        isValid: true,
        used: 250_000,
        total: 1_000_000,
        remaining: 750_000,
        extra: JSON.stringify({
          quota_per_unit: 500_000,
          quota_display_type: "USD",
          reset_at: CROSS_DAY_TS,
        }),
      },
      { now: NOW_BEFORE_CROSS_DAY * 1000 },
    );
    expect(laQuotaLine.detail).toContain("12/27 10:30");

    const laSummary = summarizeResetForecast(
      resetFixture,
      NOW_BEFORE_CROSS_DAY,
    );
    expect(laSummary.headline).toBe(
      "Tibo 承诺重置 · 本地时间 12 月 27 日 10:30 前",
    );
    expect(describeResetWaitDetail(resetFixture).lastResetText).toBe(
      "本地时间 12 月 26 日 10:30",
    );

    const laHourly = computeHourlyDistribution(resetTimes, coverageStart);
    expect(laHourly.hours[2]).toBe(0);
    expect(laHourly.hours[10]).toBe(5);
    expect(laHourly.peakHours).toEqual([10]);

    const laCal = buildResetCalendar(resetFixture.history!, CROSS_DAY_TS);
    const laDec = laCal.months.find((m) => m.key === "2026-12")!;
    // 在美西时区下，2026-12-28 02:30 北京时间的记录全部归入 2026-12-27 日历格
    expect(
      laDec.days.find((d) => d.dateKey === "2026-12-28")?.events ?? [],
    ).toHaveLength(0);
    expect(
      laDec.days.find((d) => d.dateKey === "2026-12-27")?.events,
    ).toHaveLength(6);

    const laCurve = buildRecent24hCurveAxis(
      [
        { at: CROSS_DAY_TS - 3 * 3600, tok_s: 42 }, // 12/27 07:30 美西时间
        { at: CROSS_DAY_TS, tok_s: 45 }, // 12/27 10:30 美西时间（同一天，不跨日）
      ],
      CROSS_DAY_TS,
    );
    expect(laCurve.points[1].isDayChange).toBe(false);
    expect(laCurve.points[1].tooltipHeading).toBe("本地时间 12-27 10:30");

    const iqFixture = parseRadarIq({
      round: {
        id: "round-tz",
        state: "published",
        total: 10,
        answered: 10,
        graded: 10,
        current_id: null,
        started_at: CROSS_DAY_TS - 3600,
        completed_at: CROSS_DAY_TS,
      },
      score_max: 150,
      models: [
        {
          id: "gpt-5.4",
          name: "GPT-5.4",
          efforts: ["high"],
        },
      ],
      rows: [
        {
          model: "gpt-5.4",
          effort: "high",
          total: 120,
          combined: 72,
          pompeii: 98,
          pelican: 96,
          candy: true,
          cost_usd: 0.4,
          minutes: 8,
        },
      ],
      trend: [],
    })!;

    const laView = render(
      <QueryClientProvider client={makeQueryClient()}>
        <TooltipProvider>
          <div data-testid="la-account">
            <AccountSignedInView
              username="member"
              pools={[poolFixture]}
              busy={false}
              error={null}
              notice=""
              onSyncAllCards={() => {}}
              onApplyDefaults={() => {}}
              onReload={() => {}}
              onOpenLogout={() => {}}
            />
          </div>
          <div data-testid="la-reset">
            <RadarResetView
              compact={false}
              resetState={{
                loading: false,
                error: null,
                snapshot: {
                  data: resetFixture,
                  fetchedAt: NOW_BEFORE_CROSS_DAY,
                  stale: false,
                },
              }}
              onRetry={() => {}}
              nowSeconds={NOW_BEFORE_CROSS_DAY}
              sharedRelativeUpdate={null}
            />
          </div>
          <div data-testid="la-iq">
            <RadarIqView
              allowedModels={new Set(["gpt-5.4"])}
              iqState={{
                loading: false,
                error: null,
                snapshot: {
                  data: iqFixture,
                  fetchedAt: NOW_BEFORE_CROSS_DAY,
                  stale: false,
                },
              }}
              onRetry={() => {}}
              nowSeconds={NOW_BEFORE_CROSS_DAY}
              sharedRelativeUpdate={null}
            />
          </div>
          <div data-testid="la-stale-shell">
            <RadarCardShell
              title="旧数据测试"
              fetchedAt={CROSS_DAY_TS}
              stale
              nowSeconds={CROSS_DAY_TS}
            >
              <div>正文</div>
            </RadarCardShell>
          </div>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(within(screen.getByTestId("la-account")).getByText(/12\/27 10:30/)).toBeInTheDocument();
    const laResetEl = screen.getByTestId("la-reset");
    expect(laResetEl).toHaveTextContent("截止时间：本地时间 12 月 27 日 10:30");
    expect(laResetEl).toHaveTextContent("出现最多的本地时间时段：10:00");
    expect(
      within(laResetEl).getByRole("img", {
        name: "按本地时间分小时重置次数分布，样本 10 次",
      }),
    ).toBeInTheDocument();
    expect(laResetEl).not.toHaveTextContent("北京时间");

    const laIqEl = screen.getByTestId("la-iq");
    expect(laIqEl).toHaveTextContent("完成于本地时间 12-27 10:30");
    expect(laIqEl).not.toHaveTextContent("北京时间");
    laView.unmount();
  });

  it("LedgerView 的“按天（北京时间）”与“日期（北京时间）”保持网关北京时间分桶不变，而号池重置时间跟随本机时区", () => {
    setTimeZoneResolverForTest(() => "America/Los_Angeles");

    // 网关按北京时间 2026-12-28 00:00:00 (+08:00) 分桶 = 2026-12-27 16:00:00 UTC
    // 若误用美西时区会退到 2026/12/27；保持固定北京时间后仍显示 2026/12/28
    const beijingMidnightDec28 = Date.UTC(2026, 11, 27, 16, 0, 0) / 1000;
    const pool: Pool = {
      plan_id: "17",
      pool_type: "gpt",
      authorized: true,
      title: "GPT",
      status: "active",
      total_quota: 1_000_000,
      used_quota: 200_000,
      remaining_quota: 800_000,
      reset_at: CROSS_DAY_TS,
      allowed_models: ["gpt-5.4"],
      quota_per_unit: 500_000,
      quota_display_type: "USD",
    };
    const bill: Bill = {
      total_quota: 1_000_000,
      used_quota: 200_000,
      models: [{ model: "gpt-5.4", count: 3, quota: 200_000 }],
      days: [{ start: beijingMidnightDec28, quota: 200_000 }],
    };

    render(
      <LedgerView
        session={{ state: "signed_in", username: "member" }}
        pools={[pool]}
        hasCachedPools
        bills={{ "17": bill }}
        billErrors={{}}
        busy={false}
        error={null}
        onReload={() => {}}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "按天（北京时间）" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "日期（北京时间）" }),
    ).toBeInTheDocument();
    expect(screen.getByText("2026/12/28")).toBeInTheDocument();
    // 顶部总额卡片里的下次重置时刻跟随本机时区（美西 12/27 10:30）
    expect(screen.getAllByText(/12\/27 10:30 重置/).length).toBeGreaterThan(0);
  });
});
