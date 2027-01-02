import { usePageContext } from "../lib/page_agent_context";
import { LiveCourseLink, useLiveCourses } from "./live_courses";
import PageActivity from "./page_activity";
import { usePageState } from "../lib/page_memory";
import { Alert, Box, Button, ButtonBase, IconButton, Stack, Tooltip, Typography } from "@mui/material";
import { ArrowRight, ChevronLeft, ChevronRight, ListFilter, CalendarDays, ClipboardCheck, FolderClosed, GraduationCap, Video } from "lucide-react";
import { useContext } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Dayjs } from "dayjs";
import type { Course } from "../lib/model";
import { useSelectedCourse } from "../lib/hooks";
import { getRemainingTime, type AssignmentStatus } from "../lib/assignment_status";
import { courseNumber, courseTitle, currentTerm, translateCourseTermSeasons } from "../lib/course_terms";
import { CourseFavoritesContext } from "../lib/course_favorites";

type Item = { key: string; date: Dayjs; title: string } & (
  { assignmentId: number; courseId: number; courseName: string; closes: boolean; status: AssignmentStatus }
  | { kind: "course" | "exam"; endDate: Dayjs; location: string }
);
const tint = (item: Item) => "status" in item ? "primary.main" : item.kind === "exam" ? "error.main" : "info.main";
const dayLabel = (date: Dayjs, now: Dayjs) => date.isSame(now, "day") ? "今天" :
  date.isSame(now.add(1, "day"), "day") ? "明天" : date.locale("zh-cn").format("M/D ddd");

function ScheduleRow({ item, now, single }: { item: Item; now: Dayjs; single: boolean }) {
  const task = "assignmentId" in item;
  const ongoing = !task && !now.isBefore(item.date) && now.isBefore(item.endDate);
  const label = task ? item.status.label : item.kind === "exam" ? ongoing ? "考试中" : "考试" : ongoing ? "上课中" : "上课";
  const urgent = task && item.date.isAfter(now) && item.status.needsAction && item.date.diff(now, "hour") < 24;
  const detail = task ? item.courseName : item.location;
  const when = item.date.format("HH:mm");
  const time = task ? when + (item.closes ? " 关闭" : " 截止") : when + "–" + item.endDate.format("HH:mm");
  const body = <>
    <Stack width={93} flexShrink={0}>
      {!single && <Typography variant="body2" fontWeight={650}>{dayLabel(item.date, now)}</Typography>}
      <Typography variant={single ? "body2" : "caption"} color={single ? "text.primary" : "text.secondary"} sx={{ fontVariantNumeric: "tabular-nums" }}>{time}</Typography>
    </Stack>
    <Stack sx={{ flex: 1, minWidth: 0 }} gap={.4}>
      <Typography fontWeight={650} sx={{ overflowWrap: "anywhere" }}>{item.title}</Typography>
      {detail && detail !== item.title && <Typography variant="body2" color="text.secondary">{detail}</Typography>}
    </Stack>
    <Stack alignItems="end" gap={.5} sx={{ maxWidth: "30%" }}>
      <Typography variant="caption" color={task && !item.status.needsAction ? "text.secondary" : urgent ? "error.main" : tint(item)} fontWeight={650}>
        {label}</Typography>
      {task && item.date.isAfter(now) && item.status.needsAction && <Typography variant="caption" color={urgent ? "error.main" : "text.secondary"}>
        {getRemainingTime(item.date, now)}</Typography>}
    </Stack>
  </>;
  const sx = { display: "flex", width: "100%", textAlign: "left", gap: 1.25, px: 1, py: 2, borderBottom: 1, borderColor: "divider" } as const;
  return task ? <ButtonBase component={Link} to={"/assignments?id=" + item.courseId + "&assignmentId=" + item.assignmentId}
    sx={{ ...sx, "&:hover, &:focus-visible": { bgcolor: "action.hover" } }}>{body}</ButtonBase> :
    <Box aria-current={ongoing ? "time" : undefined} sx={{ ...sx, alignItems: "center",
      ...(ongoing && { bgcolor: "action.hover", borderLeft: 3, borderLeftColor: tint(item), pl: "5px" }) }}>{body}</Box>;
}

const actions = [
  { key: "files", name: "文件", Icon: FolderClosed },
  { key: "assignments", name: "作业", Icon: ClipboardCheck },
  { key: "video", name: "视频", Icon: Video },
] as const;

