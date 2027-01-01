import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import CalendarPage from "../../page/calendar";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), campusEnabled: false, token: "test", accountType: "Default" }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../lib/hooks", () => ({ useConfigSelector: (selector: (state: unknown) => unknown) => selector({ config: { data: { token: mocks.token, account_type: mocks.accountType, experimental_campus_schedule: mocks.campusEnabled } } }) }));
vi.mock("../layout", () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  mocks.campusEnabled = false;
  mocks.token = "test";
  mocks.accountType = "Default";
});

it("only requests the private feed on demand and copies it without rendering it", async () => {
  const feed = "https://canvas.example.invalid/feeds/calendars/user_mock.ics";
  const writeText = vi.fn().mockResolvedValue(undefined);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_calendar_feed") return feed;
    if (command === "get_academic_calendar") return null;
    return [];
  });
  try {
    render(<MemoryRouter><CalendarPage /></MemoryRouter>);
    expect(mocks.invoke).not.toHaveBeenCalledWith("get_calendar_feed");
    fireEvent.click(screen.getByRole("button", { name: "订阅到外部日历" }));
    const dialog = within(screen.getByRole("dialog"));
    const copy = await dialog.findByRole("button", { name: "复制私密订阅链接" });
    expect(writeText).not.toHaveBeenCalled();
    expect(document.body.innerHTML).not.toContain(feed);
    fireEvent.click(copy);
    expect(await dialog.findByText(/已复制/)).toBeVisible();
    expect(writeText).toHaveBeenCalledWith(feed);
    writeText.mockRejectedValueOnce(new Error(feed));
    fireEvent.click(copy);
    expect(await dialog.findByText(/无法写入剪贴板/)).toBeVisible();
    expect(document.body.innerHTML).not.toContain(feed);
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("discards a late feed on account change and offers the current Canvas calendar as fallback", async () => {
  let finish!: (url: string) => void;
  const pending = new Promise<string>((resolve) => { finish = resolve; });
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_calendar_feed") return mocks.accountType === "JI" ? null : pending;
    if (command === "get_academic_calendar") return null;
    return [];
  });
  const { rerender } = render(<MemoryRouter><CalendarPage /></MemoryRouter>);
  const open = () => fireEvent.click(screen.getByRole("button", { name: "订阅到外部日历" }));
  open();
  expect(screen.getByRole("button", { name: /正在获取链接/ })).toBeDisabled();
  mocks.token = "another-account";
  rerender(<MemoryRouter><CalendarPage /></MemoryRouter>);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  mocks.accountType = "JI";
  rerender(<MemoryRouter><CalendarPage /></MemoryRouter>);
  open();
  expect(await screen.findByText(/未能获取订阅链接/)).toBeVisible();
  await act(async () => { finish("https://canvas.example.invalid/feeds/calendars/user_old.ics"); });
  expect(screen.getByRole("button", { name: "复制私密订阅链接" })).toBeDisabled();
  expect(screen.getByRole("link", { name: "打开 Canvas 日历" })).toHaveAttribute("href", "https://jicanvas.com/calendar");
});

