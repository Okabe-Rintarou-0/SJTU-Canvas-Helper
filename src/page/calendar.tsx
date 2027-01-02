import { usePageContext } from "../lib/page_agent_context";
import { PageAgentAction } from "../components/agent_dock_action";
import { ChevronDown, ChevronUp } from "lucide-react";
import PageActivity from "../components/page_activity";
import { usePageState } from "../lib/page_memory";
import { courseTitle } from "../lib/course_terms";
import { PaneSurface } from "../lib/split_context";
import { unknownAssignmentStatus, getAssignmentStatus, getRemainingTime, type AssignmentStatus } from "../lib/assignment_status";
import Today from "../components/today";
import { useWorkspace, usePreference, splitColumns } from "../lib/workspace_preferences";
import { invoke } from "@tauri-apps/api/core";

import ChevronLeftRoundedIcon from "@mui/icons-material/ChevronLeftRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import SchoolOutlinedIcon from "@mui/icons-material/SchoolOutlined";
import QuizOutlinedIcon from "@mui/icons-material/QuizOutlined";
import TodayRoundedIcon from "@mui/icons-material/TodayRounded";
import {
  Alert,
  Box,
  Button,
  ToggleButton,
  ToggleButtonGroup,
  IconButton,
  LinearProgress,
  Popover,
  Link as MuiLink,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";

import dayjs, { type Dayjs } from "dayjs";
import "dayjs/locale/zh-cn";
import { Fragment, useContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link as RouterLink, useLocation } from "react-router-dom";
import BasicLayout from "../components/layout";

import { loadAcademicCalendar, type AcademicCalendar } from "../lib/academic_calendar";
import { useCalendarRanges, type CalendarRange } from "../lib/calendar_ranges";
import { useConfigSelector } from "../lib/hooks";
import type { CalendarEvent, Colors, Course } from "../lib/model";

const weekdayLabels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const weekColumns = "repeat(7, minmax(0, 1fr))";
const academicWeekColumns = {
  xs: `38px ${weekColumns}`,
  md: `56px ${weekColumns}`,
};

type CalendarSources = {
  courses: Map<string, Course>;
  studentCourseIds: Set<number>;
};

type CalendarAssignment = {
  key: string;
  title: string;
  assignmentId: number;
  courseId: number;
  courseName: string;
  date: Dayjs;
  closes: boolean;
  status: AssignmentStatus;
  color?: string;
};

type CalendarResult = { items: CalendarAssignment[]; error?: boolean };
type CampusEvent = { key: string; title: string; start: string; end: string; location: string; kind: "course" | "exam" };
type CampusRead = { events: CampusEvent[]; error?: string | null };
type CampusSchedule = { courses: CampusRead; exams: CampusRead };
type CampusItem = CampusEvent & { date: Dayjs; endDate: Dayjs };
const emptyColors: Colors["custom_colors"] = {};
const emptyEvents: CalendarEvent[] = [];

const dateKey = (date: Dayjs) => date.format("YYYY-MM-DD");
function getMonthGridDates(month: Dayjs) {
  const firstDay = month.startOf("month");
  const offset = (firstDay.day() + 6) % 7;
  const start = firstDay.subtract(offset, "day");
  const days = Math.ceil((offset + month.daysInMonth()) / 7) * 7;
  return Array.from({ length: days }, (_, index) => start.add(index, "day"));
}

type AcademicWeek = { key: string; label: string; detail: string; exam: boolean };
type AcademicDateEvent = {
  start: string;
  end: string;
  label: string;
  detail: string;
  color: "error.main" | "info.main" | "text.secondary";
};

const academicYear = (date: Dayjs) => date.month() < 8 ? date.year() - 1 : date.year();

function academicWeek(date: Dayjs, calendars: AcademicCalendar[]): AcademicWeek | undefined {
  for (const semester of calendars.flatMap((calendar) => calendar.semesters)) {
    const first = dayjs(semester.firstDay);
    if (!first.isValid() || date.isBefore(first, "day")) continue;
    const monday = first.subtract((first.day() + 6) % 7, "day").startOf("day");
    const week = Math.floor(date.startOf("day").diff(monday, "day") / 7) + 1;
    const totalWeeks = (semester.teachingWeeks ?? 0) + (semester.examWeeks ?? 0);
    if (semester.lastDay) {
      if (date.isAfter(dayjs(semester.lastDay), "day")) continue;
    } else if (!totalWeeks) {
      continue;
    }
    if (totalWeeks && week > totalWeeks) continue;
    const examWeek = semester.teachingWeeks != null && (semester.examWeeks ?? 0) > 0
      ? week - semester.teachingWeeks : 0;
    const label = `第${week}周`;
    const detail = `${semester.name} · ${label}${examWeek > 0 ? `（考试第${examWeek}周）` : ""}`;
    return { key: `${semester.slug}:${week}`, label, detail, exam: examWeek > 0 };
  }
}

function collectAcademicEvents(calendars: AcademicCalendar[]) {
  const events = new Map<string, AcademicDateEvent>();
  const add = (event: AcademicDateEvent) => {
    events.set(`${event.start}:${event.end}:${event.detail}`, event);
  };
  const swapDates = new Set(calendars.flatMap((calendar) => calendar.teachingSwaps.map((swap) => swap.date)));
  for (const calendar of calendars) {
    for (const swap of calendar.teachingSwaps) {
      const weekday = swap.followsWeekday ? weekdayLabels[swap.followsWeekday - 1] : undefined;
      const target = [swap.followsWeek ? `第${swap.followsWeek}周` : "", weekday].filter(Boolean).join("");
      const targetDate = swap.followsDate ? dayjs(swap.followsDate).format("M/D") : "";
      const detail = [swap.name, target && `按${target}课程安排`, targetDate && `原日期 ${targetDate}`].filter(Boolean).join(" · ");
      add({ start: swap.date, end: swap.date, label: target ? `补${target}` : swap.name, detail, color: "info.main" });
    }
    for (const makeup of calendar.makeupWorkdays ?? []) {
      if (swapDates.has(makeup.date)) continue;
      const detail = makeup.compensates ? `${makeup.name}（${makeup.compensates}）` : makeup.name;
      add({ start: makeup.date, end: makeup.date, label: makeup.name, detail, color: "info.main" });
    }
    for (const holiday of calendar.holidays ?? []) {
      add({ start: holiday.start, end: holiday.end, label: holiday.name, detail: `${holiday.name} · 放假`, color: "error.main" });
    }
    for (const special of calendar.specialDates ?? []) {
      add({ start: special.start, end: special.end, label: special.name, detail: special.name, color: "text.secondary" });
    }
  }
  return [...events.values()].sort((left, right) => left.start.localeCompare(right.start));
}

function academicEventsOnDate(events: AcademicDateEvent[], date: string) {
  return events.filter((event) => event.start <= date && event.end >= date);
}

function academicEventDateLabel(event: AcademicDateEvent) {
  const start = dayjs(event.start).format("M/D");
  return event.start === event.end ? start : `${start}–${dayjs(event.end).format("M/D")}`;
}

function loadDatedEvents(sources: CalendarSources, start: Dayjs, end: Dayjs) {
  if (!sources.courses.size) return Promise.resolve([]);
  return invoke<CalendarEvent[]>("list_calendar_events", {
    contextCodes: [...sources.courses.keys()],
    startDate: start.toISOString(),
    endDate: end.toISOString(),
    includeSubmission: true,
    studentCourseIds: [...sources.studentCourseIds],
  });
}

function lockDateCourseCodes(sources: CalendarSources | undefined, range: CalendarRange): string[] {
  if (!sources) return [];
  const rangeStart = dayjs(range.start);
  const rangeEnd = dayjs(range.end);
  return [...sources.courses].filter(([, course]) => {
    const start = course.term?.start_at ? dayjs(course.term.start_at).subtract(14, "day") : undefined;
    const end = course.term?.end_at ? dayjs(course.term.end_at).add(14, "day") : undefined;
    return (!start?.isValid() || !start.isAfter(rangeEnd, "day")) &&
      (!end?.isValid() || !end.isBefore(rangeStart, "day"));
  }).map(([code]) => code);
}

function collectAssignments(sources: CalendarSources, colors: Colors["custom_colors"], events: CalendarEvent[], start: Dayjs, end: Dayjs, now: Dayjs) {
  const items = new Map<string, CalendarAssignment>();
  for (const event of events) {
    const course = sources.courses.get(event.context_code);
    const { due_at: due, lock_at: lock } = event.assignment;
    const timestamp = due || lock || event.end_at || event.start_at;
    if (!course || !timestamp) continue;
    const date = dayjs(timestamp);
    if (!date.isValid() || date.isBefore(start) || date.isAfter(end)) continue;
    const key = `${course.id}:${event.assignment.id}:${date.valueOf()}`;
    const status = getAssignmentStatus(event.assignment, sources.studentCourseIds.has(course.id), now);
    const existing = items.get(key);
    if (existing && (existing.status !== unknownAssignmentStatus || status === unknownAssignmentStatus)) continue;
    items.set(key, {
      key,
      title: event.title,
      assignmentId: event.assignment.id,
      courseId: course.id,
      courseName: courseTitle(course.name || event.context_name),
      date,
      closes: !due && Boolean(lock),
      status,
      color: colors[event.context_code],
    });
  }
  return [...items.values()].sort((left, right) =>
    Number(Boolean(right.status.needsAction)) - Number(Boolean(left.status.needsAction)) ||
    left.date.valueOf() - right.date.valueOf()
  );
}

function collectCampusItems(schedule: CampusSchedule | undefined, start: Dayjs, end: Dayjs) {
  return [...(schedule?.courses.events ?? []), ...(schedule?.exams.events ?? [])]
    .map((event) => ({ ...event, title: courseTitle(event.title), date: dayjs(event.start.slice(0, 19)), endDate: dayjs(event.end.slice(0, 19)) }))
    .filter((event) => event.date.isValid() && event.endDate.isValid() && event.date.isBefore(end) && event.endDate.isAfter(start))
    .sort((left, right) => left.date.valueOf() - right.date.valueOf());
}

function CampusIcon({ item, size }: { item: CampusItem; size: number }) {
  const Icon = item.kind === "exam" ? QuizOutlinedIcon : SchoolOutlinedIcon;
  return <Icon titleAccess={item.kind === "exam" ? "考试" : "课程"}
    sx={{ color: item.kind === "exam" ? "error.main" : "info.main", fontSize: size, flexShrink: 0 }} />;
}

function CampusScheduleItem({ item, inCalendar = false }: { item: CampusItem; inCalendar?: boolean }) {
  const time = `${item.date.format(inCalendar ? "HH:mm" : "M/D HH:mm")}–${item.endDate.format("HH:mm")}`;
  const title = item.kind === "exam" ? `考试 · ${item.title}` : item.title;
  return (
    <Tooltip title={inCalendar ? `${title} · ${time}${item.location ? ` · ${item.location}` : ""}` : ""} placement="top">
      <Stack direction={inCalendar ? "column" : "row"} justifyContent="space-between" gap={0.25}
        sx={{ px: inCalendar ? 0.5 : 0.75, py: inCalendar ? 0.25 : 0.5, minWidth: 0 }}>
        <Box sx={{ minWidth: 0 }}>
          <Stack direction="row" alignItems="center" gap={0.5}>
            <CampusIcon item={item} size={inCalendar ? 14 : 16} />
            <Typography variant={inCalendar ? "caption" : "body2"} noWrap={inCalendar}
              sx={{ minWidth: 0, fontWeight: 600, lineHeight: 1.35, overflowWrap: "anywhere" }}>{title}</Typography>
          </Stack>
          <Typography variant="caption" color="text.secondary" noWrap={inCalendar}
            sx={{ display: "block", lineHeight: 1.35, ...(inCalendar && { "@container calendar-grid (max-height: 820px)": { display: "none" } }) }}>
            {inCalendar ? [time, item.location].filter(Boolean).join(" · ") : item.location}
          </Typography>
        </Box>
        {!inCalendar && <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0, whiteSpace: "nowrap" }}>{time}</Typography>}
      </Stack>
    </Tooltip>
  );
}

