import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAISession } from "./ai_session_store";
import { CanvasAgentSession } from "./canvas_agent_session";
import type { AgentEvent } from "./canvas_agent_session";
import type { CanvasAgentActivity } from "./model";
import { createDataMock } from "../test/app_data_mock";
import { conversationReference } from "./agent_references";
import type { AgentReference } from "./agent_references";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), files: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: Parameters<typeof dataMock.invoke>[0]) => {
    if (command === "app_data") return dataMock.invoke(args);
    if (command === "read_account_info") return Promise.resolve({ current_account: "Default" });
    if (command === "conversation_files") return mocks.files(args);
    return mocks.invoke(command, args);
  },
  Channel: class { onmessage = () => {}; },
}));
const dataMock = createDataMock();

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => { vi.resetAllMocks(); dataMock.reset(); localStorage.clear(); });
afterEach(cleanup);

describe("Canvas Agent lifetime", () => {
  it("isolates course drafts and leaves an existing chat untouched until an explicit question", async () => {
    const session = new CanvasAgentSession();
    const file: AgentReference = { id: "doc", kind: "file", fileId: 21, courseId: 10, page: 12, label: "讲义.pdf" };
    const first = { courseId: 10, references: [file] };
    await session.openPageContext(first);
    expect(session.getSnapshot()).toMatchObject({ draftCourseId: 10, draftReferences: [file] });
    session.update({ input: "原稿" });
    const second = { courseId: 22, note: "当前文件夹 课堂资料" };
    await session.openPageContext(second);
    expect(session.getSnapshot()).toMatchObject({ draftCourseId: 22, input: "", draftReferences: [], pageNote: second.note });
    session.update({ input: "另一个问题" });
    await session.openPageContext(first);
    expect(session.getSnapshot()).toMatchObject({ draftCourseId: 10, input: "原稿", draftReferences: [file], pageNote: undefined });
    mocks.invoke.mockResolvedValue({ text: "回答", references: [] });
    await session.send("原稿");
    const call = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
    expect(call.messages[0].content).toContain('"page":12');
    const id = session.getSnapshot().currentId;
    expect(id).toBeTruthy();
    await session.openPageContext(first);
    expect(session.getSnapshot()).toMatchObject({ currentId: id, draftReferences: [] });
    await session.openPageContext(first, true);
    expect(session.getSnapshot().draftReferences).toEqual([file]);
    await session.openPageContext(second);
    expect(session.getSnapshot()).toMatchObject({ draftCourseId: 22, input: "另一个问题", pageNote: second.note });
    await session.send("另一个问题");
    expect(session.getSnapshot().messages[0].content).toContain(second.note);
    expect(session.getSnapshot().pageNote).toBeUndefined();
    session.reset();
  });

  it("captures the playhead on first input and follows again after a successful reply", async () => {
    const session = new CanvasAgentSession();
    const recording = { id: "r", kind: "video", label: "课堂录像", scope: { source: "canvas", id: 10 }, recordingKey: "canvas:1" } as const;
    let timeMs = 1000;
    const read = () => ({ courseId: 10, references: [{ ...recording, timeMs }] });
    await session.openPageContext(read());
    const disconnect = session.connectPage(read);
    timeMs = 125125;
    session.update({ input: "这里" });
    timeMs = 132000;
    session.update({ input: "这里为什么" });
    session.refreshPage();
    expect(session.getSnapshot().draftReferences[0]).toMatchObject({ timeMs: 125125 });
    mocks.invoke.mockResolvedValue({ text: "回答", references: [] });
    await session.send("这里为什么");
    const chat = session.getSnapshot();
    expect(chat.messages[0].references?.[0]).toMatchObject({ timeMs: 125125 });
    expect(chat.draftReferences[0]).toMatchObject({ timeMs: 132000 });
    disconnect();
    session.connectPage(() => ({ courseId: 11, note: "另一门课" }));
    session.refreshPage();
    expect(session.getSnapshot()).toMatchObject({ draftReferences: [], pageNote: undefined });
    await session.selectConversation(chat.currentId!);
    session.connectPage(read);
    session.refreshPage();
    expect(session.getSnapshot().draftReferences).toHaveLength(0);
    session.reset();
  });

  it("follows an empty draft across courses, but respects pins and removals", async () => {
    const session = new CanvasAgentSession();
    let courseId = 10;
    let page = 1;
    const read = () => ({ courseId, references: [{ id: "doc", kind: "file" as const, fileId: courseId, courseId, page, label: "讲义" }] });
    await session.openPageContext(read());
    session.connectPage(read);
    session.update({ input: "问题" });
    page = 12;
    courseId = 11;
    session.refreshPage();
    expect(session.getSnapshot()).toMatchObject({ draftCourseId: 10, draftReferences: [{ page: 1 }] });
    session.update({ input: "" });
    expect(session.getSnapshot()).toMatchObject({ draftCourseId: 11, draftReferences: [{ page: 12 }] });
    page = 15;
    session.pinPage();
    page = 16;
    session.refreshPage();
    expect(session.getSnapshot().draftReferences[0]).toMatchObject({ page: 15 });
    session.removeDraftReference("doc");
    session.update({ input: "新问题" });
    session.update({ input: "" });
    session.refreshPage();
    expect(session.getSnapshot().draftReferences).toHaveLength(0);
    session.reset();
  });

  it("honors an explicitly unbound draft when a page supplies a course", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    session.setDraftCourse(null);
    await session.openPageContext({ courseId: 10 });
    expect(session.getSnapshot().draftCourseId).toBeNull();
    session.reset();
  });

  it("keeps per-reply workspace paths without saving file contents or attaching them to later requests", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    const file = { name: "a.md", revision: "before", sample: "private text", directory: false };
    const edited = { ...file, revision: "after" };
    const created = { ...file, name: "week/a.md" };
    mocks.files.mockResolvedValueOnce([file]).mockResolvedValue([edited, created]);
    mocks.invoke.mockResolvedValue({ text: "完成", references: [] });
    await session.send("整理笔记");
    await session.send("继续");
    const messages = session.getSnapshot().messages;
    expect(messages[1].workspaceChanges).toEqual([
      { kind: "修改", name: "a.md" }, { kind: "新增", name: "week/a.md" },
    ]);
    expect(messages[3].workspaceChanges).toBeUndefined();
    expect(JSON.stringify(mocks.invoke.mock.calls)).not.toMatch(/private text|week\/a.md/);
  });

  it("runs queued messages on their source session and branches only through the chosen reply", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    const first = deferred<{ text: string; references: [] }>();
    mocks.invoke.mockResolvedValue({ text: "第二答", references: [] }).mockReturnValueOnce(first.promise);
    const turn = session.send("第一问");
    const id = session.getSnapshot().currentId!;
    session.update({ input: "第二问" });
    session.enqueue();
    session.newConversation();
    session.update({ input: "独立草稿" });
    expect(session.getSnapshot().jobs[0]).toMatchObject({ id, queued: 1 });
    first.resolve({ text: "第一答", references: [] });
    await turn;
    await vi.waitFor(() => expect(session.getSnapshot().jobs).toHaveLength(0));
    expect(session.getSnapshot().input).toBe("独立草稿");
    await session.selectConversation(id);
    expect(session.getSnapshot().messages.map(m => m.content)).toEqual(["第一问", "第一答", "第二问", "第二答"]);
    const through = session.getSnapshot().messages[1].id;
    session.branch(through, false);
    expect(session.getSnapshot().draftReferences[0]).toMatchObject({ conversationId: id, throughMessageId: through });
    await session.send("换个思路");
    expect(mocks.invoke.mock.calls[mocks.invoke.mock.calls.length - 1][1].historyAccess).toEqual(expect.objectContaining({
      references: [expect.objectContaining({ throughMessageId: through })],
    }));
  });

  it("holds queued follow-ups on error and clears the waiting indicator", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    const first = deferred<never>();
    mocks.invoke.mockReturnValue(first.promise);
    const turn = session.send("运行");
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledOnce());
    mocks.invoke.mock.calls[0][1].onEvent.onmessage({ type: "interaction", id: "approval", approval: true });
    expect(session.getSnapshot().jobs[0].waiting).toBe("等待授权");
    session.update({ input: "继续" });
    session.enqueue();
    first.reject(new Error("断线"));
    await turn;
    expect(session.getSnapshot()).toMatchObject({ input: "继续", jobs: [], queue: [] });
    expect(mocks.invoke).toHaveBeenCalledOnce();
  });

  it("binds external corrections to the selected recording, including follow-up messages", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    session.update({ input: "无关草稿" });
    mocks.invoke.mockImplementation(async command => {
      if (command === "start_external_agent") return "test";
      if (command === "prepare_external_agent") return { nativeSessionId: "test", models: [], efforts: [] };
      if (command === "prompt_external_agent") return { text: "已处理", references: [], activities: [], stopped: false };
    });
    const ref = { kind: "video", id: "v", label: "第一讲", recordingKey: "canvas:1", scope: { source: "canvas", id: 42 } } as const;
    const id = await session.proofreadWithAgent("codex", ref, "精校", "Default");
    await vi.waitFor(() => expect(session.getSnapshot().jobs).toHaveLength(0));
    expect(session.getSnapshot().input).toBe("无关草稿");
    await session.selectConversation(id);
    await session.send("请核对术语");
    const prompts = mocks.invoke.mock.calls.filter(([name]) => name === "prompt_external_agent");
    expect(prompts).toHaveLength(2);
    for (const [, args] of prompts) {
      expect(args.proofreadTarget).toMatchObject({ scope: ref.scope, recordingKey: ref.recordingKey });
      expect(args.workspace.workspaceCourseId).toBe(42);
    }
  });

  it("retains archived conversations across reloads until a new turn is sent", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    mocks.invoke.mockResolvedValue({ text: "回答", references: [] });
    await session.send("第一问");
    const original = session.getSnapshot().conversations[0];
    expect(await session.setArchived(original.id, true)).toBe(true);
    const reopened = new CanvasAgentSession();
    await reopened.loadHistory();
    await reopened.selectConversation(original.id, { sidebar: true });
    await reopened.markRead(original.id);
    await reopened.send(" ");
    expect(reopened.getSnapshot().conversations[0]).toMatchObject({
      archived: true, updatedAt: original.updatedAt, messages: original.messages,
    });
    await reopened.send("继续");
    const restored = new CanvasAgentSession();
    await restored.loadHistory();
    expect(restored.getSnapshot().conversations).toMatchObject([{ id: original.id, archived: false }]);
    expect(restored.getSnapshot().conversations[0].messages.map(m => m.content)).toEqual(["第一问", "回答", "继续", "回答"]);
  });

  it("keeps proofreading in the background and restores the recording for follow-ups", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    session.update({ input: "待发送的草稿" });
    const ref: AgentReference = { kind: "video", id: "video-1", recordingKey: "canvas:1",
      scope: { source: "canvas", id: 42 }, label: "课堂录像" };
    const task = await session.beginProofread("turn", ref.recordingKey, ref, "第一节", "Default");
    const tool = { id: "slides", name: "read_slides", label: "查阅本节幻灯片", input: {},
      durationMs: null, resultCount: null, failure: null };
    task.event({ type: "status", text: "正在分析字幕" });
    task.event({ type: "tool", tool: { ...tool, status: "running" } });
    expect(session.getSnapshot()).toMatchObject({ runningIds: ["turn"], input: "待发送的草稿" });
    expect(await session.setArchived("turn", true)).toBe(false);
    await session.selectConversation("turn", { sidebar: true });
    expect(session.getSnapshot()).toMatchObject({ loading: true, canStop: true });
    expect(session.getSnapshot().messages[1].activities).toMatchObject([{ kind: "tool", status: "running" }]);
    task.event({ type: "tool", tool: { ...tool, status: "completed", durationMs: 900, resultCount: 2 } });
    task.event({ type: "reasoning", id: "proofread-basis", text: "讲义采用 FFT。" });
    await task.finish("修改 2 句", "success");
    const reopened = new CanvasAgentSession();
    await reopened.loadHistory();
    const { updatedAt, unread } = reopened.getSnapshot().conversations[0];
    expect(unread).toBe(true);
    await reopened.markRead("turn");
    const restored = new CanvasAgentSession();
    await restored.loadHistory();
    expect(restored.getSnapshot().conversations[0]).toMatchObject({ updatedAt, unread: false });
    await reopened.selectConversation("turn");
    expect(reopened.getSnapshot().messages[1].activities).toMatchObject([
      { kind: "tool", status: "completed", durationMs: 900, resultCount: 2 },
      { kind: "reasoning", text: "讲义采用 FFT。" },
    ]);
    mocks.invoke.mockImplementation(async command => command === "canvas_agent_chat" ? { text: "修订说明", references: [] } : null);
    await reopened.send("为什么这样改？");
    expect(mocks.invoke).toHaveBeenCalledWith("canvas_agent_chat", expect.objectContaining({
      messages: [expect.objectContaining({ content: expect.stringContaining(ref.recordingKey) }),
        expect.objectContaining({ content: "修改 2 句" }), expect.objectContaining({ content: "为什么这样改？" })],
    }));
    const onUpdate = vi.fn();
    const unsubscribe = reopened.subscribeSubtitles(onUpdate);
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command !== "canvas_agent_chat") return null;
      expect(args.proofreadTarget).toMatchObject({ recordingKey: ref.recordingKey, scope: ref.scope });
      args.onEvent.onmessage({ type: "subtitle_update", key: "canvas:other" });
      args.onEvent.onmessage({ type: "subtitle_update", key: ref.recordingKey, track: { srt: "FFT" } });
      return { text: "修改 1 句", references: [] };
    });
    await reopened.send("保留 FFT");
    expect(onUpdate).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(reopened.getSnapshot().conversations).toMatchObject([{ id: "turn", proofreadKey: "canvas:1", courseId: 42 }]);
    expect(reopened.getSnapshot().messages.map(item => item.content)).toEqual([
      expect.any(String), "修改 2 句", "为什么这样改？", "修订说明", expect.stringContaining("保留 FFT"), "修改 1 句",
    ]);
  });

  it("routes stop to the active subtitle request and drops late completion after reset", async () => {
    const session = new CanvasAgentSession();
    const ref: AgentReference = { kind: "video", id: "video-1", recordingKey: "canvas:1",
      scope: { source: "canvas", id: 42 }, label: "课堂录像" };
    const task = await session.beginProofread("turn", ref.recordingKey, ref, "第一节");
    await session.selectConversation("turn");
    await session.stop();
    expect(mocks.invoke).toHaveBeenCalledWith("stop_canvas_agent", { requestId: "turn" });
    session.reset();
    await task.finish("精校已取消", "cancelled");
    await session.loadHistory();
    expect(session.getSnapshot().conversations).toHaveLength(0);
  });

  it("keeps saved Canvas history and supported preferences when an external Agent is retired", async () => {
    const collection = "canvas-agent";
    const put = (category: "history" | "state", key: string, value: unknown) =>
      dataMock.invoke({ account: "Default", request: { op: "put", category, collection, key, version: 1, value } });
    const updatedAt = "2026-10-08T00:00:00Z";
    const providers = ["canvas", "codex", "codex-acp", "pi", "antigravity", "qoder"];
    await Promise.all(providers.map((provider) => put("history", provider, {
      id: provider, title: provider, provider, updatedAt,
      messages: [{ role: "user", id: "question", content: "上节课学了什么？", createdAt: updatedAt }],
    })));
    const codexOptions = { model: "gpt-other", effort: "high" };
    await put("state", "selection", {
      provider: "qoder",
      options: { codex: codexOptions, "codex-acp": { model: "old", effort: null }, pi: null, antigravity: null, qoder: null },
    });

    const session = new CanvasAgentSession();
    await session.loadHistory();
    expect(session.getSnapshot()).toMatchObject({ provider: "canvas", historyError: undefined, preferencesError: undefined });
    expect(session.getSnapshot().conversations.map(({ id }) => id)).toEqual(["canvas", "codex"]);
    await session.selectConversation("canvas");
    expect(session.getSnapshot().messages[0]?.content).toBe("上节课学了什么？");
    for (const provider of providers) {
      expect(dataMock.records.get(`["Default","history","canvas-agent"]:${provider}`)?.value).toMatchObject({ provider });
    }

    session.newConversation();
    await session.changeProvider("codex");
    expect(dataMock.records.get('["Default","state","canvas-agent"]:selection')?.value)
      .toEqual({ provider: "codex", options: { codex: codexOptions } });
  });

  it("restores the last Agent and the model and effort chosen for each Agent after reopening", async () => {
    const session = new CanvasAgentSession();
    const catalogs = {
      opencode: { model: "opencode/default", chosen: "opencode/other" },
      codex: { model: "gpt-default", chosen: "gpt-other" },
    };
    type TestProvider = keyof typeof catalogs;
    const prepared = (provider: TestProvider) => ({
      nativeSessionId: provider, terminalCommand: "",
      models: [catalogs[provider].model, catalogs[provider].chosen].map((value) => ({ value, label: value })),
      efforts: ["low", "high"].map((value) => ({ value, label: value })),
      model: catalogs[provider].model, effort: "low",
    });
    const connected = new Map<string, ReturnType<typeof prepared>>();
    mocks.invoke.mockImplementation(async (command, args) => {
      const provider = (args?.provider ?? args?.id) as TestProvider;
      if (command === "start_external_agent") return provider;
      if (command === "prepare_external_agent") {
        const details = prepared(provider);
        connected.set(provider, details);
        return details;
      }
      if (command === "set_external_agent_option") {
        const details = { ...connected.get(provider)!, [args.kind]: args.value };
        connected.set(provider, details);
        return details;
      }
      return null;
    });
    await session.loadHistory();
    await session.changeProvider("codex");
    await session.prepare();
    await session.setOption("model", catalogs.codex.chosen);
    await session.changeProvider("opencode");
    await session.prepare();
    await session.setOption("model", catalogs.opencode.chosen);
    await session.setOption("effort", "high");
    session.reset();

    const reopened = new CanvasAgentSession();
    await reopened.loadHistory();
    expect(reopened.getSnapshot().provider).toBe("opencode");
    await reopened.prepare();
    expect(reopened.getSnapshot().details).toMatchObject({ model: catalogs.opencode.chosen, effort: "high" });
    await reopened.changeProvider("codex");
    await reopened.prepare();
    expect(reopened.getSnapshot().details).toMatchObject({ model: catalogs.codex.chosen, effort: "low" });
  });

  it("keeps a sidebar attachment and a running turn on their conversation while the main page switches chats", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    const reply = deferred<{ text: string; references: [] }>();
    mocks.invoke.mockImplementation((command: string) => command === "canvas_agent_chat" ? reply.promise : Promise.resolve(null));
    session.newConversation("canvas", { sidebar: true });
    const sending = session.send("第一问");
    const chatId = session.getSnapshot().currentId;
    session.newConversation();
    session.update({ input: "另一个会话的草稿" });
    const reference: AgentReference = { id: "file", kind: "file", label: "作业.pdf", courseId: 10, fileId: 12 };
    session.openSidebar(reference);
    session.openSidebar({ ...reference, id: "duplicate" });
    expect(session.getSnapshot()).toMatchObject({ currentId: chatId, loading: true, draftReferences: [reference] });

    session.newConversation();
    reply.resolve({ text: "第一答", references: [] });
    await sending;
    expect(session.getSnapshot()).toMatchObject({ currentId: undefined, messages: [], draftReferences: [], input: "另一个会话的草稿" });
    session.openSidebar();
    expect(session.getSnapshot()).toMatchObject({ currentId: chatId, draftReferences: [reference], loading: false });
    expect(session.getSnapshot().messages[1]?.content).toBe("第一答");
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")).toHaveLength(1);
  });

  it.each(["", "已经收到的部分回复"])("stops the active Canvas turn and continues the same chat with reply %j", async (partial) => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    const reply = deferred<{ text: string; references: []; stopped: boolean }>();
    mocks.invoke.mockImplementation((command, args) => {
      if (command === "stop_canvas_agent") {
        reply.resolve({ text: partial, references: [], stopped: true });
        return Promise.resolve();
      }
      args.onEvent.onmessage({ type: "ready" });
      if (partial) args.onEvent.onmessage({ type: "text", text: partial });
      return reply.promise;
    });

    const sending = session.send("第一问");
    await vi.waitFor(() => expect(session.getSnapshot().canStop).toBe(true));
    const first = session.getSnapshot();
    await session.stop();
    await sending;
    expect(mocks.invoke).toHaveBeenCalledWith("stop_canvas_agent", { requestId: first.messages[1].id });
    expect(session.getSnapshot()).toMatchObject({ currentId: first.currentId, canStop: false, loading: false });
    expect(session.getSnapshot().messages[1]).toMatchObject({ content: partial, stopped: true, stopSource: "app" });

    mocks.invoke.mockResolvedValue({ text: "继续回答", references: [], stopped: false });
    await session.send("第二问");
    const [, next] = mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat");
    expect(next[1].messages).toEqual([
      { role: "user", content: "第一问" }, ...(partial ? [{ role: "assistant", content: partial }] : []),
      { role: "user", content: "第二问" },
    ]);
    expect(next[1].requestId).not.toBe(first.messages[1].id);
  });

  it("retains pending, completed messages and draft across unmount, and sends history only once", async () => {
    const session = new CanvasAgentSession();
    const reply = deferred<{ text: string; references: [] }>(); mocks.invoke.mockReturnValue(reply.promise);
    const view = renderHook(() => useAISession(session));
    let sending!: Promise<void>;
    act(() => { session.update({ input: "快捷提问前的草稿" }); sending = session.send("第一问"); });
    view.unmount();
    await session.send("重复发送");
    const returned = renderHook(() => useAISession(session));
    expect(returned.result.current.loading).toBe(true);
    expect(returned.result.current.messages[0].content).toBe("第一问");
    expect(returned.result.current.input).toBe("快捷提问前的草稿");
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledOnce());
    await act(async () => { reply.resolve({ text: "第一答", references: [] }); await sending; });
    act(() => session.update({ input: "未发送草稿" }));
    returned.unmount();
    const again = renderHook(() => useAISession(session));
    expect(again.result.current).toMatchObject({ loading: false, input: "未发送草稿" });
    mocks.invoke.mockResolvedValue({ text: "第二答", references: [] });
    await act(() => session.send("第二问"));
    const chats = mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat");
    expect(chats[1][1].messages).toEqual([
      { role: "user", content: "第一问" }, { role: "assistant", content: "第一答" }, { role: "user", content: "第二问" },
    ]);
  });

  it("replaces only the last Canvas turn when editing and retains its references and the unsent draft", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    mocks.invoke.mockResolvedValueOnce({ text: "第一答", references: [] });
    await session.send("第一问");
    const reference: AgentReference = { id: "file", kind: "file", label: "作业.pdf", courseId: 10, fileId: 12 };
    session.update({ draftReferences: [reference] });
    mocks.invoke.mockResolvedValueOnce({ text: "旧回答", references: [] });
    await session.send("旧提问");
    const { messages, currentId } = session.getSnapshot();
    session.update({ input: "未发送草稿" });
    mocks.invoke.mockResolvedValueOnce({ text: "新回答", references: [] });
    await session.send("新提问", false, messages[2].id);
    const snapshot = session.getSnapshot();
    expect(snapshot).toMatchObject({ currentId, input: "未发送草稿", messages: [
      messages[0], messages[1], { content: "新提问", references: [reference] }, { content: "新回答" },
    ] });
    const call = mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")[2][1];
    expect(call.messages).toEqual([
      { role: "user", content: "第一问" }, { role: "assistant", content: "第一答" },
      { role: "user", content: expect.stringContaining("新提问") },
    ]);
    expect(call.messages[2].content).toContain("作业.pdf");
    expect(call.messages[2].content).not.toContain("旧提问");
    await session.send("过期编辑", false, messages[2].id);
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")).toHaveLength(3);
    const reopened = new CanvasAgentSession();
    await reopened.loadHistory();
    await reopened.selectConversation(currentId!);
    expect(reopened.getSnapshot().messages).toEqual(snapshot.messages);
  });

  it("uses first-turn metadata from the same reply without overwriting a manual title", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    const reference: AgentReference = { id: "r-syllabus", label: "课程大纲", kind: "syllabus", courseId: 27 };
    const text = "[课程大纲](#ref=r-syllabus)";
    const answer = { text, references: [reference], artifacts: { update: { title: "课堂内容回顾", courseId: 27 } } };
    const response = deferred<typeof answer>();
    mocks.invoke.mockReturnValue(response.promise);
    const sending = session.send("请帮我回顾上周讲过的内容");
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("canvas_agent_chat", expect.anything()));
    const { id } = session.getSnapshot().conversations[0];
    await session.renameConversation(id, "上周笔记");
    response.resolve(answer);
    await sending;
    expect(session.getSnapshot().conversations[0]).toMatchObject({ title: "上周笔记", courseId: 27 });
    await session.send("它有哪些作业");
    const calls = mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat");
    expect(calls).toHaveLength(2);
    const { messages } = session.getSnapshot();
    expect(messages[messages.length - 1].conversationUpdate).toEqual(answer.artifacts.update);
    const reopened = new CanvasAgentSession();
    await reopened.loadHistory();
    expect(reopened.getSnapshot().conversations[0]).toMatchObject({
      id, title: "上周笔记", courseId: 27,
      messages: expect.arrayContaining([expect.objectContaining({ role: "assistant", content: text })]),
    });
  });

  it("keeps the first prompt as the title when automatic titles are off and still accepts a course", async () => {
    const session = new CanvasAgentSession();
    const update = { title: "绪论复习", courseId: 27 };
    mocks.invoke.mockImplementation(async (command) => {
      if (command === "start_external_agent") return "external";
      if (command === "prepare_external_agent") return {
        nativeSessionId: "ses_title", terminalCommand: "", models: [], model: null, efforts: [], effort: null,
      };
      if (command === "prompt_external_agent") return {
        text: "第一答", references: [], activities: [], stopped: false, sessionEnded: false, artifacts: { update },
      };
    });
    await session.loadHistory();
    session.newConversation("opencode");
    await session.send("总结绪论", false);
    expect(mocks.invoke).toHaveBeenCalledWith("prompt_external_agent", expect.objectContaining({
      initialMetadata: { title: false, course: true },
    }));
    expect(session.getSnapshot().conversations[0]).toMatchObject({ title: "总结绪论", courseId: 27 });
    expect(session.getSnapshot().messages[1].conversationUpdate).toBeUndefined();
  });

  it("switches a preconnected CLI to the selected course at first send and resumes its original project after reclassification", async () => {
    const session = new CanvasAgentSession();
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_external_agent") return args.workspaceCourseId ? "course" : "draft";
      if (command === "prepare_external_agent") return {
        nativeSessionId: "ses_" + args.id, terminalCommand: "", models: [], model: null, efforts: [], effort: null,
      };
      if (command === "prompt_external_agent") return {
        text: "回答", references: [], activities: [], stopped: false, sessionEnded: false,
      };
    });
    await session.loadHistory();
    session.newConversation("opencode");
    const preparing = session.prepare();
    session.setDraftCourse(42);
    await Promise.all([preparing, session.send("问题")]);
    const id = session.getSnapshot().currentId!;
    expect(mocks.invoke).toHaveBeenCalledWith("close_external_agent", { id: "draft" });
    expect(mocks.invoke).toHaveBeenCalledWith("prompt_external_agent", expect.objectContaining({
      id: "course", workspace: expect.objectContaining({ conversationId: id, workspaceCourseId: 42 }),
    }));
    await session.setConversationCourse(id, 73);
    const reopened = new CanvasAgentSession();
    await reopened.loadHistory();
    await reopened.selectConversation(id);
    expect(mocks.invoke).toHaveBeenCalledWith("start_external_agent", {
      provider: "opencode", nativeSessionId: "ses_course", conversationId: id, workspaceCourseId: 42,
    });
  });

  it("keeps errors after leaving and ignores old-account results", async () => {
    const session = new CanvasAgentSession();
    const failed = deferred<string>(); mocks.invoke.mockReturnValue(failed.promise);
    const first = session.send("问题");
    failed.reject(new Error("服务不可用")); await first;
    expect(session.getSnapshot().messages[1]).toMatchObject({ error: true, pending: false });
    const late = deferred<string>(); mocks.invoke.mockReturnValue(late.promise);
    const second = session.send("旧账号问题");
    session.reset(); late.resolve("旧账号回答"); await second;
    expect(session.getSnapshot()).toMatchObject({ loading: false, messages: [] });
  });

  it("keeps progress visible while connecting and lets the user change models in place after a provider error", async () => {
    const session = new CanvasAgentSession();
    const connecting = deferred<void>();
    const reply = deferred<never>();
    const received = deferred<void>();
    const details = {
      nativeSessionId: "ses_timeout", terminalCommand: "opencode --session ses_timeout",
      models: [{ value: "one", label: "One" }, { value: "two", label: "Two" }],
      model: "one", efforts: [], effort: null,
    };
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_external_agent") return "local-session";
      if (command === "prepare_external_agent") { await connecting.promise; return details; }
      if (command === "set_external_agent_option") return { ...details, model: args.value };
      if (command === "prompt_external_agent") {
        args.onEvent.onmessage({ type: "status", text: "等待模型响应…" });
        received.resolve();
        return reply.promise;
      }
    });
    session.newConversation("opencode");
    const running = session.send("我有哪些课程");
    expect(session.getSnapshot().messages[1].pending).toBe(true);
    expect(session.getSnapshot().progress?.steps).toEqual(["正在连接 OpenCode…"]);
    connecting.resolve();
    await received.promise;
    expect(session.getSnapshot().progress?.steps.slice(-1)[0]).toBe("等待模型响应…");
    reply.reject(new Error("模型服务不可用。"));
    await running;
    const failed = session.getSnapshot().messages[1];
    expect(failed).toMatchObject({ error: true, pending: false });
    await session.setOption("model", "two");
    expect(mocks.invoke).toHaveBeenCalledWith("start_external_agent", {
      provider: "opencode", nativeSessionId: "ses_timeout", conversationId: session.getSnapshot().currentId,
    });
    expect(session.getSnapshot().details?.model).toBe("two");
    expect(session.getSnapshot().messages[1]).toEqual(failed);
  });

  it("recovers omitted native activity only for matching turns and preserves local details on replay", async () => {
    const { mergeNativeHistory } = await import("./native_agent_history");
    const local = [
      { id: "u", role: "user" as const, content: "question", createdAt: "2026-12-27", nativeTurnId: "t" },
      { id: "a", role: "assistant" as const, content: "local reply", createdAt: "2026-12-27",
        activities: [{ kind: "reasoning" as const, id: "r", text: "summary" }] },
    ];
    const turn = { id: "t", prompt: "question", reply: "native reply", activities: [
      { kind: "subagent" as const, id: "child", sessionId: "s", label: "verify", agent: "Codex",
        parentId: null, status: "completed" as const, output: "", reasoning: "", tools: [] },
      { kind: "tool" as const, id: "codex-refusal-c", label: "读取课程列表", name: "list_courses",
        status: "failed" as const, input: {}, durationMs: null, resultCount: null, failure: "blocked" },
    ] };
    expect(mergeNativeHistory(local, [{ ...turn, id: "other" }]).messages).toBe(local);
    const merged = mergeNativeHistory(local, [turn]).messages;
    expect(merged[1].content).toBe("local reply");
    expect(merged[1].activities?.map(a => a.id)).toEqual(["r", "child", "codex-refusal-c"]);
    expect(mergeNativeHistory(merged, [turn]).messages[1]).toBe(merged[1]);
  });

  it("sends a prompt submitted while reopening a native session", async () => {
    const session = new CanvasAgentSession();
    const id = "restoring-session";
    await dataMock.invoke({ account: "Default", request: {
      op: "put", category: "history", collection: "canvas-agent", key: id, version: 1,
      value: { id, title: "已有会话", provider: "opencode", courseId: 42, nativeSessionId: "ses_restore", updatedAt: "2026-11-20", messages: [
        { id: "first-question", role: "user", content: "上一轮提问", createdAt: "2026-11-20" },
        { id: "first-reply", role: "assistant", content: "上一轮回复", createdAt: "2026-11-20" },
      ] },
    } });
    await session.loadHistory();
    const connecting = deferred<void>();
    const nativeHistory = [
      { id: "turn-1", prompt: "上一轮提问", reply: "上一轮回复", activities: [] },
      { id: "turn-2", prompt: "终端提问", reply: "终端回复", activities: [] },
    ];
    mocks.invoke.mockImplementation(async (command) => {
      if (command === "start_external_agent") return "local-session";
      if (command === "prepare_external_agent") {
        await connecting.promise;
        return {
          nativeSessionId: "ses_restore", nativeWorkspace: "classicOpenCode", terminalCommand: "", models: [], model: null, efforts: [], effort: null,
          history: [...nativeHistory],
        };
      }
      if (command === "prompt_external_agent") {
        nativeHistory.push({ id: "turn-3", prompt: "应用提问", reply: "应用回复", activities: [] });
        return { text: "应用回复", activities: [], references: [], stopped: false, sessionEnded: false, nativeTurnId: "turn-3" };
      }
    });

    const restoring = session.selectConversation(id);
    const sending = session.send("应用提问");
    expect(session.getSnapshot().progress?.steps).toEqual(["正在连接 OpenCode…"]);
    connecting.resolve();
    await Promise.all([restoring, sending]);

    const expected = ["上一轮提问", "上一轮回复", "终端提问", "终端回复", "应用提问", "应用回复"];
    expect(session.getSnapshot().messages.map(({ content }) => content)).toEqual(expected);
    expect(session.getSnapshot().conversations[0].messages.map(({ content }) => content)).toEqual(expected);
    await session.refreshNativeHistory();
    expect(session.getSnapshot().messages.map(({ content }) => content)).toEqual(expected);
    expect(mocks.invoke).toHaveBeenCalledWith("prompt_external_agent", expect.objectContaining({
      workspace: expect.objectContaining({ workspaceCourseId: 42 }),
    }));
    expect(session.getSnapshot().messages[0].id).toBe("first-question");
    const reopened = new CanvasAgentSession();
    await reopened.loadHistory();
    expect(reopened.getSnapshot().conversations[0]).toMatchObject({
      id, nativeSessionId: "ses_restore", nativeWorkspace: "classicOpenCode",
    });
  });

  it("uses a single course in the first reply's sources when the model omits its binding proposal", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    const source: AgentReference = { id: "first-source", kind: "file", label: "课件", courseId: 27, fileId: 18 };
    mocks.invoke.mockResolvedValueOnce({ text: "示例材料要求提交一页说明。", references: [source] });
    await session.send("整理示例材料里的提交要求");
    expect(session.getSnapshot().conversations[0].courseId).toBe(27);
  });

  it("reopens the native session and retains the app's messages and title", async () => {
    const session = new CanvasAgentSession();
    const createdAt = "2025-01-01";
    await dataMock.invoke({ account: "Default", request: { op: "put", category: "history", collection: "canvas-agent", key: "review", version: 1,
      value: { id: "review", provider: "canvas", title: "上次复习", updatedAt: createdAt, messages: [
        { id: "review-reply", role: "assistant", content: "上次复习的详细内容", createdAt },
      ] } } });
    await session.loadHistory();
    const followUp = deferred<{ text: string; activities: CanvasAgentActivity[]; stopped: boolean; stopSource: "app"; sessionEnded: boolean; references: AgentReference[] }>();
    const ready = deferred<(event: AgentEvent) => void>();
    const details = {
      nativeSessionId: "ses_canvas", terminalCommand: "opencode --session ses_canvas",
      model: "current", models: [{ value: "current", label: "Current" }], effort: null, efforts: [],
    };
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_external_agent") return "local-session";
      if (command === "prepare_external_agent") return details;
      if (command === "set_external_agent_option") return { ...details, effort: args.value };
      if (command === "prompt_external_agent" && args.prompt === "接着说") {
        ready.resolve(args.onEvent.onmessage);
        return followUp.promise;
      }
      if (command === "prompt_external_agent") return { text: "第一答", activities: [], stopped: false, sessionEnded: false, references: [] };
    });

    session.newConversation("opencode");
    const reference: AgentReference = { id: "r-file", kind: "file", courseId: 4, fileId: 12, label: "作业.pdf" };
    const review = conversationReference("review", "上次复习", "review-reply");
    const historyAccess = { account: "Default", references: [
      { refId: review.id, collection: "canvas-agent", key: "review", throughMessageId: "review-reply" },
    ] };
    session.update({ draftReferences: [reference, review] });
    await session.send("第一问");
    const { prompt: attachedPrompt, historyAccess: attachedAccess } = mocks.invoke.mock.calls.find(([command]) => command === "prompt_external_agent")![1];
    expect(attachedPrompt).toContain('"file_id":12');
    expect(attachedPrompt).toContain(review.id);
    expect(attachedPrompt).not.toContain("上次复习的详细内容");
    expect(attachedAccess).toEqual(historyAccess);
    const running = session.send("接着说");
    const onEvent = await ready.promise;
    onEvent({ type: "ready" });
    onEvent({ type: "reasoning", id: "thought", text: "先查看" });
    onEvent({ type: "reasoning", id: "thought", text: "本周的课程。" });
    const tool = {
      id: "first-call", name: "list_courses", label: "读取课程列表", status: "running",
      input: {}, durationMs: null, resultCount: null, failure: null,
    } as const;
    const activities: [CanvasAgentActivity, CanvasAgentActivity] = [
      { kind: "reasoning", id: "thought", text: "先查看本周的课程。" },
      { kind: "tool", ...tool },
    ];
    onEvent({ type: "tool", tool });
    expect(session.getSnapshot().messages[3]).toMatchObject({ content: "", activities, pending: true });
    onEvent({ type: "status", text: "正在查询 Canvas 数据…" });
    expect(session.getSnapshot().progress?.steps.slice(-1)[0]).toBe("正在查询 Canvas 数据…");
    onEvent({ type: "text", text: "部分回复" });
    expect(session.getSnapshot().messages[3]).toMatchObject({ content: "部分回复", pending: true });
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    try {
      onEvent({ type: "text", text: "，还在" });
      onEvent({ type: "text", text: "生成" });
      expect(session.getSnapshot().messages[3].content).toBe("部分回复");
      vi.advanceTimersToNextFrame();
      expect(session.getSnapshot().messages[3].content).toBe("部分回复，还在生成");
    } finally {
      vi.useRealTimers();
    }
    await session.stop();
    expect(mocks.invoke).toHaveBeenCalledWith("stop_external_agent", { id: "local-session" });
    const source: AgentReference = { id: "r-video", kind: "video", label: "课堂录像",
      scope: { source: "canvas", id: 4 }, recordingKey: "canvas:abc" };
    onEvent({ type: "references", references: [source] });
    followUp.resolve({ text: "部分回复", activities, stopped: true, stopSource: "app", sessionEnded: true, references: [source] });
    await running;
    expect(mocks.invoke).toHaveBeenCalledWith("prompt_external_agent", expect.objectContaining({
      id: "local-session", prompt: "接着说", historyAccess,
    }));
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "start_external_agent")).toHaveLength(1);
    expect(mocks.invoke).toHaveBeenCalledWith("close_external_agent", { id: "local-session" });
    expect(session.getSnapshot().messages[3]).toMatchObject({ content: "部分回复", pending: false });
    const saved = session.getSnapshot().conversations[0];
    expect(saved.nativeSessionId).toBe("ses_canvas");
    const reopened = new CanvasAgentSession();
    mocks.invoke.mockClear();
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_external_agent") return "restored-session";
      if (command === "prepare_external_agent") return details;
      if (command === "set_external_agent_option") return { ...details, effort: args.value };
    });
    await reopened.loadHistory();
    await reopened.selectConversation(saved.id);
    expect(mocks.invoke).toHaveBeenCalledWith("start_external_agent", {
      provider: "opencode", nativeSessionId: "ses_canvas", conversationId: saved.id,
    });
    expect(mocks.invoke).not.toHaveBeenCalledWith("get_external_agent_title", expect.anything());
    expect(reopened.getSnapshot().conversations[0].title).toBe("第一问");
    expect(reopened.getSnapshot().messages).toEqual(saved.messages);
    expect(reopened.getSnapshot().messages[0]).toMatchObject({ content: "第一问", references: [reference, review] });
    expect(reopened.getSnapshot().messages[3]).toMatchObject({
      content: "部分回复", stopped: true, stopSource: "app", references: [source],
      activities: [activities[0], { ...activities[1], status: "interrupted" }],
    });
    await reopened.setOption("effort", "high");
    expect(mocks.invoke).toHaveBeenCalledWith("set_external_agent_option", { id: "restored-session", kind: "effort", value: "high" });
    await reopened.renameConversation(saved.id, "期末复习");
    reopened.newConversation("canvas");
    await reopened.selectConversation(saved.id);
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "start_external_agent")).toHaveLength(1);
    reopened.newConversation("canvas");
    expect(reopened.getSnapshot().conversations[0]).toMatchObject({ title: "期末复习", nativeSessionId: "ses_canvas" });
    await reopened.removeConversation(saved.id);
    expect(reopened.getSnapshot().conversations.map(({ id }) => id)).toEqual(["review"]);
  });

  it("keeps external turns independent when switching and persists their native titles", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    type Reply = { text: string; activities: CanvasAgentActivity[]; stopped: boolean; sessionEnded: boolean; references: AgentReference[];
      artifacts: { update: { title: string } } };
    const replies = [deferred<Reply>(), deferred<Reply>()];
    const events = [deferred<(event: AgentEvent) => void>(), deferred<(event: AgentEvent) => void>()];
    let started = 0;
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_external_agent") return String(started++);
      if (command === "prepare_external_agent") {
        return { nativeSessionId: "ses_" + args.id, terminalCommand: "", models: [], efforts: [], model: null, effort: null };
      }
      if (command === "prompt_external_agent") {
        events[Number(args.id)].resolve(args.onEvent.onmessage);
        return replies[Number(args.id)].promise;
      }
    });

    session.newConversation("opencode");
    const first = session.send("帮我看看第一门课");
    const firstId = session.getSnapshot().currentId!;
    const updateFirst = await events[0].promise;
    session.update({ input: "第一门课的草稿" });
    session.newConversation("opencode");
    const second = session.send("帮我看看第二门课");
    const secondId = session.getSnapshot().currentId!;
    await events[1].promise;
    expect(session.getSnapshot().runningIds).toEqual([firstId, secondId]);
    expect(mocks.invoke).not.toHaveBeenCalledWith("close_external_agent", { id: "0" });
    updateFirst({ type: "text", text: "第一门课的进度" });
    updateFirst({ type: "interaction", id: "question-1", message: "选择复习范围", approval: false,
      schema: { properties: { scope: { type: "string", enum: ["全部", "重点"] } }, required: ["scope"] } });
    expect(session.getSnapshot().interactions).toEqual([]);
    await session.selectConversation(firstId);
    expect(session.getSnapshot().messages.slice(-1)[0]?.content).toBe("第一门课的进度");
    expect(session.getSnapshot().input).toBe("第一门课的草稿");
    expect(session.getSnapshot().interactions).toEqual([expect.objectContaining({ id: "question-1" })]);
    expect(session.getSnapshot().progress?.steps.slice(-1)[0]).toBe("等待你的回复…");
    const interaction = { id: "question-1", response: { action: "accept" as const, content: { scope: "重点" } } };
    updateFirst({ type: "interaction_closed", ...interaction });
    expect(session.getSnapshot().interactions).toEqual([]);
    expect(session.getSnapshot().messages.slice(-1)[0]?.interactions).toEqual([expect.objectContaining(interaction)]);

    replies[1].resolve({ text: "第二门课的结果", activities: [], stopped: false, sessionEnded: false, references: [],
      artifacts: { update: { title: "第二门课安排" } } });
    await second;
    expect(session.getSnapshot().runningIds).toEqual([firstId]);
    expect(session.getSnapshot().messages.slice(-1)[0]?.content).toBe("第一门课的进度");
    replies[0].resolve({ text: "第一门课的结果", activities: [], stopped: false, sessionEnded: false, references: [],
      artifacts: { update: { title: "第一门课安排" } } });
    await first;
    expect(session.getSnapshot().messages.slice(-1)[0]?.interactions).toEqual([expect.objectContaining(interaction)]);

    await vi.waitFor(async () => {
      const reopened = new CanvasAgentSession();
      await reopened.loadHistory();
      expect(reopened.getSnapshot().conversations).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: firstId, title: "第一门课安排", messages: expect.arrayContaining([
          expect.objectContaining({ interactions: [expect.objectContaining(interaction)] }),
        ]) }),
        expect.objectContaining({ id: secondId, title: "第二门课安排" }),
      ]));
    });
    const prompts = mocks.invoke.mock.calls.filter(([command]) => command === "prompt_external_agent");
    expect(prompts).toHaveLength(2);
    expect(prompts.map(([, { initialMetadata }]) => initialMetadata)).toEqual(Array(2).fill({ title: true, course: true }));
  });
});
