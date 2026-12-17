import type { CanvasVideo } from "./model";
import type { AcademicCalendar } from "./academic_calendar";
import { standardVideoTerm } from "./video_courses";

const day = 86_400_000;
const week = 7 * day;
const positiveWeek = (n: number | null | undefined): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;
const variants = (video: CanvasVideo) => [video, ...(video.alternatives ?? [])];
const utcWeekday = (date: number) => new Date(date).getUTCDay();
const mondayOf = (date: number) => date - ((utcWeekday(date) + 6) % 7) * day;

function recordingDate(value: string) {
  const date = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]|$)/.exec(value);
  if (!date) return NaN;
  const [, year, month, number] = date;
  const time = Date.UTC(+year, +month - 1, +number);
  return new Date(time).getUTCDate() === +number && new Date(time).getUTCMonth() === +month - 1 ? time : NaN;
}

export function videoWeekResolver(videos: CanvasVideo[], termName = "", calendar?: AcademicCalendar | null) {
  const term = standardVideoTerm(termName);
  const suffix = term?.season === "秋" ? 1 : term?.season === "春" ? 2 : 3;
  const slug = term && `${term.startYear}-${term.endYear}-${suffix}`;
  const semester = calendar?.semesters.find((entry) => entry.slug === slug);
  const firstDay = semester ? recordingDate(semester.firstDay) : NaN;
  const officialMonday = Number.isFinite(firstDay) ? mondayOf(firstDay) : undefined;
  const maxWeeks = Math.max(24, (semester?.teachingWeeks ?? 0) + (semester?.examWeeks ?? 0));
  const swapDates = new Set<number>();
  const swapWeeks = new Map<number, number>();
  for (const swap of calendar?.teachingSwaps ?? []) {
    const date = recordingDate(swap.date);
    if (!Number.isFinite(date)) continue;
    swapDates.add(date);
    if (slug && swap.followsSemester === slug && positiveWeek(swap.followsWeek)) {
      swapWeeks.set(date, swap.followsWeek);
    }
  }

  // Each date contributes one vote. Conflicting labels on that date invalidate its vote.
  const dateVotes = new Map<number, number | null>();
  for (const video of videos) {
    for (const { weekNumber, courseBeginTime } of variants(video)) {
      if (!positiveWeek(weekNumber)) continue;
      const date = recordingDate(courseBeginTime);
      if (!Number.isFinite(date) || swapDates.has(date)) continue;
      const previous = dateVotes.get(date);
      dateVotes.set(date, previous === undefined || previous === weekNumber ? weekNumber : null);
    }
  }
  const anchors = new Map<number, number>();
  let hasWeekdayVote = false;
  for (const [date, weekNumber] of dateVotes) {
    if (weekNumber === null || weekNumber > maxWeeks) continue;
    const weekday = utcWeekday(date);
    if (weekday !== 0 && weekday !== 6) hasWeekdayVote = true;
    const monday = mondayOf(date) - (weekNumber - 1) * week;
    anchors.set(monday, (anchors.get(monday) ?? 0) + 1);
  }
  const [winner, runnerUp] = [...anchors].sort((a, b) => b[1] - a[1]);
  const minVotes = officialMonday !== undefined || !hasWeekdayVote ? 2 : 1;
  const first = winner && winner[1] >= minVotes && winner[1] > (runnerUp?.[1] ?? 0) ? winner[0] : officialMonday;
  return (video: CanvasVideo): number | undefined => {
    const known = variants(video).find((candidate) => positiveWeek(candidate.weekNumber));
    if (known) return known.weekNumber;
    const date = recordingDate(video.courseBeginTime);
    const swapped = swapWeeks.get(date);
    if (swapped !== undefined) return swapped;
    if (first === undefined) return;
    const inferred = Math.floor((date - first) / week) + 1;
    if (inferred >= 1 && inferred <= maxWeeks) return inferred;
  };
}

export function videoDateHeading(title: string, videos: CanvasVideo[], resolveWeek: ReturnType<typeof videoWeekResolver>, courseYear?: number) {
  const weeks = [...new Set(videos.map(resolveWeek).filter((value) => value !== undefined))].sort((a, b) => a - b);
  const match = /^(\d{4})-(\d{2}-\d{2}) (周[日一二三四五六])$/.exec(title);
  if (!match) return { heading: title, date: undefined, fullDate: title };
  const [, year, day, weekday] = match;
  const date = +year === new Date().getFullYear() || +year === courseYear ? day : `${year}-${day}`;
  const heading = weeks.length ? `第${weeks.join("/")}周` : date;
  return { heading: `${heading} ${weekday}`, date: weeks.length ? date : undefined, fullDate: title };
}

export function videoTermYear(termName = "") {
  const term = standardVideoTerm(termName);
  return term?.season === "秋" ? term.startYear : term?.endYear;
}