it("shows a course name and deadline in the selected day's assignment list", async () => {
  vi.setSystemTime(new Date(2026, 10, 24, 9));
  const due = new Date(2026, 10, 25, 18).toISOString();
  const assignment = {
    id: "assignment_12",
    title: "进程实验",
    context_code: "course_37",
    context_name: "abbreviated",
    end_at: new Date(2026, 10, 26, 12).toISOString(),
    assignment: {
      id: 12,
      due_at: due,
      lock_at: new Date(2026, 10, 27, 18).toISOString(),
      submission_types: ["online_upload"],
      user_submitted: false,
      submission: { workflow_state: "unsubmitted" },
    },
  };
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_academic_calendar") return null;
    if (command === "get_colors") return { custom_colors: { course_37: "#00b96b" } };
    if (command === "list_courses") return [
      { id: 37, name: "操作系统", enrollments: [{ type: "student" }] },
      { id: 41, name: "计算机网络" },
    ];
    if (command === "list_calendar_assignments_with_only_lock_dates") return new Promise(() => {});
    return command === "list_calendar_events" ? [assignment, assignment] : [];
  });
  await act(async () => { render(<MemoryRouter><CalendarPage /></MemoryRouter>); });

  const day = screen.getByRole("button", { name: "11 月 25 日，1 项作业，1 项待处理" });
  fireEvent.click(day.parentElement!.querySelector("a")!);
  expect(day).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("button", { name: "11 月 26 日，0 项作业" })).toBeVisible();
  expect(screen.getByRole("button", { name: "11 月 27 日，0 项作业" })).toBeVisible();
  fireEvent.click(day.parentElement!);
  const selectedAgenda = within(screen.getByRole("region", { name: "11 月 25 日事项" }));
  expect(selectedAgenda.getByRole("link", { name: /进程实验.*操作系统/ })).toHaveAttribute("href", "/assignments?id=37&assignmentId=12");
  expect(selectedAgenda.getByText("截止 11/25 18:00")).toBeVisible();
  expect(selectedAgenda.getByRole("img", { name: "待提交" })).toBeVisible();
  expect(selectedAgenda.getByText("剩 1 天 9 小时")).toBeVisible();
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "list_calendar_events")).toHaveLength(1);
  expect(mocks.invoke.mock.calls.some(([command]) => command === "get_campus_schedule")).toBe(false);
  expect(mocks.invoke).toHaveBeenCalledWith("list_calendar_events", expect.objectContaining({
    contextCodes: ["course_37", "course_41"], includeSubmission: true, studentCourseIds: [37],
  }));
});

it("opens adjacent dates and returns to today with the month controls", async () => {
  vi.setSystemTime(new Date(2026, 10, 24, 9));
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_academic_calendar") return null;
    if (command === "get_colors") return { custom_colors: {} };
    return [];
  });
  render(<MemoryRouter><CalendarPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "10 月 31 日，0 项作业" }).parentElement!);
  expect(screen.getByRole("heading", { name: "10 月 31 日事项" })).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "上个月" }));
  expect(screen.getByRole("heading", { name: "9 月 1 日事项" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "下个月" }));
  expect(screen.getByRole("heading", { name: "10 月 1 日事项" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "回到今天" }));
  expect(await screen.findByText("当天没有作业截止或关闭。")).toBeVisible();
  expect(screen.getByRole("heading", { name: "11 月 24 日事项" })).toBeVisible();
});

it("shows past lock-only assignments in their month and future lock dates in the upcoming agenda", async () => {
  vi.setSystemTime(new Date(2026, 10, 24, 9));
  const event = (id: number, title: string, date: Date) => ({
    title,
    context_code: "course_37",
    assignment: {
      id, due_at: null, lock_at: date.toISOString(),
      submission_types: ["online_upload"],
      submission: { workflow_state: "unsubmitted" },
    },
    start_at: null,
    end_at: null,
  });
  const closedAssignment = event(1, "旧作业", new Date(2026, 9, 15, 18));
  const closingAssignment = event(2, "即将关闭的作业", new Date(2026, 10, 29, 18));
  const submitted = event(3, "已提交的关闭日期作业", new Date(2026, 9, 15, 18));
  submitted.assignment.submission = { workflow_state: "submitted" };
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_academic_calendar") return null;
    if (command === "get_colors") return { custom_colors: { course_37: "#00b96b" } };
    if (command === "list_courses") return [
      { id: 37, name: "操作系统", enrollments: [{ type: "student" }] },
      { id: 41, name: "计算机网络", enrollments: [{ type: "ta" }] },
    ];
    if (command === "list_calendar_events") {
      // The dated feed may contain the same event with unverified submission status.
      return [{ ...submitted, assignment: { ...submitted.assignment, submission: null } }];
    }
    return command === "list_calendar_assignments_with_only_lock_dates"
      ? { events: [closedAssignment, closingAssignment, submitted], incomplete: false }
      : [];
  });
  render(<MemoryRouter><CalendarPage /></MemoryRouter>);

  const upcoming = screen.getByRole("region", { name: "未来七天" });
  expect(await within(upcoming).findByText("即将关闭的作业")).toBeVisible();
  expect(within(upcoming).getByText("关闭 11/29 18:00")).toBeVisible();
  expect(within(upcoming).getByRole("img", { name: "待提交" })).toBeVisible();
  expect(within(upcoming).queryByText("旧作业")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "上个月" }));
  fireEvent.click(await screen.findByRole("button", { name: "10 月 15 日，2 项作业" }));
  const day = screen.getByRole("region", { name: "10 月 15 日事项" });
  expect(within(day).getByText("旧作业")).toBeVisible();
  expect(within(day).getAllByText("关闭 10/15 18:00")).toHaveLength(2);
  expect(within(day).getByRole("img", { name: "已关闭 · 未提交" })).toBeVisible();
  expect(within(day).getByRole("img", { name: "已提交" })).toBeVisible();
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "list_calendar_assignments_with_only_lock_dates"))
    .toEqual([["list_calendar_assignments_with_only_lock_dates", { contextCodes: ["course_41"], studentCourseIds: [37] }]]);
});

