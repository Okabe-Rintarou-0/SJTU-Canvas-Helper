import { invoke } from "@tauri-apps/api/core";
import type { SvgIconComponent } from "@mui/icons-material";
import CalendarMonthRoundedIcon from "@mui/icons-material/CalendarMonthRounded";
import EventRepeatRoundedIcon from "@mui/icons-material/EventRepeatRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import ChevronLeftRoundedIcon from "@mui/icons-material/ChevronLeftRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import HelpOutlineRoundedIcon from "@mui/icons-material/HelpOutlineRounded";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import RadioButtonUncheckedRoundedIcon from "@mui/icons-material/RadioButtonUncheckedRounded";
import RemoveCircleOutlineRoundedIcon from "@mui/icons-material/RemoveCircleOutlineRounded";
import ScheduleRoundedIcon from "@mui/icons-material/ScheduleRounded";
import SchoolOutlinedIcon from "@mui/icons-material/SchoolOutlined";
import QuizOutlinedIcon from "@mui/icons-material/QuizOutlined";
import TodayRoundedIcon from "@mui/icons-material/TodayRounded";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  IconButton,
  LinearProgress,
  Link as MuiLink,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { zhCN } from "@mui/x-date-pickers/locales";
import dayjs, { type Dayjs } from "dayjs";
import "dayjs/locale/zh-cn";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import CalendarSubscriptionDialog from "../components/calendar_subscription";
import BasicLayout from "../components/layout";
import { WorkspaceHero } from "../components/workspace_hero";
import { loadAcademicCalendar, type AcademicCalendar } from "../lib/academic_calendar";
import { useCalendarRanges, type CalendarRange } from "../lib/calendar_ranges";
import { useConfigSelector } from "../lib/hooks";
import type { Assignment, CalendarEvent, Colors, Course } from "../lib/model";
import { surfaceCardSx } from "../lib/styles";
import { assignmentSubmissionState } from "../lib/utils";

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

