import { agentDraft, enterAgentDraft } from "../../test/agent_editor";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import FilesPage from "../../page/files";
import FileSyncDialog from "../file_sync_dialog";
import type { SyncPlan, SyncTargets } from "../../lib/file_sync";
import { canvasAgentSession, type AgentEvent } from "../../lib/canvas_agent_session";
import type { AskAboutPdf } from "../preview_pdf_question";
import type { Course, DraggableItem } from "../../lib/model";
import { createDataMock } from "../../test/app_data_mock";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), save: vi.fn(), openDialog: vi.fn(), openExternal: vi.fn(), listen: vi.fn(), enqueueTask: vi.fn().mockImplementation((task) => task.id), enqueuePDFMerge: vi.fn(), noop: vi.fn(), empty: [],
  courses: [] as Course[], selectedCourseId: -1, savePath: undefined as string | undefined,
  files: [{ id: 12, key: "file", uuid: "file", display_name: "作业.pdf", url: "https://example.com/file", size: 20 }],
  messages: { info: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: class { onmessage = () => {}; } }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: mocks.save, open: mocks.openDialog }));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: mocks.openExternal }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("../../lib/task_runtime", () => ({ enqueueTask: mocks.enqueueTask }));
vi.mock("../../lib/task_hooks", () => ({ useLegacyTasks: () => mocks.empty, useTasks: () => mocks.empty }));
vi.mock("../../lib/pdf_tasks", () => ({ enqueuePDFMerge: mocks.enqueuePDFMerge }));
vi.mock("../../lib/hooks", () => ({
  useConfigSelector: (selector: (state: unknown) => unknown) => selector({ config: { data: { save_path: mocks.savePath } } }),
  useCourses: () => ({ data: mocks.courses }), useSelectedCourse: () => ({ selectedCourseId: mocks.selectedCourseId, setSelectedCourseId: mocks.noop }),
  useExternalFiles: () => ({ data: mocks.files }), useBaseURL: () => ({ data: "https://example.com" }),
  usePreview: () => ({ previewer: null, onHoverEntry: mocks.noop, onLeaveEntry: mocks.noop, setPreviewEntry: mocks.noop, setEntries: mocks.noop }),
}));
vi.mock("../../lib/message", () => ({ useAppMessage: () => [mocks.messages] }));
vi.mock("../../lib/utils", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/utils")>(),
  consoleLog: vi.fn(),
  scrollToTop: vi.fn(),
}));
vi.mock("../layout", () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("../page_task_lists", () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("../file_download_table", () => ({ default: () => null }));
vi.mock("../preview_modal", () => ({ default: ({ title, pageRequest, handleCancelPreview }: {
  title?: string; pageRequest?: { page: number }; handleCancelPreview?: () => void;
}) => <div role="dialog" aria-label={title} data-page={pageRequest?.page}>
  文件预览内容
  <button onClick={handleCancelPreview}>关闭文件预览</button>
</div>,
  FilePreviewContent: ({ onAskAboutPdf }: { onAskAboutPdf?: AskAboutPdf }) => <div>
    文件预览内容
    {onAskAboutPdf && <button onClick={() => void onAskAboutPdf({
      kind: "pdfExcerpt", id: "pdf-excerpt", label: "作业.pdf · 第 4 页", text: "示例段落",
      startPage: 4, endPage: 4, file: { fileId: 12, courseId: 7 },
    })}>问 Agents</button>}
  </div> }));
vi.mock("../draggable_list", () => ({ default: ({ items, onDragEnd }: { items: DraggableItem[]; onDragEnd: (items: DraggableItem[]) => void }) => <div>
  <span data-testid="merge-order">{items.map((item) => item.content).join(",")}</span>
  <button onClick={() => onDragEnd([...items].reverse())}>调换顺序</button>
</div> }));

afterEach(() => { cleanup(); canvasAgentSession.reset(); mocks.invoke.mockReset(); mocks.save.mockReset(); mocks.openDialog.mockReset(); mocks.openExternal.mockReset().mockResolvedValue(undefined); vi.restoreAllMocks(); });

it("cites a file in the unsent draft when the sidebar has a collapsed saved conversation", async () => {
  const data = createDataMock();
  await data.invoke({ account: "Default", request: { op: "put", category: "history", collection: "canvas-agent",
    key: "old", version: 1, value: { id: "old", provider: "canvas", title: "上次的会话", messages: [], updatedAt: "2026-11-28" } } });
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "app_data") return data.invoke(args);
    if (command === "read_account_info") return { current_account: "Default" };
    return [];
  });
  await canvasAgentSession.loadHistory();
  canvasAgentSession.update({ input: "原来的草稿" });
  render(<FilesPage />);
  fireEvent.click(screen.getByRole("button", { name: "打开 Agents 侧栏" }));
  const sidebar = within(screen.getByRole("complementary", { name: "Agents 侧栏" }));
  fireEvent.click(await sidebar.findByRole("button", { name: "上次的会话 · Canvas Agent" }));
  enterAgentDraft(await sidebar.findByRole("textbox", { name: "消息" }, { timeout: 5000 }), "上次的草稿");
  fireEvent.click(sidebar.getByRole("button", { name: "收起 Agents 侧栏" }));

  const add = within(screen.getByText("作业.pdf").closest("tr")!).getByRole("button", { name: "引用到 Agents" });
  expect(screen.queryByRole("complementary", { name: "Agents 侧栏" })).not.toBeInTheDocument();
  fireEvent.click(add);
  const reopened = within(await screen.findByRole("complementary", { name: "Agents 侧栏" }));
  expect(reopened.getByRole("heading", { name: "新会话" })).toBeVisible();
  expect(agentDraft(reopened.getByRole("textbox", { name: "消息" }))).toBe("原来的草稿");
  expect(reopened.getByRole("button", { name: "作业.pdf" })).toBeVisible();
  const back = reopened.getByRole("button", { name: "返回会话列表" });
  fireEvent.mouseOver(back);
  expect(await screen.findByRole("tooltip", { name: "返回会话列表" })).toBeVisible();
  fireEvent.click(back);
  expect(screen.queryByRole("tooltip", { name: "返回会话列表" })).not.toBeInTheDocument();
  fireEvent.click(reopened.getByRole("button", { name: "上次的会话 · Canvas Agent" }));
  expect(agentDraft(reopened.getByRole("textbox", { name: "消息" }))).toBe("上次的草稿");
  expect(reopened.queryByRole("button", { name: "作业.pdf" })).not.toBeInTheDocument();
  expect(mocks.invoke.mock.calls.map(([command]) => command)).not.toContain("canvas_agent_chat");
});

