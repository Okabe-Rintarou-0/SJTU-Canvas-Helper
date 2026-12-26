import { agentDraft, enterAgentDraft } from "../../test/agent_editor";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import VideoPage from "../../page/video";
import CanvasAgentPage from "../../page/agent";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import RetainedVideoWorkspace from "../retained_video_workspace";
import CourseFavoritesProvider from "../course_favorites_provider";
import { canvasAgentSession } from "../../lib/canvas_agent_session";
import { appDataRequest } from "../../lib/app_data";
import { createDataMock } from "../../test/app_data_mock";
import { taskManager } from "../../lib/task_manager";
import { referenceRoute } from "../../lib/agent_references";

import { videoTopicIndex } from "../../lib/video_topics";
import { videoSummaryHistory, type VideoSummaryCache } from "../../lib/video_summary_cache";
import type { AcademicCalendar } from "../../lib/academic_calendar";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), exports: vi.fn(), open: vi.fn(), saveMaterial: vi.fn(),
  centerOnly: undefined as boolean | undefined,
  cleanUpPpt: false,
  modern: false,
  generateTopics: false,
  summaryPrompt: undefined as string | undefined,
  realCourseSelect: false,
  courses: [{ id: 10, name: "测试课程", course_code: "TEST", teachers: [], term: { id: 1, name: "2026-2027 秋" }, enrollments: [] }],
  messages: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, ...args: [Parameters<typeof dataMock.invoke>[0]?]) => command === "app_data" ? dataMock.invoke(args[0]!) : mocks.invoke(command, ...args), Channel: class { onmessage = () => {}; } }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open }));
vi.mock("../../lib/hooks", () => ({ useConfigSelector: (selector: (state: unknown) => unknown) => selector({ config: { data: { experimental_task_center_only: mocks.centerOnly, experimental_ppt_cleanup: mocks.cleanUpPpt, experimental_video_topics: mocks.generateTopics, video_workspace_v2: mocks.modern, video_summary_prompt: mocks.summaryPrompt } } }), useCourses: () => ({ data: mocks.courses, mutate: vi.fn() }) }));
vi.mock("../../lib/message", () => ({ useAppMessage: () => [mocks.messages, null] }));
vi.mock("../../lib/video_library_tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/video_library_tasks")>()),
  enqueueVideoExports: mocks.exports,
  saveRecordingMaterial: mocks.saveMaterial,
  recordingRequest: (video: { videoId: string }, title: string) => ({ key: `canvas:${video.videoId}`, title, candidates: [video] }),
}));
vi.mock("../layout", () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("../course_select", async (importOriginal) => {
  const { default: CourseSelect } = await importOriginal<typeof import("../course_select")>();
  return { default: (props: Parameters<typeof CourseSelect>[0]) => mocks.realCourseSelect
    ? <CourseSelect {...props} /> : <button onClick={() => props.onChange?.(10)}>选择测试课程</button> };
});
vi.mock("../task_popover", () => ({ default: () => <div data-testid="task-center" /> }));
vi.mock("../video_aggregator", () => ({ default: () => <div>合成工具内容</div> }));
vi.mock("../video_live_player", () => ({
  default: ({ session, onClose }: Parameters<typeof import("../video_live_player").default>[0]) => <div>
    <video data-testid="live-media" data-session={session.id} />
    <button onClick={onClose}>测试关闭直播</button>
  </div>,
}));
vi.mock("../video_library_player", () => ({
  default: ({ initialKey, initialSource, seconds, session, onClose, onAsk }: Parameters<typeof import("../video_library_player").default>[0]) =>
    <div data-recording={initialKey} data-source={initialSource} data-seconds={seconds} data-playlist={session.videos.map(({ videoId }) => videoId).join(",")}>
      播放器内容<button onClick={onClose}>测试关闭播放器</button>
      {onAsk && <button onClick={() => onAsk(session.videos.find((video) => `${video.source}:${video.videoId}` === initialKey)!, 125125)}>问 Agents</button>}
    </div>,
}));
const dataMock = createDataMock();
const summaryReply = (text: string) => ({ text, references: [] });

const videos = [
  { videoId: "a", courseBeginTime: "2026-09-28 08:00", courseEndTime: "2026-09-28 08:45" },
  { videoId: "b", courseBeginTime: "2026-09-28 08:55", courseEndTime: "2026-09-28 09:40" },
  { videoId: "c", courseBeginTime: "2026-09-29 14:00", courseEndTime: "2026-09-29 14:45" },
].map((video) => ({ ...video, source: "canvas", weekNumber: 4, videoName: `录像${video.videoId}`, userName: "教师", classroomName: "教室", playable: true, availability: "ready", availabilityLabel: "可播放" }));
const testCourse = mocks.courses[0];
const secondCourse = { ...testCourse, id: 11, name: "另一门课程" };
beforeEach(() => {
  mocks.courses = [testCourse];
  canvasAgentSession.reset();
  vi.clearAllMocks(); dataMock.reset(); localStorage.clear(); mocks.centerOnly = undefined;
  dataMock.switchAccount("test-account");
  mocks.cleanUpPpt = false;
  mocks.modern = false;
  mocks.generateTopics = false;
  mocks.summaryPrompt = undefined;
  mocks.realCourseSelect = false;
  mocks.open.mockResolvedValue("D:/导出"); mocks.exports.mockResolvedValue(2); mocks.saveMaterial.mockResolvedValue(true);
  mocks.invoke.mockImplementation(async (command: string, args?: { request: { key: string; title: string }; recordingKey?: string }) => {
    if (command === "read_account_info") return { current_account: "test-account", all_accounts: [] };
    if (command === "login_canvas_website") return;
    if (command === "download_directory") return "D:/下载";
    if (command === "list_external_agents") return [];
    if (command === "get_video_play_info") return { videoPlayResponseVoList: [{ id: 1 }] };
    if (command === "list_video_space_courses" || command === "get_legacy_videos") return [];
    if (command === "get_canvas_videos") return videos;
    if (command === "get_academic_calendar") return null;
    if (command === "get_agent_reference_video") return videos.find((video) => `canvas:${video.videoId}` === args?.recordingKey);
    if (command === "get_video_live_sessions") return { sessions: [], serverTime: Date.now() };
    if (command === "get_video_subtitle_srt") return "字幕";
    if (command === "canvas_agent_chat") return summaryReply("整堂课总结");
    throw new Error(command);
  });
});
afterEach(cleanup);

it("opens a recording deep link at the exact cited timestamp", async () => {
  render(<MemoryRouter initialEntries={["/video?courseId=10&recording=canvas%3Ab&timeMs=12540"]}>
    <VideoPage />
  </MemoryRouter>);
  const player = await screen.findByText("播放器内容");
  expect(player).toHaveAttribute("data-recording", "canvas:b");
  expect(player).toHaveAttribute("data-seconds", "12.54");
  expect(mocks.invoke).toHaveBeenCalledWith("get_agent_reference_video", {
    scope: { source: "canvas", id: 10 }, recordingKey: "canvas:b",
  });
  fireEvent.click(screen.getByRole("button", { name: "问 Agents" }));
  const sidebar = within(await screen.findByRole("complementary", { name: "Agents 侧栏" }));
  const input = await sidebar.findByRole("textbox", { name: "消息" });
  await waitFor(() => expect(input).toHaveFocus());
  expect(sidebar.getByRole("button", { name: "录像b · 00:02:05" })).toBeVisible();
  expect(mocks.invoke).not.toHaveBeenCalledWith("canvas_agent_chat", expect.anything());
  enterAgentDraft(input, "这里为什么要这样推导？");
  fireEvent.click(sidebar.getByRole("button", { name: "发送" }));
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("canvas_agent_chat", expect.objectContaining({
    messages: [expect.objectContaining({ content: expect.stringContaining('"time_ms":125125') })],
  })));
  fireEvent.click(within(sidebar.getByRole("log")).getByRole("button", { name: "录像b · 00:02:05" }));
  expect(screen.getByText("播放器内容")).toHaveAttribute("data-seconds", "125.125");
});

