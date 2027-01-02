import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { configStore } from "../../lib/store";
import AssignmentsPage from "../../page/assignments";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), lookup: vi.fn(), select: vi.fn(), send: vi.fn(), dispatch: vi.fn(),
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
  useCanvasAgentDock: () => ({ active: false, isReferenceDragClick: () => false, referenceDragProps: () => ({}) }),
}));
vi.mock("../../lib/message", () => ({ useAppMessage: () => [mocks.messages, null], appMessage: () => mocks.messages }));
vi.mock("../layout", () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock("../canvas_agent_dock", () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock("../course_select", () => ({ default: () => null }));
vi.mock("../grade_overview", () => ({ GradeOverviewChart: () => null }));
vi.mock("../preview_modal", () => ({
  default: ({ files }: { files: { id: number; display_name: string }[] }) =>
    <div role="dialog">{files[0].id} {files[0].display_name}</div>,
}));



afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); });

async function renderAssignments(submission: object | null = { workflow_state: "unsubmitted" }, description = "", types = ["online_upload"], locked = false) {
  mocks.invoke.mockImplementation(async (command: string, args) => {
    if (command === "read_account_info") return { current_account: "Default" };
    if (command === "get_config") return { account_type: "Default" };
    if (command === "conversation_files") return [];
    if (command === "get_agent_reference_file") return mocks.lookup();
    if (command === "list_courses") return [{ id: 37, name: "算法", term: { name: "秋季" }, enrollments: [{role:"StudentEnrollment", type:"student"}] }];
    if (command === "list_course_assignments") return [1, 2].map((id) => ({
      id, name: `作业 ${id}`, course_id: 37, all_dates: [], locked_for_user: locked, description, submission_types: types, allowed_extensions: [], submission,
    }));
    if (command === "get_my_single_submission") return submission;
    if (command === "submit_assignment") return mocks.send(args);
    return { id: 7 };
  });
  await act(async () => { render(<MemoryRouter><AssignmentsPage /></MemoryRouter>); });
}

async function openUpload(id: number, file: string) {
  mocks.select.mockResolvedValueOnce(["mock/" + file]);
  await act(async () => { fireEvent.click(within(screen.getByLabelText("作业目录")).getByText("作业 " + id)); });
  fireEvent.click(screen.getByText("提交作业"));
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
  expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
    account: "Default", accountType: "Default", courseId: 37, assignmentId: 1, filePaths: ["mock/A.pdf"],
  }));
  expect(first.getByText("选择上传文件")).toBeDisabled();
  expect(first.getByRole("textbox")).toBeDisabled();
  fireEvent.click(first.getByText(/继续提交/));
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
  mocks.invoke.mockClear();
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

const file = {
  id: 12, uuid: "mock-uuid", folder_id: 9, display_name: "实验讲义.pdf", filename: "lab.pdf",
  url: "https://example.invalid/handout", size: 512, locked: false, mime_class: "pdf",
};

async function showAssignment(description: string, attachments: object[] = []) {
  await renderAssignments({ workflow_state: "submitted", attachments }, description);
}

it("uses Canvas metadata for the download and preview of a linked handout", async () => {
  mocks.lookup.mockResolvedValue(file);
  await showAssignment('<a href="https://oc.sjtu.edu.cn/courses/37/files/12?wrap=1">讲义</a>');
  fireEvent.click(screen.getByText("下载"));
  expect(mocks.invoke).toHaveBeenCalledWith("download_file", expect.objectContaining({ file: expect.objectContaining(file) }));
  expect(mocks.invoke).toHaveBeenCalledWith("get_agent_reference_file", { fileId: 12, courseId: 37 });
  fireEvent.click(screen.getByText("预览"));
  expect(await screen.findByRole("dialog")).toHaveTextContent("12 实验讲义.pdf");
});

it("recognizes relative links once and ignores external or malformed URLs", async () => {
  mocks.lookup.mockResolvedValue(file);
  await showAssignment([
    '<svg><a href="/courses/37/files/12"><text>讲义</text></a></svg>',
    '<a href="/courses/37/files/12/download?download_frd=1">下载讲义</a>',
    '<a href="https://example.invalid/?next=https://oc.sjtu.edu.cn/courses/37/files/13">外部</a>',
    '<a href="/courses/37/files/13other">其他</a>',
    '<a href="https://[">无效</a>',
  ].join(""));
  expect(mocks.invoke.mock.calls.filter(([cmd]) => cmd === "get_agent_reference_file"))
    .toEqual([["get_agent_reference_file", { fileId: 12, courseId: 37 }]]);
  expect(screen.getAllByText("下载")).toHaveLength(1);
});

it("isolates an unavailable handout from other links and does not echo the error", async () => {
  mocks.lookup.mockResolvedValueOnce(file).mockRejectedValueOnce(new Error("private-link"));
  await showAssignment('<a href="/courses/37/files/12/file_preview">讲义</a><a href="/courses/37/files?preview=13">已隐藏</a>');
  expect(screen.getByText(/无法读取文件/)).toBeVisible();
  expect(screen.getAllByText("下载")).toHaveLength(1);
  expect(document.body.textContent).not.toContain("private-link");
});

it("uses existing submission attachments without a second metadata request", async () => {
  await showAssignment("", [file]);
  fireEvent.click(screen.getByText("下载"));
  expect(mocks.invoke).toHaveBeenCalledWith("download_file", expect.objectContaining({ file: expect.objectContaining(file) }));
  expect(mocks.invoke.mock.calls.some(([cmd]) => cmd === "get_agent_reference_file")).toBe(false);
});

it.each([
  ["online_quiz", false],
  ["on_paper", false],
  ["online_upload", true],
] as const)("does not offer a file submission for %s when locked=%s", async (type, locked) => {
  await renderAssignments(undefined, "", [type], locked);
  expect(screen.queryByRole("button", { name: "提交作业" })).not.toBeInTheDocument();
});

it("does not send a draft with credentials changed since opening it", async () => {
  const state = configStore.getState();
  await renderAssignments();
  const form = await openUpload(1, "A.pdf");
  vi.spyOn(configStore, "getState").mockReturnValue({ ...state, config: { data: { token: "other" } } } as typeof state);
  fireEvent.click(form.getByText("提交"));
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.messages.warning).toHaveBeenCalled();
  expect(form.getByText("A.pdf")).toBeVisible();
});