it("opens a cited file in the normal preview modal and restores the active conversation", async () => {
  const data = createDataMock();
  mocks.selectedCourseId = 7;
  try {
    const reference = { kind: "file", id: "r-file", label: "作业.pdf", courseId: 7, fileId: 12 };
    for (const [id, title, courseId, updatedAt, messages] of [
      ["course", "本课程会话", 7, "2026-11-27",
        [{ id: "reply", role: "assistant", content: "查看 [文件要求](#ref=r-file&page=3)", createdAt: "2026-11-27", references: [reference] }]],
      ["other", "更近期的其他会话", 8, "2026-11-28", []],
    ] as const) {
      await data.invoke({ account: "Default", request: { op: "put", category: "history", collection: "canvas-agent",
        key: id, version: 1, value: { id, title, courseId, updatedAt, messages, provider: "canvas" } } });
    }
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "app_data") return data.invoke(args);
      if (command === "read_account_info") return { current_account: "Default" };
      if (command === "get_agent_reference_file") return mocks.files[0];
      return [];
    });
    render(<MemoryRouter initialEntries={["/files"]}><FilesPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "打开 Agents 侧栏" }));
    const sidebar = within(screen.getByRole("complementary", { name: "Agents 侧栏" }));
    const picker = within(await sidebar.findByRole("list"));
    expect(picker.getAllByRole("button").map((row) => row.getAttribute("aria-label")))
      .toEqual(["本课程会话 · Canvas Agent", "更近期的其他会话 · Canvas Agent"]);
    fireEvent.click(picker.getByRole("button", { name: "本课程会话 · Canvas Agent" }));
    fireEvent.click(await sidebar.findByRole("button", { name: "文件要求" }, { timeout: 5000 }));
    fireEvent.click(sidebar.getByRole("link", { name: "在原页面打开" }));
    const dialog = await screen.findByRole("dialog", { name: "作业.pdf" });
    expect(dialog).toHaveAttribute("data-page", "3");
    expect(within(dialog).getByText("文件预览内容")).toBeVisible();
    expect(screen.queryByRole("region", { name: "引用文件预览" })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭文件预览" }));
    expect(screen.queryByRole("dialog", { name: "作业.pdf" })).not.toBeInTheDocument();
    expect(sidebar.getByRole("heading", { name: "本课程会话" })).toBeVisible();
    expect(sidebar.queryByRole("complementary", { name: "引用预览" })).not.toBeInTheDocument();
  } finally {
    mocks.selectedCourseId = -1;
  }
});

it("attaches PDF text to the current chat and keeps a link to its original page after sending", async () => {
  const data = createDataMock();
  await data.invoke({ account: "Default", request: { op: "put", category: "history", collection: "canvas-agent",
    key: "pdf-chat", version: 1, value: { id: "pdf-chat", title: "PDF 提问", courseId: 7, updatedAt: "2026-11-28", provider: "canvas",
      messages: [{ id: "reply", role: "assistant", content: "查看 [作业文件](r-file) [第 3 页](r-file&page=3) [未知引用](r-0123456789abcdef0123456789abcdef&page=1)", createdAt: "2026-11-28",
        references: [{ kind: "file", id: "r-file", label: "作业.pdf", courseId: 7, fileId: 12 }] }],
    } } });
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "app_data") return data.invoke(args);
    if (command === "read_account_info") return { current_account: "Default" };
    if (command === "get_agent_reference_file") return mocks.files[0];
    if (command === "canvas_agent_chat") return { text: "回答", references: [] };
    return [];
  });
  render(<MemoryRouter initialEntries={["/files"]}><FilesPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "打开 Agents 侧栏" }));
  const sidebar = within(screen.getByRole("complementary", { name: "Agents 侧栏" }));
  fireEvent.click(await sidebar.findByRole("button", { name: "PDF 提问 · Canvas Agent" }));
  const fileCitation = await sidebar.findByRole("button", { name: "作业文件" }, { timeout: 6000 });
  expect(screen.getByRole("complementary", { name: "Agents 侧栏" })).toHaveTextContent("未知引用");
  expect(sidebar.queryByRole("link", { name: "未知引用" })).not.toBeInTheDocument();
  fireEvent.click(fileCitation);
  fireEvent.click(await sidebar.findByRole("button", { name: "第 3 页" }));
  expect(sidebar.getByRole("link", { name: "在原页面打开" })).toHaveAttribute("href", "/files?fileId=12&courseId=7&pdfPage=3");
  expect(sidebar.getAllByRole("tab")).toHaveLength(1);
  fireEvent.click(await sidebar.findByRole("button", { name: "问 Agents" }));
  const excerpt = sidebar.getByRole("button", { name: "作业.pdf · 第 4 页" });
  expect(excerpt).toBeVisible();
  expect(sidebar.getByRole("button", { name: "发送" })).toBeDisabled();
  expect(mocks.invoke).not.toHaveBeenCalledWith("canvas_agent_chat", expect.anything());
  fireEvent.click(excerpt);
  expect(sidebar.getByRole("link", { name: "在原页面打开" })).toHaveAttribute("href", "/files?fileId=12&courseId=7&pdfPage=4");
  expect(sidebar.getAllByRole("tab")).toHaveLength(1);
  fireEvent.click(sidebar.getByRole("button", { name: "收起引用侧栏" }));
  enterAgentDraft(sidebar.getByRole("textbox", { name: "消息" }), "这段是什么意思？");
  fireEvent.click(sidebar.getByRole("button", { name: "发送" }));
  await sidebar.findByText("回答");
  expect(mocks.invoke).toHaveBeenCalledWith("canvas_agent_chat", expect.objectContaining({
    messages: expect.arrayContaining([expect.objectContaining({ role: "user",
      content: expect.stringContaining('"start_page":4,"end_page":4,"excerpt":"示例段落"') })]),
  }));
});

