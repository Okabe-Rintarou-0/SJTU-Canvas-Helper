import { agentDraft, enterAgentDraft, selectAgentDraft } from "../../test/agent_editor";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import type { ReactNode } from "react";
import { AppMessageProvider } from "../../lib/message";
import CanvasAgentPage from "../../page/agent";
import { canvasAgentSession, type AgentEvent } from "../../lib/canvas_agent_session";
import { createDataMock } from "../../test/app_data_mock";
import type { AgentReference } from "../../lib/agent_references";
import type { LlmApiKeyEntry } from "../../lib/model";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), renderMermaid: vi.fn(), modifierToSend: false, disabledAgents: [] as string[], models: [] as LlmApiKeyEntry[],
  courses: [] as { id: number; name: string; course_code?: string; teachers?: never[]; term?: { id: number; name: string } }[] }));
const data = createDataMock();
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class { onmessage?: (event: AgentEvent) => void; },
  invoke: (command: string, args: Parameters<typeof data.invoke>[0]) => {
    if (command === "read_account_info") return Promise.resolve({ current_account: "Default" });
    if (command === "app_data") return data.invoke(args);
    return mocks.invoke(command, args);
  },
}));
vi.mock("../../lib/hooks", () => ({
  useCourses: () => ({ data: mocks.courses }),
  useConfigSelector: (selector: (state: unknown) => unknown) => selector({ config: { data: {
    disabled_external_agents: mocks.disabledAgents, llm_api_keys: mocks.models, llm_active_api_key: mocks.models[0]?.name,
    agent_send_with_modifier: mocks.modifierToSend,
  } } }),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ listen: async () => () => {} }) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));
vi.mock("../../lib/utils", () => ({ renderFileNameIcon: () => null, formatDate: (value: string) => value }));
vi.mock("../../lib/mermaid", () => ({ renderMermaid: mocks.renderMermaid }));
vi.mock("../layout", () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));

beforeEach(() => { canvasAgentSession.reset(); data.reset(); mocks.courses = []; mocks.models = []; mocks.disabledAgents = []; mocks.modifierToSend = false; mocks.invoke.mockReset(); mocks.invoke.mockResolvedValue([]); });
afterEach(cleanup);

it("keeps an answered Agent question visible when its reply finishes", async () => {
  let notify!: (event: AgentEvent) => void;
  let finish!: (result: { text: string; references: []; stopped: boolean }) => void;
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command !== "canvas_agent_chat") return [];
    notify = args.onEvent.onmessage;
    return new Promise((resolve) => { finish = resolve; });
  });
  await act(async () => { render(<CanvasAgentPage />); });
  let sending!: Promise<void>;
  act(() => { sending = canvasAgentSession.send("帮我安排复习"); });
  await waitFor(() => expect(notify).toBeTypeOf("function"));
  act(() => notify({ type: "interaction", id: "question", message: "你希望复习什么？", approval: false,
    schema: { properties: { scope: { type: "string", title: "范围", oneOf: [{ const: "key", title: "重点知识" }] } } } }));
  expect(screen.getByText("你希望复习什么？")).toBeVisible();
  expect(screen.getByRole("button", { name: "提交" })).toBeEnabled();
  act(() => notify({ type: "interaction_closed", id: "question", response: { action: "accept", content: { scope: "key" } } }));
  await act(async () => { finish({ text: "开始复习。", references: [], stopped: false }); await sending; });
  fireEvent.click(screen.getByText("工作过程"));
  expect(screen.getByText("你希望复习什么？")).toBeVisible();
  expect(screen.getByText("重点知识")).toBeVisible();
  expect(screen.getByText("已回答")).toBeVisible();
  expect(screen.queryByRole("button", { name: "提交" })).not.toBeInTheDocument();
});

it.each(["ctrlKey", "metaKey"])("supports the configured send shortcut with %s and keeps IME Enter in the editor", async (modifier) => {
  const send = vi.spyOn(canvasAgentSession, "send").mockResolvedValue(undefined);
  try {
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<CanvasAgentPage />); });
    const input = screen.getByRole("textbox", { name: "消息" });
    enterAgentDraft(input, "第一行续写");
    selectAgentDraft(input, 3);
    fireEvent.keyDown(input, { key: "Enter", [modifier]: true });
    expect(agentDraft(input)).toBe("第一行\n续写");
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(send).toHaveBeenLastCalledWith("第一行\n续写", true);

    send.mockClear();
    mocks.modifierToSend = true;
    view.rerender(<CanvasAgentPage />);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter", [modifier]: true, isComposing: true });
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", [modifier]: true });
    expect(send).toHaveBeenCalledTimes(1);
  } finally { send.mockRestore(); }
});

