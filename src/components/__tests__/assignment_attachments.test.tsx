import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import AssignmentsPage from "../../page/assignments";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), dispatch: vi.fn(), lookup: vi.fn() }));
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
vi.mock("../preview_modal", () => ({
  default: ({ files }: { files: { id: number; display_name: string }[] }) =>
    <div role="dialog">{files[0].id} {files[0].display_name}</div>,
}));

afterEach(() => { cleanup(); vi.resetAllMocks(); });

const file = {
  id: 12, uuid: "mock-uuid", folder_id: 9, display_name: "实验讲义.pdf", filename: "lab.pdf",
  url: "https://example.invalid/handout", size: 512, locked: false, mime_class: "pdf",
};

async function showAssignment(description: string, attachments: object[] = []) {
  const submission = { workflow_state: "submitted", attachments };
  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === "list_courses") return [{ id: 37, name: "算法", term: { name: "秋季" }, enrollments: [] }];
    if (command === "list_course_assignments") return [{
      id: 1, name: "实验", description, course_id: 37, submission_types: ["online_upload"], submission,
    }];
    if (command === "get_my_single_submission") return submission;
    if (command === "get_agent_reference_file") return mocks.lookup();
    return { id: 7 };
  });
  await act(async () => { render(<MemoryRouter><AssignmentsPage /></MemoryRouter>); });
  expect(mocks.invoke.mock.calls.some(([cmd]) => cmd === "get_agent_reference_file")).toBe(false);
  await act(async () => { fireEvent.click(screen.getByText("展开详情")); });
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