it("attaches a dragged file only to the drop target and preserves the unsent draft", async () => {
  const data = createDataMock();
  await data.invoke({ account: "Default", request: { op: "put", category: "history", collection: "canvas-agent",
    key: "target", version: 1, value: { id: "target", provider: "canvas", title: "已保存会话", messages: [], updatedAt: "2026-11-28" } } });
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "app_data") return data.invoke(args);
    if (command === "read_account_info") return { current_account: "Default" };
    return [];
  });
  await canvasAgentSession.loadHistory();
  canvasAgentSession.update({ input: "原来的草稿" });
  render(<FilesPage />);
  const filename = screen.getByRole("button", { name: "作业.pdf" });
  let dropTarget: Element | null = null;
  const originalHitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => dropTarget });
  const pointer = (target: Window | Element, type: string, clientX: number) => fireEvent(target, Object.assign(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX }), { isPrimary: true, pointerId: 1, pointerType: "mouse" },
  ));
  const begin = () => {
    pointer(filename, "pointerdown", 10);
    pointer(window, "pointermove", 100);
    return within(screen.getByRole("complementary", { name: "Agents 拖放侧栏" }));
  };
  try {
    begin();
    const preview = screen.getByText("作业.pdf", { selector: "p" }).parentElement!;
    expect(preview.style.transform).toContain("100px");
    expect(preview).toHaveStyle({ pointerEvents: "none" });
    pointer(window, "pointermove", 150);
    expect(preview.style.transform).toContain("150px");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(preview).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(canvasAgentSession.getSnapshot()).toMatchObject({ input: "原来的草稿", draftReferences: [] });

    for (let count = 0; count < 2; count++) {
      dropTarget = begin().getByRole("button", { name: /已保存会话/ });
      pointer(window, "pointerup", 200);
      dropTarget = null;
    }
    expect(canvasAgentSession.getSnapshot()).toMatchObject({ currentId: "target",
      input: "", draftReferences: [{ kind: "file", fileId: 12 }] });
    expect(screen.getByRole("complementary", { name: "Agents 侧栏" })).toBeVisible();
    expect(canvasAgentSession.hasUnsentDraft()).toBe(true);
    dropTarget = begin().getByRole("button", { name: "继续草稿" });
    pointer(window, "pointerup", 200);
    expect(canvasAgentSession.getSnapshot()).toMatchObject({ currentId: undefined, input: "原来的草稿",
      draftReferences: [{ kind: "file", fileId: 12 }] });
    expect(mocks.invoke).not.toHaveBeenCalledWith("canvas_agent_chat", expect.anything());
  } finally {
    if (originalHitTest) Object.defineProperty(document, "elementFromPoint", originalHitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

it("keeps the user's PDF merge order across unrelated file page updates", () => {
  mocks.files.push({ ...mocks.files[0], id: 13, key: "second", uuid: "second", display_name: "第二份.pdf" });
  mocks.noop.mockClear();
  try {
    const view = render(<FilesPage />);
    for (const name of ["作业.pdf", "第二份.pdf"]) {
      fireEvent.click(within(screen.getByText(name).closest("tr")!).getByRole("checkbox"));
    }
    fireEvent.click(screen.getByRole("button", { name: "合并 Word/PDF/PPTX" }));
    fireEvent.click(screen.getByRole("button", { name: "调换顺序" }));
    expect(screen.getByTestId("merge-order")).toHaveTextContent("第二份.pdf,作业.pdf");
    view.rerender(<FilesPage />);
    expect(screen.getByTestId("merge-order")).toHaveTextContent("第二份.pdf,作业.pdf");
    fireEvent.change(screen.getByRole("textbox", { name: "输出文件名" }), { target: { value: "课程笔记.pdf" } });
    fireEvent.click(screen.getByRole("button", { name: "开始合并" }));
    expect(mocks.enqueuePDFMerge).toHaveBeenCalledWith([mocks.files[1], mocks.files[0]], "课程笔记.pdf", undefined);
  } finally {
    mocks.files.pop();
  }
}, 15_000);

it("reopens a regular chat with a file reference, streamed reply and draft", async () => {
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  const data = createDataMock();
  let emit!: (event: AgentEvent) => void;
  let finish!: (result: { text: string; references: []; artifacts: { update: { title: string } } }) => void;
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "read_account_info") return { current_account: "Default" };
    if (command === "app_data") return data.invoke(args);
    if (command === "canvas_agent_chat") return new Promise((resolve) => { emit = args.onEvent.onmessage; finish = resolve; });
    return [];
  });
  const view = render(<FilesPage />);
  expect(screen.queryByRole("button", { name: "AI 总结" })).not.toBeInTheDocument();
  fireEvent.click(within(screen.getByText("作业.pdf").closest("tr")!).getByRole("button", { name: "引用到 Agents" }));
  const sidebar = within(await screen.findByRole("complementary", { name: "Agents 侧栏" }));
  expect(await sidebar.findByRole("button", { name: "作业.pdf" })).toBeVisible();
  enterAgentDraft(sidebar.getByRole("textbox", { name: "消息" }), "总结这份文件");
  expect(mocks.invoke).not.toHaveBeenCalledWith("canvas_agent_chat", expect.anything());
  const send = sidebar.getByRole("button", { name: "发送" });
  expect(send).not.toHaveTextContent("发送");
  fireEvent.click(send);
  await waitFor(() => expect(emit).toBeDefined());
  const request = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
  expect(request.messages[0].content).toContain('"file_id":12');
  expect(request).not.toHaveProperty("task");
  expect(request).not.toHaveProperty("options");
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  view.unmount();
  act(() => emit({ type: "text", text: "后台片段\n\n$$\n\\frac{1}{" }));
  const returned = render(<FilesPage />);
  fireEvent.click(screen.getByRole("button", { name: "打开 Agents 侧栏" }));
  expect(await screen.findByText("后台片段")).toBeVisible();
  expect(screen.getByText("\\frac{1}{")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  act(() => emit({ type: "text", text: "2}\n$$" }));
  const log = screen.getByRole("log", { name: "Agent 对话" });
  await waitFor(() => expect(log.querySelector(".katex-display math annotation")?.textContent).toBe("\\frac{1}{2}"));
  await act(async () => finish({ text: "完整文件总结\n\n不变量为 `$P$`。\n\n$$\n\\frac{1}{2}\n$$", references: [],
    artifacts: { update: { title: "不变量与分式推导" } } }));
  expect(screen.getByText("完整文件总结")).toBeVisible();
  expect(log.querySelector("math annotation")?.textContent).toBe("P");
  enterAgentDraft(screen.getByRole("textbox", { name: "消息" }), "未发送的追问");
  returned.unmount(); render(<FilesPage />);
  fireEvent.click(screen.getByRole("button", { name: "打开 Agents 侧栏" }));
  expect(agentDraft(await screen.findByRole("textbox", { name: "消息" }))).toBe("未发送的追问");
  cleanup();
  canvasAgentSession.reset();
  render(<FilesPage />);
  fireEvent.click(screen.getByRole("button", { name: "打开 Agents 侧栏" }));
  fireEvent.click(await screen.findByRole("button", { name: "不变量与分式推导 · Canvas Agent" }));
  expect(await screen.findByText("完整文件总结")).toBeVisible();
  expect(await screen.findByRole("heading", { name: "不变量与分式推导" })).toBeVisible();
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")).toHaveLength(1);
  expect(canvasAgentSession.getSnapshot().conversations).toHaveLength(1);
});


const syncTargets: SyncTargets = {
  localDir: "D:/Canvas/下载", cloudDir: "Canvas/Fall/测试课程", account: "Default",
  settings: { cloudConflictStrategy: "overwrite" },
};

it("previews folder-scoped differences before queuing local synchronization", async () => {
  const course = { id: 37, name: "课程同步测试", term: { id: 2, name: "Fall" } } as Course;
  const folder = { id: 3, name: "讲义", full_name: "course files/讲义", parent_folder_id: 2 };
  const root = { id: 2, name: "course files", full_name: "course files", parent_folder_id: null };
  const file = { ...mocks.files[0], folder_id: 3 };
  mocks.courses = [course];
  mocks.selectedCourseId = course.id;
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "get_file_sync_targets") return syncTargets;
    if (command === "list_course_folders") return [root, folder];
    if (command === "list_folder_folders") return [folder];
    if (command === "plan_files_sync") return {
      targetDir: syncTargets.localDir,
      remoteRemoved: [{ key: "removed", name: "旧讲义.pdf", relativeFolder: folder.name, size: 10, mtimeMs: 0,
        path: syncTargets.localDir + "/讲义/旧讲义.pdf", canDelete: true, folderPrefix: folder.name }],
      items: [{ file, relativeFolder: folder.name, outputFormat: "original", outputName: file.display_name, status: "new", reason: "目标目录中没有此文件" }],
    };
    return [];
  });
  mocks.enqueueTask.mockClear();
  try {
    render(<FilesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "同步此目录" }));
    const dialog = screen.getByRole("dialog", { name: "同步 Canvas 文件" });
    expect(within(dialog).getByRole("combobox", { name: "同步范围" })).toHaveTextContent("指定目录 · 讲义");
    expect(within(dialog).getByRole("group", { name: "同步目录预览" })).toHaveTextContent("D: \\ Canvas \\ 下载");
    expect(mocks.enqueueTask).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "下一步：检查差异" }));
    expect(mocks.invoke).toHaveBeenCalledWith("plan_files_sync", { request: { course, target: "local", folderPrefix: folder.name, outputFormat: "original" } });
    await within(dialog).findByRole("button", { name: "开始同步（1）" });
    fireEvent.click(within(dialog).getByRole("button", { name: "远端已移除（1）" }));
    const removed = within(dialog).getByRole("checkbox", { name: "讲义/旧讲义.pdf" });
    expect(removed).not.toBeChecked();
    fireEvent.click(removed);
    expect(within(dialog).getByText("2 项操作 · 传输 20 B · 删除 1 个本地文件")).toBeVisible();
    expect(within(dialog).getByText("讲义/作业.pdf")).toHaveStyle({ whiteSpace: "nowrap" });
    expect(within(dialog).queryByText("目标目录中没有此文件")).not.toBeInTheDocument();
    expect(mocks.enqueueTask).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "开始同步（2）" }));
    expect(mocks.enqueueTask).toHaveBeenCalledTimes(2);
    expect(mocks.enqueueTask).toHaveBeenNthCalledWith(1, expect.objectContaining({
      kind: "sync", source: "files", context: course.name, outputPath: syncTargets.localDir + "/讲义/作业.pdf",
    }));
    expect(mocks.enqueueTask).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: "删除 1 个本地文件" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "完成" }));
    fireEvent.click(screen.getByRole("button", { name: "同步" }));
    const wholeCourse = within(screen.getByRole("dialog", { name: "同步 Canvas 文件" }));
    expect(wholeCourse.getByRole("combobox", { name: "同步范围" })).toHaveTextContent("当前课程 · " + course.name);
  } finally {
    mocks.courses = [];
    mocks.selectedCourseId = -1;
  }
});