it("keeps Markdown source intact while editing and sending a prompt", async () => {
  const send = vi.spyOn(canvasAgentSession, "send").mockResolvedValue(undefined);
  try {
    await act(async () => { render(<CanvasAgentPage />); });
    const input = screen.getByRole("textbox", { name: "消息" });
    const prompt = "# 复习要点\n- 对比 `CAS` 和 ``x ` y``\n";
    enterAgentDraft(input, prompt);
    expect(agentDraft(input)).toBe(prompt);
    expect(within(input).getByText("复习要点")).toHaveClass("cm-md-h1");
    expect(within(input).getByText("CAS", { selector: ".cm-md-inline-code" })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(send).toHaveBeenCalledWith(prompt, true);
  } finally { send.mockRestore(); }
});

it("continues and nests bullet points while keeping the submitted list as Markdown", async () => {
  const send = vi.spyOn(canvasAgentSession, "send").mockResolvedValue(undefined);
  try {
    await act(async () => { render(<CanvasAgentPage />); });
    const editor = screen.getByRole("textbox", { name: "消息" });
    enterAgentDraft(editor, "- ");
    expect(within(editor).getByText("•", { selector: ".cm-md-list-marker" })).toBeInTheDocument();

    enterAgentDraft(editor, "- 复习要点");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(agentDraft(editor)).toBe("- 复习要点\n- ");
    enterAgentDraft(editor, "- 复习要点\n- 第一章");
    fireEvent.keyDown(editor, { key: "Tab" });
    expect(agentDraft(editor)).toBe("- 复习要点\n  - 第一章");
    expect(within(editor).getByText("◦", { selector: ".cm-md-list-marker" })).toBeInTheDocument();
    fireEvent.keyDown(editor, { key: "Tab", shiftKey: true });
    expect(agentDraft(editor)).toBe("- 复习要点\n- 第一章");
    fireEvent.keyDown(editor, { key: "Tab" });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(agentDraft(editor)).toBe("- 复习要点\n  - 第一章\n  - ");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(agentDraft(editor)).toBe("- 复习要点\n  - 第一章\n- ");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(agentDraft(editor)).toBe("- 复习要点\n  - 第一章\n\n");
    expect(send).not.toHaveBeenCalled();

    selectAgentDraft(editor, 5);
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    expect(send).toHaveBeenCalledWith("- 复习要点\n  - 第一章\n\n", true);
  } finally { send.mockRestore(); }
});

it("continues ordered lists and treats fenced code as literal text", async () => {
  const send = vi.spyOn(canvasAgentSession, "send").mockResolvedValue(undefined);
  try {
    await act(async () => { render(<CanvasAgentPage />); });
    const input = screen.getByRole("textbox", { name: "消息" });
    enterAgentDraft(input, "1) 方法");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(agentDraft(input)).toBe("1) 方法\n2) ");
    expect(within(input).getByText("2)", { selector: ".cm-md-list-marker" })).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();

    enterAgentDraft(input, "~~~sh");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(agentDraft(input)).toBe("~~~sh\n\n~~~");
    const prompt = "~~~sh\n- # $HOME\n~~~";
    enterAgentDraft(input, prompt);
    expect(within(input).getByText("- # $HOME")).toHaveClass("cm-md-code");
    expect(within(input).queryByText("•")).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(send).toHaveBeenCalledWith(prompt, true);
  } finally { send.mockRestore(); }
});

it("attaches a conversation with $ by ID, grants only the selected history, and opens the source", async () => {
  const createdAt = "2026-11-29";
  await data.invoke({ account: "Default", request: { op: "put", category: "history", collection: "canvas-agent", version: 1, key: "source",
    value: { id: "source", provider: "canvas", title: "上次的复习", updatedAt: createdAt, messages: [
      { id: "answer", role: "assistant", content: "示例会话选用了方案 B。", createdAt,
        activities: [{ kind: "reasoning", id: "thought", text: "内部推理" }] },
      { id: "failed", role: "assistant", content: "失败内容", error: true, createdAt },
    ] } } });
  mocks.invoke.mockImplementation(async (command, args) => command === "canvas_agent_chat" ? {
    text: `可以从 [上次笔记](#ref=${args.historyAccess.references[0].refId}) 继续。`, references: [],
  } : []);
  render(<MemoryRouter initialEntries={["/agent"]}><CanvasAgentPage /></MemoryRouter>);
  await screen.findByRole("button", { name: "上次的复习 · Canvas Agent" });
  const input = screen.getByRole("textbox", { name: "消息" });
  enterAgentDraft(input, "接着讲 @@上次");
  await screen.findByRole("dialog", { name: "引用其他会话" });
  fireEvent.click(await screen.findByRole("option", { name: /上次的复习/ }));
  expect(agentDraft(input)).toMatch(/^接着讲 .*上次的复习/);
  expect(mocks.invoke).not.toHaveBeenCalledWith("canvas_agent_chat", expect.anything());
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  const citation = await screen.findByRole("button", { name: "上次笔记" });
  const payload = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
  expect(payload.historyAccess).toEqual({ account: "Default", references: [{
    refId: expect.stringMatching(/^conversation:[0-9a-f-]+$/), collection: "canvas-agent", key: "source", throughMessageId: "answer",
  }] });
  expect(payload.messages[0].content).toContain("read_referenced_conversation");
  expect(payload.messages[0].content).toContain(payload.historyAccess.references[0].refId);
  expect(payload.messages[0].content).not.toMatch(/示例会话选用了方案 B|内部推理|失败内容/);
  fireEvent.click(citation);
  expect(await screen.findByRole("heading", { name: "上次的复习" })).toBeVisible();
});

it("does not force readers back to the bottom when a reply updates", async () => {
  const scrollTo = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
  const message = { id: "reply", role: "assistant" as const, content: "历史回复", createdAt: "2026-10-29" };
  canvasAgentSession.update({ messages: [message] });
  await act(async () => { render(<CanvasAgentPage />); });
  const body = screen.getByRole("log", { name: "Agent 对话" });
  Object.defineProperties(body, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 300 } });
  body.scrollTop = 200;
  fireEvent.scroll(body);
  scrollTo.mockClear();
  act(() => canvasAgentSession.update({ messages: [{ ...message, content: "更新后的回复" }] }));
  expect(scrollTo).not.toHaveBeenCalled();
  expect(body.scrollTop).toBe(200);

  body.scrollTop = 900;
  fireEvent.scroll(body);
  act(() => canvasAgentSession.update({ messages: [{ ...message, content: "继续更新的回复" }] }));
  expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: "instant" });
});