it.each(["dated", "lock"] as const)("keeps reliable agenda information when the %s lookup fails", async (failure) => {
  vi.setSystemTime(new Date(2026, 10, 24, 9));
  const event = {
    title: "今天关闭的实验", context_code: "course_37",
    assignment: {
      id: 1, lock_at: new Date(2026, 10, 24, 18).toISOString(),
      submission_types: ["online_upload"], submission: { workflow_state: "unsubmitted" },
    },
  };
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_academic_calendar") return null;
    if (command === "get_colors") return { custom_colors: {} };
    if (command === "list_courses") return [{ id: 37, name: "操作系统", enrollments: [{ type: "student" }] }];
    if (command === "list_calendar_events") {
      if (failure === "dated") throw new Error("unavailable");
      return [];
    }
    return failure === "lock" ? { events: [], incomplete: true } : { events: [event], incomplete: false };
  });
  await act(async () => { render(<MemoryRouter><CalendarPage /></MemoryRouter>); });
  for (const name of ["11 月 24 日事项", "未来七天"]) {
    const agenda = within(screen.getByRole("region", { name }));
    expect(agenda.queryByText(/没有作业/)).not.toBeInTheDocument();
    if (failure === "dated") {
      expect(agenda.getByText(event.title)).toBeVisible();
      expect(agenda.getByText("关闭 11/24 18:00")).toBeVisible();
      expect(agenda.getByText("1 项待处理")).toBeVisible();
    }
    expect(agenda.getByText(/未能读取|读取失败/)).toBeVisible();
  }
});