type AssignmentStatus = {
  label: string;
  Icon: SvgIconComponent;
  color: "default" | "error" | "info" | "success" | "warning";
  needsAction?: boolean;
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
const hasPassed = (timestamp: string | null | undefined, now: Dayjs) =>
  Boolean(timestamp && dayjs(timestamp).valueOf() <= now.valueOf());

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

const unknownAssignmentStatus: AssignmentStatus = { label: "状态未知", Icon: HelpOutlineRoundedIcon, color: "default" };

function getAssignmentStatus(assignment: Assignment, isStudent: boolean, now: Dayjs): AssignmentStatus {
  const { submission, needs_grading_count: gradingCount, submission_types: submissionTypes } = assignment;
  if (assignment.published === false) return { label: "未发布", Icon: LockOutlinedIcon, color: "default" };
  if (!isStudent) {
    if (gradingCount == null) return unknownAssignmentStatus;
    return gradingCount > 0
      ? { label: `${gradingCount} 份待批改`, Icon: RadioButtonUncheckedRoundedIcon, color: "warning", needsAction: true }
      : { label: "暂无待批改", Icon: CheckCircleOutlineRoundedIcon, color: "success" };
  }
  if (submission?.excused) return { label: "已免除", Icon: RemoveCircleOutlineRoundedIcon, color: "default" };

  const { required, redo, submitted, graded, missing } = assignmentSubmissionState(assignment);
  if (!redo) {
    if (missing && submitted) {
      return { label: `${graded ? "已评分" : "已提交"} · 标记缺交`, Icon: ErrorOutlineRoundedIcon, color: "warning", needsAction: true };
    }
    const late = submission?.late || submission?.late_policy_status === "late" ? "（迟交）" : "";
    if (graded && !missing) {
      return { label: `已评分${late}`, Icon: CheckCircleOutlineRoundedIcon, color: "success" };
    }
    if (submission?.workflow_state === "pending_review") {
      return { label: `已提交${late} · 待评分`, Icon: ScheduleRoundedIcon, color: "info" };
    }
    if (submitted) {
      return { label: `已提交${late}`, Icon: CheckCircleOutlineRoundedIcon, color: "success" };
    }
    if (!required) {
      return { label: "无需提交", Icon: RemoveCircleOutlineRoundedIcon, color: "default" };
    }
    // Missing data, or a workflow state we don't understand, cannot establish
    // that a student has failed to submit their work.
    if (!submission || !submissionTypes?.length ||
      (submission.workflow_state !== "unsubmitted" && !(graded && missing))) {
      return unknownAssignmentStatus;
    }
  }

  const { due_at: due, lock_at: lock, unlock_at: unlock } = assignment;
  if (hasPassed(lock, now)) {
    return { label: redo ? "已关闭 · 待重新提交" : "已关闭 · 未提交", Icon: LockOutlinedIcon, color: "error" };
  }
  if (unlock && dayjs(unlock).isAfter(now)) {
    return { label: redo ? "待重新提交 · 尚未开放" : "尚未开放", Icon: ScheduleRoundedIcon, color: "info" };
  }
  if (assignment.locked_for_user) {
    return { label: redo ? "待重新提交 · 已锁定" : "已锁定", Icon: LockOutlinedIcon, color: "default" };
  }
  if (hasPassed(due, now)) {
    return { label: redo ? "逾期待重新提交" : "逾期未交", Icon: ErrorOutlineRoundedIcon, color: "error", needsAction: true };
  }
  if (redo) return { label: "待重新提交", Icon: RadioButtonUncheckedRoundedIcon, color: "warning", needsAction: true };
  if (missing) return { label: "标记缺交", Icon: ErrorOutlineRoundedIcon, color: "error", needsAction: true };
  const onPaper = submissionTypes?.includes("on_paper");
  return { label: onPaper ? "待线下提交" : "待提交", Icon: RadioButtonUncheckedRoundedIcon, color: "warning", needsAction: true };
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
      courseName: course.name || event.context_name,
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
    .map((event) => ({ ...event, date: dayjs(event.start.slice(0, 19)), endDate: dayjs(event.end.slice(0, 19)) }))
    .filter((event) => event.date.isValid() && event.endDate.isValid() && event.date.isBefore(end) && event.endDate.isAfter(start))
    .sort((left, right) => left.date.valueOf() - right.date.valueOf());
}

function CampusIcon({ item, size, decorative = false }: { item: CampusItem; size: number; decorative?: boolean }) {
  const Icon = item.kind === "exam" ? QuizOutlinedIcon : SchoolOutlinedIcon;
  return <Icon titleAccess={decorative ? undefined : item.kind === "exam" ? "考试" : "课程"}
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
            sx={{ display: "block", lineHeight: 1.35 }}>
            {inCalendar ? [time, item.location].filter(Boolean).join(" · ") : item.location}
          </Typography>
        </Box>
        {!inCalendar && <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0, whiteSpace: "nowrap" }}>{time}</Typography>}
      </Stack>
    </Tooltip>
  );
}

function getRemainingTime(date: Dayjs, now: Dayjs) {
  const minutes = date.diff(now, "minute");
  if (minutes < 1) return "剩余不足 1 分钟";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days) return `剩 ${days} 天 ${hours % 24} 小时`;
  if (hours) return `剩 ${hours} 小时 ${minutes % 60} 分钟`;
  return `剩 ${minutes} 分钟`;
}

function AssignmentStatusIcon({ status, size, decorative = false }: {
  status: AssignmentStatus; size: number; decorative?: boolean;
}) {
  const color = status.color === "default" ? "text.secondary" : `${status.color}.main`;
  return <status.Icon titleAccess={decorative ? undefined : status.label} sx={{ color, fontSize: size, flexShrink: 0 }} />;
}

function AssignmentLink({ item, inCalendar = false, now }: {
  item: CalendarAssignment;
  inCalendar?: boolean;
  now: Dayjs;
}) {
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
              {item.title}
            </Typography>
            <AssignmentStatusIcon status={status} size={inCalendar ? 14 : 16} />
          </Stack>
          <Typography component="span" variant="caption" color="text.secondary"
            noWrap={inCalendar} sx={{ display: "block", overflowWrap: "anywhere", lineHeight: 1.35 }}>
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

function Agenda({ title, result, empty, now, lockLoading, calendarNotes = [], campusItems = [] }: {
  title: string; result?: CalendarResult; empty: string; now: Dayjs; lockLoading?: boolean;
  calendarNotes?: string[]; campusItems?: CampusItem[];
}) {
  // Dated assignments and lock-only assignments are loaded independently.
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
      {calendarNotes.length > 0 && (
        <Stack spacing={0.25} sx={{ mb: 1 }}>
          {calendarNotes.map((note) => (
            <Typography key={note} variant="caption" color="text.secondary">{note}</Typography>
          ))}
        </Stack>
      )}
      {(items.length > 0 || campusItems.length > 0) && (
        <Stack spacing={0.5} sx={{ mb: !result || result.error || !items.length ? 0.75 : 0 }}>
          {pendingItems.map((item) => <AssignmentLink key={item.key} item={item} now={now} />)}
          {campusItems.map((item) => <CampusScheduleItem key={item.key} item={item} />)}
          {items.filter((item) => !item.status.needsAction).map((item) => <AssignmentLink key={item.key} item={item} now={now} />)}
        </Stack>
      )}
      {!result ? <LinearProgress aria-label={`正在加载${title}`} /> : result.error ? (
        <Typography variant="body2" color="warning.main">部分作业未能读取，请在 Canvas 核对。</Typography>
      ) : !items.length && !lockLoading && (
        <Typography variant="body2" color="text.secondary">{empty}</Typography>
      )}
    </Box>
  );
}