it("shows live work and lets readers inspect a completed tool call", async () => {
  const message = { id: "reply", role: "assistant" as const, content: "", createdAt: "2026-10-29", pending: true };
  canvasAgentSession.update({ loading: true, canStop: true, messages: [message] });
  await act(async () => { render(<CanvasAgentPage />); });

  const reasoning = { kind: "reasoning", id: "reasoning", text: "我会先读取课程列表。" } as const;
  const tool = {
    kind: "tool", id: "call", label: "读取课程作业", name: "list_course_assignments", status: "running",
    input: { course_id: 18 }, durationMs: null, resultCount: null, failure: null,
  } as const;
  act(() => canvasAgentSession.update({ messages: [{ ...message, activities: [reasoning] }] }));
  const thoughtRow = screen.getByText("推理中").closest("details")!;
  expect(thoughtRow).not.toHaveAttribute("open");
  expect(screen.getByText("我会先读取课程列表。")).not.toBeVisible();
  fireEvent.click(screen.getByText("推理中"));
  expect(screen.getByText("我会先读取课程列表。")).toBeVisible();
  act(() => canvasAgentSession.update({ messages: [{ ...message, activities: [reasoning, tool] }] }));
  expect(screen.getByText("查询中")).toBeVisible();
  act(() => canvasAgentSession.update({ messages: [{
    ...message, activities: [reasoning, { ...tool, status: "completed", resultCount: 3, durationMs: 400 }],
    content: "你有三项作业",
  }] }));
  expect(screen.getByText("你有三项作业")).toBeVisible();
  expect(screen.getByRole("button", { name: "停止" })).toBeEnabled();
  const toolRow = screen.getByText(tool.label).closest("details")!;
  expect(toolRow).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText(tool.label));
  expect(within(toolRow).getByText("课程 ID 18")).toBeVisible();
  expect(within(toolRow).getByText("返回 3 项 · 0.40 秒")).toBeVisible();
});

it("shows a delegated task's result inside its own activity", async () => {
  canvasAgentSession.update({ messages: [{
    id: "reply", role: "assistant", content: "课程排查完成", createdAt: "2026-11-20",
    activities: [{
      kind: "subagent", id: "child", label: "核对作业截止时间", status: "completed", agent: "general",
      sessionId: "ses_child", parentId: "ses_parent", output: "作业周五截止", reasoning: "", tools: [],
    }],
  }] });
  await act(async () => { render(<CanvasAgentPage />); });
  fireEvent.click(screen.getByText("工作过程"));
  fireEvent.click(screen.getByText("核对作业截止时间"));
  expect(screen.getByText("作业周五截止")).toBeVisible();
});

it("copies the final reply as Markdown", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const reply = { id: "reply", role: "assistant" as const, content: "**整理后的回复**", createdAt: "2026-11-20T10:00:00Z" };
  try {
    canvasAgentSession.update({ messages: [{ ...reply, pending: true }] });
    await act(async () => { render(<CanvasAgentPage />); });
    expect(screen.queryByRole("button", { name: "复制回复" })).not.toBeInTheDocument();
    act(() => canvasAgentSession.update({ messages: [reply] }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "复制回复" })); });
    expect(writeText).toHaveBeenCalledWith(reply.content);
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("adds selected reply text as a quote without sending or overwriting the draft", async () => {
  const reply = { id: "reply", role: "assistant" as const, content: "这是一段可选中的答复。", createdAt: "2026-11-20" };
  canvasAgentSession.update({ messages: [reply] });
  await act(async () => { render(<CanvasAgentPage />); });
  const input = screen.getByRole("textbox", { name: "消息" });
  enterAgentDraft(input, "我有个疑问");
  const log = screen.getByRole("log", { name: "Agent 对话" });
  const bounds = vi.spyOn(log, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
  const previousRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [new DOMRect(30, 50, 140, 20)] });
  const selection = document.getSelection()!;
  try {
    selection.selectAllChildren(screen.getByText(reply.content));
    fireEvent(document, new Event("selectionchange"));
    fireEvent.click(await screen.findByRole("button", { name: "引用" }));
    expect(agentDraft(input)).toBe(`我有个疑问\n\n> ${reply.content}\n\n`);
    expect(canvasAgentSession.getSnapshot().input).toBe(agentDraft(input));
    expect(mocks.invoke).not.toHaveBeenCalledWith("canvas_agent_chat", expect.anything());
  } finally {
    selection.removeAllRanges();
    bounds.mockRestore();
    if (previousRects) Object.defineProperty(Range.prototype, "getClientRects", previousRects);
    else Reflect.deleteProperty(Range.prototype, "getClientRects");
  }
});

it("highlights completed code blocks and preserves HTML-like code as text", async () => {
  const source = 'const html = "<img src=x onerror=alert(1)>";';
  const reply = { id: "reply", role: "assistant" as const, content: "```js\n" + source + "\n```",
    createdAt: "2026-11-20" };
  canvasAgentSession.update({ messages: [{ ...reply, pending: true }] });
  await act(async () => { render(<CanvasAgentPage />); });
  const body = screen.getByRole("log", { name: "Agent 对话" });
  expect(body.querySelector("pre > code")).toHaveTextContent(source);
  expect(body.querySelector(".hljs-keyword")).toBeNull();

  act(() => canvasAgentSession.update({ messages: [reply] }));
  await waitFor(() => expect(body.querySelector(".hljs-keyword")).toHaveTextContent("const"));
  expect(body.querySelector("pre > code")?.textContent).toBe(source + "\n");
  expect(body.querySelector("img")).toBeNull();
});