function AssignmentStatusIcon({ status, size }: {
  status: AssignmentStatus; size: number;
}) {
  const color = status.color === "default" ? "text.secondary" : `${status.color}.main`;
  return <status.Icon titleAccess={status.label} sx={{ color, fontSize: size, flexShrink: 0 }} />;
}

function DayMarks({ items, campus }: { items: CalendarAssignment[]; campus: CampusItem[] }) {
  const groups: { Icon: AssignmentStatus["Icon"]; color: string; labels: Map<string, number>; count: number }[] = [];
  function add(Icon: AssignmentStatus["Icon"], color: string, label: string) {
    let group = groups.find(value => value.Icon === Icon && value.color === color);
    if (!group) {
      group = { Icon, color, labels: new Map(), count: 0 };
      groups.push(group);
    }
    group.count++;
    group.labels.set(label, (group.labels.get(label) ?? 0) + 1);
  }
  const addStatus = ({ status }: CalendarAssignment) =>
    add(status.Icon, status.color === "default" ? "text.secondary" : status.color + ".main", status.label);
  items.filter(item => item.status.needsAction).forEach(addStatus);
  for (const item of campus) if (item.kind === "exam") add(QuizOutlinedIcon, "error.main", "考试");
  items.filter(item => !item.status.needsAction).forEach(addStatus);

  return groups.map(({ Icon, color, labels, count }, index) => (
    <Tooltip key={index} title={[...labels].map(([label, n]) => label + " × " + n).join(" · ")}>
      <Box component="span" aria-hidden sx={{ display: "inline-flex", alignItems: "center", color,
        fontSize: 11, fontWeight: 650, lineHeight: 1, whiteSpace: "nowrap", gap: "1px" }}>
        <Icon sx={{ fontSize: 14 }} />
        {count === 2 && <Icon sx={{ fontSize: 14 }} />}
        {count >= 3 && <span>×{count}</span>}
      </Box>
    </Tooltip>
  ));
}