it("resolves my-files cloud conflicts by renaming the selected copy", async () => {
  const file = mocks.files[0];
  mocks.enqueueTask.mockClear();
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "get_file_sync_targets") return syncTargets;
    if (command === "plan_files_sync") return {
      targetDir: syncTargets.cloudDir, remoteRemoved: [],
      items: [{ file, relativeFolder: "其他目录", outputFormat: "original", outputName: file.display_name, status: "conflict", reason: "Canvas 和目标文件均已更改" }],
    };
    return [];
  });
  render(<FilesPage />);
  fireEvent.click(screen.getByRole("button", { name: "我的文件" }));
  fireEvent.click(screen.getByRole("button", { name: "同步" }));
  expect(screen.getByRole("combobox", { name: "同步范围" })).toHaveTextContent("全部我的文件");
  fireEvent.click(screen.getByRole("radio", { name: "同步到交大云盘" }));
  await waitFor(() => expect(screen.getByRole("group", { name: "同步目录预览" })).toHaveTextContent("交大云盘 / Canvas / Fall / 测试课程"));
  fireEvent.click(screen.getByRole("button", { name: "下一步：检查差异" }));
  expect(mocks.invoke).toHaveBeenCalledWith("plan_files_sync", { request: { course: undefined, target: "cloud", folderPrefix: "", outputFormat: "original" } });
  const start = await screen.findByRole("button", { name: "开始同步" });
  expect(start).toBeDisabled();
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "处理 其他目录/" + file.display_name }));
  fireEvent.click(screen.getByRole("option", { name: "重命名保留副本" }));
  expect(mocks.enqueueTask).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "开始同步（1）" }));
  const [spec] = mocks.enqueueTask.mock.calls[0];
  await spec.run({});
  expect(mocks.invoke).toHaveBeenCalledWith("upload_file", expect.objectContaining({
    saveDir: syncTargets.cloudDir + "/其他目录", conflictStrategy: "rename",
  }));
});

it("sorts folder files, separates preview from Canvas, and syncs a selection with mixed output formats", async () => {
  const course = { id: 37, name: "测试课程", term: { id: 2, name: "Fall" } } as Course;
  const pdf = { id: 7, uuid: "pdf", folder_id: 2, display_name: "讲义.pdf", filename: "讲义.pdf", size: 300,
    modified_at: "2026-02-05T10:00:00Z", url: "https://example.com/pdf" };
  const doc = { id: 8, uuid: "doc", folder_id: 2, display_name: "提纲.docx", filename: "提纲.docx", size: 100,
    updated_at: "2026-10-01T10:00:00Z", url: "https://example.com/doc" };
  const savedFiles = mocks.files.splice(0);
  mocks.courses = [course];
  mocks.selectedCourseId = course.id;
  mocks.enqueueTask.mockClear();
  mocks.noop.mockClear();
  const targetDir = "D:/Canvas/临时导出";
  const cloudDir = "Canvas/临时导出";
  mocks.openDialog.mockResolvedValue(targetDir);
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "get_file_sync_targets") return syncTargets;
    if (command === "list_course_folders") return [{ id: 2, name: "course files", full_name: "course files" }];
    if (command === "list_folder_files") return [pdf, doc];
    if (command === "browse_jbox_directory") return { path: args.path, requestedPath: args.path,
      fellBack: false, entries: [{ name: "临时导出", type: "dir", path: cloudDir }] };
    if (command === "list_jbox_directory") return [];
    if (command === "plan_files_sync") return {
      targetDir: args.request.targetDir ?? syncTargets.cloudDir, remoteRemoved: [],
      items: [
        { file: doc, relativeFolder: "", outputName: "提纲.pdf", outputFormat: "pdf", status: "new" },
        { file: pdf, relativeFolder: "", outputName: pdf.display_name, outputFormat: "original", status: "new" },
      ],
    };
    return [];
  });
  try {
    render(<FilesPage />);
    const preview = await screen.findByRole("button", { name: pdf.display_name });
    fireEvent.click(preview);
    expect(mocks.noop).toHaveBeenCalledWith(expect.objectContaining({ id: pdf.id }));
    const pdfRow = within(preview.closest("tr")!);
    expect(pdfRow.queryByRole("link", { name: "在 Canvas 打开" })).not.toBeInTheDocument();
    expect(preview.closest("tr")?.querySelector('svg[data-testid="PictureAsPdfOutlinedIcon"]')).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "文件大小" })).toHaveStyle({ width: "100px", whiteSpace: "nowrap" });
    expect(screen.getByRole("columnheader", { name: "修改日期" })).toHaveStyle({ width: "186px", whiteSpace: "nowrap" });
    for (const cell of pdfRow.getAllByRole("cell").slice(2, 4)) {
      expect(cell).toHaveStyle({ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" });
    }
    expect(preview).toHaveAttribute("title", "单击预览 · Ctrl+单击在 Canvas 打开");

    mocks.noop.mockClear();
    fireEvent.click(preview, { ctrlKey: true });
    expect(mocks.openExternal).toHaveBeenCalledWith("https://example.com/courses/37/files?preview=7");
    expect(mocks.noop).not.toHaveBeenCalled();

    const names = () => screen.getAllByRole("row").slice(1).map((row) => within(row).getByRole("button", { name: /\.(docx|pdf)$/ }).textContent);
    fireEvent.click(screen.getByRole("button", { name: "文件大小" }));
    expect(names()).toEqual([doc.display_name, pdf.display_name]);
    fireEvent.click(screen.getByRole("button", { name: "修改日期" }));
    expect(names()).toEqual([pdf.display_name, doc.display_name]);
    fireEvent.click(screen.getByRole("button", { name: "修改日期" }));
    expect(names()).toEqual([doc.display_name, pdf.display_name]);

    fireEvent.click(screen.getByRole("checkbox", { name: "选择所有可见文件" }));
    expect(screen.queryByRole("button", { name: "批量下载" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "批量上传云盘" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "同步所选" }));
    const dialog = within(await screen.findByRole("dialog", { name: "同步所选" }));
    expect(dialog.getByText("已选 2 个文件 / 0 个文件夹")).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: "更改本次目录" }));
    await waitFor(() => expect(dialog.getByText(/临时目录 · 仅用于本次同步/)).toBeVisible());
    expect(mocks.openDialog).toHaveBeenCalledWith({ directory: true, multiple: false, defaultPath: syncTargets.localDir });
    fireEvent.click(dialog.getByRole("checkbox", { name: /Office 文档自动转为 PDF/ }));
    fireEvent.click(dialog.getByRole("button", { name: "下一步：检查差异" }));
    expect(mocks.invoke).toHaveBeenCalledWith("plan_files_sync", { request: {
      course, target: "local", folderPrefix: "", outputFormat: "pdf", targetDir,
      selection: { files: [
        { file: expect.objectContaining({ id: doc.id }), relativeFolder: "" },
        { file: expect.objectContaining({ id: pdf.id }), relativeFolder: "" },
      ], folders: [] },
    } });
    fireEvent.click(await dialog.findByRole("button", { name: "开始同步（2）" }));
    expect(mocks.enqueueTask.mock.calls.map(([task]) => task.outputPath)).toEqual([
      targetDir + "/提纲.pdf", targetDir + "/讲义.pdf",
    ]);
    expect(mocks.enqueueTask.mock.calls.map(([task]) => task.data.outputFormat)).toEqual(["pdf", "original"]);
    fireEvent.click(dialog.getByRole("button", { name: "完成" }));

    fireEvent.click(screen.getByRole("button", { name: "同步所选" }));
    const cloud = within(await screen.findByRole("dialog", { name: "同步所选" }));
    fireEvent.click(cloud.getByRole("radio", { name: "同步到交大云盘" }));
    fireEvent.click(cloud.getByRole("button", { name: "更改本次目录" }));
    const picker = within(await screen.findByRole("dialog", { name: "选择交大云盘目录" }));
    fireEvent.click(await picker.findByText("临时导出"));
    const confirm = picker.getByRole("button", { name: "选择此目录" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    expect(await cloud.findByText(/临时目录 · 仅用于本次同步/)).toBeVisible();
    fireEvent.click(cloud.getByRole("checkbox", { name: /Office 文档自动转为 PDF/ }));
    fireEvent.click(cloud.getByRole("button", { name: "下一步：检查差异" }));
    fireEvent.click(await cloud.findByRole("button", { name: "开始同步（2）" }));
    expect(mocks.invoke).toHaveBeenCalledWith("plan_files_sync", { request: expect.objectContaining({
      target: "cloud", targetDir: cloudDir, outputFormat: "pdf", selection: { files: expect.any(Array), folders: [] },
    }) });
    expect(mocks.enqueueTask.mock.calls.slice(2).map(([task]) => task.outputPath)).toEqual([
      "交大云盘/" + cloudDir + "/提纲.pdf", "交大云盘/" + cloudDir + "/讲义.pdf",
    ]);
  } finally {
    mocks.files.push(...savedFiles);
    mocks.courses = [];
    mocks.selectedCourseId = -1;
  }
}, 30_000);