it("reports actionable items across the month and both agendas using the user's course role", async () => {
  vi.setSystemTime(new Date(2026, 10, 24, 9));
  const events = [
    {
      title: "已提交的报告",
      context_code: "course_37",
      assignment: {
        id: 12, due_at: new Date(2026, 10, 24, 10).toISOString(),
        submission: { workflow_state: "submitted" },
      },
    },
    {
      title: "待评分的实验",
      context_code: "course_41",
      assignment: { id: 13, due_at: new Date(2026, 10, 24, 18).toISOString(), needs_grading_count: 3 },
    },
    {
      title: "免交练习",
      context_code: "course_37",
      assignment: {
        id: 14, due_at: new Date(2026, 10, 24, 20).toISOString(),
        submission: { excused: true, workflow_state: "unsubmitted" },
      },
    },
    {
      title: "状态尚未核实的作业",
      context_code: "course_37",
      assignment: {
        id: 16, due_at: new Date(2026, 10, 24, 11).toISOString(),
        submission_types: ["online_upload"],
        user_submitted: false,
      },
    },
    {
      title: "阅读材料",
      context_code: "course_37",
      assignment: {
        id: 15, due_at: new Date(2026, 10, 24, 21).toISOString(),
        submission_types: ["none"],
      },
    },
  ];
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_academic_calendar") return null;
    if (command === "get_colors") return { custom_colors: {} };
    if (command === "list_courses") return [
      { id: 37, name: "操作系统", enrollments: [{ role: "StudentEnrollment" }] },
      { id: 41, name: "计算机网络", enrollments: [{ role: "TaEnrollment" }] },
    ];
    if (command === "list_calendar_events") return events;
    return { events: [], incomplete: false };
  });
  render(<MemoryRouter><CalendarPage /></MemoryRouter>);

  const today = await screen.findByRole("button", { name: "11 月 24 日，5 项作业，1 项待处理" });
  expect(today.querySelectorAll("svg")).toHaveLength(5);
  expect(within(today.parentElement!).getByRole("img", { name: "3 份待批改" })).toBeVisible();
  for (const name of ["11 月 24 日事项", "未来七天"]) {
    const agenda = within(screen.getByRole("region", { name }));
    await expect(agenda.findByText("1 项待处理")).resolves.toBeVisible();
    expect(agenda.getAllByRole("link")[0]).toHaveTextContent("待评分的实验");
    expect(agenda.getByRole("img", { name: "已提交" })).toBeVisible();
    expect(agenda.getByRole("img", { name: "已免除" })).toBeVisible();
    expect(agenda.getByRole("img", { name: "状态未知" })).toBeVisible();
  }
});

it("recognizes Canvas submission workflow, missing policy, reassignment and unavailable records", async () => {
  vi.setSystemTime(new Date(2026, 10, 24, 9));
  const due = new Date(2026, 10, 24, 18).toISOString();
  const cases = [
    ["已评分样例", { workflow_state: "graded", late: true }, "已评分（迟交）"],
    ["待评分样例", { workflow_state: "pending_review" }, "已提交 · 待评分"],
    ["重做样例", { workflow_state: "graded", submitted_at: due, redo_request: true }, "待重新提交"],
    ["提交但缺交标记", { workflow_state: "submitted", late_policy_status: "missing" }, "已提交 · 标记缺交"],
    ["手工缺交标记", { workflow_state: "unsubmitted", missing: true }, "标记缺交"],
    ["未知新状态", { workflow_state: "unknown" }, "状态未知"],
  ] as const;
  const events = cases.map(([title, submission], index) => ({
    title, context_code: "course_37",
    assignment: { id: index + 1, due_at: due, submission_types: ["online_upload"], submission },
  }));
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_academic_calendar") return null;
    if (command === "get_colors") return { custom_colors: {} };
    if (command === "list_courses") return [{ id: 37, name: "示例课程", enrollments: [{ type: "student" }] }];
    if (command === "list_calendar_events") return events;
    return { events: [], incomplete: false };
  });
  render(<MemoryRouter><CalendarPage /></MemoryRouter>);
  const agenda = within(screen.getByRole("region", { name: "11 月 24 日事项" }));
  for (const [title, , label] of cases) {
    const link = await agenda.findByRole("link", { name: new RegExp(title) });
    expect(within(link).getByRole("img", { name: label })).toBeVisible();
  }
});