it("opens a cited recording with its conversation and prioritizes the selected course in sidebar history", async () => {
  mocks.courses = [{ ...testCourse, term: { id: 1, name: "2025-2026 秋" } },
    { ...secondCourse, term: { id: 2, name: "2026-2027 秋" } }];
  const references = [{ id: "r-recording", kind: "video", label: "录像b",
    scope: { source: "canvas", id: 10 }, recordingKey: "canvas:b" }];
  for (const [id, title, courseId, messages] of [
    ["linked", "录像讨论", 10, [{ id: "reply", role: "assistant", content: "参见 [12 秒](#ref=r-recording&timeMs=12540)",
      createdAt: "2026-11-28", references }]],
    ["other", "其他课程会话", 11, []],
  ] as const) {
    await dataMock.invoke({ account: "test-account", request: { op: "put", category: "history", collection: "canvas-agent",
      key: id, version: 1, value: { id, title, courseId, messages, provider: "canvas", updatedAt: "2026-11-28" } } });
  }
  render(<MemoryRouter initialEntries={["/agent"]}><Routes>
    <Route path="/agent" element={<CanvasAgentPage />} />
    <Route path="/video" element={<VideoPage />} />
  </Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: "录像讨论 · Canvas Agent" }));
  fireEvent.click(screen.getByRole("button", { name: "12 秒" }));
  fireEvent.click(screen.getByRole("link", { name: "在原页面打开" }));

  const sidebar = within(await screen.findByRole("complementary", { name: "Agents 侧栏" }));
  expect(sidebar.getByRole("heading", { name: "录像讨论" })).toBeVisible();
  expect(sidebar.getByRole("button", { name: "12 秒" })).toBeVisible();
  expect(await screen.findByText("播放器内容")).toHaveAttribute("data-seconds", "12.54");
  fireEvent.click(sidebar.getByRole("button", { name: "返回会话列表" }));
  expect(sidebar.queryByRole("log")).not.toBeInTheDocument();
  const history = within(sidebar.getByRole("list"));
  const rows = history.getAllByRole("button");
  expect(rows.map((item) => item.getAttribute("aria-description"))).toEqual(["测试课程", "另一门课程"]);
  expect(rows[0]).toHaveTextContent("测试课程");
  expect(rows[0]).toHaveAttribute("aria-current", "true");
  fireEvent.click(rows[0]);
  expect(sidebar.getByRole("heading", { name: "录像讨论" })).toBeVisible();
});

it("resumes a legacy saved classroom summary from Canvas Agent with its original recordings", async () => {
  const prior: VideoSummaryCache = {
    key: "legacy-summary", namespace: `${JSON.stringify(["test-account", 10, 88, "测试课程"])}:ppt-cleanup-v7=0`,
    title: "测试课程 · 原来的第二小节", savedAt: "2026-09-28T00:00:00Z", organization: "combined", coverage: "已覆盖 1 / 1 小节",
    courseScope: { source: "videoSpace", id: 88 },
    text: "旧总结保存的教材上下文", preparedContext: { sourceHash: "legacy", text: "已压缩的旧教材" },
    scopes: [{ id: "saved-scope", title: "原来的第二小节", videos: [videos[1] as VideoSummaryCache["scopes"][number]["videos"][number]] }],
    messages: [{ id: "legacy-reply", role: "assistant", content: "旧正文见 [00:00:19](#video=canvas%3Ab&t=19)", createdAt: "2026-09-28T00:00:00Z" }],
  };
  localStorage.setItem("video-material-summaries-v7", JSON.stringify([prior, {
    ...prior, key: "count-title", title: "3 小节",
    scopes: [{ id: "same-lesson", title: "3 小节", videos: [videos[0], videos[1], {
      ...videos[1], videoId: "d", courseBeginTime: "2026-09-28 09:50", courseEndTime: "2026-09-28 10:35",
    }] }],
  }, {
    ...prior, key: "unmatched", title: "仅视频空间的总结", namespace: `${JSON.stringify(["test-account", null, 89])}:ppt-cleanup-v7=0`,
    courseScope: { source: "videoSpace", id: 89 },
  }]));
  render(<MemoryRouter><CanvasAgentPage /></MemoryRouter>);
  const summary = await screen.findByRole("button", { name: "原来的第二小节 · 课堂总结" });
  const canvasGroup = screen.getByRole("button", { name: /测试课程 · 2026-2027 秋/ });
  const unbound = screen.getByRole("button", { name: "未绑定课程" });
  expect(document.getElementById(canvasGroup.getAttribute("aria-controls")!)).toContainElement(summary);
  expect(document.getElementById(canvasGroup.getAttribute("aria-controls")!))
    .toContainElement(screen.getByRole("button", { name: "3 小节 · 课堂总结" }));
  expect(document.getElementById(unbound.getAttribute("aria-controls")!))
    .toContainElement(screen.getByRole("button", { name: "仅视频空间的总结 · 课堂总结" }));
  fireEvent.click(summary);
  expect(await screen.findByText(/旧正文见/)).toBeVisible();
  expect(localStorage.getItem("video-material-summaries-v7")).toBeNull();
  expect(within(screen.getByRole("log")).getByRole("button", { name: "录像b" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /跳转到 录像b · 00:00:19/ }));
  const player = await screen.findByText("播放器内容");
  expect(player).toHaveAttribute("data-recording", "canvas:b");
  expect(player).toHaveAttribute("data-seconds", "19");
  fireEvent.click(screen.getByRole("button", { name: "收起引用侧栏" }));
  await followUp("承接之前的课堂笔记");
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("canvas_agent_chat", expect.objectContaining({
    messages: expect.arrayContaining([
      { role: "user", content: expect.stringContaining('"recording_key":"canvas:b"') },
      { role: "user", content: "承接之前的课堂笔记" },
    ]),
  })));
  const request = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
  expect(request).not.toHaveProperty("task");
  expect(JSON.stringify(request.messages)).not.toContain(prior.text);
  expect(mocks.invoke).not.toHaveBeenCalledWith("get_video_subtitle_srt", expect.anything());
});


async function followUp(prompt: string) {
  enterAgentDraft(await screen.findByRole("textbox", { name: "消息" }), prompt);
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
}

async function load(sections = 2) {
  const view = render(<VideoPage />);
  await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("list_video_space_courses"));
  await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "选择测试课程" }));
  if (mocks.modern) await screen.findByRole("listitem", { name: /2026-09-28/ });
  else await screen.findByText(new RegExp(`09-28 · ${sections} 节`));
  return view;
}
function dayRow(date = "2026-09-28") {
  return screen.getByTitle(new RegExp(date)).closest<HTMLElement>('[data-level="date"]')!;
}
function openDate(date = "2026-09-28") {
  const button = within(dayRow(date)).getByRole("button", { name: /^第4周 周[一二]$/ });
  if (button.getAttribute("aria-expanded") === "false") fireEvent.click(button);
}
async function beginSummary() {
  const dock = within(await screen.findByRole("complementary", { name: "Agents 侧栏" }));
  const send = await dock.findByRole("button", { name: "发送" });
  await waitFor(() => expect(send).toBeEnabled());
  fireEvent.click(send);
}

