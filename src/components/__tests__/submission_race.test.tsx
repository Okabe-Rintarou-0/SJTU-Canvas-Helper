import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { configStore } from "../../lib/store";
import AssignmentsPage from "../../page/assignments";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), select: vi.fn(), send: vi.fn(), dispatch: vi.fn(),
  messages: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), open: vi.fn(), destroy: vi.fn() },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api", () => ({ path: { basename: async (entry: string) => entry.split("/").pop() } }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.select }));
vi.mock("react-redux", () => ({
  useSelector: (select: (state: unknown) => unknown) =>
    select({ course: { selectedCourseId: 37 }, config: { data: { account_type: "Default" } } }),
  useDispatch: () => mocks.dispatch,
}));
vi.mock("../../lib/use_canvas_agent_dock", () => ({
  useCanvasAgentDock: () => ({ active: false, referenceDragProps: () => ({}) }),
}));
vi.mock("../../lib/message", () => ({ useAppMessage: () => [mocks.messages, null], appMessage: () => mocks.messages }));
vi.mock("../layout", () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock("../canvas_agent_dock", () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock("../course_select", () => ({ default: () => null }));
vi.mock("../grade_overview", () => ({ GradeOverviewChart: () => null }));
vi.mock("../preview_modal", () => ({ default: () => null }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); });

async function renderAssignments() {
  const submission = { workflow_state: "unsubmitted" };
  mocks.invoke.mockImplementation(async (command: string, args) => {
    if (command === "list_courses") return [{ id: 37, name: "算法", term: { name: "秋季" }, enrollments: [] }];
    if (command === "list_course_assignments") return [1, 2].map((id) => ({
      id, name: `作业 ${id}`, course_id: 37, submission_types: ["online_upload"], allowed_extensions: [], submission,
    }));
    if (command === "get_my_single_submission") return submission;
    if (command === "submit_assignment") return mocks.send(args);
    return { id: 7 };
  });
  await act(async () => { render(<MemoryRouter><AssignmentsPage /></MemoryRouter>); });
}

async function openUpload(id: number, file: string) {
  mocks.select.mockResolvedValueOnce(["mock/" + file]);
  fireEvent.click(within(document.getElementById("assignment-" + id)!).getByText("提交作业"));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByText("选择上传文件"));
  expect(await dialog.findByText(file)).toBeVisible();
  return dialog;
}

it.each([1, 2])("does not discard a new draft for assignment %i on a late receipt", async (next) => {
  let finish!: () => void;
  mocks.send.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  await renderAssignments();
  const first = await openUpload(1, "A.pdf");
  fireEvent.click(first.getByText("提交"));
  expect(first.getByText("选择上传文件")).toBeDisabled();
  expect(first.getByRole("textbox")).toBeDisabled();
  fireEvent.click(first.getByText("关闭（仍会继续提交）"));
  const second = await openUpload(next, "B.pdf");
  fireEvent.change(second.getByRole("textbox"), { target: { value: "新草稿" } });
  if (next === 1) {
    fireEvent.click(second.getByText("提交"));
    expect(mocks.messages.warning).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledTimes(1);
  }
  await act(async () => { finish(); });
  expect(mocks.send).toHaveBeenCalledTimes(1);
  expect(mocks.messages.success).toHaveBeenCalledTimes(1);
  expect(second.getByDisplayValue("新草稿")).toBeVisible();
  expect(second.getByText("B.pdf")).toBeVisible();
  expect(second.getByText("提交")).toBeEnabled();
});

it("keeps the form intact when Canvas rejects the submission", async () => {
  mocks.send.mockRejectedValueOnce(new Error("HTTP 422"));
  await renderAssignments();
  const dialog = await openUpload(1, "A.pdf");
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "保留评论" } });
  await act(async () => { fireEvent.click(dialog.getByText("提交")); });
  expect(mocks.messages.error).toHaveBeenCalledTimes(1);
  expect(mocks.messages.success).not.toHaveBeenCalled();
  expect(dialog.getByText("A.pdf")).toBeVisible();
  expect(dialog.getByDisplayValue("保留评论")).toBeVisible();
  expect(dialog.getByText("提交")).toBeEnabled();
  await act(async () => { fireEvent.click(dialog.getByText("提交")); });
  expect(mocks.send).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("does not request the previous course's submission after leaving the page", async () => {
  let finish!: () => void;
  mocks.send.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  await renderAssignments();
  const dialog = await openUpload(1, "A.pdf");
  fireEvent.click(dialog.getByText("提交"));
  cleanup();
  await act(async () => { finish(); });
  expect(mocks.invoke.mock.calls.some(([cmd]) => cmd === "get_my_single_submission")).toBe(false);
});

it.each(["success", "error"] as const)("keeps a late %s notice out of a different account", async (result) => {
  const state = configStore.getState();
  const getState = vi.spyOn(configStore, "getState");
  let finish!: () => void;
  mocks.send.mockReturnValueOnce(new Promise<void>((resolve, reject) => {
    finish = result === "success" ? resolve : () => reject("private failure");
  }));
  await renderAssignments();
  const dialog = await openUpload(1, "A.pdf");
  fireEvent.click(dialog.getByText("提交"));
  cleanup();
  getState.mockReturnValue({ ...state, config: { data: { token: "other" } } } as typeof state);
  await act(async () => { finish(); });
  expect(mocks.messages.success).not.toHaveBeenCalled();
  expect(mocks.messages.error).not.toHaveBeenCalled();
  expect(mocks.messages.open.mock.calls[0][0].content).not.toContain("作业 1");
  expect(mocks.messages.destroy).toHaveBeenCalledOnce();
});
