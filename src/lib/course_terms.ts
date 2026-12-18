export function translateCourseTermSeasons(name: string): string {
  return name.replace(/Fall/gi, "秋").replace(/Spring/gi, "春").replace(/Summer/gi, "夏");
}