it("shows semester weeks and school calendar events alongside assignments", async () => {
  vi.setSystemTime(new Date(2026, 8, 20, 9));
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_academic_calendar") return {
      startYear: 2026,
      semesters: [{
        slug: "2026-2027-1", name: "2026-2027学年 秋季学期", firstDay: "2026-09-14",
        lastDay: "2027-01-17", teachingWeeks: 16, examWeeks: 2,
      }],
      teachingSwaps: [{
        date: "2026-09-20", name: "调休上课", followsSemester: "2026-2027-1",
        followsWeek: 3, followsWeekday: 5, followsDate: "2026-10-02",
      }],
      makeupWorkdays: [{ date: "2026-09-20", name: "调休上班", compensates: "国庆节" }],
      holidays: [{ name: "中秋节", start: "2026-09-25", end: "2026-09-27" }],
      specialDates: [{ name: "校历活动", start: "2026-09-23", end: "2026-09-23" }],
    };
    if (command === "get_colors") return { custom_colors: {} };
    return [];
  });
  render(<MemoryRouter><CalendarPage /></MemoryRouter>);

  const month = within(screen.getByRole("region", { name: "2026 年 9 月作业日历" }));
  expect(await month.findByText("第1周")).toBeVisible();
  expect(month.getByText("补第3周周五")).toBeVisible();
  expect(month.queryByText("调休上班")).not.toBeInTheDocument();
  const selected = within(screen.getByRole("region", { name: "9 月 20 日事项" }));
  expect(selected.getByText("2026-2027学年 秋季学期 · 第1周")).toBeVisible();
  expect(selected.getByText(/调休上课 · 按第3周周五课程安排 · 原日期 10\/2/)).toBeVisible();
  const upcoming = within(screen.getByRole("region", { name: "未来七天" }));
  expect(upcoming.getByText("9/25–9/27 · 中秋节 · 放假")).toBeVisible();
  expect(upcoming.getByText("9/23 · 校历活动")).toBeVisible();
  const holidayDate = month.getByRole("button", { name: "9 月 25 日，0 项作业，中秋节 · 放假" });
  expect(within(holidayDate).getByText("中秋节")).toBeVisible();
  fireEvent.click(holidayDate);
  const holiday = within(screen.getByRole("region", { name: "9 月 25 日事项" }));
  expect(holiday.getByText("2026-2027学年 秋季学期 · 第2周")).toBeVisible();
  expect(holiday.getByText("中秋节 · 放假")).toBeVisible();
});

it("merges overlapping Canvas and campus date ranges while colors are still loading", async () => {
  vi.setSystemTime(new Date(2026, 11, 18, 9));
  mocks.campusEnabled = true;
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "get_colors") return new Promise(() => {});
    if (command === "get_academic_calendar") return null;
    if (command === "list_courses") return [{ id: 37, name: "算法", enrollments: [{ role: "StudentEnrollment" }] }];
    if (command === "list_calendar_events") return [];
    if (command === "list_calendar_assignments_with_only_lock_dates") return { events: [], incomplete: false };
    if (command === "get_campus_schedule") return {
      courses: { events: [{ key: "class-1", title: "算法", start: "2026-12-18T10:00:00+08:00", end: "2026-12-18T11:40:00+08:00", location: "东上院 101", kind: "course" }] },
      exams: { events: [{ key: "exam-1", title: "计算机网络", start: "2026-12-19T14:00:00+08:00", end: "2026-12-19T16:00:00+08:00", location: "上院 202", kind: "exam" }] },
    };
    return [];
  });
  render(<MemoryRouter><CalendarPage /></MemoryRouter>);
  const day = within(screen.getByRole("region", { name: "12 月 18 日事项" }));
  expect(await day.findByText("算法")).toBeVisible();
  expect(day.getByText("东上院 101")).toBeVisible();
  const upcoming = within(screen.getByRole("region", { name: "未来七天" }));
  expect(await upcoming.findByText("考试 · 计算机网络")).toBeVisible();
  expect(await upcoming.findByText("未来七天没有作业截止或关闭。")).toBeVisible();
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "list_calendar_events")).toHaveLength(1);
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "get_campus_schedule")).toEqual([
    ["get_campus_schedule", { startDate: "2026-12-01", endDate: "2026-12-31" }],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "上个月" }));
  await screen.findByRole("heading", { name: "11 月 1 日事项" });
  fireEvent.click(screen.getByRole("button", { name: "下个月" }));
  expect(await screen.findByRole("heading", { name: "12 月 18 日事项" })).toBeVisible();
  expect(mocks.invoke.mock.calls.filter(([command, args]) => command === "get_campus_schedule" && args.startDate === "2026-12-01")).toHaveLength(1);
});

