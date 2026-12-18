import { translateCourseTermSeasons } from "./course_terms";
import type { CanvasVideo, Course } from "./model";
import { recordingMaterialAvailability } from "./video_library";
import { videoErrorMessage } from "./video_errors";

export interface VideoCourseOption extends Course {
  canvasId?: number;
  teachingClassId?: number;
  sourceLabel: string;
}

export function videoCourseKey(canvasId?: number, teachingClassId?: number): string | undefined {
  if (canvasId !== undefined) return `canvas:${canvasId}`;
  if (teachingClassId !== undefined) return `videoSpace:${teachingClassId}`;
}

const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();

export function normalizeVideoTermName(name: string): string {
  const seasons: Record<string, string> = { "1": "秋", "2": "春", "3": "夏", 一: "秋", 二: "春", 三: "夏" };
  const term = name.normalize("NFKC")
    .replace(/第?\s*([一二三123])\s*学期/g, (_, semester: string) => seasons[semester])
    .replace(/(20\d{2}\s*[-_/]\s*20\d{2})\s*[-_/]\s*([123])$/, (_, years: string, semester: string) => `${years} ${seasons[semester]}`);
  return translateCourseTermSeasons(term)
    .replace(/(20\d{2})\s*[-_/]\s*(20\d{2})\s*(?:学年)?\s*([秋春夏])(?:(?:季)?学期)?/, "$1-$2 $3")
    .trim();
}

export function standardVideoTerm(name: string) {
  const match = /^(20\d{2})-(20\d{2}) ([秋春夏])$/.exec(normalizeVideoTermName(name));
  if (match && +match[2] === +match[1] + 1) return { name: match[0], startYear: +match[1], endYear: +match[2], season: match[3] };
}

export function shouldShowLivePanel(course: Pick<Course, "term">, allCourses: Pick<Course, "term">[], now = Date.now()): boolean {
  const standard = standardVideoTerm(course.term?.name ?? "");
  if (!standard) return true;
  const timestamp = (value?: string | null) => value ? Date.parse(value) : NaN;
  for (const term of [course.term, ...allCourses.map((item) => item.term).filter((term) => normalizeVideoTermName(term?.name ?? "") === standard.name)]) {
    const start = timestamp(term.start_at);
    const end = timestamp(term.end_at);
    if (Number.isFinite(start) || Number.isFinite(end)) {
      return (!Number.isFinite(start) || now >= start) && (!Number.isFinite(end) || now <= end);
    }
  }
  const { startYear, endYear, season } = standard;
  const [start, end] = season === "秋" ? [`${startYear}-08-01`, `${endYear}-02-20`]
    : season === "春" ? [`${endYear}-01-15`, `${endYear}-07-31`] : [`${endYear}-05-25`, `${endYear}-09-15`];
  return now >= Date.parse(`${start}T00:00:00+08:00`) && now <= Date.parse(`${end}T23:59:59.999+08:00`);
}

function termKey(name: string): string {
  const text = normalize(normalizeVideoTermName(name));
  const years = text.match(/(20\d{2})\D*(20\d{2})/);
  const semester = text.match(/第?([一二三123])学期/)?.[1]
    ?? text.match(/20\d{2}\D*20\d{2}[-_/]([123])$/)?.[1]
    ?? (/秋/.test(text) ? "1" : /春/.test(text) ? "2" : /夏/.test(text) ? "3" : undefined);
  return years && semester
    ? `${years[1]}-${years[2]}-${({ 一: "1", 二: "2", 三: "3" } as Record<string, string>)[semester] ?? semester}`
    : text;
}

export function compareVideoCourses(a: Course, b: Course): number {
  const rank = (name: string) => {
    const text = termKey(name);
    const match = text.match(/^(20\d{2})-(20\d{2})-([123])$/);
    if (match) {
      const season = Number(match[3]);
      return season === 1 ? Number(match[1]) * 3 + 2 : Number(match[2]) * 3 + season - 2;
    }
    const year = text.match(/20\d{2}/)?.[0];
    const season = text.includes("秋") ? 2 : text.includes("夏") ? 1 : text.includes("春") ? 0 : undefined;
    return year && season !== undefined ? Number(year) * 3 + season : -1;
  };
  const left = rank(a.term?.name ?? "");
  const right = rank(b.term?.name ?? "");
  return right - left
    || (left === -1 ? (b.term?.id ?? 0) - (a.term?.id ?? 0) : 0)
    || a.name.localeCompare(b.name, "zh-CN", { numeric: true });
}

function matches(left: Course, right: Course): boolean {
  const term = termKey(left.term.name);
  if (!term || term !== termKey(right.term.name)) return false;

  const leftCourseCode = normalize(left.course_code);
  const rightCourseCode = normalize(right.course_code);
  if (leftCourseCode && rightCourseCode && leftCourseCode === rightCourseCode) return true;

  const teachers = new Set(left.teachers.map((teacher) => normalize(teacher.display_name)).filter(Boolean));
  const otherTeachers = right.teachers.map((teacher) => normalize(teacher.display_name)).filter(Boolean);
  const sameTeacher = otherTeachers.some((teacher) => teachers.has(teacher));
  if (teachers.size && otherTeachers.length && !sameTeacher) return false;
  if (normalize(left.name) !== normalize(right.name)) return false;
  return sameTeacher;
}

function sourceLabel(course: VideoCourseOption): string {
  if (course.canvasId !== undefined) return "";
  return course.teachingClassId !== undefined ? "视频空间" : "";
}