it("lets an installed Agent summarize the selected classroom recordings", async () => {
  mocks.summaryPrompt = "按课堂例题组织";
  const videoInvoke = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "list_external_agents") return ["opencode"];
    if (command === "start_external_agent") return "local-open-code";
    if (command === "prepare_external_agent") return { nativeSessionId: "native-class", models: [], efforts: [] };
    if (command === "prompt_external_agent") return { ...summaryReply("OpenCode 课堂笔记"), activities: [], stopped: false };
    return videoInvoke(command, args);
  });
  await load();
  fireEvent.click(within(dayRow()).getByRole("button", { name: "AI 总结" }));
  const input = await screen.findByRole("textbox", { name: "消息" });
  expect(agentDraft(input)).toBe("总结所附课堂录像。");
  const dock = within(screen.getByRole("complementary", { name: "Agents 侧栏" }));
  enterAgentDraft(input, "侧重解释课堂例题");
  const agent = screen.getByRole("combobox", { name: "Agent" });
  fireEvent.mouseDown(agent);
  fireEvent.click(await screen.findByRole("option", { name: "OpenCode" }));
  expect(agentDraft(input)).toBe("侧重解释课堂例题");
  fireEvent.click(dock.getByRole("button", { name: "总结选项" }));
  const instructions = screen.getByRole("textbox", { name: "本次课堂总结提示词" });
  expect(instructions).toHaveValue("按课堂例题组织");
  fireEvent.change(instructions, { target: { value: "按难度组织" } });
  fireEvent.click(screen.getByRole("button", { name: "完成" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "本次总结" })).not.toBeInTheDocument());
  fireEvent.click(dock.getByRole("button", { name: "修改或取消绑定课程" }));
  const bindingDialog = screen.getByRole("dialog", { name: "设置会话课程" });
  fireEvent.click(within(bindingDialog).getByRole("button", { name: "解除课程绑定" }));
  await waitFor(() => expect(bindingDialog).not.toBeVisible());
  expect(mocks.invoke).not.toHaveBeenCalledWith("prompt_external_agent", expect.anything());
  expect(mocks.invoke).not.toHaveBeenCalledWith("get_video_subtitle_srt", expect.anything());
  await beginSummary();
  expect(await dock.findByText("OpenCode 课堂笔记")).toBeVisible();
  const request = mocks.invoke.mock.calls.find(([command]) => command === "prompt_external_agent")![1];
  expect(request.prompt).toMatch(/^侧重解释课堂例题\n\n按难度组织\n\nCanvas references attached by the user/);
  expect(request).not.toHaveProperty("recordingTopicKeys");
  expect(request.prompt).toContain('"recording_key":"canvas:a"');
  expect(request.prompt).toContain('"recording_key":"canvas:b"');
  expect(canvasAgentSession.getSnapshot().conversations[0]).toMatchObject({ courseId: null, provider: "opencode" });
  expect(mocks.invoke).not.toHaveBeenCalledWith("canvas_agent_chat", expect.anything());

  const originalId = canvasAgentSession.getSnapshot().currentId;
  fireEvent.click(dock.getByRole("button", { name: "收起 Agents 侧栏" }));
  fireEvent.click(within(dayRow()).getByRole("button", { name: "AI 总结" }));
  const reopened = within(await screen.findByRole("complementary", { name: "Agents 侧栏" }));
  expect(within(reopened.getByRole("log")).getByText("OpenCode 课堂笔记")).toBeVisible();
  expect(agentDraft(reopened.getByRole("textbox", { name: "消息" }))).toBe("");
  expect(canvasAgentSession.getSnapshot().currentId).toBe(originalId);
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "prompt_external_agent")).toHaveLength(1);
});

it("reuses a saved classroom summary only for the same set of recordings", async () => {
  await videoSummaryHistory.forAccount("test-account").set("saved-lesson", {
    key: "saved-lesson", namespace: `${JSON.stringify(["test-account", 10])}:ppt-cleanup-v7=0`,
    title: "上次课堂笔记", savedAt: "2026-09-28T00:00:00Z", organization: "combined", coverage: "已覆盖 2 / 2 小节",
    text: "", scopes: [{ id: "saved-lesson", title: "课堂", videos: [1, 0].map((index) => ({
      ...videos[index], source: "canvas", availability: "ready", weekDay: 1, lessonNumber: index + 1, dailyLessonNumber: index + 1,
    })) }],
    messages: [{ id: "reply", role: "assistant", content: "已经生成的课堂笔记", createdAt: "2026-09-28T00:00:00Z" }],
  });
  await load();
  fireEvent.click(within(dayRow()).getByRole("button", { name: "AI 总结" }));
  const dock = within(await screen.findByRole("complementary", { name: "Agents 侧栏" }));
  expect(await dock.findByText("已经生成的课堂笔记")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: /展开日期 2026-09-28/ }));
  const section = screen.getByRole("checkbox", { name: "选择小节 录像a" }).closest<HTMLElement>('[data-level="recording"]')!;
  fireEvent.click(within(section).getByRole("button", { name: "AI 总结" }));
  await waitFor(() => expect(agentDraft(dock.getByRole("textbox", { name: "消息" }))).toBe("总结所附课堂录像。"));
  expect(dock.queryByText("已经生成的课堂笔记")).not.toBeInTheDocument();
  expect(mocks.invoke).not.toHaveBeenCalledWith("canvas_agent_chat", expect.anything());
});

it("highlights summaries that cover selected sections across days and can summarize that selection in a new chat", async () => {
  for (const [key, title, sections] of [
    ["exact", "跨天笔记", [2, 0]],
    ["overlap", "当天笔记", [0, 1]],
    ["unrelated", "另一节笔记", [1]],
  ] as const) {
    await videoSummaryHistory.forAccount("test-account").set(key, {
      key, namespace: `${JSON.stringify(["test-account", 10])}:ppt-cleanup-v7=0`, title,
      savedAt: "2026-09-28T00:00:00Z", organization: "combined", coverage: "", text: "",
      scopes: [{ id: key, title, videos: sections.map((index) => ({
        ...videos[index], source: "canvas", availability: "ready", weekDay: 1, lessonNumber: index + 1, dailyLessonNumber: index + 1,
      })) }],
      messages: [{ id: "reply", role: "assistant", content: `${title}正文`, createdAt: "2026-09-28T00:00:00Z" }],
    });
  }
  await load();
  fireEvent.click(screen.getByRole("button", { name: /展开日期 2026-09-28/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择小节 录像a" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择小节 录像c" }));
  fireEvent.click(screen.getByRole("button", { name: /^总结所选/ }));

  const dock = within(await screen.findByRole("complementary", { name: "Agents 侧栏" }));
  expect(dock.getByRole("heading", { name: "选择会话" })).toBeVisible();
  const [exact, overlap, unrelated] = within(dock.getByRole("list")).getAllByRole("button");
  expect(exact).toHaveAccessibleName("跨天笔记 · 课堂总结");
  expect(exact).toHaveAccessibleDescription(/范围相同/);
  expect(overlap).toHaveAccessibleName("当天笔记 · 课堂总结");
  expect(overlap).toHaveAccessibleDescription(/小节重合/);
  expect(exact).toHaveClass("Mui-selected");
  expect(overlap).toHaveClass("Mui-selected");
  expect(unrelated).not.toHaveClass("Mui-selected");

  fireEvent.click(overlap);
  expect(await dock.findByText("当天笔记正文")).toBeVisible();
  fireEvent.click(dock.getByRole("button", { name: "返回会话列表" }));
  fireEvent.click(dock.getByRole("button", { name: "新建总结" }));
  expect(agentDraft(await dock.findByRole("textbox", { name: "消息" }))).toBe("总结所附课堂录像。");
  expect(canvasAgentSession.getSnapshot().draftReferences).toMatchObject([
    { recordingKey: "canvas:a" }, { recordingKey: "canvas:c" },
  ]);
  expect(mocks.invoke).not.toHaveBeenCalledWith("canvas_agent_chat", expect.anything());
});

it("adds a video from the modern directory to the selected sidebar conversation", async () => {
  mocks.modern = true;
  await canvasAgentSession.loadHistory();
  canvasAgentSession.newConversation("canvas", { sidebar: true });
  await load();
  fireEvent.click(screen.getByRole("button", { name: "打开 Agents 侧栏" }));
  const day = screen.getByRole("listitem", { name: /2026-09-29/ });
  fireEvent.click(within(day).getByRole("button", { name: "引用到 Agents" }));
  const sidebar = within(screen.getByRole("complementary", { name: "Agents 侧栏" }));
  expect(sidebar.getByRole("button", { name: "录像c" })).toBeVisible();
  expect(canvasAgentSession.getSnapshot().draftReferences).toMatchObject([
    { kind: "video", scope: { source: "canvas", id: 10 }, recordingKey: "canvas:c" },
  ]);
});

