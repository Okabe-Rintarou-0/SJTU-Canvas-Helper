import { invoke } from "@tauri-apps/api/core";

export interface AcademicCalendarSemester {
  slug: string;
  name: string;
  firstDay: string;
  lastDay?: string | null;
  teachingWeeks?: number | null;
  examWeeks?: number | null;
}

export interface AcademicCalendarTeachingSwap {
  date: string;
  name: string;
  followsSemester?: string | null;
  followsWeek?: number | null;
  followsWeekday?: number | null;
  followsDate?: string | null;
}

export interface AcademicCalendarDateRange {
  name: string;
  start: string;
  end: string;
}

export interface AcademicCalendarMakeupWorkday {
  date: string;
  name: string;
  compensates?: string | null;
}

export interface AcademicCalendar {
  startYear: number;
  semesters: AcademicCalendarSemester[];
  teachingSwaps: AcademicCalendarTeachingSwap[];
  holidays?: AcademicCalendarDateRange[];
  makeupWorkdays?: AcademicCalendarMakeupWorkday[];
  specialDates?: AcademicCalendarDateRange[];
}

// Reuse recent results across course changes and let the backend handle longer cache lifetimes.
const memoLifetime = 5 * 60_000;
const calendars = new Map<number, { calendar: AcademicCalendar; expiresAt: number }>();
const pending = new Map<number, Promise<AcademicCalendar | null>>();

export function loadAcademicCalendar(startYear: number): Promise<AcademicCalendar | null> {
  const cached = calendars.get(startYear);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.calendar);
  const inFlight = pending.get(startYear);
  if (inFlight) return inFlight;

  const request = invoke<AcademicCalendar | null>("get_academic_calendar", { startYear })
    .then((calendar) => {
      if (calendar) calendars.set(startYear, { calendar, expiresAt: Date.now() + memoLifetime });
      return calendar;
    })
    .catch(() => null)
    .finally(() => { pending.delete(startYear); });
  pending.set(startYear, request);
  return request;
}
