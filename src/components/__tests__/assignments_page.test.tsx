import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import AssignmentsPage from "../../page/assignments";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), dispatch: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("react-redux", () => ({
  useSelector: (select: (state: unknown) => unknown) =>
    select({ course: { selectedCourseId: 37 }, config: { data: { account_type: "Default" } } }),
  useDispatch: () => mocks.dispatch,
}));
vi.mock("../../lib/use_canvas_agent_dock", () => ({
  useCanvasAgentDock: () => ({ active: false, referenceDragProps: () => ({}) }),
}));
vi.mock("../layout", () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock("../canvas_agent_dock", () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock("../course_select", () => ({ default: () => null }));
vi.mock("../grade_overview", () => ({ GradeOverviewChart: () => null }));
vi.mock("../preview_modal", () => ({ default: () => null }));

afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function renderAssignments(items: object[], role = "StudentEnrollment") {
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "list_courses") return [{ id: 37, name: "算法", term: { name: "秋季" }, enrollments: [{ role }] }];
    if (command === "list_course_assignments") return items.map((item, index) => ({
      id: index + 1, course_id: 37, submission_types: ["online_upload"], submission: { workflow_state: "unsubmitted" },
      all_dates: [], ...item,
    }));
    return { id: 7 };
  });
  await act(async () => { render(<MemoryRouter><AssignmentsPage /></MemoryRouter>); });
}

it("keeps reassigned and explicitly missing work in the unfinished list despite old grades", async () => {
  const graded = { workflow_state: "graded", grade: "8", submitted_at: "2026-10-01T00:00:00Z" };
  await renderAssignments([
    { name: "退回的实验", submission: { ...graded, redo_request: true } },
    { name: "老师标记缺交", submission: { ...graded, late_policy_status: "missing" } },
    { name: "缺交计零", submission: { workflow_state: "graded", grade: "0", missing: true } },
    { name: "已批改", submission: graded },
    { name: "免交练习", submission: { workflow_state: "unsubmitted", excused: true } },
    { name: "线下已评分", submission: { workflow_state: "graded" } },
    { name: "已延长截止时间", submission: { workflow_state: "unsubmitted", missing: true } },
    { name: "缺少记录", submission: null },
  ]);
  expect(screen.getByText("已免除")).toBeVisible();
  fireEvent.click(screen.getByLabelText("只显示未完成作业"));
  expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent))
    .toEqual(["退回的实验", "老师标记缺交", "缺交计零", "已延长截止时间", "缺少记录"]);
  expect(screen.getByRole("button", { name: "重新提交" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "补交作业" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "提交状态未知" })).toBeDisabled();
});

it("only offers file upload where Canvas accepts one", async () => {
  await renderAssignments([
    { name: "测验", submission_types: ["online_quiz"] },
    { name: "纸质作业", submission_types: ["on_paper"] },
    { name: "锁定的实验", locked_for_user: true },
    { name: "报告" },
  ]);
  const buttons = screen.getAllByRole("button", { name: "提交作业" });
  expect(buttons).toHaveLength(1);
  expect(within(document.getElementById("assignment-4")!).getByText("提交作业")).toBeEnabled();
});

it("keeps staff date controls independent of student submission status", async () => {
  await renderAssignments([{ name: "作业" }], "TaEnrollment");
  expect(screen.queryByLabelText("只显示未完成作业")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "修改日期" })).toBeEnabled();
});