it("queries only courses in the viewed and upcoming terms with a two-week lock-date buffer", async () => {
  vi.setSystemTime(new Date(2026, 8, 14, 9));
  let finishCurrent!: (value: { events: unknown[]; incomplete: boolean }) => void;
  const current = new Promise((resolve) => { finishCurrent = resolve; });
  const lockEvent = (courseId: number, id: number, title: string, date: Date) => ({
    title, context_code: "course_" + courseId,
    assignment: {
      id, due_at: null, lock_at: date.toISOString(),
      submission_types: ["online_upload"], submission: { workflow_state: "unsubmitted" },
    },
  });
  const buffered = [
    lockEvent(33, 3, "学期结束后关闭", new Date(2026, 8, 14, 18)),
    lockEvent(44, 4, "学期开始前关闭", new Date(2026, 8, 14, 18)),
  ];
  mocks.invoke.mockImplementation(async (command: string, args?: { studentCourseIds: number[] }) => {
    if (command === "get_academic_calendar") return null;
    if (command === "get_colors") return { custom_colors: {} };
    if (command === "list_courses") return [
      { id: 11, name: "旧学期课程", term: { start_at: "2026-05-01", end_at: "2026-08-15" }, enrollments: [{ role: "StudentEnrollment" }] },
      { id: 22, name: "当前课程", term: { start_at: "2026-09-01", end_at: "2027-01-31" }, enrollments: [{ role: "StudentEnrollment" }] },
      { id: 33, name: "刚结束的课程", term: { start_at: "2026-05-01", end_at: "2026-08-31" }, enrollments: [{ role: "StudentEnrollment" }] },
      { id: 44, name: "即将开始的课程", term: { start_at: "2026-09-28", end_at: "2027-01-31" }, enrollments: [{ role: "StudentEnrollment" }] },
    ];
    if (command === "list_calendar_events") return [];
    if (command === "list_calendar_assignments_with_only_lock_dates") {
      if (args?.studentCourseIds.includes(11)) {
        return { events: [
          ...buffered,
          lockEvent(11, 1, "历史作业", new Date(2026, 7, 20, 18)),
          lockEvent(11, 2, "跨学期作业", new Date(2026, 8, 20, 18)),
        ], incomplete: false };
      }
      return current;
    }
    return [];
  });
  render(<MemoryRouter><CalendarPage /></MemoryRouter>);
  const upcoming = within(screen.getByRole("region", { name: "未来七天" }));
  await screen.findByText(/正在补充仅设关闭日期的作业/);
  expect(upcoming.queryByText("未来七天没有作业截止或关闭。")).not.toBeInTheDocument();
  await act(async () => { finishCurrent({ events: buffered, incomplete: false }); });
  expect(await upcoming.findByText("学期结束后关闭")).toBeVisible();
  expect(upcoming.getByText("学期开始前关闭")).toBeVisible();
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "list_calendar_assignments_with_only_lock_dates"))
    .toEqual([["list_calendar_assignments_with_only_lock_dates", { contextCodes: [], studentCourseIds: [22, 33, 44] }]]);

  fireEvent.click(screen.getByRole("button", { name: "上个月" }));
  fireEvent.click(await screen.findByRole("button", { name: "8 月 20 日，1 项作业" }));
  expect(within(screen.getByRole("region", { name: "8 月 20 日事项" })).getByText("历史作业")).toBeVisible();
  expect(upcoming.queryByText("跨学期作业")).not.toBeInTheDocument();
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "list_calendar_assignments_with_only_lock_dates"))
    .toEqual([
      ["list_calendar_assignments_with_only_lock_dates", { contextCodes: [], studentCourseIds: [22, 33, 44] }],
      ["list_calendar_assignments_with_only_lock_dates", { contextCodes: [], studentCourseIds: [11, 22, 33, 44] }],
    ]);
});