function DayEntries({ entries, date }: { entries: { key: string; content: ReactNode }[]; date: Dayjs }) {
  const [expanded, setExpanded] = useState(false);
  const extra = entries.length - 3;
  return <Stack spacing={0.25} sx={{ "@container calendar-grid (max-width: 670px) or (max-height: 400px)": { display: "none" } }}>
    {entries.slice(0, 3).map(entry => <Fragment key={entry.key}>{entry.content}</Fragment>)}
    {extra > 0 && <Button size="small" aria-expanded={expanded}
      aria-label={date.format("M 月 D 日") + (expanded ? "，收起日程" : "，展开另有 " + extra + " 项")}
      onClick={event => { event.stopPropagation(); setExpanded(value => !value); }}
      sx={{ alignSelf: "flex-start", gap: .5, minWidth: 0, px: .5, py: .25, fontSize: 12 }}>
      {expanded ? "收起" : "另有 " + extra + " 项"}
      {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
    </Button>}
    {expanded && entries.slice(3).map(entry => <Fragment key={entry.key}>{entry.content}</Fragment>)}
  </Stack>;
}

// Keep the distinguishing part of similar titles visible when the cell narrows.
function GridTitle({ title, siblings }: { title: string; siblings: CalendarAssignment[] }) {
  const chars = Array.from(title);
  let shared = 0;
  for (const other of siblings) {
    if (other.title === title) continue;
    const peer = Array.from(other.title);
    let i = 0;
    while (i < chars.length && chars[i] === peer[i]) i++;
    shared = Math.max(shared, i);
  }
  if (shared < 4 || shared === chars.length) return title;
  const split = Math.min(shared, Math.max(1, chars.length - 4));
  return <Box component="span" sx={{ display: "flex", minWidth: 0 }}>
    <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis" }}>{chars.slice(0, split).join("")}</Box>
    <Box component="span" sx={{ flexShrink: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}>{chars.slice(split).join("")}</Box>
  </Box>;
}

function AssignmentLink({ item, siblings, now }: {
  siblings?: CalendarAssignment[];
  item: CalendarAssignment;
  now: Dayjs;
}) {
  const inCalendar = !!siblings;
  const theme = useTheme();
  const color = item.color || theme.palette.primary.main;
  const { status } = item;
  const dateLabel = item.closes ? "关闭" : "截止";
  const calendarTitle = `${item.title} · ${item.courseName} · ${status.label} · ${dateLabel} ${item.date.format("HH:mm")}`;

  return (
    <Tooltip title={inCalendar ? calendarTitle : status.label} placement="top" describeChild>
      <MuiLink
        component={RouterLink}
        to={`/assignments?id=${item.courseId}&assignmentId=${item.assignmentId}`}
        underline="hover"
        onClick={inCalendar ? (event) => event.stopPropagation() : undefined}
        sx={{
          display: "flex", justifyContent: "space-between", gap: 0.75, minWidth: 0,
          px: inCalendar ? 0.5 : 0.75, py: inCalendar ? 0.25 : 0.5,
          borderLeft: "3px solid", borderColor: color, borderRadius: "4px",
          bgcolor: inCalendar ? alpha(color, 0.1) : undefined,
          color: "text.primary",
          "&:hover": { bgcolor: alpha(color, 0.16) },
        }}
      >
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Stack direction="row" alignItems="center" gap={0.5} sx={{ minWidth: 0 }}>
            <Typography component="span" variant={inCalendar ? "caption" : "body2"}
              noWrap={inCalendar} sx={{ minWidth: 0, fontWeight: 600, overflowWrap: "anywhere", lineHeight: 1.35 }}>
              {siblings && siblings.length > 1 ? <GridTitle title={item.title} siblings={siblings} /> : item.title}
            </Typography>
            <AssignmentStatusIcon status={status} size={inCalendar ? 14 : 16} />
          </Stack>
          <Typography component="span" variant="caption" color="text.secondary"
            noWrap={inCalendar} sx={{ display: "block", overflowWrap: "anywhere", lineHeight: 1.35, ...(inCalendar && { "@container calendar-grid (max-height: 820px)": { display: "none" } }) }}>
            {item.courseName}
          </Typography>
        </Box>
        {!inCalendar && (
          <Stack alignItems="flex-end" sx={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>
            <Typography component="time" dateTime={item.date.toISOString()} variant="caption" color="text.secondary">
              {dateLabel} {item.date.format("M/D HH:mm")}
            </Typography>
            {status.needsAction && item.date.isAfter(now) && (
              <Typography variant="caption" color={item.date.diff(now, "hour") < 24 ? "warning.main" : "text.secondary"}>
                {getRemainingTime(item.date, now)}
              </Typography>
            )}
          </Stack>
        )}
      </MuiLink>
    </Tooltip>
  );
}

function Agenda({ title, result, empty, now, lockLoading, subtitle, calendarNotes = [], campusItems = [] }: {
  title: string; result?: CalendarResult; empty: string; now: Dayjs; lockLoading?: boolean;
  subtitle?: string; calendarNotes?: string[]; campusItems?: CampusItem[];
}) {
  const items = result?.items ?? [];
  const pendingItems = items.filter((item) => item.status.needsAction);
  const pending = pendingItems.length;
  return (
    <Box component="section" aria-label={title}>
      <Stack direction="row" alignItems="baseline" justifyContent="space-between" flexWrap="wrap" columnGap={1}
        sx={{ mb: 0.75 }}>
        <Typography component="h2" variant="subtitle1" fontWeight={700}>{title}</Typography>
        {pending > 0 && (
          <Typography variant="caption" color="warning.main">{pending} 项待处理</Typography>
        )}
      </Stack>

      {subtitle && <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>{subtitle}</Typography>}
      {(items.length > 0 || campusItems.length > 0) && (
        <Stack spacing={0.5} sx={{ mb: !result || result.error || !items.length ? 0.75 : 0 }}>
          {pendingItems.map((item) => <AssignmentLink key={item.key} item={item} now={now} />)}
          {campusItems.map((item) => <CampusScheduleItem key={item.key} item={item} />)}
          {items.filter((item) => !item.status.needsAction).map((item) => <AssignmentLink key={item.key} item={item} now={now} />)}
        </Stack>
      )}
      {!!calendarNotes.length && <Stack spacing={0.5} sx={{ my: 1.5, py: 1, px: 1.5, borderRadius: 1.5, bgcolor: "action.hover" }}>
        <Typography variant="caption" fontWeight={650} color="text.secondary">校历提醒</Typography>
        {calendarNotes.map(note => <Typography key={note} variant="body2">{note}</Typography>)}
      </Stack>}
      {!result ? <LinearProgress aria-label={`正在加载${title}`} /> : result.error ? (
        <Typography variant="body2" color="warning.main">部分作业未能读取，请在 Canvas 核对。</Typography>
      ) : !items.length && !campusItems.length && !calendarNotes.length && !lockLoading && (
        <Typography variant="body2" color="text.secondary">{empty}</Typography>
      )}
    </Box>
  );
}

function MonthMenu({ current, choose }: { current: Dayjs; choose: (value: Dayjs) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [year, setYear] = useState(current.year());
  return <>
    <Button color="inherit" aria-label={"选择月份 · " + current.format("YYYY 年 M 月")} aria-haspopup="dialog"
      aria-expanded={!!anchor} endIcon={<ChevronDown size={15} />} sx={{ px: .75, fontSize: 20, fontWeight: 700, whiteSpace: "nowrap" }}
      onClick={event => { setYear(current.year()); setAnchor(event.currentTarget); }}>{current.format("YYYY 年 M 月")}</Button>
    <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)} disableScrollLock
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}
      slotProps={{ paper: { role: "dialog", "aria-label": "选择月份", sx: { p: 1.5, mt: .5, width: 280, borderRadius: 2 } } }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" mb={1}>
        <IconButton size="small" aria-label="上一年" onClick={() => setYear(year - 1)}><ChevronLeftRoundedIcon /></IconButton>
        <Typography fontWeight={650}>{year} 年</Typography>
        <IconButton size="small" aria-label="下一年" onClick={() => setYear(year + 1)}><ChevronRightRoundedIcon /></IconButton>
      </Stack>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: .5 }}>
        {Array.from({ length: 12 }, (_, month) => {
          const selected = year === current.year() && month === current.month();
          return <Button key={month} variant={selected ? "contained" : "text"} color={selected ? "primary" : "inherit"}
            aria-pressed={selected} onClick={() => { choose(current.startOf("year").year(year).month(month)); setAnchor(null); }}>{month + 1} 月</Button>;
        })}
      </Box>
    </Popover>
  </>;
}