it("renders a completed Mermaid block and leaves its source accessible", async () => {
  const source = "flowchart TD\n  A --> B";
  const message = { id: "diagram", role: "assistant" as const, content: `\`\`\`mermaid\n${source}\n\`\`\``, createdAt: "2026-11-28" };
  const image = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20/%3E";
  mocks.renderMermaid.mockResolvedValueOnce(image);
  canvasAgentSession.update({ messages: [{ ...message, content: message.content.slice(0,-3), pending: true }] });
  await act(async () => { render(<MemoryRouter><CanvasAgentPage /></MemoryRouter>); });
  expect(mocks.renderMermaid).not.toHaveBeenCalled();
  act(() => canvasAgentSession.update({ messages: [{ ...message, pending: true }] }));
  expect(await screen.findByRole("img", { name: "Mermaid 图表" })).toHaveAttribute("src", image);
  expect(mocks.renderMermaid).toHaveBeenCalledWith(`${source}\n`, false);
  fireEvent.click(screen.getByRole("button", { name: "放大图表" }));
  const preview = await screen.findByRole("dialog", { name: "Mermaid 图表预览" });
  expect(within(preview).getByRole("img", { name: "Mermaid 图表" })).toHaveAttribute("src", image);
  fireEvent.click(within(preview).getByRole("button", { name: "缩小预览" }));
  expect(within(preview).getByText("75%")).toBeVisible();
  fireEvent.click(within(preview).getByRole("button", { name: "适应窗口" }));
  fireEvent.click(within(preview).getByRole("button", { name: "放大预览" }));
  expect(within(preview).getByText("125%")).toBeVisible();
  fireEvent.click(within(preview).getByRole("button", { name: "关闭图表" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Mermaid 图表预览" })).not.toBeInTheDocument());
  fireEvent.click(screen.getByText("查看 Mermaid 源码"));
  expect(screen.getByText("flowchart TD A --> B")).toBeVisible();

  mocks.renderMermaid.mockRejectedValueOnce(new Error("Invalid Mermaid syntax"));
  act(() => canvasAgentSession.update({ messages: [{ ...message, content: "```mermaid\ninvalid diagram\n```" }] }));
  expect(await screen.findByText("无法渲染 Mermaid 图表")).toBeVisible();
  expect(screen.getByText("invalid diagram")).toBeVisible();
});

it("offers recovery guidance during a silent turn while allowing it to continue", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  const startedAt = Date.now();
  canvasAgentSession.update({
    loading: true, canStop: true, provider: "opencode",
    messages: [{ id: "reply", role: "assistant", content: "", createdAt: "2026-11-20", pending: true }],
    progress: { startedAt, lastActivityAt: startedAt, steps: ["等待模型响应…"] },
  });
  try {
    await act(async () => { render(<CanvasAgentPage />); });
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText(/未收到更新/)).toBeVisible();
    expect(screen.getByRole("button", { name: "停止" })).toBeEnabled();
    expect(mocks.invoke).not.toHaveBeenCalledWith("stop_external_agent", expect.anything());

    act(() => canvasAgentSession.update({ progress: { startedAt, lastActivityAt: Date.now(), steps: ["模型正在推理…"] } }));
    expect(screen.queryByText(/未收到更新/)).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it("restores the failed prompt and opens model selection without sending it again", async () => {
  const createdAt = "2026-11-20";
  canvasAgentSession.update({
    provider: "opencode",
    details: {
      nativeSessionId: "ses_courses", terminalCommand: "opencode --session ses_courses",
      models: [
        { value: "opencode/flash-free", label: "Flash Free — OpenCode Long Context Model", group: { id: "opencode", label: "OpenCode Zen" } },
        { value: "deepseek/flash", label: "DeepSeek Flash", group: { id: "deepseek", label: "DeepSeek" } },
      ],
      model: "opencode/flash-free", effort: "high", efforts: [{ value: "high", label: "High" }, { value: "default", label: "Default" }],
    },
    messages: [
      { id: "question", role: "user", content: "我有哪些课程", createdAt },
      { id: "failure", role: "assistant", content: "OpenCode Zen 免费模型已达到用量限制。", error: true, createdAt },
    ],
  });
  await act(async () => { render(<CanvasAgentPage />); });
  const trigger = screen.getByRole("button", { name: "模型" });
  const input = screen.getByRole("textbox", { name: "消息" });
  fireEvent.click(screen.getByRole("button", { name: "换模型重试" }));

  expect(agentDraft(input)).toBe("我有哪些课程");
  expect(trigger).toHaveTextContent("Flash Free — OpenCode Long Context Model");
  expect(screen.getByRole("combobox", { name: "搜索模型" })).toHaveFocus();
  expect(screen.getByText("OpenCode Zen", { exact: true })).toBeVisible();
  expect(screen.getByRole("option", { name: "DeepSeek Flash" })).toBeVisible();
  fireEvent.change(screen.getByRole("combobox", { name: "搜索模型" }), { target: { value: "OpenCode Zen" } });
  expect(screen.getByRole("option", { name: /Flash Free/ })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("option", { name: "DeepSeek Flash" })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole("combobox", { name: "搜索模型" }), { key: "Escape" });

  const setOption = vi.spyOn(canvasAgentSession, "setOption").mockResolvedValue(undefined);
  try {
    fireEvent.click(await screen.findByRole("button", { name: "模型" }));
    const search = screen.getByRole("combobox", { name: "搜索模型" });
    fireEvent.change(search, { target: { value: "DeepSeek" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(setOption).toHaveBeenCalledWith("model", "deepseek/flash");
  } finally {
    setOption.mockRestore();
  }
  const effort = await screen.findByRole("combobox", { name: "推理档位" });
  expect(effort).toHaveTextContent("High");
  fireEvent.mouseDown(effort);
  const efforts = within(await screen.findByRole("listbox", { name: "" }));
  expect(efforts.getByRole("option", { name: "默认档位" })).not.toHaveAttribute("aria-disabled", "true");
  expect(efforts.queryByRole("option", { name: "Default" })).not.toBeInTheDocument();
  expect(mocks.invoke).not.toHaveBeenCalledWith("prompt_external_agent", expect.anything());
});

it("opens Agent settings from the draft chooser and keeps the draft", async () => {
  render(<MemoryRouter initialEntries={["/agent"]}>
    <Link to="/agent">返回 Agent</Link>
    <Routes><Route path="/agent" element={<CanvasAgentPage />} /><Route path="/settings" element={<div>设置内容</div>} /></Routes>
  </MemoryRouter>);
  enterAgentDraft(screen.getByRole("textbox", { name: "消息" }), "还未发送的草稿");
  const picker = await screen.findByRole("combobox", { name: "Agent" });
  await waitFor(() => expect(picker).not.toHaveAttribute("aria-disabled", "true"));
  fireEvent.mouseDown(picker);
  const settings = await screen.findByRole("option", { name: "配置更多 Agent" });
  expect(settings).toHaveAttribute("href", "/settings?section=ai");
  fireEvent.click(settings);
  expect(screen.getByText("设置内容")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "返回 Agent" }));
  expect(agentDraft(screen.getByRole("textbox", { name: "消息" }))).toBe("还未发送的草稿");
});

it("keeps a pending reply through Agent → settings → Agent and restores a draft", async () => {
  let finish!: (value: { text: string; references: [] }) => void;
  mocks.invoke.mockImplementation((command) => command === "canvas_agent_chat"
    ? new Promise((resolve) => { finish = resolve; })
    : Promise.resolve([]));
  render(<MemoryRouter initialEntries={["/agent"]}>
    <Link to="/settings">设置</Link><Link to="/agent">返回 Agent</Link>
    <Routes><Route path="/agent" element={<CanvasAgentPage />} /><Route path="/settings" element={<div>设置内容</div>} /></Routes>
  </MemoryRouter>);
  const input = () => screen.getByRole("textbox", { name: "消息" });
  enterAgentDraft(input(), "本周作业");
  await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  fireEvent.click(screen.getByRole("link", { name: "设置" }));
  expect(screen.getByText("设置内容")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "返回 Agent" }));
  expect(within(screen.getByRole("log")).getByText("本周作业")).toBeInTheDocument();
  expect(within(screen.getByRole("log")).getByRole("status")).toHaveTextContent("正在分析 Canvas 数据");
  expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  fireEvent.click(screen.getByRole("link", { name: "设置" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  await act(async () => finish({ text: "周五提交报告", references: [] }));
  fireEvent.click(screen.getByRole("link", { name: "返回 Agent" }));
  expect(screen.getByText("周五提交报告")).toBeInTheDocument();
  enterAgentDraft(input(), "草稿追问");
  fireEvent.click(screen.getByRole("link", { name: "设置" }));
  fireEvent.click(screen.getByRole("link", { name: "返回 Agent" }));
  expect(agentDraft(input())).toBe("草稿追问");
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")).toHaveLength(1);
});

it("keeps the message and attached sources when changing the Agent for a new conversation", async () => {
  mocks.disabledAgents = ["codex"];
  mocks.invoke.mockImplementation(async (command) => command === "list_external_agents" ? ["opencode", "codex"]
    : command === "start_external_agent" ? "local" : null);
  canvasAgentSession.update({ input: "总结这节课", draftReferences: [
    { id: "r-syllabus", label: "课程大纲", kind: "syllabus", courseId: 7 },
  ] });
  await act(async () => { render(<CanvasAgentPage />); });
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "Agent" }));
  expect(screen.queryByRole("option", { name: /^Codex\b/ })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("option", { name: "OpenCode" }));
  expect(agentDraft(screen.getByRole("textbox", { name: "消息" }))).toBe("总结这节课");
  expect(screen.getByRole("button", { name: "课程大纲" })).toBeVisible();
});

it("accepts a prompt during Agent startup and shows the connection in the reply", async () => {
  let finishConnection!: () => void;
  const connecting = new Promise<void>((resolve) => { finishConnection = resolve; });
  mocks.invoke.mockImplementation(async (command) => {
    if (command === "list_external_agents") return ["opencode"];
    if (command === "start_external_agent") return "local";
    if (command === "prepare_external_agent") {
      await connecting;
      return { nativeSessionId: "ses_connecting", terminalCommand: "", models: [], efforts: [], model: null, effort: null };
    }
    if (command === "prompt_external_agent") {
      return { text: "本周有两门课", references: [], activities: [], stopped: false, sessionEnded: false };
    }
    return null;
  });
  await act(async () => { render(<CanvasAgentPage />); });
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "Agent" }));
  fireEvent.click(await screen.findByRole("option", { name: "OpenCode" }));
  expect(await screen.findByRole("button", { name: "正在连接…" })).toBeDisabled();

  const input = screen.getByRole("textbox", { name: "消息" });
  enterAgentDraft(input, "本周有什么课？");
  expect(screen.getByRole("button", { name: "发送" })).toBeEnabled();
  fireEvent.keyDown(input, { key: "Enter" });
  const conversation = within(screen.getByRole("log"));
  expect(conversation.getByText("本周有什么课？")).toBeVisible();
  expect(conversation.getByRole("status")).toHaveTextContent("正在连接 OpenCode…");
  expect(mocks.invoke).not.toHaveBeenCalledWith("prompt_external_agent", expect.anything());

  await act(async () => finishConnection());
  expect(await conversation.findByText("本周有两门课")).toBeVisible();
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "start_external_agent")).toHaveLength(1);
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "prompt_external_agent")).toHaveLength(1);
});