it.each([false, true])("drags one section and the whole lesson without including other lessons that day (modern=%s)", async (modern) => {
  mocks.modern = modern;
  const original = mocks.invoke.getMockImplementation()!;
  const unrelated = { ...videos[2], videoId: "d", videoName: "另一堂课", courseBeginTime: "2026-09-28 14:00", courseEndTime: "2026-09-28 14:45" };
  mocks.invoke.mockImplementation((command, args) => command === "get_canvas_videos" ? Promise.resolve([...videos, unrelated]) : original(command, args));
  await canvasAgentSession.loadHistory();
  const view = await load(3);
  openDate();
  const directory = modern ? within(screen.getByRole("listitem", { name: /2026-09-28/ })) : screen;
  let dropTarget: Element | null = null;
  const hitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => dropTarget });
  function pointer(target: Window | Element, type: string, clientX: number) {
    fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX }),
      { isPrimary: true, pointerId: 1, pointerType: "mouse" }));
  }
  function drop(source: Element, label: string | RegExp, targetName: string) {
    pointer(source, "pointerdown", 10);
    pointer(window, "pointermove", 100);
    expect(screen.getByText(label, { selector: "p" }).parentElement?.style.transform).toContain("100px");
    const sidebar = within(screen.getByRole("complementary", { name: "Agents 拖放侧栏" }));
    dropTarget = sidebar.getByRole("button", { name: targetName });
    pointer(window, "pointerup", 200);
    dropTarget = null;
  }
  try {
    const section = screen.getByRole("checkbox", { name: "选择小节 录像a" });
    const sectionTitle = section.closest<HTMLElement>('[data-level="recording"]')?.querySelector('[title="拖动到 Agents 以添加引用"]')
      ?? directory.getByText("第 1 节", { selector: '[title="拖动到 Agents 以添加引用"]' });
    drop(sectionTitle!, "录像a", "新会话");
    fireEvent.click(sectionTitle!, { detail: 1 });
    expect(screen.queryByText("播放器内容")).not.toBeInTheDocument();
    const lessonTitle = directory.getByText(/08:00–09:40 · 2 小节/);
    drop(lessonTitle, /测试课程 · .*08:00–09:40/, "继续草稿");
    const [single, lesson] = canvasAgentSession.getSnapshot().draftReferences;
    expect(single).toMatchObject({ kind: "video", recordingKey: "canvas:a" });
    expect(lesson).toMatchObject({ kind: "videoLesson", recordings: [
      { scope: { source: "canvas", id: 10 }, recordingKey: "canvas:a" },
      { scope: { source: "canvas", id: 10 }, recordingKey: "canvas:b" },
    ] });
    view.unmount();
    if (lesson.kind !== "videoLesson") throw new Error("Expected a lesson reference");
    render(<MemoryRouter initialEntries={[referenceRoute(lesson)]}><VideoPage /></MemoryRouter>);
    expect(await screen.findByText("播放器内容")).toHaveAttribute("data-playlist", "a,b");
  } finally {
    if (hitTest) Object.defineProperty(document, "elementFromPoint", hitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

describe("video library workflows", () => {
  it("switches to the right favorite when Canvas and Video Space have the same course ID", async () => {
    mocks.realCourseSelect = true;
    const spaceCourse = { ...testCourse, name: "视频空间课程", course_code: "SPACE" };
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation((command, args) => {
      if (command === "list_video_space_courses") return Promise.resolve([spaceCourse]);
      if (command === "get_video_space_videos") return Promise.resolve([]);
      return original(command, args);
    });
    await appDataRequest("test-account", {
      op: "put", category: "state", collection: "course-favorites", key: "favorites", version: 1,
      value: [
        { key: `videoSpace:${spaceCourse.id}`, label: spaceCourse.name },
        { key: `canvas:${testCourse.id}`, label: testCourse.name },
      ],
    });
    render(<CourseFavoritesProvider><VideoPage /></CourseFavoritesProvider>);
    const picker = screen.getByRole("combobox", { name: "课程" });
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.mouseDown(picker);
    const spaceOption = await screen.findByRole("option", { name: /视频空间课程/ });
    await screen.findByRole("button", { name: /^取消收藏 视频空间课程/ });
    expect(within(screen.getByRole("listbox")).getAllByRole("option")[0]).toBe(spaceOption);
    fireEvent.click(spaceOption);
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("get_video_space_videos", { teachingClassId: spaceCourse.id }));
    expect((picker as HTMLInputElement).value).toContain(spaceCourse.name);
    fireEvent.mouseDown(picker);
    await screen.findByRole("button", { name: new RegExp("^取消收藏 " + testCourse.name) });
    fireEvent.click(await screen.findByRole("option", { name: new RegExp(testCourse.name) }));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("get_canvas_videos", { courseId: testCourse.id }));
  });

  it.each(["resolve", "reject"])("ignores results from a previous course when its recording requests %s", async (outcome) => {
    mocks.realCourseSelect = true;
    mocks.courses = [testCourse, secondCourse];
    const original = mocks.invoke.getMockImplementation()!;
    let complete!: () => void;
    mocks.invoke.mockImplementation((command, args) => {
      if (command !== "get_canvas_videos") return original(command, args);
      if (args.courseId !== 10) return Promise.resolve([]);
      return new Promise((resolve, reject) => {
        complete = () => outcome === "resolve" ? resolve(videos) : reject(new Error("旧课程请求失败"));
      });
    });
    render(<VideoPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
    fireEvent.mouseDown(screen.getByPlaceholderText("请选择或搜索课程…"));
    fireEvent.click(await screen.findByRole("option", { name: /测试课程/ }));
    await waitFor(() => expect(complete).toBeDefined());
    expect(screen.getByRole("progressbar", { name: "正在读取录像" })).toBeVisible();
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "课程" }));
    fireEvent.click(await screen.findByRole("option", { name: /另一门课程/ }));
    await waitFor(() => expect(screen.queryByRole("progressbar", { name: "正在读取录像" })).not.toBeInTheDocument());
    await act(async () => complete());
    expect(screen.queryByRole("progressbar", { name: "正在读取录像" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled();
    expect(screen.queryByText(/09-28 · 2 节/)).not.toBeInTheDocument();
    expect(screen.queryByText(/读取录像失败/)).not.toBeInTheDocument();

    mocks.invoke.mockImplementation(original);
    fireEvent.mouseDown(screen.getByPlaceholderText("请选择或搜索课程…"));
    fireEvent.click(await screen.findByRole("option", { name: /测试课程/ }));
    await screen.findByText(/09-28 · 2 节/);
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
  });

  it.each(["ready", "required"])("keeps live playback mounted while refreshing and login becomes %s", async (outcome) => {
    const original = mocks.invoke.getMockImplementation()!;
    const now = Date.now();
    mocks.invoke.mockImplementation((command, args) => command === "get_video_live_sessions"
      ? Promise.resolve({ serverTime: now, sessions: [{
        id: "live-a", teachingClassId: 80, enabled: true,
        startTime: now - 60_000, finishTime: now + 600_000,
        beginTime: "2026-11-19 08:00", endTime: "2026-11-19 08:45",
        teacherName: "教师", classroomName: "教室",
      }] }) : original(command, args));
    render(<MemoryRouter><VideoPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "选择测试课程" }));
    await screen.findByText(/09-28 · 2 节/);
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
    fireEvent.click(await screen.findByRole("button", { name: "观看直播" }));
    const media = screen.getByTestId("live-media") as HTMLVideoElement;
    media.currentTime = 42;
    media.playbackRate = 1.5;

    const withLive = mocks.invoke.getMockImplementation()!;
    let completeLogin!: () => void;
    mocks.invoke.mockImplementation((command, args) => command === "login_canvas_website"
      ? new Promise<void>((resolve, reject) => {
        completeLogin = () => outcome === "ready" ? resolve() : reject(new Error("登录检查失败"));
      }) : withLive(command, args));
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByRole("progressbar", { name: "检查视频登录" });
    const mediaDuringRefresh = screen.queryByTestId("live-media");
    expect(screen.getByRole("button", { name: "课堂直播" })).toBeDisabled();
    await act(async () => completeLogin());
    await waitFor(() => expect(screen.queryByRole("progressbar", { name: "检查视频登录" })).not.toBeInTheDocument());
    expect(mediaDuringRefresh).toBe(media);
    expect(screen.getByTestId("live-media")).toBe(media);
    expect(media.currentTime).toBe(42);
    expect(media.playbackRate).toBe(1.5);
    expect(screen.getByRole("button", { name: "课堂直播" })).toHaveProperty("disabled", outcome === "required");
    await waitFor(() => expect(screen.queryByRole("progressbar", { name: "正在读取直播" })).not.toBeInTheDocument());

    mocks.realCourseSelect = true;
    mocks.courses = [testCourse, secondCourse];
    mocks.invoke.mockImplementation(withLive);
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "课程" }));
    fireEvent.click(await screen.findByRole("option", { name: /另一门课程/ }));
    expect(screen.queryByTestId("live-media")).not.toBeInTheDocument();
    fireEvent.mouseDown(screen.getByPlaceholderText("请选择或搜索课程…"));
    fireEvent.click(await screen.findByRole("option", { name: /测试课程/ }));
    await screen.findByRole("button", { name: "观看直播" });
    expect(screen.queryByTestId("live-media")).not.toBeInTheDocument();
  });

  it("shows recordings while another source is pending and reuses requests when the catalog adds that source", async () => {
    const original = mocks.invoke.getMockImplementation()!;
    let finishCatalog!: (courses: typeof mocks.courses) => void;
    let finishCanvas!: (recordings: typeof videos) => void;
    let finishSpace!: (recordings: unknown[]) => void;
    mocks.invoke.mockImplementation((command, args) => {
      if (command === "list_video_space_courses") return new Promise((resolve) => { finishCatalog = resolve; });
      if (command === "get_canvas_videos") return new Promise((resolve) => { finishCanvas = resolve; });
      if (command === "get_video_space_videos") return new Promise((resolve) => { finishSpace = resolve; });
      return original(command, args);
    });
    render(<VideoPage />);
    await waitFor(() => expect(finishCatalog).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "选择测试课程" }));
    await act(async () => finishCatalog([{ ...mocks.courses[0], id: 80 }]));
    expect(mocks.invoke).toHaveBeenCalledWith("get_video_space_videos", { teachingClassId: 80 });
    expect(screen.getByRole("progressbar", { name: "正在读取录像" })).toBeVisible();
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "get_canvas_videos")).toHaveLength(1);
    await act(async () => finishCanvas(videos));
    expect(screen.getByText(/09-28 · 2 节/)).toBeVisible();
    await act(async () => finishSpace([]));
    expect(screen.queryByRole("progressbar", { name: "正在读取录像" })).not.toBeInTheDocument();
  });

  it("downloads directly to the configured root", async () => {
    await load();
    fireEvent.click(within(dayRow()).getByRole("button", { name: "下载" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(await dialog.findByRole("checkbox", { name: "机位 1（教师）" })).toBeChecked();
    fireEvent.click(dialog.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(mocks.exports).toHaveBeenCalledOnce());
    expect(mocks.exports.mock.calls[0][2]).toBe("D:/下载");
    expect(mocks.exports.mock.calls[0][3]).toEqual({ id: "10", name: "测试课程", term: "2026-2027 秋" });
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it.each([false, true])("loads saved topics into listing and search in either layout (%s)", async (modern) => {
    mocks.generateTopics = true;
    mocks.modern = modern;
    await videoTopicIndex.forAccount("test-account").set("canvas:a", { topic: "语法分析与项目集", sourceHash: "s", policy: "v7" });
    await load();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课堂" }), { target: { value: "项目集" } });
    await waitFor(() => expect(screen.getAllByText("语法分析与项目集").some((item) => item.closest<HTMLElement>('[data-level="recording"]') || item.closest("li"))).toBe(true));
    expect(screen.getByRole("checkbox", { name: "选择小节 录像a" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "选择小节 录像b" })).not.toBeInTheDocument();
  });

  it("shows recordings before the calendar loads and applies its week headings in both layouts", async () => {
    mocks.courses = [{ ...testCourse, term: { ...testCourse.term, name: "2020-2021 秋" } }];
    let publishCalendar!: (value: AcademicCalendar) => void;
    const deferredCalendar = new Promise<AcademicCalendar>((resolve) => { publishCalendar = resolve; });
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation((command, args) => {
      if (command === "get_academic_calendar") return deferredCalendar;
      if (command === "get_canvas_videos") return Promise.resolve(videos.map((video) => ({
        ...video, weekNumber: 0, courseBeginTime: video.courseBeginTime.replace("2026", "2020"),
        courseEndTime: video.courseEndTime.replace("2026", "2020"),
      })));
      return original(command, args);
    });
    const view = render(<VideoPage />);
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("list_video_space_courses"));
    fireEvent.click(screen.getByRole("button", { name: "选择测试课程" }));
    expect(await screen.findByRole("button", { name: "09-28 周一" })).toBeVisible();
    expect(mocks.invoke).toHaveBeenCalledWith("get_academic_calendar", { startYear: 2020 });

    await act(async () => publishCalendar({
      startYear: 2020, semesters: [{ slug: "2020-2021-1", name: "秋季学期", firstDay: "2020-09-14" }], teachingSwaps: [],
    }));
    expect(screen.getByRole("button", { name: "第3周 周一" })).toBeVisible();
    mocks.modern = true;
    view.rerender(<VideoPage />);
    expect(screen.getByRole("button", { name: "第3周 周一" })).toBeVisible();
  });

  it("retains course, filters and selection across layout changes", async () => {
    const view = await load();
    expect(screen.getByRole("region", { name: "课堂放映" })).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课堂" }), { target: { value: "录像a" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "选择小节 录像a" }));
    mocks.modern = true;
    view.rerender(<VideoPage />);
    expect(screen.getByRole("heading", { name: "测试课程" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "搜索课堂" })).toHaveValue("录像a");
    expect(screen.getByRole("checkbox", { name: "选择小节 录像a" })).toBeChecked();
    mocks.modern = false;
    view.rerender(<VideoPage />);
    expect(screen.getByRole("region", { name: "课堂放映" })).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "选择小节 录像a" })).toBeChecked();
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "get_canvas_videos")).toHaveLength(1);
  });

  it.each([false, true])("distinguishes full-day operations from filtered selection (%s)", async (modern) => {
    mocks.modern = modern;
    await load();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课堂" }), { target: { value: "录像a" } });
    fireEvent.click(within(dayRow()).getByRole("checkbox", { name: /2026-09-28/ }));
    expect(screen.getByText("已选 1 堂课 · 1 小节")).toBeVisible();
    fireEvent.click(within(dayRow()).getByRole("button", { name: "下载" }));
    expect(screen.getByRole("dialog", { name: "下载 1 堂课 · 2 小节" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "下载所选 1 小节" }));
    const dialog = within(screen.getByRole("dialog", { name: "下载小节资料" }));
    expect(await dialog.findByRole("checkbox", { name: "机位 1（教师）" })).toBeChecked();
    expect(dialog.queryByRole("checkbox", { name: "机位 2（屏幕）" })).not.toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(mocks.exports).toHaveBeenCalled());
    expect(mocks.exports.mock.calls[0][0].flatMap((scope: { videos: { videoId: string }[] }) => scope.videos.map((video) => video.videoId))).toEqual(["a"]);
    expect(mocks.exports.mock.calls[0][2]).toBe("D:/下载");
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it.each([false, true])("plays a section by clicking its title and exposes batch sync in the selection bar (%s)", async (modern) => {
    mocks.modern = modern;
    await load();
    openDate();
    const secondCheckbox = screen.getByRole("checkbox", { name: "选择小节 录像b" });
    const row = secondCheckbox.closest<HTMLElement>('[data-level="recording"]')!;
    fireEvent.click(within(row).getByRole("button", { name: "第 2 节" }));
    const player = screen.getByText("播放器内容");
    expect(player).toHaveAttribute("data-playlist", "a,b");
    expect(player).toHaveAttribute("data-recording", "canvas:b");
    fireEvent.click(await screen.findByRole("button", { name: "测试关闭播放器" }));
    fireEvent.click(secondCheckbox);
    expect(secondCheckbox).toBeChecked();
    expect(screen.getByRole("button", { name: "同步所选" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "下载所选 1 小节" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "总结所选 1 小节" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "清空选择" }));
    expect(secondCheckbox).not.toBeChecked();
  });

  it("keeps the new player mounted while browsing the directory", async () => {
    mocks.modern = true;
    await load();
    fireEvent.click(within(dayRow()).getByRole("button", { name: "播放" }));
    const player = screen.getByText("播放器内容");
    fireEvent.click(screen.getByRole("button", { name: "课堂目录" }));
    expect(screen.getByText("播放器内容")).toBe(player);
    fireEvent.click(screen.getByRole("button", { name: "观看与复习" }));
    expect(screen.getByText("播放器内容")).toBe(player);
    expect(player).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "测试关闭播放器" }));
    expect(screen.queryByText("播放器内容")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "课堂时间轴" })).toBeVisible();
  });

  it("summarizes from the new timeline without opening a player", async () => {
    mocks.modern = true;
    mocks.generateTopics = true;
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command, args) => command === "canvas_agent_chat"
      ? { ...summaryReply("整堂课总结"), artifacts: { recordingTopics: { "canvas:a": "语法分析", "canvas:c": "无关录像" } } }
      : original(command, args));
    await load();
    fireEvent.click(within(dayRow()).getByRole("button", { name: "AI 总结" }));
    expect(screen.queryByText("音频转录要求")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "总结选项" }));
    expect(screen.getByLabelText("生成课堂主题")).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "移除课堂总结提示词" }));
    expect(screen.getByRole("textbox", { name: "本次课堂总结提示词" })).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "本次总结" })).not.toBeInTheDocument());
    await beginSummary();
    await screen.findByText(/整堂课总结/);
    expect(screen.getByRole("log", { name: "Agent 对话" })).toHaveTextContent("整堂课总结");
    const history = canvasAgentSession.getSnapshot();
    expect(history.conversations.find(({ id }) => id === history.currentId)).toMatchObject({ summaryKind: "videoSummary" });
    const initial = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
    expect(initial).not.toHaveProperty("task");
    expect(initial).not.toHaveProperty("options");
    expect(initial.messages[0].content).toMatch(/^总结所附课堂录像。/);
    expect(initial.messages[0].content).toContain("propose_recording_topics");
    expect(initial.recordingTopicKeys).toEqual(["canvas:a", "canvas:b"]);
    expect(initial.messages[0].content).toContain('"recording_key":"canvas:a"');
    expect(initial.messages[0].content).toContain('"recording_key":"canvas:b"');
    expect(mocks.invoke).not.toHaveBeenCalledWith("get_video_subtitle_srt", expect.anything());
    expect(screen.queryByText("播放器内容")).not.toBeInTheDocument();
    await waitFor(async () => expect(await videoTopicIndex.forAccount("test-account").get("canvas:a")).toMatchObject({ topic: "语法分析" }));
    expect(await videoTopicIndex.forAccount("test-account").get("canvas:c")).toBeUndefined();
    const topics = await within(screen.getByRole("listitem", { name: /2026-09-28/ })).findAllByText("语法分析");
    expect(topics.some((topic) => !topic.closest("[hidden]"))).toBe(true);
    await followUp("解释解析树");
    await waitFor(() => expect(mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")).toHaveLength(2));
    const followup = mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")[1][1];
    expect(followup).not.toHaveProperty("recordingTopicKeys");
    expect(followup.messages.at(-1).content).toBe("解释解析树");
  });

  it("updates download progress without resetting an unselected course list", async () => {
    mocks.realCourseSelect = true;
    const originalCourses = mocks.courses;
    mocks.courses = Array.from({ length: 40 }, (_, index) => ({
      ...originalCourses[0], id: 10 + index, name: `测试课程 ${index + 1}`,
    }));
    let finish!: () => void;
    const job = new Promise<void>((resolve) => { finish = resolve; });
    taskManager.enqueue({ id: "course-scroll", name: "测试下载", kind: "video", source: "video",
      event: { channel: "video_download://progress", id: "course-scroll" }, run: () => job });
    const view = render(<VideoPage />);
    try {
      await waitFor(() => expect(screen.getByPlaceholderText("请选择或搜索课程…")).toBeEnabled());
      await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
      fireEvent.mouseDown(screen.getByPlaceholderText("请选择或搜索课程…"));
      const list = screen.getByRole("listbox");
      list.scrollTop = 480;
      fireEvent.scroll(list);
      for (const progress of [10, 20, 30]) {
        act(() => taskManager.progress("video_download://progress", "course-scroll", progress, 100));
        expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", String(progress));
        expect(screen.getByRole("listbox")).toBe(list);
        expect(list.scrollTop).toBe(480);
      }
      fireEvent.click(within(list).getByRole("option", { name: /测试课程 40/ }));
      await screen.findByText(/09-28 · 2 节/);
      expect(mocks.invoke).toHaveBeenCalledWith("get_canvas_videos", { courseId: 49 });
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    } finally {
      view.unmount();
      await act(async () => { finish(); await job; });
      taskManager.remove("course-scroll");
      mocks.courses = originalCourses;
    }
  }, 15_000);
  it("shows recovery steps only when Token login and extra login both fail", async () => {
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation((command, args) => command === "login_canvas_website"
      ? Promise.reject(new Error("both authentication methods failed")) : original(command, args));
    render(<MemoryRouter><VideoPage /></MemoryRouter>);
    expect(await screen.findByText(/Canvas Token 登录失败，额外登录态也不可用/)).toBeVisible();
    expect(screen.getByRole("link", { name: "前往设置" })).toHaveAttribute("href", "/settings");
    expect(mocks.invoke.mock.calls.some(([command]) => command === "list_video_space_courses")).toBe(false);
    mocks.invoke.mockImplementation(original);
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("list_video_space_courses"));
    expect(screen.queryByText(/Canvas Token 登录失败，额外登录态也不可用/)).not.toBeInTheDocument();
  });
  it("keeps the selected course, filters and current recording when visiting another page", async () => {
    render(<MemoryRouter initialEntries={["/video"]}>
      <Link to="/settings">去设置</Link><Link to="/video">回到视频</Link>
      <RetainedVideoWorkspace>{(active) => <VideoPage active={active} />}</RetainedVideoWorkspace>
    </MemoryRouter>);
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("list_video_space_courses"));
    // A started request does not mean the merged course list has settled.
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "选择测试课程" }));
    await screen.findByText(/09-28 · 2 节/);
    fireEvent.click(within(dayRow()).getByRole("button", { name: "播放" }));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课堂" }), { target: { value: "2026-09-28" } });
    const player = screen.getByText("播放器内容");
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "get_canvas_videos")).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole("link", { name: "去设置" })); });
    expect(player).toBeInTheDocument(); expect(player).not.toBeVisible();
    await act(async () => { fireEvent.click(screen.getByRole("link", { name: "回到视频" })); });
    expect(screen.getByRole("textbox", { name: "搜索课堂" })).toHaveValue("2026-09-28");
    expect(screen.getByText("播放器内容")).toBe(player);
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "get_canvas_videos")).toHaveLength(1);
  });
  it("keeps playable recordings eligible for transcription without probing materials", async () => {
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation((command, args) => command === "get_canvas_videos"
      ? Promise.resolve(videos.map((video) => ({ ...video, playable: video.videoId !== "c", aiAvailable: video.videoId === "c" })))
      : original(command, args));
    await load();
    const reads = mocks.invoke.mock.calls.length;
    openDate();
    const rowA = screen.getByRole("checkbox", { name: "选择小节 录像a" }).closest<HTMLElement>('[data-level="recording"]')!;
    const rowC = screen.getByRole("checkbox", { name: "选择小节 录像c" }).closest<HTMLElement>('[data-level="recording"]')!;
    expect(within(rowA).getByRole("button", { name: "AI 总结" })).toBeEnabled();
    expect(within(rowC).getByRole("button", { name: "AI 总结" })).toBeEnabled();
    expect(within(rowC).getByRole("button", { name: "播放" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "选择小节 录像a" }));
    expect(screen.getByRole("button", { name: /^总结所选/ })).toBeEnabled();
    expect(mocks.invoke.mock.calls).toHaveLength(reads);
    expect(mocks.invoke.mock.calls.some(([command]) => command === "get_video_subtitle_srt")).toBe(false);
  });
  it("keeps summary enabled when another source has AI materials even without playback", async () => {
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation((command, args) => {
      if (command === "get_canvas_videos") return Promise.resolve(videos.map((video) => ({ ...video, playable: false, aiAvailable: false,
        alternatives: video.videoId === "a" ? [{ ...video, source: "videoSpace", playable: false, aiAvailable: true }] : [],
      })));
      return original(command, args);
    });
    await load();
    const reads = mocks.invoke.mock.calls.length;
    openDate();
    const available = screen.getByRole("checkbox", { name: "选择小节 录像a" });
    const unavailable = screen.getByRole("checkbox", { name: "选择小节 录像b" });
    expect(within(available.closest<HTMLElement>('[data-level="recording"]')!).getByRole("button", { name: "播放" })).toBeDisabled();
    expect(within(available.closest<HTMLElement>('[data-level="recording"]')!).getByRole("button", { name: "AI 总结" })).toBeEnabled();
    expect(within(unavailable.closest<HTMLElement>('[data-level="recording"]')!).getByRole("button", { name: "AI 总结" })).toBeDisabled();
    fireEvent.click(available);
    expect(screen.getByRole("button", { name: /^总结所选/ })).toBeEnabled();
    fireEvent.click(unavailable);
    fireEvent.click(available);
    expect(screen.getByRole("button", { name: /^总结所选/ })).toBeDisabled();
    expect(mocks.invoke.mock.calls).toHaveLength(reads);
  });
  it("keeps player and advanced tools out of the initial library", async () => {
    await load();
    expect(screen.queryByText("播放器内容")).not.toBeInTheDocument();
    expect(screen.queryByText("合成工具内容")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^下载所选/ })).not.toBeInTheDocument();
  });
  it("uses page tasks by default and leaves the experimental center to the global layout", () => {
    const view = render(<VideoPage />);
    expect(screen.getByRole("table", { name: "视频下载任务" })).toBeInTheDocument();
    expect(screen.queryByTestId("task-center")).not.toBeInTheDocument();
    mocks.centerOnly = true; view.rerender(<VideoPage />);
    expect(screen.queryByRole("table", { name: "视频下载任务" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("task-center")).not.toBeInTheDocument();
    mocks.centerOnly = false; view.rerender(<VideoPage />);
    expect(screen.getByRole("table", { name: "视频下载任务" })).toBeInTheDocument();
    expect(screen.queryByTestId("task-center")).not.toBeInTheDocument();
  });
  it("groups by date and keeps date selection and collapsed lessons consistent", async () => {
    await load();
    const day = dayRow();
    expect(day).toHaveAttribute("data-level", "date");
    fireEvent.click(within(day).getByRole("checkbox"));
    expect(screen.getByText("已选 1 堂课 · 2 小节")).toBeInTheDocument();
    expect(document.querySelector('[data-level="session"]')).not.toBeInTheDocument();
    openDate();
    const lesson = screen.getByRole("checkbox", { name: "选择小节 录像a" });
    expect(lesson.closest<HTMLElement>('[data-level="recording"]')).toHaveAttribute("data-level", "recording");
    expect(lesson).toBeChecked();
    fireEvent.click(lesson);
    expect(within(day).getByRole("checkbox")).toHaveAttribute("data-indeterminate", "true");
    fireEvent.click(within(day).getByRole("button", { name: /^第4周 周一$/ }));
    expect(screen.queryByRole("checkbox", { name: "选择小节 录像b" })).not.toBeInTheDocument();
    expect(screen.getByText("已选 1 堂课 · 1 小节")).toBeInTheDocument();
  });
  it("downloads an entire class once and retains hidden selected lessons", async () => {
    await load();
    fireEvent.click(screen.getByRole("checkbox", { name: /选择日期 2026-09-28/ }));
    expect(screen.getByText("已选 1 堂课 · 2 小节")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课堂" }), { target: { value: "2026-09-29" } });
    expect(screen.getByText("其中 2 小节不在当前筛选结果中")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^下载所选/ }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("checkbox", { name: "PPT PDF" }));
    expect(dialog.getByRole("combobox", { name: "PPT 输出" })).toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "单独下载 ▾" })).not.toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "另存为…" })).not.toBeInTheDocument();
    expect(await dialog.findByRole("checkbox", { name: "机位 1（教师）" })).toBeChecked();
    mocks.open.mockResolvedValueOnce(null);
    fireEvent.click(dialog.getByRole("button", { name: "另存为" }));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledOnce());
    await waitFor(() => expect(dialog.getByRole("button", { name: "另存为" })).toBeEnabled());
    expect(mocks.exports).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "另存为" }));
    await waitFor(() => expect(mocks.exports).toHaveBeenCalledOnce());
    const [scopes, options, directory] = mocks.exports.mock.calls[0];
    expect(scopes[0].videos.map((v: { videoId: string }) => v.videoId)).toEqual(["a", "b"]);
    expect(options).toMatchObject({ pptPerSession: true, tracks: "all" }); expect(directory).toBe("D:/导出");
    expect(mocks.exports.mock.calls[0][3]).toEqual({ id: "10", name: "测试课程", term: "2026-2027 秋" });
    expect(mocks.invoke).toHaveBeenCalledWith("download_directory", { kind: "root" });
    expect(mocks.open).toHaveBeenCalledTimes(2);
  });
  it("downloads the selected camera numbers across recordings with different camera counts", async () => {
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation((command, args) => {
      if (command === "is_ffmpeg_installed") return Promise.resolve(true);
      if (command === "get_video_play_info") return Promise.resolve({ videoPlayResponseVoList: Array.from({ length: args.videoId === "a" ? 2 : 3 }, (_, id) => ({ id })) });
      return original(command, args);
    });
    await load();
    fireEvent.click(screen.getByRole("checkbox", { name: /选择日期 2026-09-28/ }));
    fireEvent.click(screen.getByRole("button", { name: /^下载所选/ }));
    const dialog = within(screen.getByRole("dialog"));
    expect(within(dialog.getByRole("button", { name: "同步到本地或云盘" })).getByTestId("ArrowForwardRoundedIcon")).toBeInTheDocument();
    const screenTrack = await dialog.findByRole("checkbox", { name: "机位 2（屏幕）" });
    const teacherTrack = dialog.getByRole("checkbox", { name: "机位 1（教师）" });
    const thirdTrack = dialog.getByRole("checkbox", { name: "机位 3" });
    expect(dialog.queryByRole("combobox", { name: "视频机位" })).not.toBeInTheDocument();
    for (const track of [teacherTrack, screenTrack, thirdTrack]) expect(track).toBeChecked();
    fireEvent.click(teacherTrack);
    fireEvent.click(screenTrack);
    fireEvent.click(thirdTrack);
    const downloadButton = dialog.getByRole("button", { name: "下载" });
    expect(downloadButton).toBeDisabled();
    fireEvent.click(screenTrack);
    fireEvent.click(thirdTrack);
    const dub = dialog.getByRole("checkbox", { name: /为无声 PPT 机位补录/ });
    const recheck = dialog.queryByRole("button", { name: "重新检测" });
    if (recheck) fireEvent.click(recheck);
    await waitFor(() => expect(dub).toBeEnabled());
    expect(dub).not.toBeChecked();
    fireEvent.click(dub);
    fireEvent.mouseDown(within(dialog.getByRole("group", { name: "视频" })).getByRole("combobox", { name: "字幕内嵌方式" }));
    fireEvent.click(screen.getByRole("option", { name: /硬字幕烧录画面/ }));
    fireEvent.click(downloadButton);
    await waitFor(() => expect(mocks.exports).toHaveBeenCalledWith(
      expect.any(Array), expect.objectContaining({ tracks: [2, 3], dubSilentTracks: true, subtitleEmbed: "hard" }), "D:/下载", expect.any(Object),
    ));
  });
  it.each(["ppt", "subtitle"] as const)("saves a single %s to a chosen file and preserves the dialog on cancellation", async (kind) => {
    await load();
    openDate();
    const row = screen.getByRole("checkbox", { name: "选择小节 录像a" }).closest<HTMLElement>('[data-level="recording"]')!;
    fireEvent.click(within(row).getByRole("button", { name: "下载" }));
    const dialog = within(screen.getByRole("dialog", { name: "下载小节资料" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: "视频" }));
    expect(dialog.getByRole("button", { name: "下载" })).toBeDisabled();
    expect(dialog.getByRole("button", { name: "另存为" })).toBeDisabled();
    fireEvent.click(dialog.getByRole("checkbox", { name: kind === "ppt" ? "PPT PDF" : "字幕" }));
    mocks.saveMaterial.mockResolvedValueOnce(false);
    fireEvent.click(dialog.getByRole("button", { name: "另存为" }));
    await waitFor(() => expect(mocks.saveMaterial).toHaveBeenCalledOnce());
    await waitFor(() => expect(dialog.getByRole("button", { name: "另存为" })).toBeEnabled());
    expect(mocks.exports).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "另存为" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.saveMaterial).toHaveBeenLastCalledWith(expect.objectContaining({ videoId: "a" }), kind, { id: "10", name: "测试课程", term: "2026-2027 秋" });
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it("shows independent material readiness and allows PPT save-as without replay", async () => {
    const original = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation((command, args) => command === "get_canvas_videos"
      ? Promise.resolve(videos.map((video) => ({ ...video, playable: false, pptAvailable: true, subtitleAvailable: false })))
      : original(command, args));
    await load();
    openDate();
    const row = within(screen.getByRole("checkbox", { name: "选择小节 录像a" }).closest<HTMLElement>('[data-level="recording"]')!);
    expect(row.getByText(/PPT 已就绪/)).toBeVisible();
    expect(row.getByRole("button", { name: "AI 总结" })).toBeEnabled();
    expect(row.getByRole("button", { name: "播放" })).toBeDisabled();
    fireEvent.click(row.getByRole("button", { name: "下载" }));
    const dialog = within(screen.getByRole("dialog", { name: "下载小节资料" }));
    expect(dialog.getByRole("checkbox", { name: "视频" })).not.toBeChecked();
    expect(dialog.getByRole("checkbox", { name: "PPT PDF" })).toBeChecked();
    expect(dialog.queryByText(/PPT 切片暂未生成/)).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "另存为" })).toBeEnabled();
    fireEvent.click(dialog.getByRole("checkbox", { name: "字幕" }));
    expect(within(dialog.getByRole("group", { name: "字幕" })).getByText(/字幕暂未生成/)).toBeVisible();
    expect(within(dialog.getByRole("group", { name: "PPT PDF" })).queryByText(/字幕暂未生成/)).not.toBeInTheDocument();
  });
  it("shows week and source without material probes or a redundant task button", async () => {
    await load();
    expect(screen.getByRole("button", { name: "第4周 周一" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "第4周 周二" })).toBeInTheDocument();
    openDate();
    const section = screen.getByRole("checkbox", { name: "选择小节 录像a" }).closest<HTMLElement>('[data-level="recording"]')!;
    fireEvent.mouseOver(within(section).getByText("08:00–08:45"));
    expect(await screen.findByRole("tooltip", { name: "录像a · 教室 · 来源 Canvas" })).toBeInTheDocument();
    expect(screen.queryByText(/待检查|按需读取/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^下载任务/ })).not.toBeInTheDocument();
    expect(mocks.invoke.mock.calls.some(([command]) => command === "get_video_subtitle_srt")).toBe(false);
  });
});