function CourseShelf({ courses, now }: { courses: Course[]; now: number }) {
  const { live, loading } = useLiveCourses(courses, now);
  const spaceOnly = live.filter(c => c.canvasId === undefined);
  const byCourse = new Map(live.map(c => [c.canvasId, c]));
  const [all, showAll] = usePageState("today:all", false);
  const favorites = useContext(CourseFavoritesContext)?.entries ?? [];
  const pinned = new Set(favorites.map(item => item.key));
  const current = courses.filter(c => currentTerm(c.term));
  const showHistory = !current.length || all;
  const list = [...(showHistory ? courses : current)].sort((a,b) =>
    Number(currentTerm(b.term)) - Number(currentTerm(a.term)) ||
    Number(pinned.has("canvas:" + b.id)) - Number(pinned.has("canvas:" + a.id)) || (b.term?.id ?? 0) - (a.term?.id ?? 0));
  const { setSelectedCourseId } = useSelectedCourse();
  const navigate = useNavigate();
  return <Box sx={{ minWidth: 0 }}>
    <Stack direction="row" gap={1} alignItems="center" mb={1.5}>
      <GraduationCap size={19} />
      <Typography variant="subtitle1" flex={1}>{showHistory ? "全部课程" : "本学期"} · {list.length + spaceOnly.length}</Typography>
      {!!current.length && current.length !== courses.length && <Button size="small" onClick={() => showAll(!all)}>
        {showHistory ? "仅本学期" : "全部学期"}</Button>}
    </Stack>
    {loading && <PageActivity label="正在检查课程直播" />}
    {spaceOnly.map(course => <Stack key={course.id} direction="row" gap={1} alignItems="center"
      sx={{ py: 1.4, borderBottom: 1, borderColor: "divider" }}>
      <Typography variant="body2" fontWeight={650} noWrap>{courseTitle(course.name)}</Typography>
      <LiveCourseLink course={course}/>
    </Stack>)}
    {list.map(course => <Stack key={course.id} direction="row" alignItems="center" sx={{ py: 1.4, gap: .5, borderBottom: 1, borderColor: "divider" }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Stack direction="row" alignItems="center" gap={1}>
          <Typography variant="body2" fontWeight={650} noWrap title={courseTitle(course.name)}>{courseTitle(course.name)}</Typography>
          {byCourse.has(course.id) && <LiveCourseLink course={byCourse.get(course.id)!}/>}
        </Stack>
        <Typography variant="caption" color="text.secondary" noWrap display="block">
          {[courseNumber(course), showHistory ? translateCourseTermSeasons(course.term?.name ?? "") :
            course.teachers?.[0]?.display_name].filter(Boolean).join(" · ")}
        </Typography>
      </Box>
      {actions.map(({ key, name, Icon }) => <Tooltip key={key} title={name}>
        <IconButton size="small" aria-label={courseTitle(course.name) + " · " + name} onClick={() => {
          setSelectedCourseId(course.id);
          navigate("/" + key + (key === "assignments" ? "?id=" : "?courseId=") + course.id);
        }}><Icon size={16}/></IconButton>
      </Tooltip>)}
    </Stack>)}
  </Box>;
}

export default function Today({ now, start, offset, onWeek, courses, weekFor, assignments, campus, loading, warning, campusError, calendarNotes, notesOnDay }: {
  now: Dayjs; start: Dayjs; offset: number; onWeek: (offset: number) => void; courses: Course[]; weekFor: (date: Dayjs) => string | undefined; assignments: Extract<Item, { assignmentId: number }>[]; campus: Extract<Item, { kind: string }>[]; loading: boolean;
  warning?: boolean; campusError: boolean; calendarNotes: string[]; notesOnDay: (key: string) => string[];
}) {
  const [day, setDay] = usePageState<string | undefined>("today:day", undefined);
  const [includeDone, setIncludeDone] = usePageState("today:done", false);
  const move = (next: number) => { setDay(undefined); onWeek(next); };
  const end = start.add(7, "day").startOf("day");
  const upcoming = assignments.filter(item => item.date.isBefore(end) && !item.date.isBefore(start));
  const resolved = (item: Item) => "status" in item && item.status.resolved;
  const completed = upcoming.filter(resolved);
  const visible = includeDone ? upcoming : upcoming.filter(item => !resolved(item));
  const schedule = campus.filter(item => item.date.isBefore(end) && !item.date.isBefore(start)
    && !(item.kind === "course" && item.date.isSame(now, "day") && !item.endDate.isAfter(now)));
  const items = [...visible, ...schedule].sort((a,b) => +a.date - +b.date);
  const days = Array.from({ length: 7 }, (_, i) => start.add(i, "day"));
  const active = days.find(date => date.format("YYYY-MM-DD") === day);
  usePageContext({ note: active ? "查看日期 " + active.format("YYYY-MM-DD")
    : "日程范围 " + start.format("YYYY-MM-DD") + " 至 " + days[6].format("YYYY-MM-DD") });
  const notes = active ? notesOnDay(active.format("YYYY-MM-DD")) : calendarNotes;
  const displayed = active ? items.filter(item => item.date.isSame(active, "day")) : items;
  const heading = active ?? start;
  const firstWeek = weekFor(heading);
  const lastWeek = !active && offset !== 0 ? weekFor(days[6]) : undefined;
  const week = firstWeek && lastWeek && firstWeek !== lastWeek ? firstWeek + " – " + lastWeek : firstWeek ?? lastWeek;
  const hasDone = completed.some(item => !active || item.date.isSame(active, "day"));
  return <Box sx={{ containerType: "inline-size", maxWidth: 1240, mx: "auto" }}>
    <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap" mb={3.5}>
      <Stack flex={1} minWidth={205}>
        <Typography variant="body2" color="text.secondary" mb={.6}>{heading.format("YYYY 年 M 月")}{week && " · " + week}</Typography>
        <Typography component="h1" variant="h2" fontWeight={700}>{offset && !active ? start.format("M/D") + " – " + days[6].format("M/D") : heading.locale("zh-cn").format("D 日  dddd")}</Typography>
      </Stack>
      {offset !== 0 && <Button size="small" onClick={() => move(0)}>回到今天</Button>}
      <Button component={Link} to={active ? "/calendar?date=" + active.format("YYYY-MM-DD") : "/calendar"} startIcon={<CalendarDays size={17}/>} endIcon={<ArrowRight size={15}/>}>课程日历</Button>
    </Stack>
    <Box sx={{ display: "grid", gridTemplateColumns: "minmax(0,1fr)", gap: 4,
      "@container (min-width: 810px)": { gridTemplateColumns: "minmax(0,1.9fr) minmax(300px,1fr)", gap: "6cqw" } }}>
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" alignItems="center" gap={.5} aria-label="逐日安排" role="group" sx={{ bgcolor: "action.hover", borderRadius: 2.5, p: .75 }}>
          <IconButton size="small" aria-label="上一周" onClick={() => move(offset - 1)}><ChevronLeft size={18}/></IconButton>
          {days.map((date) => {
            const events = items.filter(item => item.date.isSame(date, "day"));
            const selected = !!active && date.isSame(active, "day");
            const key = date.format("YYYY-MM-DD");
            return <ButtonBase key={key} aria-pressed={selected} aria-label={date.format("M 月 D 日") + " · " + events.length + " 项"}
              onClick={() => setDay(selected ? undefined : key)}
              sx={{ flex: 1, minWidth: 0, flexDirection: "column", gap: .55, py: 1.3, borderRadius: 2,
                color: selected ? "primary.contrastText" : date.isSame(now, "day") ? "primary.main" : "text.primary",
                bgcolor: selected ? "primary.main" : undefined,
                "&:hover, &:focus-visible": { bgcolor: selected ? "primary.main" : "action.selected" } }}>
              <Typography variant="caption">{!date.isSame(now, "day") ? date.locale("zh-cn").format("ddd") : "今天"}</Typography>
              <Typography variant="h5" fontWeight={700}>{date.date()}</Typography>
              <Stack direction="row" gap={.4} height={5}>
                {events.slice(0, 4).map(item => <Box key={item.key} sx={{ width: 5, height: 5, borderRadius: "50%",
                  bgcolor: selected ? "currentColor" : tint(item) }} />)}
              </Stack>
            </ButtonBase>;
          })}
          <IconButton size="small" aria-label="下一周" onClick={() => move(offset + 1)}><ChevronRight size={18}/></IconButton>
        </Stack>
        {loading && <PageActivity label="正在更新今天的安排" />}
        <Stack direction="row" gap={1.5} alignItems="center" mt={3} mb={1} flexWrap="wrap">
          <Typography variant="h6" component="h2">{active ? "当日安排" : offset ? "日程" : "未来七天"}</Typography>
          {active && <Button size="small" variant="outlined" startIcon={<CalendarDays size={15} />}
            sx={{ borderRadius: 5, px: 1.5 }} onClick={() => setDay(undefined)}>查看七天</Button>}
          {(hasDone || includeDone) && <Button size="small" startIcon={<ListFilter size={15}/>}
            aria-pressed={includeDone} onClick={() => setIncludeDone(v => !v)}
            sx={{ ml: "auto", color: includeDone ? "primary.main" : "text.secondary", bgcolor: includeDone ? "action.selected" : undefined }}>
            显示已处理
          </Button>}
        </Stack>
        {warning && <Alert severity="warning">作业日程读取不完整，请在课程页面核对截止时间。</Alert>}
        {campusError && <Alert severity="warning">课表或考试安排读取不完整。</Alert>}
        {displayed.map(item => <ScheduleRow key={item.key} item={item} now={now} single={!!active}/>)}
        {!loading && !warning && !campusError && !displayed.length && <Typography py={3} color="text.secondary">这段时间没有待处理的安排。</Typography>}
        {!!notes.length && <Stack mt={3} gap={.75}>
          {notes.map(note => <Typography key={note} variant="body2" color="text.secondary">{note}</Typography>)}
        </Stack>}
      </Box>
      <CourseShelf courses={courses} now={now.valueOf()}/>
    </Box>
  </Box>;
}