it("continues an unsent conversation after visiting a different conversation", async () => {
  const source: AgentReference = { id: "r-syllabus", label: "课程大纲", kind: "syllabus", courseId: 7 };
  mocks.courses = [{ id: 8, name: "手动绑定的课程" }];
  mocks.invoke.mockImplementation(async (command) => command === "canvas_agent_chat"
    ? { text: "历史回复", references: [] } : command === "list_external_agents" ? [] : null);
  await canvasAgentSession.loadHistory();
  await canvasAgentSession.send("已有会话");
  await act(async () => { render(<CanvasAgentPage />); });

  const input = screen.getByRole("textbox", { name: "消息" });
  fireEvent.click(screen.getByRole("button", { name: "新会话" }));
  enterAgentDraft(input, "给新会话的消息");
  act(() => canvasAgentSession.addDraftReference(source));
  fireEvent.click(screen.getByRole("button", { name: "修改或取消绑定课程" }));
  const picker = within(screen.getByRole("dialog", { name: "设置会话课程" }));
  fireEvent.change(picker.getByRole("textbox", { name: "搜索课程或学期" }), { target: { value: "手动" } });
  fireEvent.click(picker.getByRole("button", { name: /手动绑定的课程/ }));
  fireEvent.click(await screen.findByRole("button", { name: "已有会话 · Canvas Agent" }));
  expect(agentDraft(input)).toBe("");
  expect(screen.queryByRole("button", { name: "课程大纲" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "绑定课程" })).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "继续草稿" }));
  expect(agentDraft(input)).toBe("给新会话的消息");
  expect(screen.getByRole("button", { name: "课程大纲" })).toBeVisible();
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "修改或取消绑定课程" })).toHaveTextContent("手动绑定的课程");
  expect(screen.getByRole("button", { name: "发送" })).toHaveTextContent("发送");
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  await waitFor(() => expect(canvasAgentSession.getSnapshot().conversations.find(({ title }) => title === "给新会话的消息"))
    .toMatchObject({ courseId: 8 }));
});

