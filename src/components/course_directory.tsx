import { usePageState } from "../lib/page_memory";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { Box, ButtonBase, Button, Stack, Typography } from "@mui/material";
import { ChevronRight, Star } from "lucide-react";
import { useContext, useRef } from "react";
import { CourseFavoritesContext } from "../lib/course_favorites";
import { useWorkspace } from "../lib/workspace_preferences";
import { courseTitle, courseNumber, coursePriority, currentTerm, isTeachingCourse, translateCourseTermSeasons } from "../lib/course_terms";
import type { Course } from "../lib/model";

export default function CourseDirectory({ courses, onSelect, getCourseKeys = course => ["canvas:" + course.id] }: {
  courses: Course[];
  getCourseKeys?: (course: Course) => readonly string[];
  onSelect: (id: number) => void;
}) {
  const { role } = useWorkspace();
  const favorites = useContext(CourseFavoritesContext)?.entries ?? [];
  const { pathname } = useReferenceLocation();
  const page = useRef(pathname);
  const [scope, setScope] = usePageState<"current" | "all" | "pinned">("directory:" + page.current, "current");
  const groups = new Map<string, Course[]>();
  const pinned = [...new Set(favorites.flatMap(entry => courses.filter(course => getCourseKeys(course).includes(entry.key))))];
  const current = courses.filter(course => currentTerm(course.term));
  const active = (scope === "current" && !current.length) || (scope === "pinned" && !pinned.length) ? "all" : scope;
  const filters = [
    { id: "current", text: "本学期", count: current.length },
    { id: "pinned", text: "收藏课程", count: pinned.length },
    { id: "all", text: "全部学期", count: courses.length },
  ] as const;
  if (active === "pinned") groups.set("收藏课程", pinned);
  for (const course of [...courses].sort((a, b) => coursePriority(a, role === "teaching") - coursePriority(b, role === "teaching") || (b.term?.id ?? 0) - (a.term?.id ?? 0))) {
    if (active === "pinned" || (active === "current" && !current.includes(course))) continue;
    const term = currentTerm(course.term) ? "本学期" : translateCourseTermSeasons(course.term?.name || "其他课程");
    if (!groups.has(term)) groups.set(term, []);
    groups.get(term)!.push(course);
  }

  return <Stack gap={2} component="section" aria-label="选择课程" sx={{ pt: 1 }}>
    <Stack direction="row" gap={1} flexWrap="wrap" role="group" aria-label="课程范围">
      {filters.map(({ id, text, count }) => count > 0 && <Button size="small" key={id} aria-pressed={active === id}
        onClick={() => setScope(id)} color={active === id ? "primary" : "inherit"}
        sx={{ borderRadius: 5, px: 1.75, gap: 1, bgcolor: active === id ? "action.selected" : undefined,
          color: active === id ? "primary.main" : "text.secondary" }}>
        {id === "pinned" && <Star size={14} />}{text}<Box component="span" fontSize={12}>{count}</Box>
      </Button>)}
    </Stack>
    {[...groups].map(([label, entries]) => (
      <Box key={label}>
        {active === "all" && <Typography component="h2" variant="subtitle2" mb={1}
          color={label === "本学期" ? "primary.main" : "text.secondary"}>{label} · {entries.length}</Typography>}
        <Box sx={{ display: "grid", columnGap: 4, gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 320px), 1fr))" }}>
          {entries.map(course => (
            <ButtonBase key={course.id} onClick={() => onSelect(course.id)}
              sx={{ textAlign: "left", justifyContent: "space-between", gap: 1, px: 1, py: 2, minWidth: 0,
                borderTop: 1, borderColor: "divider", "&:hover, &:focus-visible": { bgcolor: "action.hover" },
                "&:hover svg": { color: "primary.main" } }}>
              <Box aria-hidden sx={{ width: 3, height: 34, flexShrink: 0, mr: .75, borderRadius: 2,
                bgcolor: ["#6492cf", "#43a18b", "#d99b50", "#9276ce", "#cf7783", "#659da9"][Math.abs(course.id) % 6] }} />
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography variant="body1" fontWeight={600} sx={{ overflowWrap: "anywhere" }}>{courseTitle(course.name)}</Typography>
                <Typography variant="body2" color="text.secondary" noWrap title={course.teachers?.map(teacher => teacher?.display_name).join("、")}>
                  {[isTeachingCourse(course) && "教学", courseNumber(course, role === "teaching"),
                    course.teachers?.map(teacher => teacher?.display_name).filter(Boolean).join("、"),
                    entries === pinned && translateCourseTermSeasons(course.term?.name || "其他课程")].filter(Boolean).join(" · ")}
                </Typography>
              </Box>
              {pinned.includes(course) && <Star size={15} fill="#e5a435" color="#e5a435" />}
              <Box color="text.secondary" display="flex"><ChevronRight size={16} /></Box>
            </ButtonBase>
          ))}
        </Box>
      </Box>
    ))}
  </Stack>;
}