it("uses bound directories for transfers and opens files from the status icons and menu", async () => {
  const course = { id: 37, name: "测试课程", term: { id: 2, name: "Fall" } } as Course;
  const file = { ...mocks.files[0], filename: "作业.pdf", folder_id: 2 };
  const slides = { ...file, id: 13, key: "slides", uuid: "slides", display_name: "讲义.pptx", filename: "讲义.pptx" };
  const slidesLocal = "D:/Canvas/下载/讲义.pdf";
  const slidesCloud = syncTargets.cloudDir + "/讲义.pptx";
  const cloudParent = syncTargets.cloudDir + "/归档";
  const cloudPath = cloudParent + "/作业 (1).pdf";
  const cloudUrl = "https://pan.sjtu.edu.cn/web/preview/doc?name=assignment.pdf";
  const cloudFolderUrl = "https://pan.sjtu.edu.cn/web/desktop/personalSpace?path=" + encodeURIComponent(cloudParent);
  mocks.files.splice(0, 1);
  mocks.courses = [course];
  mocks.selectedCourseId = course.id;
  mocks.enqueueTask.mockClear();
  mocks.save.mockResolvedValueOnce("D:/Canvas/下载/作业.pdf").mockResolvedValueOnce("D:/Other/另存.pdf");
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "get_file_sync_targets") return syncTargets;
    if (command === "prepare_sync_target_dir") return syncTargets.localDir;
    if (command === "list_course_folders") return [{ id: 2, name: "course files" }];
    if (command === "list_folder_files") return [file, slides];
    if (command === "inspect_files_local_status") return [
      { id: file.id, uuid: file.uuid, path: "D:/Canvas/下载/作业.pdf", status: "synced", legacy: true, cloudSynced: true, cloudPath },
      {
        id: slides.id, uuid: slides.uuid, status: "synced", path: slidesLocal, primaryLocalFormat: "pdf",
        localFormats: [{ format: "pdf", status: "synced", path: slidesLocal, legacy: false }],
        cloudSynced: true, cloudOutdated: true, cloudPath: slidesCloud, primaryCloudFormat: "original",
        cloudFormats: [
          { format: "original", outdated: false, path: slidesCloud },
          { format: "pdf", outdated: true, path: syncTargets.cloudDir + "/讲义.pdf" },
        ],
      },
    ];
    if (command === "get_jbox_file_open_url") return cloudUrl;
    if (command === "get_jbox_folder_open_url") return cloudFolderUrl;
    if (command === "browse_jbox_directory") return { path: args.path, requestedPath: args.path, fellBack: false, entries: [] };
    return [];
  });
  try {
    render(<FilesPage />);
    const row = within((await screen.findByRole("button", { name: file.display_name })).closest("tr")!);
    const local = await row.findByRole("button", { name: "本地已同步" });
    const cloud = row.getByRole("button", { name: "云盘已同步" });
    expect(local.querySelector("svg")).toHaveClass("MuiSvgIcon-colorSuccess");
    expect(cloud.querySelector("svg")).toHaveClass("MuiSvgIcon-colorSuccess");
    const slidesRow = within((await screen.findByRole("button", { name: slides.display_name })).closest("tr")!);
    const slidesLocalIcon = slidesRow.getByRole("button", { name: "本地已同步" });
    const slidesCloudIcon = slidesRow.getByRole("button", { name: "云盘有更新" });
    expect(slidesCloudIcon.querySelector("svg")).toHaveClass("MuiSvgIcon-colorWarning");
    for (const [icon, label] of [[local, "本地已同步（旧目录）"], [cloud, "云盘已同步"]] as const) {
      fireEvent.mouseOver(icon);
      expect(await screen.findByRole("tooltip", { name: label + " 单击打开 · Ctrl+单击打开目录" })).toBeVisible();
      fireEvent.mouseLeave(icon);
    }
    fireEvent.click(local);
    expect(mocks.invoke).toHaveBeenLastCalledWith("open_local_path", { path: "D:/Canvas/下载/作业.pdf" });
    fireEvent.click(local, { ctrlKey: true });
    expect(mocks.invoke).toHaveBeenLastCalledWith("reveal_local_path", { path: "D:/Canvas/下载/作业.pdf" });

    const name = row.getByRole("button", { name: file.display_name });
    expect(name).toHaveAttribute("title", "单击预览 · Ctrl+单击在 Canvas 打开");
    mocks.invoke.mockClear();
    mocks.noop.mockClear();
    fireEvent.click(name, { altKey: true });
    expect(mocks.noop).toHaveBeenCalledWith(file);
    expect(mocks.invoke).not.toHaveBeenCalledWith("open_local_path", expect.anything());
    expect(row.queryByRole("button", { name: "更多文件操作" })).not.toBeInTheDocument();

    fireEvent.click(cloud);
    expect(mocks.invoke).toHaveBeenCalledWith("get_jbox_file_open_url", { path: cloudPath });
    await waitFor(() => expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(cloudUrl));
    fireEvent.click(cloud, { ctrlKey: true });
    expect(mocks.invoke).toHaveBeenLastCalledWith("get_jbox_folder_open_url", { path: cloudParent, fallbackToAncestor: false });
    await waitFor(() => expect(mocks.openExternal).toHaveBeenLastCalledWith(cloudFolderUrl));

    for (const [icon, label] of [
      [slidesLocalIcon, "本地已同步 · PDF 版 单击打开 PDF"],
      [slidesCloudIcon, "原文件已同步 · PDF 版有更新 单击打开原文件"],
    ] as const) {
      fireEvent.mouseOver(icon);
      expect(await screen.findByRole("tooltip", { name: label + " · Ctrl+单击打开目录" })).toBeVisible();
      fireEvent.mouseLeave(icon);
    }
    fireEvent.click(slidesLocalIcon);
    expect(mocks.invoke).toHaveBeenLastCalledWith("open_local_path", { path: slidesLocal });
    fireEvent.click(slidesCloudIcon);
    expect(mocks.invoke).toHaveBeenCalledWith("get_jbox_file_open_url", { path: slidesCloud });

    expect(fireEvent.contextMenu(name, { clientX: 120, clientY: 100 })).toBe(true);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(row.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(mocks.enqueueTask).toHaveBeenCalledTimes(1));
    expect(mocks.save).toHaveBeenCalledWith({
      defaultPath: "D:/Canvas/下载/作业.pdf",
      filters: [
        { name: "PDF 文件", extensions: ["pdf"] },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    const context = { setOpen: vi.fn(), update: vi.fn() };
    await mocks.enqueueTask.mock.calls[0][0].run(context);
    expect(mocks.invoke).toHaveBeenCalledWith("download_course_file", expect.objectContaining({ savePath: "D:/Canvas/下载/作业.pdf" }));

    fireEvent.click(row.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(mocks.enqueueTask).toHaveBeenCalledTimes(2));
    await mocks.enqueueTask.mock.calls[1][0].run(context);
    expect(mocks.invoke).toHaveBeenCalledWith("download_course_file", expect.objectContaining({ savePath: "D:/Other/另存.pdf" }));

    fireEvent.click(row.getByRole("button", { name: "上传云盘" }));
    const dialog = await screen.findByRole("dialog", { name: "上传到交大云盘" });
    expect(within(dialog).getByText("交大云盘 / Canvas/Fall/测试课程")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "更改目录…" }));
    const picker = await screen.findByRole("dialog", { name: "选择交大云盘目录" });
    await waitFor(() => expect(within(picker).getByRole("button", { name: "选择此目录" })).toBeEnabled());
    expect(mocks.invoke).toHaveBeenCalledWith("browse_jbox_directory", { path: syncTargets.cloudDir, fallbackToAncestor: true });
    fireEvent.click(within(picker).getByRole("button", { name: "选择此目录" }));
    await waitFor(() => expect(picker).not.toBeInTheDocument());
    fireEvent.click(within(dialog).getByRole("button", { name: "开始上传" }));
    expect(mocks.enqueueTask).toHaveBeenCalledTimes(3);
    expect(mocks.enqueueTask.mock.calls[2][0].outputPath).toBe("交大云盘/Canvas/Fall/测试课程/作业.pdf");
  } finally {
    mocks.files.push(file);
    mocks.courses = [];
    mocks.selectedCourseId = -1;
  }
});