it("keeps archived chats searchable and readable, with undo and explicit restore", async () => {
  await data.invoke({ account: "Default", request: { op: "put", category: "history", collection: "canvas-agent", version: 1,
    key: "keep", value: { id: "keep", title: "期末笔记", provider: "canvas", updatedAt: "2026-11-28", messages: [] } } });
  render(<AppMessageProvider><CanvasAgentPage /></AppMessageProvider>);
  const row = { name: "期末笔记 · Canvas Agent" };
  const archive = { name: "归档会话 · 期末笔记" };
  fireEvent.click(await screen.findByRole("button", archive));
  expect(screen.queryByRole("button", row)).toBeNull();
  expect(canvasAgentSession.getSnapshot().currentId).toBeUndefined();
  fireEvent.click(await screen.findByRole("button", { name: "撤销" }));
  fireEvent.click(await screen.findByRole("button", archive));
  const search = screen.getByRole("searchbox", { name: "搜索会话或课程" });
  fireEvent.change(search, { target: { value: "期末" } });
  const found = await screen.findByRole("button", row);
  expect(found).toHaveAttribute("aria-description", "已归档");
  fireEvent.click(found);
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.queryByRole("button", row)).toBeNull();
  expect(canvasAgentSession.getSnapshot().currentId).toBe("keep");
  fireEvent.click(screen.getByRole("button", { name: "筛选会话类型" }));
  const archived = screen.getByRole("menuitemcheckbox", { name: /已归档/ });
  const active = screen.getByRole("menuitemcheckbox", { name: /活跃会话/ });
  fireEvent.click(archived);
  expect(active).toBeChecked();
  expect(archived).toBeChecked();
  fireEvent.click(active);
  expect(active).not.toBeChecked();
  fireEvent.keyDown(archived, { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "恢复会话 · 期末笔记" }));
  expect(screen.queryByRole("button", row)).toBeNull();
  expect(canvasAgentSession.getSnapshot().conversations[0].archived).toBe(false);
});

it("groups history by course and keeps the active chat open when its course is collapsed or changed", async () => {
  mocks.courses = [
    { id: 7, name: "旧学期课程", term: { id: 1, name: "2025-2026 春" } },
    { id: 8, name: "新学期课程", term: { id: 2, name: "2026-2027 秋" } },
  ];
  await Promise.all([["旧课程会话", 7], ["新课程会话", 8], ["无课程会话", undefined]].map(([title, courseId], n) => {
    const id = String(n);
    return data.invoke({ account: "Default", request: { op: "put", category: "history", collection: "canvas-agent", version: 1,
      key: id, value: { id, title, courseId, provider: "canvas", updatedAt: "2026-11-28", messages: [] } } });
  }));
  render(<CanvasAgentPage />);
  const chat = await screen.findByRole("button", { name: "旧课程会话 · Canvas Agent" });
  const history = within(screen.getByRole("complementary", { name: "会话历史" }));
  const oldCourse = history.getByRole("button", { name: "旧学期课程 · 2025-2026 春" });
  const unbound = history.getByRole("button", { name: "未绑定课程" });
  expect(history.getAllByRole("button", { expanded: true }).map((group) => group.getAttribute("aria-label")))
    .toEqual(["新学期课程 · 2026-2027 秋", "旧学期课程 · 2025-2026 春", "未绑定课程"]);
  expect(document.getElementById(oldCourse.getAttribute("aria-controls")!)).toContainElement(chat);
  fireEvent.click(chat);
  fireEvent.click(oldCourse);
  expect(oldCourse).toHaveAttribute("aria-expanded", "false");
  expect(chat).not.toBeVisible();
  expect(history.getByRole("button", { name: "新课程会话 · Canvas Agent" })).toBeVisible();
  expect(screen.getByRole("button", { name: "无课程会话 · Canvas Agent" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "旧课程会话" })).toBeVisible();
  fireEvent.click(oldCourse);
  expect(chat).toBeVisible();
  const bindingButton = screen.getByRole("button", { name: "修改或取消绑定课程" });
  act(() => bindingButton.focus());
  fireEvent.click(bindingButton);
  const courseDialog = within(screen.getByRole("dialog", { name: "设置会话课程" }));
  fireEvent.click(courseDialog.getByRole("button", { name: "解除课程绑定" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "绑定课程" })).toHaveFocus());
  const movedChat = await screen.findByRole("button", { name: "旧课程会话 · Canvas Agent" });
  expect(document.getElementById(unbound.getAttribute("aria-controls")!)).toContainElement(movedChat);
  await waitFor(() => expect(data.records.get('["Default","history","canvas-agent"]:0')?.value).toMatchObject({ courseId: null }));
});

