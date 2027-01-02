import { usePageState } from "../lib/page_memory";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { Box, ButtonBase, Button, Stack, Typography } from "@mui/material";
import { ChevronDown, ChevronRight, ChevronUp, Star } from "lucide-react";
import { useContext, useId, useRef } from "react";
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
  const [expanded, setExpanded] = usePageState("directory:expanded:" + page.current, false);
  const [favoritesOnly, setFavoritesOnly] = usePageState("directory:favorites:" + page.current, false);
  const historyId = useId();
  const pinned = [...new Set(favorites.flatMap(entry => courses.filter(course => getCourseKeys(course).includes(entry.key))))];
  const filtered = favoritesOnly && pinned.length > 0;
  const current: Course[] = [];
  const other = new Map<string, Course[]>();
  const teaching = role === "teaching";
  for (const course of [...courses].sort((a, b) => coursePriority(a, teaching) - coursePriority(b, teaching)
    || (b.term?.id ?? 0) - (a.term?.id ?? 0))) {
    if (currentTerm(course.term)) current.push(course);
    else {
      const label = translateCourseTermSeasons(course.term?.name || "其他课程");
      const group = other.get(label);
      if (group) group.push(course);
      else other.set(label, [course]);
    }
  }

  const grid = (entries: Course[]) => (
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
  );
  const count = courses.length - current.length;
  const heading = filtered ? "收藏课程" : current.length ? "本学期" : "课程";
  return <Stack gap={2} component="section" aria-label="选择课程" sx={{ pt: 1 }}>
    <Stack direction="row" alignItems="center" gap={1} sx={{ minHeight: 32 }}>
      <Typography component="h2" variant="subtitle1" fontWeight={650}>
        {heading}
      </Typography>
      <Typography variant="body2" color="text.secondary" flex={1}>
        {filtered ? pinned.length : current.length || courses.length}
      </Typography>
      {!!pinned.length && <Button size="small" aria-pressed={filtered} onClick={() => setFavoritesOnly(!filtered)}
        color={filtered ? "primary" : "inherit"} startIcon={<Star size={15} fill={filtered ? "currentColor" : "none"} />}
        sx={{ color: filtered ? "primary.main" : "text.secondary", bgcolor: filtered ? "action.selected" : undefined }}>
        收藏课程 · {pinned.length}
      </Button>}
    </Stack>
    {filtered ? grid(pinned) : <>
      {!!current.length && grid(current)}
      {!!count && <Box id={historyId} hidden={!!current.length && !expanded}>
        {(!current.length || expanded) && <Stack gap={3}>
          {[...other].map(([label, entries]) => <Box key={label}>
            <Typography component="h3" variant="subtitle2" mb={1} color="text.secondary">
              {label} · {entries.length}
            </Typography>
            {grid(entries)}
          </Box>)}
        </Stack>}
      </Box>}
      {!!current.length && !!count && <ButtonBase aria-expanded={expanded} aria-controls={historyId}
        onClick={() => setExpanded(!expanded)} sx={{
          width: "100%", minHeight: 40, gap: 1, color: "text.secondary", typography: "body2",
          "&::before, &::after": { content: '""', flex: 1, borderTop: 1, borderColor: "divider" },
          "&:hover, &:focus-visible": { color: "primary.main" },
        }}>
        {expanded ? "收起其他学期" : "展开其他学期"} · {count} 门
        {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </ButtonBase>}
    </>}
  </Stack>;
}