export default function CalendarPage({ today = false }: { today?: boolean }) {
  const { layout } = useWorkspace();
  const surface = useContext(PaneSurface);
  const monthHeading = useRef<HTMLHeadingElement>(null);
  const location = useLocation();
  const requested = !today && new URLSearchParams(location.search).get("date");
  const target = requested && dateKey(dayjs(requested)) === requested ? dayjs(requested) : undefined;
  // A dated link gets its own history entry. Returning to it restores subsequent
  // browsing, without replacing the regular calendar's remembered month or view.
  const calendarKey = today ? "today" : target ? "calendar:" + location.key : "calendar";
  const [preferredView, saveView] = usePreference("canvas-calendar-view", ["month", "agenda", "pending"] as const);
  const [linkedView, setLinkedView] = usePageState<typeof preferredView>(calendarKey + ":view", "month");
  const view = target ? linkedView : preferredView;
  const setView = target ? setLinkedView : saveView;
  const [showUpcoming, setShowUpcoming] = useState(false);
  const selectedCell = useRef<HTMLDivElement>(null);
  const [reveal, setReveal] = usePageState(calendarKey + ":reveal", !!target);
  const [now, setNow] = useState(() => dayjs());
  const [weekOffset, setWeekOffset] = usePageState("today:week", 0);
  const dayStart = now.startOf("day").add(today ? weekOffset * 7 : 0, "day").valueOf();
  const start = useMemo(() => dayjs(dayStart), [dayStart]);
  const from = today ? start : now;
  const until = useMemo(() => today ? start.add(6, "day").endOf("day") : now.add(7, "day"), [today, start, now]);
  const [currentMonth, setCurrentMonth] = usePageState(calendarKey + ":month", () => (target ?? dayjs()).startOf("month"));
  const [selectedDate, setSelectedDate] = usePageState(calendarKey + ":date", () => target ?? dayjs());
  const config = useConfigSelector((state) => state.config.data);
  const { token, account_type: accountType, experimental_campus_schedule: campusEnabled, ja_auth_cookie: extraLogin } = config ?? {};
  const accountScope = useMemo(() => token === undefined ? undefined : { token, accountType }, [token, accountType]);
  const campusScope = useMemo(() => campusEnabled && accountScope ? { accountScope, extraLogin } : undefined,
    [accountScope, campusEnabled, extraLogin]);
  const [sourceState, setSourceState] = useState<{ scope: object; data: CalendarSources }>();
  const sources = sourceState && sourceState.scope === accountScope ? sourceState.data : undefined;
  const [colorState, setColorState] = useState<{ scope: object; colors: Colors["custom_colors"] }>();
  const colors = colorState && colorState.scope === accountScope ? colorState.colors : emptyColors;
  const [sourceErrorScope, setSourceErrorScope] = useState<object>();
  const sourceError = Boolean(accountScope && sourceErrorScope === accountScope);
  const [lockState, setLockState] = useState<{
    sources: CalendarSources; contextKey: string; events: CalendarEvent[]; incomplete: boolean;
  }>();
  const [academicCalendars, setAcademicCalendars] = useState<AcademicCalendar[]>([]);
  const dates = useMemo(() => getMonthGridDates(currentMonth), [currentMonth]);
  const gridStartYear = academicYear(dates[0]);
  const gridEndYear = academicYear(dates[dates.length - 1]);
  const upcomingStartYear = academicYear(dayjs(dayStart));
  const upcomingEndYear = academicYear(dayjs(dayStart).add(7, "day"));

  useEffect(() => {
    let active = true;
    const years = [...new Set([gridStartYear, gridEndYear, upcomingStartYear, upcomingEndYear])];
    void Promise.all(years.map(loadAcademicCalendar)).then((calendars) => {
      if (active) setAcademicCalendars(calendars.filter((calendar): calendar is AcademicCalendar => calendar !== null));
    });
    return () => { active = false; };
  }, [gridStartYear, gridEndYear, upcomingStartYear, upcomingEndYear]);

  useEffect(() => {
    let timer: number;
    const tick = () => {
      window.clearTimeout(timer);
      setNow(dayjs());
      timer = window.setTimeout(tick, 60_000 - Date.now() % 60_000);
    };
    tick();
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  useEffect(() => {
    if (!accountScope) return;
    let active = true;
    void invoke<Colors>("get_colors").then(({ custom_colors }) => {
      if (active) setColorState({ scope: accountScope, colors: custom_colors });
    }, () => {});
    void invoke<Course[]>("list_courses").then((courses) => {
      if (!active) return;
      const courseMap = new Map<string, Course>();
      const studentCourseIds = new Set<number>();
      for (const course of courses) {
        courseMap.set(`course_${course.id}`, course);
        const isStudent = course.enrollments?.some(({ type, role }) =>
          ["student", "StudentEnrollment", "TemporaryStudentEnrollment"].includes(type) ||
          role === "StudentEnrollment" || role === "TemporaryStudentEnrollment"
        );
        if (isStudent) studentCourseIds.add(course.id);
      }
      setSourceState({ scope: accountScope, data: { courses: courseMap, studentCourseIds } });
    }, () => { if (active) setSourceErrorScope(accountScope); });
    return () => { active = false; };
  }, [accountScope]);

  const gridRange = useMemo(() => ({
    start: dateKey(dates[0]), end: dateKey(dates[dates.length - 1]),
  }), [dates]);
  const upcomingRange = useMemo(() => ({
    start: dateKey(dayjs(dayStart)), end: dateKey(dayjs(dayStart).add(today ? 6 : 7, "day")),
  }), [dayStart, today]);
  const monthRange = today ? upcomingRange : gridRange;
  const monthLockCodes = useMemo(() => lockDateCourseCodes(sources, monthRange), [sources, monthRange]);
  const upcomingLockCodes = useMemo(() => lockDateCourseCodes(sources, upcomingRange), [sources, upcomingRange]);
  const lockContextKey = [...new Set([...monthLockCodes, ...upcomingLockCodes])].sort().join(",");
  const lockContextCodes = useMemo(() => lockContextKey ? lockContextKey.split(",") : [], [lockContextKey]);
  const activeLocks = lockState?.sources === sources ? lockState : undefined;
  const refreshingIncomplete = activeLocks?.incomplete && activeLocks.contextKey !== lockContextKey;
  const loadedLockCodes = new Set(refreshingIncomplete ? [] : activeLocks?.contextKey.split(",") ?? []);
  const monthLockLoading = monthLockCodes.some((code) => !loadedLockCodes.has(code));
  const upcomingLockLoading = upcomingLockCodes.some((code) => !loadedLockCodes.has(code));
  const lockLoading = monthLockLoading || upcomingLockLoading;
  const lockDateError = activeLocks?.contextKey === lockContextKey && activeLocks.incomplete;
  const monthLockEvents = useMemo(() => {
    const codes = new Set(monthLockCodes);
    return activeLocks?.events.filter((event) => codes.has(event.context_code)) ?? emptyEvents;
  }, [activeLocks, monthLockCodes]);
  const upcomingLockEvents = useMemo(() => {
    const codes = new Set(upcomingLockCodes);
    return activeLocks?.events.filter((event) => codes.has(event.context_code)) ?? emptyEvents;
  }, [activeLocks, upcomingLockCodes]);

  const fetchCanvasRange = useCallback((range: CalendarRange) => sources
    ? loadDatedEvents(sources, dayjs(range.start).startOf("day"), dayjs(range.end).endOf("day"))
    : Promise.resolve(emptyEvents), [sources]);
  const dated = useCalendarRanges(sources, monthRange, upcomingRange, fetchCanvasRange, 60_000);
  const fetchCampusRange = useCallback((range: CalendarRange) =>
    invoke<CampusSchedule>("get_campus_schedule", { startDate: range.start, endDate: range.end }), []);
  const campusTtl = useCallback((value: CampusSchedule) =>
    value.courses.error || value.exams.error ? 0 : 300_000, []);
  const campus = useCalendarRanges(campusScope, monthRange, upcomingRange, fetchCampusRange, campusTtl);

  useEffect(() => {
    if (!sources || !lockContextCodes.length) return;
    let active = true;
    const studentCourseIds: number[] = [];
    const contextCodes: string[] = [];
    for (const code of lockContextCodes) {
      const course = sources.courses.get(code);
      if (course && sources.studentCourseIds.has(course.id)) studentCourseIds.push(course.id);
      else contextCodes.push(code);
    }
    void invoke<{ events: CalendarEvent[]; incomplete: boolean }>("list_calendar_assignments_with_only_lock_dates", {
      contextCodes, studentCourseIds,
    }).then((result) => {
      if (active) setLockState({ sources, contextKey: lockContextKey, ...result });
    }, () => {
      if (active) setLockState({ sources, contextKey: lockContextKey, events: [], incomplete: true });
    });
    return () => { active = false; };
  }, [sources, lockContextCodes, lockContextKey]);

  const selectDate = useCallback((date: Dayjs) => {
    setShowUpcoming(false);
    setCurrentMonth((previous) => previous.isSame(date, "month") ? previous : date.startOf("month"));
    setSelectedDate(date);
  }, [setCurrentMonth, setSelectedDate]);

  const changeMonth = useCallback((date: Dayjs) => {
    const now = dayjs();
    selectDate(date.isSame(now, "month") ? now : date.startOf("month"));
  }, [selectDate]);

  useEffect(() => {
    const handleArrowKey = (event: KeyboardEvent) => {
      if (today || (surface && !surface.contains(event.target as Node))) return;
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      if (event.target instanceof Element && event.target.closest(
        "input, textarea, select, [contenteditable], [role=dialog], [role=menu], [role=separator], [role=tablist], [role=slider], aside"
      )) return;
      changeMonth(currentMonth.add(event.key === "ArrowRight" ? 1 : -1, "month"));
    };
    document.addEventListener("keydown", handleArrowKey);
    return () => document.removeEventListener("keydown", handleArrowKey);
  }, [changeMonth, currentMonth, today, surface]);

  const visibleMonth = dated.month;
  const visibleUpcoming = dated.upcoming;
  const upcoming = useMemo(() => sources && visibleUpcoming && ({
    items: collectAssignments(sources, colors, [...(visibleUpcoming.value ?? []), ...upcomingLockEvents], from, until, now),
    error: visibleUpcoming.error || (lockDateError && upcomingLockCodes.length > 0),
  }), [sources, colors, visibleUpcoming, upcomingLockEvents, from, until, now, lockDateError, upcomingLockCodes]);
  const monthCampusItems = useMemo(() => collectCampusItems(campus.month?.value,
    dates[0], dates[dates.length - 1].endOf("day")), [campus.month, dates]);
  const upcomingCampusItems = useMemo(() => collectCampusItems(campus.upcoming?.value, from, until),
    [campus.upcoming, from, until]);
  const campusByDate = useMemo(() => {
    const byDate = new Map<string, CampusItem[]>();
    for (const item of monthCampusItems) {
      const key = dateKey(item.date);
      const entries = byDate.get(key) ?? [];
      entries.push(item);
      byDate.set(key, entries);
    }
    return byDate;
  }, [monthCampusItems]);
  const campusLoading = Boolean(campusScope && (!campus.month || !campus.upcoming));
  const gridLoading = (!visibleMonth && !sourceError) || monthLockLoading || !!(campusScope && !campus.month);
  useEffect(() => {
    if (!reveal || today || view !== "month") return;
    const cell = selectedCell.current;
    if (!cell) return;
    // Rows may grow as course, exam and assignment data arrive. Stop as soon
    // as the grid settles or the user starts navigating it themselves.
    const stop = () => setReveal(false);
    const frame = requestAnimationFrame(() => {
      const pane = cell.closest("section");
      const anchor = pane && cell.clientHeight > pane.clientHeight ? cell.firstElementChild : cell;
      anchor?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      if (!gridLoading) stop();
    });
    const pane = cell.closest("section");
    const events = ["wheel", "pointerdown", "keydown"];
    for (const event of events) pane?.addEventListener(event, stop, true);
    return () => {
      cancelAnimationFrame(frame);
      for (const event of events) pane?.removeEventListener(event, stop, true);
    };
  }, [reveal, today, view, selectedDate, gridLoading, setReveal]);
  const campusWarnings = [...new Set([campus.month, campus.upcoming].flatMap((result) => [
    result?.error && "无法读取课表或考试安排，请检查额外登录态。",
    result?.value?.courses.error && `交大日历：${result.value.courses.error}`,
    result?.value?.exams.error && `考试安排：${result.value.exams.error}`,
  ].filter((error): error is string => Boolean(error))))];
  const academicEvents = useMemo(() => collectAcademicEvents(academicCalendars), [academicCalendars]);
  const weeks = useMemo(() => dates.map((date) => academicWeek(date, academicCalendars)), [dates, academicCalendars]);
  const showWeeks = weeks.some(Boolean);
  const columns = showWeeks ? academicWeekColumns : weekColumns;
  // Calendar returns concrete, school-adjusted occurrences. Only flag a
  // potential conflict if both dates were actually fetched without errors.
  const courseWindows = [
    { range: monthRange, data: campus.month?.value?.courses },
    { range: upcomingRange, data: campus.upcoming?.value?.courses },
  ];
  const courseDataCovers = (date: string) => courseWindows.some(({ range, data }) =>
    data && !data.error && range.start <= date && range.end >= date);
  const courseDates = new Set(courseWindows.flatMap(({ data }) =>
    (data?.events ?? []).map((event) => event.start.slice(0, 10))));
  const teachingSwaps = academicCalendars.flatMap((calendar) => calendar.teachingSwaps);
  const holidays = academicCalendars.flatMap((calendar) => calendar.holidays ?? []);
  const scheduleWarnings = [
    ...teachingSwaps
      .filter((swap) => swap.followsDate && courseDataCovers(swap.date) && courseDataCovers(swap.followsDate)
        && courseDates.has(swap.followsDate) && !courseDates.has(swap.date))
      .map((swap) => ({ date: swap.date, detail: "交大日历未列出该调休日的补课安排，请核对课程通知。" })),
    ...[...courseDates].filter((date) => courseDataCovers(date)
      && holidays.some((holiday) => holiday.start <= date && holiday.end >= date)
      && !teachingSwaps.some((swap) => swap.date === date))
      .map((date) => ({ date, detail: "校历标注当天放假，但交大日历仍有课程，请核对课程通知。" })),
  ];
  const selectedWeek = academicWeek(selectedDate, academicCalendars);
  const notesOnDay = (key: string) => [...new Set([
    ...academicEventsOnDate(academicEvents, key).map(event => event.detail),
    ...scheduleWarnings.filter(warning => warning.date === key).map(warning => warning.detail),
  ])];
  const selectedNotes = notesOnDay(dateKey(selectedDate));
  const upcomingNotes = [
    ...academicEvents.filter((event) => event.start <= upcomingRange.end && event.end >= upcomingRange.start)
      .map((event) => `${academicEventDateLabel(event)} · ${event.detail}`),
    ...scheduleWarnings.filter((warning) => upcomingRange.start <= warning.date && warning.date <= upcomingRange.end)
      .map((warning) => `${dayjs(warning.date).format("M/D")} · ${warning.detail}`),
  ];
  const byDate = useMemo(() => {
    const indexed = new Map<string, CalendarAssignment[]>();
    if (!sources || !visibleMonth) return indexed;
    const monthItems = collectAssignments(
      sources, colors, [...(visibleMonth.value ?? []), ...monthLockEvents], dates[0], dates[dates.length - 1].endOf("day"), now
    );
    for (const item of monthItems) {
      const key = dateKey(item.date);
      const group = indexed.get(key);
      if (group) group.push(item);
      else indexed.set(key, [item]);
    }
    return indexed;
  }, [sources, colors, visibleMonth, monthLockEvents, dates, now]);

  const todayCourses = useMemo(() => sources ? [...sources.courses.values()] : [], [sources]);
  usePageContext(today ? undefined : { note: view !== "month" ? "查看月份 " + currentMonth.format("YYYY-MM")
    : showUpcoming ? "日程范围 " + dateKey(from) + " 至 " + dateKey(until) : "查看日期 " + dateKey(selectedDate) });
  if (today) return <BasicLayout>
    <PageAgentAction />
    <Today now={now} start={start} onWeek={setWeekOffset} offset={weekOffset} courses={todayCourses}
      assignments={upcoming?.items ?? []} campus={upcomingCampusItems}
      loading={(!sourceError && !upcoming) || upcomingLockLoading || campusLoading}
      warning={sourceError || upcoming?.error || lockDateError}
      calendarNotes={[...new Set(upcomingNotes)]} notesOnDay={notesOnDay} weekFor={date => academicWeek(date, academicCalendars)?.label}
      campusError={!!(campus.upcoming?.error || campus.upcoming?.value?.courses.error || campus.upcoming?.value?.exams.error)} />
  </BasicLayout>;

  const monthLabel = currentMonth.format("YYYY 年 M 月");
  const adjacentLabel = (date: Dayjs) => date.format(date.isSame(currentMonth, "year") ? "M 月" : "YYYY 年 M 月");
  const goToMonth = (date: Dayjs) => {
    changeMonth(date);
    monthHeading.current?.focus({ preventScroll: true });
    monthHeading.current?.closest("section")?.scrollTo?.({ top: 0 });
  };
  const agenda = dates.filter(date => date.isSame(currentMonth, "month")).flatMap(date => {
    const key = dateKey(date);
    const assignments = (byDate.get(key) ?? []).filter(item => view !== "pending" || item.status.needsAction);
    const campusItems = view === "pending" ? [] : campusByDate.get(key) ?? [];
    const notes = view === "pending" ? [] : [
      ...academicEventsOnDate(academicEvents, key).map(event => event.detail),
      ...scheduleWarnings.filter(warning => warning.date === key).map(warning => warning.detail),
    ];
    return assignments.length || campusItems.length || notes.length ? [{ key, date, assignments, campusItems, notes }] : [];
  });

  return (
    <BasicLayout scrollKey={calendarKey} fillHeight>
      <PageAgentAction />
      <Stack component="main" aria-label="课程日历" sx={{ containerType: "inline-size", minHeight: 0, height: "100%",
        px: { xs: 1.5, md: 3 }, pt: 1.5, pb: 2, gap: 1.5 }}>
        <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center" justifyContent="space-between">
          <Stack direction="row" alignItems="center" gap={.5}>
            <MonthMenu current={currentMonth} choose={changeMonth} />
            <Tooltip title="回到今天">
              <IconButton size="small" aria-label="回到今天" onClick={() => { selectDate(dayjs()); setView("month"); setReveal(true); }}>
                <TodayRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="上个月">
              <IconButton size="small" aria-label="上个月" onClick={() => changeMonth(currentMonth.subtract(1, "month"))}>
                <ChevronLeftRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="下个月">
              <IconButton size="small" aria-label="下个月" onClick={() => changeMonth(currentMonth.add(1, "month"))}>
                <ChevronRightRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
          <ToggleButtonGroup value={view} size="small" exclusive aria-label="日程视图"
            onChange={(_, value) => { if (value) setView(value); }}
            sx={{ "& button": { border: "none", px: 1.75, py: 0.75 } }}>
            <ToggleButton value="month">月历</ToggleButton>
            <ToggleButton value="agenda">日程清单</ToggleButton>
            <ToggleButton value="pending">待办作业</ToggleButton>
          </ToggleButtonGroup>
        </Stack>

        {lockDateError && <Alert severity="warning">部分只设置了关闭日期的作业可能未显示。</Alert>}
        {(!visibleMonth && !sourceError || lockLoading || campusLoading) && (
          <PageActivity label={visibleMonth ? "正在更新日程" : "正在加载月历"}
            detail={[lockLoading && "正在补充仅设关闭日期的作业", campusLoading && "正在读取课程和考试安排"].filter(Boolean).join(" · ")} />
        )}
        {campusWarnings.map((warning) => <Alert key={warning} severity="warning">{warning}</Alert>)}
        {sourceError && <Alert severity="error">无法读取 Canvas 课程日历。</Alert>}
        <Box sx={{
          display: "grid", minHeight: 0, flex: 1, gap: 2.5, overflowY: "auto",
          gridTemplateColumns: "minmax(0, 1fr)",
          ...(view === "month" && {
            gridTemplateRows: "minmax(0, 58%) minmax(0, 1fr)",
            "@container (min-width: 980px)": {
              gridTemplateRows: "minmax(0, 1fr)", ...splitColumns(layout, "clamp(264px, 24%, 390px)"),
            },
          }),
        }}>
          <Box component="section" sx={{ minWidth: 0, minHeight: 0, overflowY: "auto", container: "calendar-grid / size",
            display: "flex", flexDirection: "column", scrollPaddingTop: "34px" }}
            aria-label={monthLabel + (view === "month" ? "作业日历" : view === "agenda" ? "日程清单" : "待办作业")}>
            {view === "month" ? <>
            <Box sx={{ display: "grid", gridTemplateColumns: columns, bgcolor: "background.paper", position: "sticky", top: 0, zIndex: 1 }}>
              {showWeeks && (
                <Typography variant="caption" align="center" color="text.secondary" sx={{ py: 0.75, fontSize: 11 }}>周次</Typography>
              )}
              {weekdayLabels.map((label) => (
                <Typography key={label} variant="caption" align="center" color="text.secondary" sx={{ py: 0.75 }}>
                  {label}
                </Typography>
              ))}
            </Box>
            <Box sx={{ display: "grid", flex: 1, gridTemplateColumns: columns, alignContent: "stretch", gridAutoRows: "minmax(min-content, auto)" }}>
              {dates.map((date, index) => {
                const key = dateKey(date);
                const items = byDate.get(key) ?? [];
                const campusItems = campusByDate.get(key) ?? [];
                const entries = [
                  ...items.filter((item) => item.status.needsAction).map((item) => ({ key: item.key, content: <AssignmentLink item={item} now={now} siblings={items} /> })),
                  ...campusItems.filter((item) => item.kind === "exam").map((item) => ({ key: item.key, content: <CampusScheduleItem item={item} inCalendar /> })),
                  ...campusItems.filter((item) => item.kind === "course").map((item) => ({ key: item.key, content: <CampusScheduleItem item={item} inCalendar /> })),
                  ...items.filter((item) => !item.status.needsAction).map((item) => ({ key: item.key, content: <AssignmentLink item={item} now={now} siblings={items} /> })),
                ];
                const dayEvents = academicEventsOnDate(academicEvents, key);
                const dayEventDetails = dayEvents.map((event) => event.detail).join("；");
                const rowWeeks = index % 7 === 0
                  ? [...new Map(weeks.slice(index, index + 7).filter((week): week is AcademicWeek => Boolean(week))
                    .map((week) => [week.key, week])).values()]
                  : [];
                const pending = items.filter((item) => item.status.needsAction).length;
                const inMonth = date.isSame(currentMonth, "month");
                const isToday = date.isSame(now, "day");
                const selected = date.isSame(selectedDate, "day");

                return (
                  <Fragment key={key}>
                    {showWeeks && index % 7 === 0 && (
                      <Stack alignItems="center" justifyContent="center" spacing={0.25}
                        sx={{ borderTop: "1px solid", borderRight: "1px solid", borderColor: "divider", px: 0.25 }}>
                        {rowWeeks.map((week) => (
                          <Tooltip key={week.key} title={week.detail} placement="top">
                            <Typography variant="caption" align="center" color={week.exam ? "info.main" : "text.secondary"}
                              sx={{ fontSize: { xs: 10, md: 11 }, lineHeight: 1.3 }}>
                              {week.label}{week.exam && <Box component="span" sx={{ display: "block" }}>考试</Box>}
                            </Typography>
                          </Tooltip>
                        ))}
                      </Stack>
                    )}
                    <Stack ref={selected ? selectedCell : undefined} spacing={0.25} onClick={() => selectDate(date)} sx={{
                      cursor: "pointer", minWidth: 0, minHeight: 68, p: .5, "@container calendar-grid (max-width: 670px) or (max-height: 400px)": { minHeight: 36, p: 0 },
                      borderTop: "1px solid", borderRight: index % 7 < 6 ? "1px solid" : undefined,
                      borderColor: "divider",
                      bgcolor: selected ? "action.selected" : !inMonth ? "action.hover" : undefined,
                      "&:hover": { bgcolor: selected ? "action.selected" : "action.hover" },
                    }}>
                      <Button size="small" disableRipple
                        aria-pressed={selected} aria-current={isToday ? "date" : undefined}
                        aria-label={`${date.format("M 月 D 日")}，${items.length} 项作业${pending ? `，${pending} 项待处理` : ""}${campusItems.length ? `，${campusItems.length} 项课程或考试` : ""}${dayEventDetails ? `，${dayEventDetails}` : ""}`}
                        sx={{
                          minWidth: 0, minHeight: 29, px: .5, py: 0.25,
                          color: isToday || selected ? "primary.main" : inMonth ? "text.primary" : "text.secondary",
                          alignItems: "flex-start", flexWrap: "wrap", justifyContent: "space-between", gap: 0.5,
                          "&:hover": { bgcolor: "transparent" },
                          "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: -2 },
                        }}>
                        <Box component="span" sx={{
                          display: "flex", alignItems: "center", flexWrap: "wrap", gap: .4, flex: "1 1 auto", minWidth: 0,
                        }}>
                          <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, flexShrink: 0 }}>
                            {date.date()}
                            {isToday && <Box aria-hidden component="span" sx={{ display: { xs: "none", md: "inline" }, fontSize: 10 }}>今天</Box>}
                          </Box>
                          <DayMarks items={items} campus={campusItems} />
                          {campusItems.some(item => item.kind === "course") && <Box component="span" aria-hidden sx={{
                            display: "none", width: 5, height: 5, borderRadius: "50%", bgcolor: "info.main",
                            "@container calendar-grid (max-width: 670px) or (max-height: 400px)": { display: "inline-block" },
                          }} />}
                        </Box>
                        {dayEvents.length > 0 && (
                          <Tooltip title={dayEventDetails} placement="top">
                            <Typography component="span" variant="caption" color={dayEvents[0].color} noWrap
                              sx={{ flexShrink: 0, maxWidth: "55%", fontSize: { xs: 10, md: 11 }, textAlign: "right" }}>
                              {dayEvents.map((event) => event.label).join(" · ")}
                            </Typography>
                          </Tooltip>
                        )}
                      </Button>
                      <DayEntries entries={entries} date={date} />
                    </Stack>
                  </Fragment>
                );
              })}
            </Box>
            </> : <Stack sx={{ width: "100%", maxWidth: 960, mx: "auto" }}>
              <Typography ref={monthHeading} component="h2" tabIndex={-1} aria-live="polite"
                variant="subtitle1" sx={{ position: "absolute", width: "1px", height: "1px", overflow: "hidden", clipPath: "inset(50%)" }}>
                {monthLabel}
              </Typography>
              {agenda.map(({ key, date, assignments, campusItems, notes }) => (
                <Box key={key} sx={{ display: "grid", gridTemplateColumns: "minmax(68px, 15%) minmax(0, 1fr)", gap: 1.5,
                  py: 1.5, borderTop: 1, borderColor: "divider", alignItems: "start" }}>
                  <Button color={date.isSame(now, "day") ? "primary" : "inherit"}
                    onClick={() => { selectDate(date); setView("month"); setReveal(true); }}
                    sx={{ flexDirection: "column", alignItems: "start", fontVariantNumeric: "tabular-nums" }}>
                    <Typography fontWeight={650}>{date.format("M/D")}</Typography>
                    {date.isSame(now, "day") ? "今天" : date.locale("zh-cn").format("ddd")}
                  </Button>
                  <Stack gap={0.75} minWidth={0}>
                    {notes.map((note, index) => <Typography key={index} variant="body2" color="text.secondary">{note}</Typography>)}
                    {[...assignments, ...campusItems].sort((a,b) => a.date.valueOf() - b.date.valueOf()).map(item =>
                      "status" in item ? <AssignmentLink key={item.key} item={item} now={now} /> : <CampusScheduleItem key={item.key} item={item} />)}
                  </Stack>
                </Box>
              ))}
              {visibleMonth?.error && <Alert severity="warning">该月的作业日历暂时无法读取。</Alert>}
              {!agenda.length && visibleMonth && !visibleMonth.error && !lockDateError && !monthLockLoading && !campusLoading &&
                <Typography color="text.secondary" py={6} align="center">{view === "pending" ? "本月没有待办作业" : "本月暂无日程"}</Typography>}
              <Stack direction="row" justifyContent="space-between" alignItems="center" useFlexGap flexWrap="wrap"
                sx={{ borderTop: 1, borderColor: "divider", pt: 1.5, gap: 1 }}>
                <Button startIcon={<ChevronLeftRoundedIcon />} onClick={() => goToMonth(currentMonth.subtract(1, "month"))}>
                  {adjacentLabel(currentMonth.subtract(1, "month"))}
                </Button>
                <Button endIcon={<ChevronRightRoundedIcon />} onClick={() => goToMonth(currentMonth.add(1, "month"))}>
                  {adjacentLabel(currentMonth.add(1, "month"))}
                </Button>
              </Stack>
            </Stack>}
          </Box>
          {view === "month" && <Stack component="aside" gap={2} sx={{ minWidth: 0, minHeight: 0, overflowY: "auto" }}>
            <ToggleButtonGroup exclusive size="small" value={showUpcoming ? "week" : "day"} aria-label="日程范围"
              onChange={(_, value) => { if (value) setShowUpcoming(value === "week"); }}
              sx={{ alignSelf: "start", "& button": { border: 0, px: 1.25, py: .5 } }}>
              <ToggleButton value="day">所选日期</ToggleButton>
              <ToggleButton value="week">未来七天</ToggleButton>
            </ToggleButtonGroup>
            {showUpcoming ? <Agenda title="未来七天" result={sourceError ? { items: [], error: true } : upcoming}
              now={now} lockLoading={upcomingLockLoading} empty="未来七天没有作业截止或关闭。" calendarNotes={[...new Set(upcomingNotes)]} campusItems={upcomingCampusItems} />
              : <Agenda title={selectedDate.format("M 月 D 日事项")} subtitle={selectedWeek?.detail}
                result={sourceError ? { items: [], error: true } : visibleMonth && { items: byDate.get(dateKey(selectedDate)) ?? [], error: visibleMonth.error || (lockDateError && monthLockCodes.length > 0) }}
                empty="当天没有作业截止或关闭。" now={now} lockLoading={monthLockLoading}
                calendarNotes={[...new Set(selectedNotes)]} campusItems={campusByDate.get(dateKey(selectedDate)) ?? []} />}
          </Stack>}
        </Box>
      </Stack>
    </BasicLayout>
  );
}
