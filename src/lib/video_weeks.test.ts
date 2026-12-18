import { describe, expect, it } from "vitest";
import type { CanvasVideo, Course } from "./model";
import type { AcademicCalendar } from "./academic_calendar";
import { shouldShowLivePanel } from "./video_courses";
import { formatLiveError } from "./video_live";
import { videoDateHeading, videoWeekResolver } from "./video_weeks";
import { groupSessionsByDate } from "./video_library";

const course = (name: string, start_at?: string, end_at?: string): Pick<Course, "term"> =>
  ({ term: { id: 1, name, start_at, end_at, created_at: undefined, workflow_state: "active" } });
const video = (courseBeginTime: string, weekNumber = 0, alternatives?: CanvasVideo[]) =>
  ({ courseBeginTime, weekNumber, alternatives }) as CanvasVideo;

const fallCalendar: AcademicCalendar = {
  startYear: 2026,
  semesters: [{ slug: "2026-2027-1", name: "秋季学期", firstDay: "2026-09-14", teachingWeeks: 16, examWeeks: 2 }],
  teachingSwaps: [{ date: "2026-09-20", name: "调休上课", followsSemester: "2026-2027-1", followsWeek: 3, followsWeekday: 5 }],
};
const makeup = [video("2026-09-20 08:00", 3), video("2026/09/20 09:00", 3)];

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
  it("infers other weeks offline from the explicit week of a weekday recording alternative", () => {
    const known = video("2026/03/13 08:00:00", 0, [video("2026-03-13 08:00", 3)]);
    const resolve = videoWeekResolver([known], "2025-2026 春");
    expect(resolve(known)).toBe(3);
    expect(resolve(video("2026-03-20 08:00"))).toBe(4);
  });
  it("uses the fetched semester and applies makeup weeks after explicit labels", () => {
    const resolve = videoWeekResolver([], "2026-2027 Fall", fallCalendar);
    expect(resolve(video("2026-09-18 08:00"))).toBe(1);
    expect(resolve(video("2026-10-16 08:00"))).toBe(5);
    expect(resolve(video("2026-09-20 08:00"))).toBe(3);
    expect(resolve(video("2026-09-20 08:00", 4, makeup))).toBe(4);
    expect(resolve(video("2026-09-20 08:00", 0, [video("2026-09-20 08:00", 2)]))).toBe(2);
  });
  it("excludes a known makeup day even when its label agrees with another date", () => {
    const resolve = videoWeekResolver([...makeup, video("2026-09-21 08:00", 4)], "2026-2027 秋", fallCalendar);
    expect(makeup.map(resolve)).toEqual([3, 3]);
    expect(resolve(video("2026-09-18 08:00"))).toBe(1);
    expect(resolve(video("2026-10-16 08:00"))).toBe(5);
  });
  it("keeps isolated weekend makeup labels local even with multiple sections offline", () => {
    for (const recordings of [makeup.slice(0, 1), makeup]) {
      const resolve = videoWeekResolver(recordings, "2026-2027 秋");
      expect(recordings.map(resolve)).toEqual(recordings.map(() => 3));
      expect(resolve(video("2026-09-18 08:00"))).toBeUndefined();
      expect(resolve(video("2026-10-16 08:00"))).toBeUndefined();
      expect(resolve(video(""))).toBeUndefined();
    }
  });
  it("lets two distinct agreeing dates override the official calendar", () => {
    const anchors = [video("2026-09-18 08:00", 3), video("2026-09-25 08:00", 4)];
    const resolve = videoWeekResolver(anchors, "2026-2027 秋", fallCalendar);
    expect(resolve(video("2026-10-16 08:00"))).toBe(7);
    const tied = videoWeekResolver([...anchors, video("2026-09-17", 1), video("2026-09-24", 2)], "2026-2027 秋", fallCalendar);
    expect(tied(video("2026-10-16 08:00"))).toBe(5);
  });
  it("ignores conflicting labels from sections on the same date", () => {
    const disputed = [video("2026-09-18 08:00", 3), video("2026/09/18 09:00", 2), video("2026-09-18 10:00", 3)];
    const resolve = videoWeekResolver(disputed);
    expect(disputed.map(resolve)).toEqual([3, 2, 3]);
    expect(resolve(video("2026-10-16 08:00"))).toBeUndefined();
  });
  it("normalizes a midweek semester start to Monday and respects the semester length", () => {
    const calendar: AcademicCalendar = {
      ...fallCalendar,
      semesters: [
        { slug: "2026-2027-2", name: "春季学期", firstDay: "2027-02-17", teachingWeeks: 24, examWeeks: 2 },
        { slug: "2026-2027-3", name: "夏季学期", firstDay: "2027-07-05" },
      ],
    };
    const spring = videoWeekResolver([], "2026-2027 春", calendar);
    expect(spring(video("2027-02-14"))).toBeUndefined();
    expect(spring(video("2027-02-15"))).toBe(1);
    expect(spring(video("2027-02-22"))).toBe(2);
    expect(spring(video("2027-02-30"))).toBeUndefined();
    expect(spring(video("2027-08-09"))).toBe(26);
    expect(spring(video("2027-08-16"))).toBeUndefined();
    const summer = videoWeekResolver([], "2026-2027 夏", calendar);
    expect(summer(video("2027-07-05"))).toBe(1);
  });
  it("shows only the date and weekday offline without anchors", () => {
    const resolve = videoWeekResolver([], "2026-2027 秋", null);
    expect(videoDateHeading("2026-09-18 周五", [video("2026-09-18")], resolve, 2026))
      .toEqual({ heading: "09-18 周五", date: undefined, fullDate: "2026-09-18 周五" });
    expect(videoDateHeading("2025-12-30 周二", [video("2025-12-30")], resolve, 2026))
      .toEqual({ heading: "2025-12-30 周二", date: undefined, fullDate: "2025-12-30 周二" });
  });
});

