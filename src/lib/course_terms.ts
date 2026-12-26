import type { Course } from "./model";

export function translateCourseTermSeasons(name: string): string {
  return name.replace(/^(Spring|Summer|Fall)\s+(20\d{2})$/i, "$2 $1")
    .replace(/Fall/gi, "秋").replace(/Spring/gi, "春").replace(/Summer/gi, "夏");
}

export function isTeachingCourse(course: Course) {
  return course.enrollments?.some(({ role }) => role === "TaEnrollment" || role === "TeacherEnrollment") ?? false;
}

// Canvas dates take priority. Video-space courses can supply only an academic year and semester.
export function currentTerm(term: Course["term"], now = new Date()) {
  if (!term) return false;
  const start = Date.parse(term.start_at ?? "");
  const end = Date.parse(term.end_at ?? "");
  if (start > +now || end <= +now) return false;
  if (Number.isFinite(start) && Number.isFinite(end)) return true;
  const label = translateCourseTermSeasons(term.name ?? "").normalize("NFKC")
    .replace(/第?([一二三123])学期/, (_, n: string) => "秋春夏"["一二三123".indexOf(n) % 3]);
  const match = /^(20\d\d)(?:\s*[-_/]\s*(20\d\d))?\s*(?:学年)?\s*([秋春夏])/.exec(label.trim());
  if (!match) return false;
  const year = Number(match[3] === "秋" ? match[1] : match[2] ?? match[1]);
  const shanghai = new Date(+now + 8 * 3600000);
  const month = shanghai.getUTCMonth() + 1;
  const thisYear = shanghai.getUTCFullYear();
  if (match[3] === "秋") return (month >= 9 && year === thisYear) || (month === 1 && year + 1 === thisYear);
  return year === thisYear && (match[3] === "夏" ? month >= 7 && month <= 8 : month >= 2 && month <= 6);
}

export function coursePriority(course: Course, teaching: boolean) {
  return (currentTerm(course.term) ? 0 : 2) + (teaching && !isTeachingCourse(course) ? 1 : 0);
}

// Canvas puts registration metadata in either field. Keep original fields for search, sync paths and APIs.
const registration = /^(?:本|研|博|硕|留|本研)?\s*[-－]?\s*[（(]\d{4}[-－]\d{4}[-－]\d+[）)]\s*[-－]\s*([A-Z][A-Z0-9_.]*\d[A-Z0-9_.]*)(?:[-－](\d{1,4}[A-Z]?))?(?:[-－](.+))?$/i;

export function courseTitle(name: string) {
  const match = registration.exec(name?.trim() ?? "");
  return match?.[3]?.trim() || match?.[1] || name;
}

export function courseNumber(course: Pick<Course, "name" | "course_code">, showSection = false) {
  const code = course.course_code?.trim() ?? "";
  const match = registration.exec(code) ?? registration.exec(course.name);
  const title = courseTitle(course.name);
  const number = match?.[1] ?? (/^[A-Z]{1,12}[-_]?\d{2,}[A-Z0-9_.-]*$/i.test(code) ? code : "");
  return [number && !title?.includes(number) && number, showSection && match?.[2] && match[2] + " 班"].filter(Boolean).join(" · ");
}