it.each([false, true])("never mounts or requests live schedules for a historical standard term (modern: %s)", async (modern) => {
  mocks.modern = modern;
  mocks.courses = [{ ...testCourse, term: { id: 1, name: "2024-2025 学年秋季学期" } }];
  await load();
  expect(screen.queryByRole("button", { name: "刷新直播" })).not.toBeInTheDocument();
  expect(mocks.invoke).not.toHaveBeenCalledWith("get_video_live_sessions", expect.anything());
});

it("previews only the chosen recording and plays it from its local sync badge", async () => {
  const original = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation((command, args) => {
    if (command === "get_video_sync_status") return Promise.resolve({
      "canvas:a": [{ target: "local", path: "D:/下载/课堂.mp4", asset: { kind: "video", track: 1 } }],
    });
    if (command === "get_video_sync_settings") return Promise.resolve({ localDir: "D:/下载/课堂", cloudDir: "Canvas/课堂", conflict: "rename" });
    if (command === "plan_video_sync") return Promise.resolve({ cancelled: false, items: [{ key: "canvas:a", title: "录像a", asset: { kind: "video", track: 1 }, state: "new" }] });
    return original(command, args);
  });
  await load();
  openDate();
  fireEvent.click(await screen.findByRole("button", { name: "本地已同步" }));
  expect(await screen.findByText("播放器内容")).toHaveAttribute("data-source", "local");
  fireEvent.click(screen.getByRole("button", { name: /^同步$/ }));
  expect(await screen.findByRole("button", { name: "当前播放日" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择小节 录像a" }));
  fireEvent.click(screen.getByRole("button", { name: "同步所选" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "预览差异" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "预览差异" }));
  expect(await screen.findByText("待同步 1")).toBeVisible();
  expect(mocks.invoke).toHaveBeenCalledWith("plan_video_sync", {
    operationId: expect.any(String), onProgress: expect.any(Object),
    request: expect.objectContaining({
      recordings: [expect.objectContaining({ key: "canvas:a" })], target: "local", assets: [{ kind: "video", track: 1 }],
    }),
  });
});

it.each([false, true])("uploads whole dates and individual sections with cloud selected (modern: %s)", async (modern) => {
  mocks.modern = modern;
  const original = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation((command, args) => {
    if (command === "get_video_sync_settings") return Promise.resolve({ localDir: "D:/下载", cloudDir: "Canvas/课堂", conflict: "rename" });
    if (command === "plan_video_sync") return Promise.resolve({ cancelled: false, items: [] });
    return original(command, args);
  });
  await load();
  openDate();
  const section = screen.getByRole("checkbox", { name: "选择小节 录像a" }).closest<HTMLElement>('[data-level="recording"]')!;
  for (const [row, keys] of [[dayRow(), ["canvas:a", "canvas:b"]], [section, ["canvas:a"]]] as const) {
    const upload = within(row).getAllByRole("button", { name: "上传云盘" })[0];
    fireEvent.click(upload);
    const quick = within(await screen.findByRole("dialog", { name: /上传.*到交大云盘/ }));
    expect(quick.getByRole("group", { name: "视频" })).toBeVisible();
    fireEvent.click(quick.getByRole("button", { name: "批量同步…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "同步课堂录像与资料" }));
    expect(dialog.getByRole("radio", { name: "同步到交大云盘" })).toBeChecked();
    await waitFor(() => expect(dialog.getByRole("button", { name: "预览差异" })).toBeEnabled());
    fireEvent.click(dialog.getByRole("button", { name: "预览差异" }));
    await dialog.findByRole("button", { name: "保存目标设置" });
    expect(mocks.invoke).toHaveBeenLastCalledWith("plan_video_sync", expect.objectContaining({
      request: expect.objectContaining({ target: "cloud", recordings: keys.map((key) => expect.objectContaining({ key })) }),
    }));
    fireEvent.click(dialog.getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "同步课堂录像与资料" })).not.toBeInTheDocument());
  }
});

it("identifies the playing recording in the directory", async () => {
  await load();
  openDate();
  const first = screen.getByRole("checkbox", { name: "选择小节 录像a" }).closest<HTMLElement>('[data-level="recording"]')!;
  const second = screen.getByRole("checkbox", { name: "选择小节 录像b" }).closest<HTMLElement>('[data-level="recording"]')!;
  const play = within(first).getByRole("button", { name: "播放" });
  fireEvent.click(play);
  expect(first).toHaveAttribute("aria-current", "true");
  expect(second).not.toHaveAttribute("aria-current");
});