export default function CalendarPage() {
  const [now, setNow] = useState(() => dayjs());
  const dayStart = now.startOf("day").valueOf();
  const [currentMonth, setCurrentMonth] = useState(() => dayjs().startOf("month"));
  const [selectedDate, setSelectedDate] = useState(() => dayjs());
  const config = useConfigSelector((state) => state.config.data);
  const { token, account_type: accountType, experimental_campus_schedule: campusEnabled, ja_auth_cookie: extraLogin } = config ?? {};
  const accountScope = useMemo(() => token === undefined ? undefined : { token, accountType }, [token, accountType]);
  const [subscriptionScope, setSubscriptionScope] = useState<object>();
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
    const timer = window.setInterval(() => setNow(dayjs()), 60_000);
    return () => window.clearInterval(timer);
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

  const monthRange = useMemo(() => ({
    start: dateKey(currentMonth.startOf("month")), end: dateKey(currentMonth.endOf("month")),
  }), [currentMonth]);
  const upcomingRange = useMemo(() => ({
    start: dateKey(dayjs(dayStart)), end: dateKey(dayjs(dayStart).add(7, "day")),
  }), [dayStart]);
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
    setCurrentMonth((previous) => previous.isSame(date, "month") ? previous : date.startOf("month"));
    setSelectedDate(date);
  }, []);

  const changeMonth = useCallback((date: Dayjs) => {
    const now = dayjs();
    selectDate(date.isSame(now, "month") ? now : date.startOf("month"));
  }, [selectDate]);

  useEffect(() => {
    const handleArrowKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      if (event.target instanceof Element && event.target.closest(
        "input, textarea, select, [contenteditable], [role=dialog], [role=menu]"
      )) return;
      changeMonth(currentMonth.add(event.key === "ArrowRight" ? 1 : -1, "month"));
    };
    document.addEventListener("keydown", handleArrowKey);
    return () => document.removeEventListener("keydown", handleArrowKey);
  }, [changeMonth, currentMonth]);

  const visibleMonth = dated.month;
  const visibleUpcoming = dated.upcoming;
  const upcoming = useMemo(() => sources && visibleUpcoming && ({
    items: collectAssignments(sources, colors, [...(visibleUpcoming.value ?? []), ...upcomingLockEvents], now, now.add(7, "day"), now),
    error: visibleUpcoming.error || (lockDateError && upcomingLockCodes.length > 0),
  }), [sources, colors, visibleUpcoming, upcomingLockEvents, now, lockDateError, upcomingLockCodes]);
  const monthCampusItems = useMemo(() => collectCampusItems(campus.month?.value,
    currentMonth.startOf("month"), currentMonth.endOf("month")), [campus.month, currentMonth]);
  const upcomingCampusItems = useMemo(() => collectCampusItems(campus.upcoming?.value, now, now.add(7, "day")),
    [campus.upcoming, now]);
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
  const selectedNotes = [
    ...(selectedWeek ? [selectedWeek.detail] : []),
    ...academicEventsOnDate(academicEvents, dateKey(selectedDate)).map((event) => event.detail),
    ...scheduleWarnings.filter((warning) => warning.date === dateKey(selectedDate)).map((warning) => warning.detail),
  ];
  const upcomingNotes = [
    ...academicEvents.filter((event) => event.start <= dateKey(now.add(7, "day")) && event.end >= dateKey(now))
      .map((event) => `${academicEventDateLabel(event)} · ${event.detail}`),
    ...scheduleWarnings.filter((warning) => upcomingRange.start <= warning.date && warning.date <= upcomingRange.end)
      .map((warning) => `${dayjs(warning.date).format("M/D")} · ${warning.detail}`),
  ];
  const byDate = useMemo(() => {
    const indexed = new Map<string, CalendarAssignment[]>();
    if (!sources || !visibleMonth) return indexed;
    const monthItems = collectAssignments(
      sources, colors, [...(visibleMonth.value ?? []), ...monthLockEvents], currentMonth.startOf("month"), currentMonth.endOf("month"), now
    );
    for (const item of monthItems) {
      const key = dateKey(item.date);
      const group = indexed.get(key);
      if (group) group.push(item);
      else indexed.set(key, [item]);
    }
    return indexed;
  }, [sources, colors, visibleMonth, monthLockEvents, currentMonth, now]);

  return (
    <BasicLayout>
      <Stack spacing={2.5}>
        <WorkspaceHero
          chipLabel="日程管理"
          chipIcon={<CalendarMonthRoundedIcon />}
          title="课程日历"
          description="查看 Canvas 作业的截止时间、提交进度和交大校历。"
          aside={
            <Stack direction="row" alignItems="center" gap={1.5} flexWrap="wrap">
              <Button variant="outlined" startIcon={<EventRepeatRoundedIcon />} disabled={!accountScope}
                onClick={() => setSubscriptionScope(accountScope)}>订阅到外部日历</Button>
              <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale="zh-cn"
                localeText={zhCN.components.MuiLocalizationProvider.defaultProps.localeText}>
                <DatePicker
                  label="选择月份"
                  views={["year", "month"]}
                  openTo="month"
                  format="YYYY 年 M 月"
                  value={currentMonth}
                  closeOnSelect
                  onChange={(date, context) => {
                    if (date && !context.validationError) changeMonth(date);
                  }}
                  sx={{ width: 196, maxWidth: "100%" }}
                />
              </LocalizationProvider>
            </Stack>
          }
        />

        {accountScope && subscriptionScope === accountScope && (
          <CalendarSubscriptionDialog accountType={accountType} onClose={() => setSubscriptionScope(undefined)} />
        )}

        {lockDateError && <Alert severity="warning">部分仅设关闭日期的作业或提交状态未能读取。</Alert>}
        {(lockLoading || campusLoading) && (
          <Typography variant="caption" color="text.secondary">
            {[lockLoading && "正在补充仅设关闭日期的作业", campusLoading && "正在读取课程和考试安排"].filter(Boolean).join(" · ")}…
          </Typography>
        )}
        {campusWarnings.map((warning) => <Alert key={warning} severity="warning">{warning}</Alert>)}
        {sourceError && <Alert severity="error">无法读取 Canvas 课程日历。</Alert>}
        <Box sx={{
          display: "grid", alignItems: "start", gap: 2,
          gridTemplateColumns: { xs: "minmax(0, 1fr)", xl: "minmax(0, 1fr) minmax(230px, 0.32fr)" },
        }}>
          <Card component="section" sx={surfaceCardSx} aria-label={currentMonth.format("YYYY 年 M 月作业日历")}>
            <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ px: 1.25, py: 0.5 }}>
              <Typography variant="caption" color="text.secondary">点击日期查看当天事项</Typography>
              <Stack direction="row" spacing={0.25}>
                <Tooltip title="回到今天">
                  <IconButton size="small" aria-label="回到今天" onClick={() => selectDate(dayjs())}>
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
            </Stack>
            {!visibleMonth && !sourceError && <LinearProgress aria-label="正在加载月历" />}
            <Box sx={{ display: "grid", gridTemplateColumns: columns, bgcolor: "action.hover" }}>
              {showWeeks && (
                <Typography variant="caption" align="center" color="text.secondary" sx={{ py: 0.75, fontSize: 11 }}>周次</Typography>
              )}
              {weekdayLabels.map((label) => (
                <Typography key={label} variant="caption" align="center" color="text.secondary" sx={{ py: 0.75 }}>
                  {label}
                </Typography>
              ))}
            </Box>
            <Box sx={{ display: "grid", gridTemplateColumns: columns }}>
              {dates.map((date, index) => {
                const key = dateKey(date);
                const items = byDate.get(key) ?? [];
                const campusItems = campusByDate.get(key) ?? [];
                const entries = [
                  ...items.filter((item) => item.status.needsAction).map((item) => ({ key: item.key, content: <AssignmentLink item={item} now={now} inCalendar /> })),
                  ...campusItems.filter((item) => item.kind === "exam").map((item) => ({ key: item.key, content: <CampusScheduleItem item={item} inCalendar /> })),
                  ...campusItems.filter((item) => item.kind === "course").map((item) => ({ key: item.key, content: <CampusScheduleItem item={item} inCalendar /> })),
                  ...items.filter((item) => !item.status.needsAction).map((item) => ({ key: item.key, content: <AssignmentLink item={item} now={now} inCalendar /> })),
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
                    <Stack spacing={0.25} onClick={() => selectDate(date)} sx={{
                      cursor: "pointer", minWidth: 0, minHeight: { xs: 46, md: 72 }, p: { xs: 0.25, md: 0.5 },
                      borderTop: "1px solid", borderRight: index % 7 < 6 ? "1px solid" : undefined,
                      borderColor: "divider",
                      bgcolor: selected ? "action.selected" : !inMonth ? "action.hover" : undefined,
                      "&:hover": { bgcolor: selected ? "action.selected" : "action.hover" },
                    }}>
                      <Button size="small" disableRipple
                        aria-pressed={selected} aria-current={isToday ? "date" : undefined}
                        aria-label={`${date.format("M 月 D 日")}，${items.length} 项作业${pending ? `，${pending} 项待处理` : ""}${campusItems.length ? `，${campusItems.length} 项课程或考试` : ""}${dayEventDetails ? `，${dayEventDetails}` : ""}`}
                        sx={{
                          minWidth: 0, minHeight: 34, px: { xs: 0.25, md: 0.75 }, py: 0.25,
                          color: isToday || selected ? "primary.main" : inMonth ? "text.primary" : "text.secondary",
                          alignItems: "baseline", justifyContent: "space-between", gap: 0.5,
                          "&:hover": { bgcolor: "transparent" },
                          "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: -2 },
                        }}>
                        <Box component="span" sx={{
                          display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.25, flex: 1, minWidth: 0,
                        }}>
                          <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, flexShrink: 0 }}>
                            {date.date()}
                            {isToday && <Box aria-hidden component="span" sx={{ display: { xs: "none", md: "inline" }, fontSize: 10 }}>今天</Box>}
                          </Box>
                          {items.map((item) => (
                            <AssignmentStatusIcon key={item.key} status={item.status} size={13} decorative />
                          ))}
                          {campusItems.map((item) => <CampusIcon key={item.key} item={item} size={13} decorative />)}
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
                      <Stack spacing={0.25} sx={{ display: { xs: "none", md: "flex" } }}>
                        {entries.slice(0, 3).map((entry) => <Fragment key={entry.key}>{entry.content}</Fragment>)}
                        {entries.length > 3 && (
                          <Typography variant="caption" color="text.secondary" sx={{ px: 0.5 }}>
                            另有 {entries.length - 3} 项
                          </Typography>
                        )}
                      </Stack>
                    </Stack>
                  </Fragment>
                );
              })}
            </Box>
          </Card>

          <Card sx={surfaceCardSx}>
            <CardContent sx={{ p: 1.75, "&:last-child": { pb: 1.75 } }}>
              <Stack spacing={2} divider={<Box sx={{ borderTop: "1px solid", borderColor: "divider" }} />}>
                <Agenda
                  title={selectedDate.format("M 月 D 日事项")}
                  result={sourceError ? { items: [], error: true } : visibleMonth && {
                    items: byDate.get(dateKey(selectedDate)) ?? [],
                    error: visibleMonth.error || (lockDateError && monthLockCodes.length > 0),
                  }}
                  empty="当天没有作业截止或关闭。"
                  now={now} lockLoading={monthLockLoading}
                  calendarNotes={[...new Set(selectedNotes)]}
                  campusItems={campusByDate.get(dateKey(selectedDate)) ?? []}
                />
                <Agenda title="未来七天" result={sourceError ? { items: [], error: true } : upcoming}
                  now={now} lockLoading={upcomingLockLoading} empty="未来七天没有作业截止或关闭。" calendarNotes={[...new Set(upcomingNotes)]} campusItems={upcomingCampusItems} />
              </Stack>
            </CardContent>
          </Card>
        </Box>
      </Stack>
    </BasicLayout>
  );
}