it("offers the original Office type and converts when the chosen path ends in PDF", async () => {
  const course = { id: 37, name: "测试课程", term: { id: 2, name: "Fall" } } as Course;
  const file = { ...mocks.files[0], filename: "课件.PPTX", display_name: "课件.PPTX", folder_id: 2 };
  const savedFiles = mocks.files.splice(0);
  mocks.courses = [course];
  mocks.selectedCourseId = course.id;
  mocks.enqueueTask.mockClear();
  mocks.save.mockResolvedValueOnce("D:/Canvas/下载/转存.PDF");
  mocks.openDialog.mockResolvedValue(syncTargets.localDir);
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "get_file_sync_targets") return syncTargets;
    if (command === "prepare_sync_target_dir") return syncTargets.localDir;
    if (command === "list_course_folders") return [{ id: 2, name: "course files" }];
    if (command === "list_folder_files") return [file];
    return [];
  });
  try {
    render(<FilesPage />);
    const name = await screen.findByRole("button", { name: file.display_name });
    const row = within(name.closest("tr")!);
    fireEvent.click(row.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(mocks.enqueueTask).toHaveBeenCalledTimes(1));
    expect(mocks.save).toHaveBeenLastCalledWith({
      defaultPath: "D:/Canvas/下载/课件.PPTX",
      filters: [
        { name: "PPTX 文件", extensions: ["pptx"] },
        { name: "PDF 文档（转换后下载）", extensions: ["pdf"] },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    await mocks.enqueueTask.mock.calls[0][0].run({ setOpen: vi.fn(), update: vi.fn() });
    expect(mocks.invoke).toHaveBeenCalledWith("download_course_file_as_pdf", expect.objectContaining({
      savePath: "D:/Canvas/下载/转存.PDF",
    }));

  } finally {
    mocks.files.push(...savedFiles);
    mocks.courses = [];
    mocks.selectedCourseId = -1;
  }
});

it("finds case-insensitive matches in other folders and resolves selected folders recursively", async () => {
  const course = { id: 37, name: "测试课程", term: { id: 2, name: "Fall" } } as Course;
  const root = { id: 2, name: "course files", parent_folder_id: null };
  const folder = { id: 3, name: "讲义", parent_folder_id: 2 };
  const file = { ...mocks.files[0], id: 99, uuid: "nested", display_name: "LAB.PDF", folder_id: 4 };
  mocks.courses = [course];
  mocks.selectedCourseId = course.id;
  mocks.enqueueTask.mockClear();
  mocks.openDialog.mockResolvedValue(syncTargets.localDir);
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "get_file_sync_targets") return syncTargets;
    if (command === "prepare_sync_target_dir") return syncTargets.localDir;
    if (command === "list_course_folders") return [root, folder];
    if (command === "list_folder_folders") return [folder];
    if (command === "list_scope_files") return [{ file, relativeFolder: "讲义/实验" }];
    if (command === "plan_files_sync") return {
      targetDir: syncTargets.localDir, remoteRemoved: [], items: [
        { file, relativeFolder: "讲义/实验", outputFormat: "original", outputName: file.display_name, status: "new" },
      ],
    };
    return [];
  });
  try {
    render(<FilesPage />);
    const folderLink = await screen.findByRole("button", { name: "讲义" });
    expect(folderLink).toHaveAttribute("title", "单击进入目录");
    for (const cell of within(folderLink.closest("tr")!).getAllByRole("cell").slice(2, 4)) {
      expect(cell).toHaveStyle({ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" });
    }
    fireEvent.click(screen.getByRole("checkbox", { name: "选择目录 讲义" }));
    const sync = screen.getByRole("button", { name: "同步所选" });
    await waitFor(() => expect(sync).toBeEnabled());
    fireEvent.click(sync);
    const dialog = within(await screen.findByRole("dialog", { name: "同步所选" }));
    expect(dialog.getByText("已选 0 个文件 / 1 个文件夹")).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: "下一步：检查差异" }));
    expect(mocks.invoke).toHaveBeenCalledWith("plan_files_sync", { request: expect.objectContaining({
      selection: { files: [], folders: ["讲义"] },
    }) });
    fireEvent.click(await dialog.findByRole("button", { name: "开始同步（1）" }));
    expect(mocks.enqueueTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      outputPath: syncTargets.localDir + "/讲义/实验/LAB.PDF",
    }));
    fireEvent.click(dialog.getByRole("button", { name: "完成" }));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索文件" }), { target: { value: "lab" } });
    expect(screen.queryByRole("button", { name: file.display_name })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "搜索全部子目录" }));
    expect(await screen.findByRole("button", { name: file.display_name })).toBeVisible();
    expect(screen.getByText("讲义/实验")).toBeVisible();
  } finally {
    mocks.courses = [];
    mocks.selectedCourseId = -1;
  }
});