export function mergeVideoCourses(
  canvas: Course[],
  space: Course[],
): VideoCourseOption[] {
  const uniqueCanvas = [...new Map(canvas.map((course) => [course.id, course])).values()];
  const uniqueSpace = [...new Map(space.map((course) => [course.id, course])).values()];
  const usedIds = new Set(uniqueCanvas.map((course) => course.id));
  // -1 is the CourseSelect clear-selection sentinel.
  let nextSyntheticId = -2;
  const allocateId = () => {
    while (usedIds.has(nextSyntheticId)) nextSyntheticId -= 1;
    usedIds.add(nextSyntheticId);
    return nextSyntheticId--;
  };

  const result: VideoCourseOption[] = uniqueCanvas.map((course) => ({
    ...course,
    term: { ...course.term, name: normalizeVideoTermName(course.term.name) },
    canvasId: course.id,
    sourceLabel: "",
  }));

  const mergeSource = <T>(
    entries: T[],
    asCourse: (entry: T) => Course,
    attach: (course: VideoCourseOption, entry: T) => void,
    create: (entry: T, course: Course) => VideoCourseOption,
  ) => {
    const candidateIndexes = entries.map((entry) => result.flatMap((course, index) =>
      matches(course, asCourse(entry)) ? [index] : []));
    const targetCounts = new Map<number, number>();
    candidateIndexes.forEach((indexes) => indexes.forEach((index) =>
      targetCounts.set(index, (targetCounts.get(index) ?? 0) + 1)));

    entries.forEach((entry, entryIndex) => {
      const indexes = candidateIndexes[entryIndex];
      const target = indexes.length === 1 && targetCounts.get(indexes[0]) === 1
        ? indexes[0]
        : undefined;
      if (target !== undefined) {
        attach(result[target], entry);
        result[target].sourceLabel = sourceLabel(result[target]);
        return;
      }
      const course = asCourse(entry);
      const option = create(entry, course);
      option.id = allocateId();
      option.term = { ...option.term, name: normalizeVideoTermName(option.term.name) };
      option.sourceLabel = sourceLabel(option);
      result.push(option);
    });
  };

  mergeSource(
    uniqueSpace,
    (course) => course,
    (course, entry) => { course.teachingClassId = entry.id; },
    (entry) => ({ ...entry, teachingClassId: entry.id, sourceLabel: "" }),
  );
  return result;
}

export async function loadVideoCourse(
  course: VideoCourseOption,
  canvas: (id: number) => Promise<CanvasVideo[]>,
  space: (id: number) => Promise<CanvasVideo[]>,
  legacy: (id: number) => Promise<CanvasVideo[]> = async () => [],
  onProgress?: (videos: CanvasVideo[]) => void,
): Promise<CanvasVideo[]> {
  const requests: Array<{ label: string; load: () => Promise<CanvasVideo[]> }> = [];
  if (course.canvasId !== undefined) {
    requests.push({ label: "Canvas", load: () => canvas(course.canvasId!) });
  }
  if (course.teachingClassId !== undefined) {
    requests.push({ label: "视频空间", load: () => space(course.teachingClassId!) });
  }
  const standardTerm = /^(20\d{2})-(20\d{2}) [秋春夏]$/.exec(normalizeVideoTermName(course.term.name));
  const modernOnly = standardTerm && Number(standardTerm[2]) === Number(standardTerm[1]) + 1 && Number(standardTerm[1]) >= 2026;
  if (course.canvasId !== undefined && !modernOnly) {
    requests.push({ label: "旧版课堂视频", load: () => legacy(course.canvasId!) });
  }

  const batches = requests.map((): CanvasVideo[] => []);
  let videos: CanvasVideo[] | undefined;
  const results = await Promise.allSettled(requests.map(async (request, index) => {
    const batch = await request.load();
    batches[index] = batch;
    if (batch.length && onProgress) {
      videos = mergeRecordings(batches.flat());
      onProgress(videos);
    }
  }));
  const errors: string[] = [];
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      const message = videoErrorMessage(result.reason);
      const unavailable = message.includes("当前课程暂未安排直录播")
        || message.includes("Teaching class id is missing");
      if (!unavailable) errors.push(`${requests[index].label}：${message}`);
    }
  });
  videos ??= mergeRecordings(batches.flat());
  if (!videos.length && errors.length) throw new Error(errors.join("；"));
  return videos;
}

function mergeRecordings(videos: CanvasVideo[]): CanvasVideo[] {
  const seen = new Map<string, CanvasVideo>();
  for (const video of videos) {
    const digits = video.courseBeginTime.match(/\d+/g) ?? [];
    const [year] = digits;
    const time = digits.length >= 5 && year?.length === 4
      ? `${year}${digits.slice(1, 5).map((part) => part.padStart(2, "0")).join("")}`
      : "";
    // Keep the preferred source independent of the order in which requests finish.
    const name = normalize(video.videoName);
    const end = normalize(video.courseEndTime);
    const key = time
      ? `time:${time}`
      : (name || end
        ? `fallback:${name}:${end}`
        : `id:${video.source}:${video.videoId}`);
    const existing = seen.get(key);
    if (existing) {
      if (existing.source !== video.source || existing.videoId !== video.videoId) {
        existing.alternatives = [...(existing.alternatives ?? []), video];
      } else {
        existing.pptAvailable = existing.pptAvailable === true || video.pptAvailable === true ? true : existing.pptAvailable ?? video.pptAvailable;
        existing.subtitleAvailable = existing.subtitleAvailable === true || video.subtitleAvailable === true ? true : existing.subtitleAvailable ?? video.subtitleAvailable;
      }
    } else seen.set(key, { ...video });
  }
  return [...seen.values()].map((video) => {
    const available = (kind: "ppt" | "subtitle") => {
      const status = recordingMaterialAvailability(video, kind);
      return status === "unknown" ? undefined : status === "ready";
    };
    return { ...video, pptAvailable: available("ppt"), subtitleAvailable: available("subtitle") };
  });
}
