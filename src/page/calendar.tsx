import { invoke } from "@tauri-apps/api/core";
import CalendarMonthRoundedIcon from "@mui/icons-material/CalendarMonthRounded";
import ChevronLeftRoundedIcon from "@mui/icons-material/ChevronLeftRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import TodayRoundedIcon from "@mui/icons-material/TodayRounded";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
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
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import BasicLayout from "../components/layout";
import { WorkspaceHero } from "../components/workspace_hero";
import type { Assignment, CalendarEvent, Colors, Course } from "../lib/model";
import { surfaceCardSx } from "../lib/styles";

const weekdayLabels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const weekColumns = "repeat(7, minmax(0, 1fr))";

type CalendarSources = {
  colors: Colors["custom_colors"];
  courses: Map<string, Course>;
  studentCourseIds: Set<number>;
};

type AssignmentStatus = {
  label: string;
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

type CalendarResult = { items: CalendarAssignment[]; error?: true };
type EventResult = { events: CalendarEvent[]; error?: true };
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

function loadDatedEvents(sources: CalendarSources, start: Dayjs, end: Dayjs) {
  if (!sources.courses.size) return Promise.resolve([]);
  return invoke<CalendarEvent[]>("list_calendar_events", {
    contextCodes: [...sources.courses.keys()],
    startDate: start.toISOString(),
    endDate: end.toISOString(),
    includeSubmission: true,
  });
}

function getAssignmentStatus(assignment: Assignment, isStudent: boolean, now: Dayjs): AssignmentStatus {
  const { submission, needs_grading_count: gradingCount, submission_types: submissionTypes } = assignment;
  if (assignment.published === false) return { label: "未发布", color: "default" };
  if (!isStudent && gradingCount != null) {
    return gradingCount > 0
      ? { label: `${gradingCount} 份待批改`, color: "warning", needsAction: true }
      : { label: "暂无待批改", color: "success" };
  }
  if (submission?.excused) return { label: "已免除", color: "default" };
  if (submission?.workflow_state === "graded" && !submission.missing) {
    return { label: "已评分", color: "success" };
  }
  if (submission?.workflow_state === "pending_review") {
    return { label: "已提交 · 待评分", color: "info" };
  }
  if (submission?.workflow_state === "submitted" || submission?.submitted_at) {
    return { label: submission.late ? "已提交（迟交）" : "已提交", color: "success" };
  }
  // The calendar response can report whether the student submitted without a submission object.
  const userSubmitted = isStudent ? assignment.user_submitted : undefined;
  if (userSubmitted) return { label: "已提交", color: "success" };
  if (submissionTypes?.some((type) => type === "none" || type === "not_graded")) {
    return { label: "无需提交", color: "default" };
  }
  if ((!submission && userSubmitted !== false) || !submissionTypes?.length) {
    return { label: "状态未知", color: "default" };
  }

  const { due_at: due, lock_at: lock, unlock_at: unlock } = assignment;
  if (hasPassed(lock, now)) {
    return { label: "已关闭 · 未提交", color: "error" };
  }
  if (unlock && dayjs(unlock).isAfter(now)) return { label: "尚未开放", color: "info" };
  if (assignment.locked_for_user) return { label: "已锁定", color: "default" };
  if (submission?.missing || hasPassed(due, now)) {
    return { label: "逾期未交", color: "error", needsAction: true };
  }
  const onPaper = submissionTypes.includes("on_paper");
  return { label: onPaper ? "待线下提交" : "待提交", color: "warning", needsAction: true };
}

function collectAssignments(sources: CalendarSources, events: CalendarEvent[], start: Dayjs, end: Dayjs, now: Dayjs) {
  const items = new Map<string, CalendarAssignment>();
  for (const event of events) {
    const course = sources.courses.get(event.context_code);
    const { due_at: due, lock_at: lock } = event.assignment;
    const timestamp = due || lock || event.end_at || event.start_at;
    if (!course || !timestamp) continue;
    const date = dayjs(timestamp);
    if (!date.isValid() || date.isBefore(start) || date.isAfter(end)) continue;
    const key = `${course.id}:${event.assignment.id}:${date.valueOf()}`;
    if (items.has(key)) continue;
    items.set(key, {
      key,
      title: event.title,
      assignmentId: event.assignment.id,
      courseId: course.id,
      courseName: course.name || event.context_name,
      date,
      closes: !due && Boolean(lock),
      status: getAssignmentStatus(event.assignment, sources.studentCourseIds.has(course.id), now),
      color: sources.colors[event.context_code],
    });
  }
  return [...items.values()].sort((left, right) =>
    Number(Boolean(right.status.needsAction)) - Number(Boolean(left.status.needsAction)) ||
    left.date.valueOf() - right.date.valueOf()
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

function AssignmentLink({ item, inCalendar = false, now }: {
  item: CalendarAssignment;
  inCalendar?: boolean;
  now: Dayjs;
}) {
  const theme = useTheme();
  const color = item.color || theme.palette.primary.main;
  const { status } = item;
  const statusColor = status.color === "default" ? "text.secondary" : `${status.color}.main`;
  const dateLabel = item.closes ? "关闭" : "截止";
  const calendarTitle = `${item.title} · ${item.courseName} · ${status.label} · ${dateLabel} ${item.date.format("HH:mm")}`;

  return (
    <Tooltip title={inCalendar ? calendarTitle : ""} placement="top">
      <MuiLink
        component={RouterLink}
        to={`/assignments?id=${item.courseId}&assignmentId=${item.assignmentId}`}
        underline="hover"
        onClick={inCalendar ? (event) => event.stopPropagation() : undefined}
        sx={{
          display: "block", minWidth: 0,
          px: inCalendar ? 0.5 : 1, py: inCalendar ? 0.25 : 0.875,
          borderLeft: "3px solid", borderColor: color, borderRadius: 1,
          bgcolor: inCalendar ? alpha(color, 0.1) : "action.hover",
          color: "text.primary",
          "&:hover": { bgcolor: alpha(color, 0.16) },
        }}
      >
        <Typography component="span" variant={inCalendar ? "caption" : "body2"}
          noWrap={inCalendar} sx={{ display: "block", fontWeight: 600, overflowWrap: "anywhere", lineHeight: 1.35 }}>
          {item.title}
        </Typography>
        {inCalendar ? (
          <Typography component="span" variant="caption" color="text.secondary" noWrap
            sx={{ display: "block", lineHeight: 1.35 }}>
            <Box component="span" sx={{ color: statusColor, fontWeight: status.needsAction ? 700 : 400 }}>
              {status.label}
            </Box>
            {" · "}{item.courseName}
          </Typography>
        ) : (
          <>
            <Typography component="span" variant="caption" color="text.secondary"
              sx={{ display: "block", overflowWrap: "anywhere", lineHeight: 1.5 }}>
              {item.courseName}
            </Typography>
            <Stack component="span" direction="row" flexWrap="wrap" alignItems="center" gap={0.5} sx={{ mt: 0.5 }}>
              <Chip component="span" size="small" label={status.label} color={status.color}
                variant={status.needsAction ? "filled" : "outlined"} />
              <Typography component="time" dateTime={item.date.toISOString()} variant="caption" color="text.secondary"
                sx={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                {dateLabel} {item.date.format("M/D HH:mm")}
              </Typography>
              {status.needsAction && item.date.isAfter(now) && (
                <Typography component="span" variant="caption"
                  color={item.date.diff(now, "hour") < 24 ? "warning.main" : "text.secondary"}>
                  {getRemainingTime(item.date, now)}
                </Typography>
              )}
            </Stack>
          </>
        )}
      </MuiLink>
    </Tooltip>
  );
}

function Agenda({ title, result, empty, now }: { title: string; result?: CalendarResult; empty: string; now: Dayjs }) {
  const pending = result?.items.filter((item) => item.status.needsAction).length ?? 0;
  return (
    <Box component="section" aria-label={title}>
      <Stack direction="row" alignItems="baseline" justifyContent="space-between" flexWrap="wrap" columnGap={1}
        sx={{ mb: 0.75 }}>
        <Typography component="h2" variant="subtitle1" fontWeight={700}>{title}</Typography>
        {pending > 0 && (
          <Typography variant="caption" color="warning.main">{pending} 项待处理</Typography>
        )}
      </Stack>
      {!result ? <LinearProgress aria-label={`正在加载${title}`} /> : result.error ? (
        <Typography variant="body2" color="error">读取事项失败。</Typography>
      ) : result.items.length > 0 ? (
        <Stack spacing={0.5}>
          {result.items.map((item) => <AssignmentLink key={item.key} item={item} now={now} />)}
        </Stack>
      ) : (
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
  const [sources, setSources] = useState<CalendarSources>();
  const [sourceError, setSourceError] = useState(false);
  const [lockDateError, setLockDateError] = useState(false);
  const [monthResult, setMonthResult] = useState<{ month: Dayjs; result: EventResult }>();
  const [upcomingResult, setUpcomingResult] = useState<{ dayStart: number; result: EventResult }>();
  const [lockOnlyEvents, setLockOnlyEvents] = useState(emptyEvents);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(dayjs()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([invoke<Colors>("get_colors").catch(() => ({ custom_colors: {} })), invoke<Course[]>("list_courses")])
      .then(([{ custom_colors: colors }, courses]) => {
        if (!active) return;
        const courseMap = new Map<string, Course>();
        const studentCourseIds = new Set<number>();
        const otherContextCodes: string[] = [];
        for (const course of courses) {
          const context = `course_${course.id}`;
          courseMap.set(context, course);
          const isStudent = course.enrollments?.some(({ type, role }) =>
            ["student", "StudentEnrollment", "TemporaryStudentEnrollment"].includes(type) ||
            role === "StudentEnrollment" || role === "TemporaryStudentEnrollment"
          );
          if (isStudent) studentCourseIds.add(course.id);
          else otherContextCodes.push(context);
        }
        setSources({ colors, courses: courseMap, studentCourseIds });
        if (courseMap.size) {
          void invoke<EventResult & { incomplete: boolean }>("list_calendar_assignments_with_only_lock_dates", {
            contextCodes: otherContextCodes,
            studentCourseIds: [...studentCourseIds],
          })
            .then(({ events, incomplete }) => {
              if (!active) return;
              setLockOnlyEvents(events);
              setLockDateError(incomplete);
            })
            .catch(() => { if (active) setLockDateError(true); });
        }
      })
      .catch(() => { if (active) setSourceError(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!sources) return;
    let active = true;
    const finish = (result: EventResult) => { if (active) setMonthResult({ month: currentMonth, result }); };
    void loadDatedEvents(sources, currentMonth.startOf("month"), currentMonth.endOf("month"))
      .then((events) => finish({ events }), () => finish({ events: [], error: true }));
    return () => { active = false; };
  }, [currentMonth, sources]);

  useEffect(() => {
    if (!sources) return;
    let active = true;
    const finish = (result: EventResult) => { if (active) setUpcomingResult({ dayStart, result }); };
    const start = dayjs(dayStart);
    void loadDatedEvents(sources, start, start.add(7, "day").endOf("day"))
      .then((events) => finish({ events }), () => finish({ events: [], error: true }));
    return () => { active = false; };
  }, [sources, dayStart]);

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

  const visibleMonth = monthResult?.month === currentMonth ? monthResult.result : undefined;
  const visibleUpcoming = upcomingResult?.dayStart === dayStart ? upcomingResult.result : undefined;
  const upcoming = useMemo(() => sources && visibleUpcoming && ({
    items: collectAssignments(sources, [...visibleUpcoming.events, ...lockOnlyEvents], now, now.add(7, "day"), now),
    error: visibleUpcoming.error,
  }), [sources, visibleUpcoming, lockOnlyEvents, now]);
  const dates = useMemo(() => getMonthGridDates(currentMonth), [currentMonth]);
  const byDate = useMemo(() => {
    const indexed = new Map<string, CalendarAssignment[]>();
    if (!sources || !visibleMonth) return indexed;
    const monthItems = collectAssignments(
      sources, [...visibleMonth.events, ...lockOnlyEvents], currentMonth.startOf("month"), currentMonth.endOf("month"), now
    );
    for (const item of monthItems) {
      const key = dateKey(item.date);
      const group = indexed.get(key);
      if (group) group.push(item);
      else indexed.set(key, [item]);
    }
    return indexed;
  }, [sources, visibleMonth, lockOnlyEvents, currentMonth, now]);

  return (
    <BasicLayout>
      <Stack spacing={2.5}>
        <WorkspaceHero
          chipLabel="日程管理"
          chipIcon={<CalendarMonthRoundedIcon />}
          title="课程日历"
          description="查看 Canvas 作业的截止时间、提交进度和待批改事项。"
          aside={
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
          }
        />

        {lockDateError && <Alert severity="warning">部分只设置了关闭日期的作业可能未显示。</Alert>}
        {sourceError ? (
          <Alert severity="error">无法读取 Canvas 课程日历。</Alert>
        ) : (
          <Box sx={{
            display: "grid", alignItems: "start", gap: 2,
            gridTemplateColumns: { xs: "minmax(0, 1fr)", lg: "minmax(0, 1fr) minmax(280px, 0.36fr)" },
          }}>
            <Card sx={surfaceCardSx} aria-label={currentMonth.format("YYYY 年 M 月作业日历")}>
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
              {!visibleMonth && <LinearProgress aria-label="正在加载月历" />}
              <Box sx={{ display: "grid", gridTemplateColumns: weekColumns, bgcolor: "action.hover" }}>
                {weekdayLabels.map((label) => (
                  <Typography key={label} variant="caption" align="center" color="text.secondary" sx={{ py: 0.75 }}>
                    {label}
                  </Typography>
                ))}
              </Box>
              <Box sx={{ display: "grid", gridTemplateColumns: weekColumns }}>
                {dates.map((date, index) => {
                  const key = dateKey(date);
                  const items = byDate.get(key) ?? [];
                  const pending = items.filter((item) => item.status.needsAction).length;
                  const inMonth = date.isSame(currentMonth, "month");
                  const isToday = date.isSame(now, "day");
                  const selected = date.isSame(selectedDate, "day");

                  return (
                    <Stack key={key} spacing={0.25} onClick={() => selectDate(date)} sx={{
                      cursor: "pointer", minWidth: 0, minHeight: { xs: 46, md: 72 }, p: { xs: 0.25, md: 0.5 },
                      borderTop: "1px solid", borderRight: index % 7 < 6 ? "1px solid" : undefined,
                      borderColor: "divider",
                      bgcolor: selected ? "action.selected" : !inMonth ? "action.hover" : undefined,
                      "&:hover": { bgcolor: selected ? "action.selected" : "action.hover" },
                    }}>
                      <Button size="small"
                        aria-pressed={selected} aria-current={isToday ? "date" : undefined}
                        aria-label={`${date.format("M 月 D 日")}，${items.length} 项作业${pending ? `，${pending} 项待处理` : ""}`}
                        sx={{
                          alignSelf: { md: "flex-start" }, minWidth: 0, minHeight: 34, px: 0.75, py: 0,
                          color: isToday || selected ? "primary.main" : inMonth ? "text.primary" : "text.secondary", gap: 0.5,
                        }}>
                        {date.date()}
                        {isToday && <Box aria-hidden component="span" sx={{ display: { xs: "none", md: "inline" }, fontSize: 10 }}>今天</Box>}
                        {items.length > 0 && <Box aria-hidden component="span" sx={{
                          fontSize: 10,
                          color: pending ? "warning.main" : "text.secondary",
                          display: { md: pending ? "inline" : "none" },
                        }}>
                          ·{pending || items.length}
                          {pending > 0 && <Box component="span" sx={{ display: { xs: "none", md: "inline" } }}> 待办</Box>}
                        </Box>}
                      </Button>
                      <Stack spacing={0.25} sx={{ display: { xs: "none", md: "flex" } }}>
                        {items.slice(0, 3).map((item) => <AssignmentLink key={item.key} item={item} now={now} inCalendar />)}
                        {items.length > 3 && (
                          <Typography variant="caption" color="text.secondary" sx={{ px: 0.5 }}>
                            另有 {items.length - 3} 项
                          </Typography>
                        )}
                      </Stack>
                    </Stack>
                  );
                })}
              </Box>
            </Card>

            <Card sx={surfaceCardSx}>
              <CardContent sx={{ p: 1.75, "&:last-child": { pb: 1.75 } }}>
                <Stack spacing={2} divider={<Box sx={{ borderTop: "1px solid", borderColor: "divider" }} />}>
                  <Agenda
                    title={selectedDate.format("M 月 D 日事项")}
                    result={visibleMonth && { items: byDate.get(dateKey(selectedDate)) ?? [], error: visibleMonth.error }}
                    empty="当天没有作业截止或关闭。"
                    now={now}
                  />
                  <Agenda title="未来七天" result={upcoming} now={now} empty="未来七天没有作业截止或关闭。" />
                </Stack>
              </CardContent>
            </Card>
          </Box>
        )}
      </Stack>
    </BasicLayout>
  );
}