it("shows file sources, directory shortcuts, and the unified sync button in one footer", async () => {
  const personalSpace = "https://pan.sjtu.edu.cn/web/desktop/personalSpace";
  const cloudFolder = personalSpace + "?path=Canvas";
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "get_file_sync_targets") return syncTargets;
    if (command === "get_jbox_folder_open_url") return cloudFolder;
    return [];
  });
  render(<FilesPage />);
  expect(screen.getByRole("heading", { name: "文件浏览与同步" })).toBeVisible();
  expect(screen.getByText("按目录浏览和预览 Canvas 文件，下载、上传或同步到本地目录与交大云盘。")).toBeVisible();
  const coursePicker = screen.getByRole("combobox", { name: "课程" });
  const footer = screen.getByRole("group", { name: "文件目录与同步" });
  expect(coursePicker.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const actions = within(footer);
  const sources = within(actions.getByRole("group", { name: "文件来源" }));
  expect(sources.getByRole("button", { name: "课程文件" })).toHaveAttribute("aria-pressed", "true");
  expect(actions.getByRole("button", { name: "同步" })).toBeEnabled();
  const openLocal = actions.getByRole("button", { name: "打开本地目录" });
  expect(openLocal).toBeDisabled();
  const openCloud = actions.getByRole("button", { name: "打开云盘" });
  fireEvent.click(openCloud);
  expect(mocks.openExternal).toHaveBeenCalledWith(personalSpace);
  expect(actions.queryByRole("button", { name: /同步到|全局同步|更改|选择云盘目录/ })).not.toBeInTheDocument();

  fireEvent.click(sources.getByRole("button", { name: "我的文件" }));
  expect(coursePicker).not.toBeInTheDocument();
  await waitFor(() => expect(openLocal).toBeEnabled());
  expect(openLocal.parentElement).toHaveAttribute("title", syncTargets.localDir);
  expect(openCloud).toHaveAttribute("title", "交大云盘 / " + syncTargets.cloudDir);
  fireEvent.click(openLocal);
  expect(mocks.invoke).toHaveBeenCalledWith("open_sync_target_dir", { course: undefined, folderPath: "" });
  fireEvent.click(openCloud);
  expect(mocks.invoke).toHaveBeenCalledWith("get_jbox_folder_open_url", { path: syncTargets.cloudDir, fallbackToAncestor: true });
  await waitFor(() => expect(mocks.openExternal).toHaveBeenLastCalledWith(cloudFolder));
});

it("shows scan progress, lets users revise the wizard configuration, and keeps PDF conversion local", async () => {
  const changeCloudStrategy = vi.fn(async () => {});
  let resolvePlan!: (plan: SyncPlan) => void;
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "plan_files_sync") return new Promise<SyncPlan>((resolve) => { resolvePlan = resolve; });
    return [];
  });
  const dialog = <FileSyncDialog courses={[]} validScope currentFolder="讲义" targets={syncTargets}
    changeCloudStrategy={changeCloudStrategy} start={vi.fn()} close={vi.fn()} />;
  const rendered = render(dialog);
  expect(screen.getByText("配置同步选项")).toBeVisible();
  expect(screen.getByText("检查差异并确认")).toBeVisible();
  expect(screen.getByText("执行同步")).toBeVisible();
  const targets = within(screen.getByRole("radiogroup", { name: "同步目标" }));
  const local = targets.getByRole("radio", { name: "同步到本地目录" });
  const cloud = targets.getByRole("radio", { name: "同步到交大云盘" });
  expect(local).toBeChecked();
  expect(cloud).not.toBeChecked();
  fireEvent.keyDown(local, { key: "ArrowRight" });
  expect(cloud).toBeChecked();
  expect(cloud).toHaveFocus();
  fireEvent.click(local);
  expect(local).toBeChecked();
  const pdf = screen.getByRole("checkbox", { name: "Office 文档自动转为 PDF" });
  expect(pdf).not.toBeChecked();
  fireEvent.click(pdf);
  fireEvent.click(screen.getByRole("radio", { name: "同步到交大云盘" }));
  expect(screen.getByRole("group", { name: "同步目录预览" })).toHaveTextContent("交大云盘 / Canvas / Fall / 测试课程");
  expect(screen.queryByRole("button", { name: /更改目录|选择云盘目录/ })).not.toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "同步范围" }));
  fireEvent.click(screen.getByRole("option", { name: "仅当前目录 · 讲义" }));
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "默认云盘更新方式" }));
  fireEvent.click(screen.getByRole("option", { name: "重命名保留副本" }));

  fireEvent.click(screen.getByRole("button", { name: "下一步：检查差异" }));
  expect(mocks.invoke).toHaveBeenCalledWith("plan_files_sync", { request: {
    course: undefined, folderPrefix: "讲义", target: "cloud", outputFormat: "pdf",
  } });
  expect(screen.getByRole("progressbar", { name: "正在比对文件差异" })).toBeVisible();
  expect(screen.getByText("正在比对文件差异…")).toBeVisible();
  const summary = within(screen.getByRole("group", { name: "同步配置" }));
  for (const label of ["交大云盘", "仅当前目录 · 讲义", "Office 转 PDF", "重命名保留副本"]) {
    expect(summary.getByText(label)).toBeVisible();
  }
  expect(screen.queryByRole("button", { name: "修改配置" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "上一步" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "开始同步" })).toBeDisabled();

  const plan = { targetDir: syncTargets.cloudDir, items: [], remoteRemoved: [] };
  fireEvent.click(screen.getByRole("button", { name: "配置同步选项" }));
  await act(async () => resolvePlan(plan));
  expect(changeCloudStrategy).not.toHaveBeenCalled();
  expect(screen.queryByText("此范围内没有文件")).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Office 文档自动转为 PDF" })).toBeChecked();

  fireEvent.click(screen.getByRole("button", { name: "下一步：检查差异" }));
  await act(async () => resolvePlan(plan));
  expect(await screen.findByText("此范围内没有文件")).toBeVisible();
  expect(changeCloudStrategy).toHaveBeenCalledExactlyOnceWith("rename");
  fireEvent.click(screen.getByRole("button", { name: "上一步" }));
  expect(screen.getByRole("combobox", { name: "同步范围" })).toHaveTextContent("仅当前目录 · 讲义");

  rendered.unmount();
  render(dialog);
  expect(screen.getByRole("checkbox", { name: "Office 文档自动转为 PDF" })).not.toBeChecked();
});

