import { describe, expect, it } from "vitest";
import type { CanvasVideo, Course } from "./model";
import { shouldShowLivePanel } from "./video_courses";
import { formatLiveError } from "./video_live";
import { videoDateHeading, videoWeekResolver } from "./video_weeks";
import { groupSessionsByDate } from "./video_library";

const course = (name: string, start_at?: string, end_at?: string): Pick<Course, "term"> =>
  ({ term: { id: 1, name, start_at, end_at, created_at: undefined, workflow_state: "active" } });
const video = (courseBeginTime: string, weekNumber = 0, alternatives?: CanvasVideo[]) =>
  ({ courseBeginTime, weekNumber, alternatives }) as CanvasVideo;

describe("standard-term live availability", () => {
  const now = Date.parse("2026-06-15T12:00:00+08:00");
  it("uses course bounds, borrows matching term bounds, and keeps missing bounds open", () => {
    const summer = course("2025-2026 第三学期", "2026-07-06T00:00:00+08:00");
    expect(shouldShowLivePanel(course("2025-2026 夏"), [summer], now)).toBe(false);
    expect(shouldShowLivePanel(summer, [], now)).toBe(false);
    expect(shouldShowLivePanel(course("2025-2026 春", "invalid", "2026-07-02T00:00:00+08:00"), [], now)).toBe(true);
    expect(shouldShowLivePanel(course("2023-2024 秋"), [], now)).toBe(false);
  });
  it("uses inclusive Shanghai dates and keeps non-standard terms visible", () => {
    expect(shouldShowLivePanel(course("2025-2026 秋"), [], Date.parse("2026-02-20T15:59:59Z"))).toBe(true);
    expect(shouldShowLivePanel(course("2025-2026 秋"), [], Date.parse("2026-02-20T16:00:00Z"))).toBe(false);
    expect(shouldShowLivePanel(course("2025-2026 春"), [], now)).toBe(true);
    expect(shouldShowLivePanel(course("2025-2026 夏"), [], now)).toBe(true);
    expect(shouldShowLivePanel(course("2023-2025 秋"), [], now)).toBe(true);
    expect(shouldShowLivePanel(course(""), [], now)).toBe(true);
  });
  it("formats service empty states and removes duplicated transport prefixes", () => {
    for (const message of ["当前课程暂未安排直录播", "Teaching class id is missing", "当前课程没有可用的直播来源"]) {
      expect(formatLiveError(new Error("Failed to download video " + message + "。"))).toEqual({ empty: true, reason: "当前课程暂未安排直录播。" });
    }
    expect(formatLiveError("Error: Failed to download video 请求超时。。")).toEqual({ empty: false, reason: "请求超时" });
  });
});

describe("recording week inference", () => {
  it("groups every weekday in compact form and retains the full date for mixed weeks", () => {
    const sessions = Array.from({ length: 7 }, (_, index) => ({
      session: { id: String(index), title: "", videos: [video(`2026-05-${11 + index} 08:00`, 12)] },
    }));
    expect(groupSessionsByDate(sessions).map(({ title }) => title.split(" ")[1]))
      .toEqual(["周日", "周六", "周五", "周四", "周三", "周二", "周一"]);
    const thursday = [sessions[3].session.videos[0], video("2026-05-14 08:55", 13)];
    expect(videoDateHeading("2026-05-14 周四", thursday, videoWeekResolver(thursday), 2026))
      .toEqual({ heading: "第12/13周 周四", date: "05-14", fullDate: "2026-05-14 周四" });
  });
  it("uses explicit alternatives first and infers across the rest of a mixed course", () => {
    const known = video("2026/03/13 08:00:00", 0, [video("2026-03-13 08:00", 3)]);
    const resolve = videoWeekResolver([known], "2025-2026 春");
    expect(resolve(known)).toBe(3);
    expect(resolve(video("2026-03-20 08:00"))).toBe(4);
  });
  it("uses official historical Mondays and provides a date-only heading for unknown weeks", () => {
    expect(videoWeekResolver([], "2024-2025 Fall")(video("2024-09-16 12:00"))).toBe(1);
    expect(videoWeekResolver([], "2024-2025 春")(video("2025-03-03 12:00"))).toBe(3);
    expect(videoWeekResolver([], "2025-2026 夏")(video("2026-07-06 12:00"))).toBe(1);
    expect(videoWeekResolver([], "2025-2026 夏")(video("2026-06-29 12:00"))).toBeUndefined();
    expect(videoWeekResolver([], "2025-2026 春")(video("2026-02-30 12:00"))).toBeUndefined();
    expect(videoDateHeading("2025-12-30 周二", [video("2025-12-30")], videoWeekResolver([], "短课")))
      .toEqual({ heading: "2025-12-30 周二", date: undefined, fullDate: "2025-12-30 周二" });
  });
});

