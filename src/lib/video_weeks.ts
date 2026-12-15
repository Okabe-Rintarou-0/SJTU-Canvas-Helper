import type { CanvasVideo } from "./model";
import { standardVideoTerm } from "./video_courses";

// 教务处历年校历（本科标准学期） https://jwc.sjtu.edu.cn/jxxl/lnxl.htm
// 2021 秋、2022 春按学校校历调整及寒假通知，2022 秋按新生入学须知（9 月 13 日为第 1 周周二）。
// 夏季学期以教务处当年通知为准。
// 2022 https://www.jwc.sjtu.edu.cn/info/1222/11754.htm
// 2023 https://www.jwc.sjtu.edu.cn/info/1257/12190.htm
// 2024 https://jwc.sjtu.edu.cn/info/1257/112761.htm
// 2025 https://jwc.sjtu.edu.cn/info/1257/118901.htm
// 2026 https://jwc.sjtu.edu.cn/info/1222/125311.htm
const firstMondays: Record<string, string> = {
  "2021-2022 秋": "2021-09-13", "2021-2022 春": "2022-02-14", "2021-2022 夏": "2022-06-20",
  "2022-2023 秋": "2022-09-12", "2022-2023 春": "2023-02-13", "2022-2023 夏": "2023-06-19",
  "2023-2024 秋": "2023-09-11", "2023-2024 春": "2024-02-19", "2023-2024 夏": "2024-06-24",
  "2024-2025 秋": "2024-09-16", "2024-2025 春": "2025-02-17", "2024-2025 夏": "2025-06-23",
  "2025-2026 秋": "2025-09-15", "2025-2026 春": "2026-03-02", "2025-2026 夏": "2026-07-06",
};
const day = 86_400_000;
const week = 7 * day;
const positiveWeek = (n: number) => Number.isInteger(n) && n > 0;
const variants = (video: CanvasVideo) => [video, ...(video.alternatives ?? [])];

function recordingDate(value: string) {
  const date = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]|$)/.exec(value);
  if (!date) return NaN;
  const [, year, month, number] = date;
  const time = Date.UTC(+year, +month - 1, +number);
  return new Date(time).getUTCDate() === +number && new Date(time).getUTCMonth() === +month - 1 ? time : NaN;
}

export function videoWeekResolver(videos: CanvasVideo[], termName = "") {
  const anchors = new Map<number, number>();
  for (const video of videos) {
    const anchor = variants(video).find((candidate) => positiveWeek(candidate.weekNumber) && candidate.weekNumber <= 24 && Number.isFinite(recordingDate(candidate.courseBeginTime)));
    if (!anchor) continue;
    const date = recordingDate(anchor.courseBeginTime);
    const monday = date - ((new Date(date).getUTCDay() + 6) % 7) * day - (anchor.weekNumber - 1) * week;
    anchors.set(monday, (anchors.get(monday) ?? 0) + 1);
  }
  const ranked = [...anchors].sort((a, b) => b[1] - a[1]);
  const first = ranked[0] && ranked[0][1] !== ranked[1]?.[1] ? ranked[0][0] : recordingDate(firstMondays[standardVideoTerm(termName)?.name ?? ""] ?? "");
  return (video: CanvasVideo): number | undefined => {
    const known = variants(video).find((candidate) => positiveWeek(candidate.weekNumber));
    if (known) return known.weekNumber;
    const inferred = Math.floor((recordingDate(video.courseBeginTime) - first) / week) + 1;
    if (inferred >= 1 && inferred <= 24) return inferred;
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