it("attaches a Canvas reference with @ and opens the source selected by the assistant", async () => {
  const source: AgentReference = { id: "r-assignment", kind: "assignment", label: "课程报告", courseId: 7, assignmentId: 54 };
  const recording: AgentReference = { id: "ui-video-videoSpace:12", kind: "video", label: "第2周 周一 · 第1节", scope: { source: "videoSpace", id: 90 }, recordingKey: "videoSpace:12" };
  mocks.courses = [
    { id: 1, name: "其他课", course_code: "OTHER", term: { id: 21, name: "Spring 2026" } },
    { id: 7, name: "实验课", course_code: "LAB", teachers: [], term: { id: 20, name: "2025-2026 秋" } },
  ];
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === "list_video_space_courses") return [
      { id: 90, name: "实验课教学班", course_code: "LAB", term: { id: 1, name: "2025-2026-1" }, teachers: [] },
      { id: 91, name: "实验课", course_code: "LAB", term: { id: 2, name: "2026-2027-1" }, teachers: [] },
    ];
    if (command === "get_academic_calendar") return null;
    if (command === "get_video_space_videos" && args.teachingClassId === 90) return [{
      videoName: "实验课录像", courseBeginTime: "2025-09-15 08:00", courseEndTime: "2025-09-15 08:45",
      videoId: "12", source: "videoSpace", weekNumber: 2,
    }];
    if (command === "list_agent_references") {
      if (args.scope.source === "videoSpace" && args.scope.id === 90 && args.kind === "video") return [recording];
      return args.scope.id === 7 && args.kind === "assignment" ? [source] : [];
    }
    if (command === "canvas_agent_chat") return {
      text: "> 请查看[报告要求](#ref=r-assignment)。\n\n格式示例是 `[报告](#ref=r-assignment)`。", references: [source],
      artifacts: { update: { title: "实验课报告", courseId: 7 } },
    };
    return [];
  });
  render(<MemoryRouter initialEntries={["/agent"]}><CanvasAgentPage /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole("button", { name: "添加引用" })).toBeEnabled());
  const input = screen.getByRole("textbox", { name: "消息" });
  enterAgentDraft(input, "什么时候交 @");
  const picker = await screen.findByRole("dialog", { name: "添加 Canvas 引用" });
  const search = within(picker).getByRole("combobox", { name: "搜索课程" });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(mocks.invoke).not.toHaveBeenCalledWith("list_agent_references", expect.anything());
  expect(mocks.invoke).not.toHaveBeenCalledWith("list_video_space_courses");
  fireEvent.click(screen.getByRole("option", { name: "课堂录像" }));
  const videoPicker = within(await screen.findByRole("dialog", { name: "添加 Canvas 引用" }));
  const resource = videoPicker.getByRole("combobox", { name: "搜索课程资料" });
  await videoPicker.findByRole("option", { name: /第2周/ });
  fireEvent.keyDown(resource, { key: "Enter" });
  expect(canvasAgentSession.getSnapshot().draftReferences).toMatchObject([{ ...recording, canvasCourseId: 7 }]);
  fireEvent.click(screen.getByRole("button", { name: "添加引用" }));
  const nextPicker = within(await screen.findByRole("dialog", { name: "添加 Canvas 引用" }));
  fireEvent.click(await nextPicker.findByRole("option", { name: /实验课/ }));
  fireEvent.click(screen.getByRole("option", { name: "作业" }));
  fireEvent.change(screen.getByRole("combobox", { name: "搜索课程资料" }), { target: { value: "报告" } });
  fireEvent.click(await screen.findByRole("option", { name: "课程报告" }));
  expect(agentDraft(input)).toMatch(/什么时候交 .*第2周.*课程报告/);
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  const citation = await screen.findByRole("button", { name: "报告要求" });
  const payload = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
  expect(payload.messages[0].content).toContain('"teaching_class_id":90,"recording_key":"videoSpace:12"');
  expect(citation.closest("blockquote")).not.toBeNull();
  expect(screen.getByText("[报告](#ref=r-assignment)", { selector: "code" })).toBeVisible();
  fireEvent.click(citation);
  const panel = screen.getByRole("complementary", { name: "引用预览" });
  expect(within(panel).getByRole("link", { name: "在原页面打开" })).toHaveAttribute("href", "/assignments?id=7&assignmentId=54");
  await waitFor(() => expect(screen.getByRole("button", { name: "添加引用" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "添加引用" }));
  const courses = within(await screen.findByRole("dialog", { name: "添加 Canvas 引用" }));
  expect(courses.getByRole("option", { selected: true })).toHaveAccessibleName(/实验课/);
});