it("queues each global sync selection for its own course or my files scope", async () => {
  const course = { id: 37, name: "成功课程", term: { id: 2, name: "2025-2026-2", start_at: "2000-01-01", end_at: "2099-01-01" } } as Course;
  const inaccessible = { ...course, id: 38, name: "受限课程", term: { ...course.term, name: "2025-2026学年春季学期", end_at: "2001-01-01" } };
  const file = { ...mocks.files[0], filename: "作业.pptx", display_name: "作业.pptx", folder_id: 2 };
  const mine = { ...mocks.files[0], id: 40, uuid: "my-file" };
  mocks.courses = [course, inaccessible];
  mocks.savePath = "D:\\Canvas";
  mocks.enqueueTask.mockClear();
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "plan_global_files_sync") return {
      account: "Planned",
      scopes: [
        { scopeKey: "course:37", course, label: course.name, plan: {
          targetDir: args.request.target === "cloud" ? "Canvas/2025-2026 春/成功课程" : "D:/Course", remoteRemoved: [],
          items: [
            { file, relativeFolder: "课件", outputFormat: "pdf", outputName: "作业.pdf", status: "conflict",
              legacyPath: "D:/Legacy/作业.pdf", reason: "目标 PDF 已存在，缺少同步记录" },
            { file: { ...file, id: 79, uuid: "updated" }, relativeFolder: "课件", outputFormat: "original",
              outputName: "更新.pdf", status: "remote_updated", reason: "Canvas 已更新" },
          ],
        } },
        { scopeKey: "course:38", course: inaccessible, label: inaccessible.name, error: "没有访问权限" },
        { scopeKey: "my", label: "我的Canvas文件", plan: {
          targetDir: "D:/Mine", remoteRemoved: [],
          items: [{ file: mine, relativeFolder: "", outputFormat: "original", outputName: "作业.pdf", status: "new", reason: "目标目录中没有此文件" }],
        } },
      ],
    };
    if (command.startsWith("download_")) return "D:/保存.pdf";
    return [];
  });
  try {
    render(<FilesPage />);
    fireEvent.click(screen.getByRole("button", { name: "同步" }));
    const scope = () => screen.getByRole("combobox", { name: "同步范围" });
    const next = () => fireEvent.click(screen.getByRole("button", { name: "下一步：检查差异" }));
    const request = (courses: Course[], includeMyFiles = false, outputFormat = "original") => ({
      request: { courses, includeMyFiles, target: "local", outputFormat },
    });
    expect(scope()).toHaveTextContent("本学期课程");
    const preview = screen.getByRole("group", { name: "同步目录预览" });
    expect(preview).toHaveTextContent("D: \\ Canvas \\ 2025-2026 春 \\ <课程名> \\ 课件");
    fireEvent.click(screen.getByRole("radio", { name: "同步到交大云盘" }));
    expect(preview).toHaveTextContent("交大云盘 / Canvas / 2025-2026 春 / <课程名>");
    next();
    const courseDetails = await screen.findByRole("button", { name: /成功课程.*远端更新 1.*冲突 1/ });
    fireEvent.click(courseDetails);
    expect(screen.getByText((_, element) => element?.textContent === "交大云盘 / Canvas / 2025-2026 春 / 成功课程", {
      selector: "p",
    })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "上一步" }));
    fireEvent.click(screen.getByRole("radio", { name: "同步到本地目录" }));
    next();
    expect(mocks.invoke).toHaveBeenCalledWith("plan_global_files_sync", request([course]));
    expect(await screen.findByText("受限课程 · 没有访问权限")).toBeVisible();
    expect(screen.getByRole("group", { name: "同步配置" })).toHaveTextContent("本学期课程 · 1 门");
    fireEvent.click(screen.getByRole("button", { name: "配置同步选项" }));

    fireEvent.mouseDown(scope());
    fireEvent.click(screen.getByRole("option", { name: "全部课程" }));
    expect(screen.getByRole("group", { name: "同步目录预览" })).toHaveTextContent("<学期>");
    next();
    expect(mocks.invoke).toHaveBeenCalledWith("plan_global_files_sync", request([course, inaccessible]));
    expect(await screen.findByText("受限课程 · 没有访问权限")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "上一步" }));

    fireEvent.mouseDown(scope());
    fireEvent.click(screen.getByRole("option", { name: "自定义选择课程" }));
    expect(screen.getByRole("checkbox", { name: /成功课程/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /受限课程/ })).not.toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /受限课程/ }));
    expect(screen.getByRole("group", { name: "同步目录预览" })).toHaveTextContent("2025-2026 春 \\ <课程名>");
    fireEvent.click(screen.getByRole("checkbox", { name: "包含我的文件" }));
    const pdf = screen.getByRole("checkbox", { name: "Office 文档自动转为 PDF" });
    expect(pdf).not.toBeChecked();
    fireEvent.click(pdf);
    next();
    expect(mocks.invoke).toHaveBeenLastCalledWith("plan_global_files_sync", request([course, inaccessible], true, "pdf"));
    expect(await screen.findByText("受限课程 · 没有访问权限")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /成功课程.*远端更新 1.*冲突 1/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent("D: \\ Course");
    expect(screen.getByText("课件/作业.pdf")).toHaveStyle({ whiteSpace: "nowrap" });
    expect(screen.getByText("旧目录")).toBeVisible();
    const bulk = screen.getByRole("combobox", { name: "批量设置处理方式" });
    expect(bulk).toHaveTextContent("全部设为…");
    fireEvent.mouseDown(bulk);
    fireEvent.click(screen.getByRole("option", { name: "覆盖更新" }));
    expect(bulk).toHaveTextContent("全部：覆盖更新");
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "处理 课件/作业.pdf" }));
    fireEvent.click(screen.getByRole("option", { name: "另存新版" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 课件/更新.pdf" }));
    expect(screen.getByRole("checkbox", { name: "选择 课件/作业.pdf" })).toBeChecked();
    expect(screen.getByText(/2 项操作/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "开始同步（2）" }));
    expect(mocks.enqueueTask).toHaveBeenCalledTimes(2);
    const [courseTask, myTask] = mocks.enqueueTask.mock.calls.map(([task]) => task);
    expect(courseTask.locks).toEqual(["file-output:d:/legacy/作业.pdf", "office-pdf-convert"]);
    expect(myTask.locks).toEqual(["file-output:d:/mine/作业.pdf"]);
    const context = { setOpen: vi.fn(), update: vi.fn() };
    await courseTask.run(context);
    await myTask.run(context);
    expect(mocks.invoke).toHaveBeenCalledWith("download_course_file_as_pdf", expect.objectContaining({
      course, account: "Planned", targetDir: "D:/Course", keepBoth: true,
    }));
    expect(mocks.invoke).toHaveBeenCalledWith("download_my_file", expect.objectContaining({
      account: "Planned", targetDir: "D:/Mine", keepBoth: false,
    }));
  } finally {
    mocks.savePath = undefined;
    mocks.courses = [];
  }
});