it("opens a workspace outline from the reply and resolves its timestamp against the conversation", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  try {
    const source: AgentReference = { id: "r-progress", kind: "video", label: "课堂进度",
      scope: { source: "videoSpace", id: 7 }, recordingKey: "videoSpace:10" };
    const file = { name: "大纲.md", directory: false, revision: "1", size: 100, modified: 0 };
    mocks.invoke.mockImplementation(async (command) => {
      if (command === "conversation_files") return [file];
      if (command === "conversation_file_bytes") return new TextEncoder().encode("[学期教学进度表](#ref=r-progress&timeMs=444000)").buffer;
      if (command === "get_agent_reference_video") return new Promise(() => {});
      return [];
    });
    await canvasAgentSession.loadHistory();
    canvasAgentSession.setDraftCourse(7);
    canvasAgentSession.update({ messages: [{
      id: "reply", role: "assistant", createdAt: "2026-11-21", references: [source],
      content: "已保存 `大纲.md`。另一个路径 `../大纲.md` 不在此工作区。",
    }] });
    render(<MemoryRouter><CanvasAgentPage /></MemoryRouter>);
    const open = await screen.findByRole("button", { name: "大纲.md" });
    expect(screen.queryByRole("button", { name: "../大纲.md" })).not.toBeInTheDocument();
    fireEvent.click(open);
    expect(mocks.invoke).toHaveBeenCalledWith("conversation_file_bytes", expect.objectContaining({
      name: "大纲.md", workspace: expect.objectContaining({ workspaceCourseId: 7 }),
    }));
    fireEvent.click(await screen.findByRole("button", { name: "学期教学进度表" }, { timeout: 5000 }));
    expect(await screen.findByRole("progressbar", { name: "正在读取录像" })).toBeVisible();
    expect(screen.getByTitle("00:07:24")).toBeVisible();
    expect(mocks.invoke).toHaveBeenCalledWith("get_agent_reference_video", { scope: source.scope, recordingKey: source.recordingKey });
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("switches back to the same recording window for a second timestamp and keeps the other window", async () => {
  mocks.courses = [{ id: 7, name: "用于核对侧栏标签的示例课程", course_code: "DEMO207" }];
  const source: AgentReference = { id: "r-recording", kind: "video", label: "用于核对侧栏标签的示例课程 · 第二堂课", scope: { source: "canvas", id: 7 }, recordingKey: "canvas:10" };
  const assignment: AgentReference = { id: "r-assignment", kind: "assignment", label: "课程报告", courseId: 7, assignmentId: 54 };
  mocks.invoke.mockImplementation((command) => command === "get_agent_reference_video" ? new Promise(() => {}) : Promise.resolve([]));
  canvasAgentSession.update({ messages: [{
    id: "reply", role: "assistant", createdAt: "2026-11-21", references: [source, assignment],
    content: "[00:12](#ref=r-recording&timeMs=12540) [报告](#ref=r-assignment) [25:35](#ref=r-recording&timeMs=1535670)",
  }] });
  await act(async () => { render(<MemoryRouter><CanvasAgentPage /></MemoryRouter>); });
  fireEvent.click(screen.getByRole("button", { name: "00:12" }));
  const sidebar = within(screen.getByRole("complementary", { name: "引用预览" }));
  expect(sidebar.getByRole("link")).toHaveAttribute("href", "/video?courseId=7&recording=canvas%3A10&timeMs=12540");
  fireEvent.click(screen.getByRole("button", { name: "报告" }));
  expect(sidebar.getByRole("tab", { name: "课程报告", selected: true })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "25:35" }));
  expect(sidebar.getAllByRole("tab")).toHaveLength(2);
  expect(sidebar.getByRole("tab", { name: "DEMO207 · 第二堂课", selected: true })).toHaveAttribute("title", source.label);
  expect(sidebar.getByTitle("00:25:35.670")).toBeVisible();
  expect(sidebar.getByRole("link")).toHaveAttribute("href", "/video?courseId=7&recording=canvas%3A10&timeMs=1535670");
  expect(mocks.invoke.mock.calls.filter(([command]) => command === "get_agent_reference_video")).toHaveLength(1);
  fireEvent.click(sidebar.getByRole("button", { name: "收起引用侧栏" }));
  expect(screen.queryByRole("complementary", { name: "引用预览" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "引用窗口" }));
  fireEvent.click(sidebar.getByRole("button", { name: "关闭 课程报告" }));
  expect(sidebar.getByRole("tab", { name: "DEMO207 · 第二堂课", selected: true })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "报告" }));
  fireEvent.click(screen.getByRole("button", { name: "25:35" }));
  fireEvent.click(sidebar.getByRole("button", { name: `关闭 ${source.label}` }));
  expect(sidebar.getByRole("tab", { name: "课程报告", selected: true })).toBeInTheDocument();
});

it("confirms conversation changes requested after the first turn", async () => {
  mocks.courses = [{ id: 7, name: "实验课" }];
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command !== "canvas_agent_chat") return [];
    if (args.messages.length === 1) return { text: "结果如下", references: [], artifacts: {
      update: { title: "课程对比", courseId: 7 },
    } };
    return { text: "请确认修改", references: [], artifacts: { update: { title: "课程笔记", unbindCourse: true } } };
  });
  render(<MemoryRouter><CanvasAgentPage /></MemoryRouter>);
  const input = await screen.findByRole("textbox", { name: "消息" });
  const send = async (prompt: string) => {
    enterAgentDraft(input, prompt);
    const button = screen.getByRole("button", { name: "发送" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
  };
  await send("做一个课程对比");
  expect(await screen.findByRole("heading", { name: "课程对比" })).toBeVisible();
  await send("把会话改名为课程笔记，并取消课程绑定");
  const confirm = await screen.findByRole("button", { name: "应用更改" });
  expect(screen.getByRole("heading", { name: "课程对比" })).toBeVisible();
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  expect(await screen.findByRole("heading", { name: "课程笔记" })).toBeVisible();
  expect(canvasAgentSession.getSnapshot().conversations[0].courseId).toBeNull();
});

it("changes a Canvas Agent conversation's model without replacing its history", async () => {
  mocks.models = [
    { name: "主配置", model: "primary-model", key: "example", base_url: "https://first.example" },
    { name: "第二配置", model: "secondary-model", key: "example", base_url: "https://second.example" },
  ];
  mocks.invoke.mockImplementation(async (command) => command === "canvas_agent_chat"
    ? { text: "我的回答", references: [] } : []);
  const workspace = () => <MemoryRouter><CanvasAgentPage /></MemoryRouter>;
  render(workspace());
  await waitFor(() => expect(screen.getByRole("combobox", { name: "模型" })).toBeEnabled());
  expect(screen.getByRole("combobox", { name: "Agent" })).toBeEnabled();
  await act(() => canvasAgentSession.send("第一问"));
  const id = canvasAgentSession.getSnapshot().currentId!;
  expect(screen.queryByRole("combobox", { name: "Agent" })).not.toBeInTheDocument();
  await act(() => canvasAgentSession.changeProvider("opencode"));
  expect(canvasAgentSession.getSnapshot()).toMatchObject({ currentId: id, provider: "canvas" });
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "模型" }));
  fireEvent.click(await screen.findByRole("option", { name: /secondary-model/ }));
  await act(() => canvasAgentSession.send("第二问"));
  const [, followup] = mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat");
  expect(followup[1]).toEqual(expect.objectContaining({ modelProfile: "第二配置", messages: [
    { role: "user", content: "第一问" }, { role: "assistant", content: "我的回答" }, { role: "user", content: "第二问" },
  ] }));
  cleanup();
  canvasAgentSession.reset();
  render(workspace());
  await act(async () => {
    await canvasAgentSession.loadHistory();
    await canvasAgentSession.selectConversation(id);
  });
  expect(screen.getByRole("combobox", { name: "模型" })).toHaveTextContent("secondary-model");
});
