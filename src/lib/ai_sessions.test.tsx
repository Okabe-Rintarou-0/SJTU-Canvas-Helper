import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAISession } from "./ai_session_store";
import { CanvasAgentSession } from "./canvas_agent_session";
import type { AgentEvent } from "./canvas_agent_session";
import type { CanvasAgentActivity } from "./model";
import { FileAISession } from "./file_ai_session";
import { clearVideoSummaryMaterials } from "./video_summary_task";
import { readSummaryCache, writeSummaryCache, summaryCacheKey, PPT_CLEANUP_POLICY } from "./video_summary_cache";
import type { CanvasVideo, File } from "./model";
import type { VideoSession } from "./video_library";
import { videoSummaryOptions } from "./video_summary_config";
import { createDataMock } from "../test/app_data_mock";
import { conversationReference } from "./agent_references";
import type { AgentReference } from "./agent_references";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args: Parameters<typeof dataMock.invoke>[0]) => command === "app_data" ? dataMock.invoke(args) : command === "read_account_info" ? Promise.resolve({ current_account: "Default" }) : mocks.invoke(command, args), Channel: class { onmessage = () => {}; } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("./video_library_tasks", () => ({ recordingRequest: (video: CanvasVideo, title: string) => ({ key: video.videoId, title }) }));

const dataMock = createDataMock();

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

type Payload = { request_id: string; chunk?: string; content?: string; error?: string };
const handlers = new Map<string, (event: { payload: Payload }) => void>();
const unlisteners: ReturnType<typeof vi.fn>[] = [];
const file = { id: 12, display_name: "作业.pdf" } as File;
const scopes = [{ id: "class", title: "第一堂课", videos: [{ source: "canvas", videoId: "a", videoName: "录像",
  playable: true, courseBeginTime: "2026-10-08 08:00", courseEndTime: "2026-10-08 08:45" }] }] as VideoSession[];
const material = { key: "a", title: "第一堂课", text: "课堂资料", srt: "字幕", subtitleAvailable: true, warnings: [] };
const request = { scopes, organization: "combined", namespace: '["Default",10,null]:ppt-cleanup-v3=0', title: "课堂总结", cleanUpPpt: false, generateTopics: true };

beforeEach(() => {
  clearVideoSummaryMaterials();
  vi.resetAllMocks(); dataMock.reset(); localStorage.clear(); handlers.clear(); unlisteners.length = 0;
  mocks.listen.mockImplementation(async (event: string, handler: (event: { payload: Payload }) => void) => {
    handlers.set(event, handler);
    const unlisten = vi.fn(() => { if (handlers.get(event) === handler) handlers.delete(event); });
    unlisteners.push(unlisten);
    return unlisten;
  });
});
afterEach(cleanup);

describe("Canvas Agent lifetime", () => {
  it("keeps saved Canvas history and supported preferences when an external Agent is retired", async () => {
    const collection = "canvas-agent";
    const put = (category: "history" | "state", key: string, value: unknown) =>
      dataMock.invoke({ account: "Default", request: { op: "put", category, collection, key, version: 1, value } });
    const updatedAt = "2026-10-08T00:00:00Z";
    const providers = ["canvas", "codex", "codex-acp", "antigravity", "pi"];
    await Promise.all(providers.map((provider) => put("history", provider, {
      id: provider, title: provider, provider, updatedAt,
      messages: [{ role: "user", id: "question", content: "上节课学了什么？", createdAt: updatedAt }],
    })));
    const codexOptions = { model: "gpt-other", effort: "high" };
    await put("state", "selection", {
      provider: "pi",
      options: { codex: codexOptions, "codex-acp": { model: "old", effort: null }, antigravity: null, pi: null },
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
      nativeSessionId: provider, terminalCommand: "", replay: null,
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
    expect(mocks.invoke).toHaveBeenCalledOnce();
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
    expect(reopened.getSnapshot().conversations[0]).toMatchObject({ id, title: "上周笔记", courseId: 27 });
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
      model: "one", efforts: [], effort: null, replay: null,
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

  it("applies terminal messages before a prompt submitted while restoring a native session", async () => {
    const session = new CanvasAgentSession();
    const id = "restoring-session";
    await dataMock.invoke({ account: "Default", request: {
      op: "put", category: "history", collection: "canvas-agent", key: id, version: 1,
      value: { id, title: "已有会话", provider: "opencode", nativeSessionId: "ses_restore", updatedAt: "2026-11-20", messages: [] },
    } });
    await session.loadHistory();
    const connecting = deferred<void>();
    mocks.invoke.mockImplementation(async (command) => {
      if (command === "start_external_agent") return "local-session";
      if (command === "prepare_external_agent") {
        await connecting.promise;
        return {
          nativeSessionId: "ses_restore", terminalCommand: "", models: [], model: null, efforts: [], effort: null,
          replay: [{ role: "user", content: "终端提问" }, { role: "assistant", content: "终端回复" }],
        };
      }
      if (command === "prompt_external_agent") {
        return { text: "应用回复", activities: [], references: [], stopped: false, sessionEnded: false };
      }
    });

    const restoring = session.selectConversation(id);
    const sending = session.send("应用提问");
    expect(session.getSnapshot().progress?.steps).toEqual(["正在连接 OpenCode…"]);
    connecting.resolve();
    await Promise.all([restoring, sending]);

    const expected = ["终端提问", "终端回复", "应用提问", "应用回复"];
    expect(session.getSnapshot().messages.map(({ content }) => content)).toEqual(expected);
    expect(session.getSnapshot().conversations[0].messages.map(({ content }) => content)).toEqual(expected);
  });

  it("recovers a duplicated native opening turn and its recorded course and activity", async () => {
    const session = new CanvasAgentSession();
    const id = "review-session";
    const updatedAt = "2026-11-28T00:00:00Z";
    const prompt = { id: "question", role: "user", content: "整理示例材料里的提交要求", createdAt: updatedAt };
    const answer = { id: "answer", role: "assistant", content: "示例材料的提交格式", createdAt: updatedAt,
      references: [{ id: "ref", kind: "video", label: "课堂录像", recordingKey: "canvas:recording", scope: { source: "canvas", id: 27 } }],
      activities: [{ kind: "reasoning", id: "work", text: "定位课件与课堂录像" }],
    };
    await dataMock.invoke({ account: "Default", request: { op: "put", category: "history", collection: "canvas-agent", key: id, version: 1,
      value: { id, title: "示例提交要求", provider: "opencode", nativeSessionId: "ses_review", updatedAt, messages: [
        { ...prompt, id: "replay-question", content: `You are assisting the user with SJTU Canvas. App instructions\n\nCanvas user message:\n${prompt.content}` },
        { ...answer, id: "replay-answer", references: [], activities: [] }, prompt, answer,
      ] } } });
    mocks.invoke.mockImplementation(async (command) => {
      if (command === "start_external_agent") return "external";
      if (command === "prepare_external_agent") return {
        nativeSessionId: "ses_review", terminalCommand: "", models: [], model: null, efforts: [], effort: null,
        replay: [{ role: "user", content: prompt.content }, { role: "assistant", content: answer.content }],
      };
    });
    await session.loadHistory();
    await session.selectConversation(id);
    expect(session.getSnapshot().conversations[0]).toMatchObject({ courseId: 27, title: "示例提交要求" });
    expect(session.getSnapshot().messages).toEqual([prompt, answer]);
  });

  it("uses a single course in the first reply's sources when the model omits its binding proposal", async () => {
    const session = new CanvasAgentSession();
    await session.loadHistory();
    const source: AgentReference = { id: "first-source", kind: "file", label: "课件", courseId: 27, fileId: 18 };
    mocks.invoke.mockResolvedValueOnce({ text: "示例材料要求提交一页说明。", references: [source] });
    await session.send("整理示例材料里的提交要求");
    expect(session.getSnapshot().conversations[0].courseId).toBe(27);
  });

  it("reopens the native session and reads terminal messages without requesting a title again", async () => {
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
      replay: null,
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
    // Some CLIs omit the partial answer when an interrupted session is reloaded.
    const replay = [{ role: "user", content: attachedPrompt }, ...saved.messages.slice(1, -1),
      { role: "user", content: "终端追问" }, { role: "assistant", content: "终端回复" }];
    mocks.invoke.mockClear();
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_external_agent") return "restored-session";
      if (command === "prepare_external_agent") return { ...details, replay };
      if (command === "set_external_agent_option") return { ...details, effort: args.value };
    });
    await reopened.loadHistory();
    await reopened.selectConversation(saved.id);
    expect(mocks.invoke).toHaveBeenCalledWith("start_external_agent", {
      provider: "opencode", nativeSessionId: "ses_canvas", conversationId: saved.id,
    });
    expect(mocks.invoke).not.toHaveBeenCalledWith("get_external_agent_title", expect.anything());
    expect(reopened.getSnapshot().conversations[0].title).toBe("第一问");
    expect(reopened.getSnapshot().messages.slice(-1)[0]?.content).toBe("终端回复");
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
        return { nativeSessionId: "ses_" + args.id, terminalCommand: "", models: [], efforts: [], model: null, effort: null, replay: null };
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
    await session.selectConversation(firstId);
    expect(session.getSnapshot().messages.slice(-1)[0]?.content).toBe("第一门课的进度");
    expect(session.getSnapshot().input).toBe("第一门课的草稿");

    replies[1].resolve({ text: "第二门课的结果", activities: [], stopped: false, sessionEnded: false, references: [],
      artifacts: { update: { title: "第二门课安排" } } });
    await second;
    expect(session.getSnapshot().runningIds).toEqual([firstId]);
    expect(session.getSnapshot().messages.slice(-1)[0]?.content).toBe("第一门课的进度");
    replies[0].resolve({ text: "第一门课的结果", activities: [], stopped: false, sessionEnded: false, references: [],
      artifacts: { update: { title: "第一门课安排" } } });
    await first;

    await vi.waitFor(async () => {
      const reopened = new CanvasAgentSession();
      await reopened.loadHistory();
      expect(reopened.getSnapshot().conversations).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: firstId, title: "第一门课安排" }),
        expect.objectContaining({ id: secondId, title: "第二门课安排" }),
      ]));
    });
    const prompts = mocks.invoke.mock.calls.filter(([command]) => command === "prompt_external_agent");
    expect(prompts).toHaveLength(2);
    expect(prompts.map(([, { initialMetadata }]) => initialMetadata)).toEqual(Array(2).fill({ title: true, course: true }));
  });
});

describe("file stream lifetime", () => {
  it("receives chunks without a page, waits for done instead of startup ACK, and cleans up listeners", async () => {
    const session = new FileAISession(); mocks.invoke.mockResolvedValue(undefined);
    const view = renderHook(() => useAISession(session));
    await act(() => session.explain(file));
    expect(view.result.current.loading).toBe(true);
    view.unmount();
    const requestId = mocks.invoke.mock.calls[0][1].requestId;
    handlers.get("file_ai_chat://chunk")!({ payload: { request_id: "unrelated", chunk: "错误上下文" } });
    handlers.get("file_ai_chat://chunk")!({ payload: { request_id: requestId, chunk: "部分回复" } });
    await session.send("重复发送");
    expect(mocks.invoke).toHaveBeenCalledOnce();
    const returned = renderHook(() => useAISession(session));
    expect(returned.result.current.messages[1].content).toBe("部分回复");
    returned.unmount();
    handlers.get("file_ai_chat://done")!({ payload: { request_id: requestId, content: "完整回复" } });
    expect(unlisteners.every((unlisten) => unlisten.mock.calls.length === 1)).toBe(true);
    const completed = renderHook(() => useAISession(session));
    expect(completed.result.current).toMatchObject({ open: true, loading: false });
    expect(completed.result.current.messages[1]).toMatchObject({ content: "完整回复", pending: false });
    await act(() => session.explain(file));
    expect(mocks.invoke).toHaveBeenCalledOnce();
    await act(() => session.send("追问"));
    expect(mocks.invoke.mock.calls[1][1].messages[1]).toEqual({ role: "assistant", content: "完整回复" });
    act(() => session.reset());
  });

  it("waits for listener readiness and cleans successful registrations when one fails", async () => {
    const session = new FileAISession(); const registration = deferred<() => void>();
    const unlisten = vi.fn();
    mocks.listen.mockImplementation((event: string) => event.endsWith("error") ? registration.promise : Promise.resolve(unlisten));
    const running = session.explain(file);
    await Promise.resolve();
    expect(mocks.invoke).not.toHaveBeenCalled();
    registration.reject(new Error("监听失败")); await running;
    expect(unlisten).toHaveBeenCalledTimes(2);
    expect(session.getSnapshot().messages[1]).toMatchObject({ error: true, pending: false });
    expect(session.getSnapshot().loading).toBe(false);
  });

  it("records stream/start errors and ignores late events after account reset", async () => {
    const session = new FileAISession(); mocks.invoke.mockResolvedValue(undefined);
    await session.explain(file);
    const requestId = mocks.invoke.mock.calls[0][1].requestId;
    const late = handlers.get("file_ai_chat://done")!;
    handlers.get("file_ai_chat://chunk")!({ payload: { request_id: requestId, chunk: "已生成的部分回复" } });
    handlers.get("file_ai_chat://error")!({ payload: { request_id: requestId, error: "流中断" } });
    expect(session.getSnapshot().messages[1]).toMatchObject({ error: true, pending: false });
    expect(session.getSnapshot().messages[1].content).toContain("已生成的部分回复");
    mocks.invoke.mockRejectedValue(new Error("启动失败"));
    await session.explain(file);
    expect(session.getSnapshot().loading).toBe(false);
    expect(session.getSnapshot().messages[3].content).toContain("启动失败");
    session.reset(); late({ payload: { request_id: requestId, content: "旧回复" } });
    expect(session.getSnapshot().messages).toEqual([]);
  });

  it("releases delayed listener registrations if reset occurs before startup", async () => {
    const session = new FileAISession(); const registration = deferred<() => void>(); const unlisten = vi.fn();
    mocks.listen.mockReturnValue(registration.promise);
    const running = session.explain(file);
    session.reset(); registration.resolve(unlisten); await running;
    expect(unlisten).toHaveBeenCalledTimes(3);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe("video summary lifetime", () => {
  const reply = (text: string) => ({ text, references: [] });
  it("saves a classroom summary with its external Agent and resumes follow-ups in the native session", async () => {
    let lastPrompt = "";
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_external_agent") return "local-video";
      if (command === "prepare_external_agent") return {
        nativeSessionId: "native-video", models: [], efforts: [],
        replay: lastPrompt ? [{ role: "user", content: lastPrompt }, { role: "assistant", content: "课堂笔记" }] : null,
      };
      if (command === "prompt_external_agent") {
        lastPrompt = args.prompt;
        return { ...reply("课堂笔记"), activities: [], stopped: false };
      }
      if (command === "close_external_agent") return;
      throw new Error(command);
    });
    const session = new CanvasAgentSession();
    await session.startVideoSummary({ ...request, provider: "codex", transcribeMissing: false }, "Default");
    expect(lastPrompt).toContain('"recording_key":"canvas:a"');
    expect(lastPrompt).toContain("本次未授权发起音频转录");
    const [saved] = await readSummaryCache();
    expect(saved).toMatchObject({ provider: "codex", nativeSessionId: "native-video", courseId: 10 });
    expect(saved.key).not.toBe(summaryCacheKey(saved.namespace, scopes, request.organization, saved.summaryOptions, false));

    const reopened = new CanvasAgentSession();
    await reopened.openVideoSummary(saved, "Default");
    expect(reopened.getSnapshot().messages).toHaveLength(2);
    await reopened.send("举个例子");
    expect(lastPrompt).toBe("举个例子");
    expect(mocks.invoke).toHaveBeenCalledWith("start_external_agent", { provider: "codex", nativeSessionId: "native-video" });
    expect((await readSummaryCache())[0].messages).toHaveLength(4);
    session.reset();
    reopened.reset();
  });

  it("defaults topic generation off without losing summary scope or changing saved topics", async () => {
    const { videoTopicIndex, readVideoTopics } = await import("./video_topics");
    await videoTopicIndex.forAccount("Default").set("canvas:a", { topic: "已有主题", sourceHash: "old", policy: "v7" });
    mocks.invoke.mockImplementation(async (command) => command === "prepare_video_material" ? material
      : reply('总结正文。<video-topics>[{"key":"canvas:a","topic":"不应保存"}]</video-topics>'));
    const session = new CanvasAgentSession();
    await session.startVideoSummary({ ...request, generateTopics: undefined }, "Default");
    const chat = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
    expect(chat.messages[0].content).toContain("canvas:a");
    expect(chat.messages[0].content).not.toContain("video-topics");
    expect(await readVideoTopics("Default")).toEqual({ "canvas:a": "已有主题" });
    const messages = session.getSnapshot().messages;
    expect(messages[messages.length - 1]?.content).toBe("总结正文。");
    expect((await readSummaryCache())[0]?.generateTopics).toBe(false);
  });

  it.each([
    { known: ["a"], firstTopic: "替换第一节主题", secondTopic: "第二节主题" },
    { known: ["a", "b"], firstTopic: "替换第一节主题", secondTopic: "第二节主题" },
    { known: [], firstTopic: "替换第一节主题", secondTopic: "第二节主题" },
  ])("summarizes both available sections regardless of existing topics ($known)", async ({ known, firstTopic, secondTopic }) => {
    const { readVideoTopics, videoTopicIndex } = await import("./video_topics");
    for (const key of known) await videoTopicIndex.forAccount("Default").set(`canvas:${key}`, { topic: key === "a" ? "第一节已有主题" : "第二节已有主题", sourceHash: "old", policy: "v7" });
    const first = { ...scopes[0].videos[0], courseBeginTime: "2026-10-30 13:55:00" };
    const second = { ...first, videoId: "b", courseBeginTime: "2026-10-30 14:50:20" };
    mocks.invoke.mockImplementation(async (command, args) => command === "prepare_video_material"
      ? { ...material, text: args.request.key === "a" ? "第一节课堂内容" : "第二节课堂内容" }
      : reply('两节总结。<video-topics>[{"key":"canvas:a","topic":"替换第一节主题"},{"key":"canvas:b","topic":"第二节主题"}]</video-topics>'));
    const session = new CanvasAgentSession();
    await session.startVideoSummary({ ...request, scopes: [{ ...scopes[0], videos: [first, second] }] }, "Default");
    const chat = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
    for (const expected of ["canvas:a", "canvas:b", "2026-10-30 13:55:00", "2026-10-30 14:50:20"]) {
      expect(chat.messages[0].content).toContain(expected);
    }
    expect(chat.task.text).toContain("第一节课堂内容");
    expect(chat.task.text).toContain("第二节课堂内容");
    expect(await readVideoTopics("Default")).toEqual({ "canvas:a": firstTopic, "canvas:b": secondTopic });
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")).toHaveLength(1);
  });

  it("keeps per-section failures out of classroom evidence and only assigns topics to available material", async () => {
    const second = { ...scopes[0].videos[0], videoId: "b", courseBeginTime: "2026-10-08 08:55" };
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "prepare_video_material") return args.request.key === "a" ? material
        : { ...material, key: "canvas:b", text: "", srt: "", subtitleAvailable: false, warnings: ["private technical failure"] };
      if (command === "transcribe_video_material") throw new Error("audio request failed");
      return reply('总结正文。<video-topics>[{"key":"canvas:a","topic":"CNN：池化"},{"key":"canvas:b","topic":"不应猜测的主题"}]</video-topics>');
    });
    const session = new CanvasAgentSession();
    await session.startVideoSummary({ ...request, scopes: [{ ...scopes[0], videos: [scopes[0].videos[0], second] }] }, "Default");
    const state = session.getSnapshot();
    expect(state.videoSummary?.coverage).toBe("已覆盖 1 / 2 小节");
    expect(state.videoSummary?.sources?.map((item) => item.included)).toEqual([true, false]);
    expect(state.videoSummary?.text).not.toContain("private technical failure");
    expect(state.videoSummary?.text).not.toContain("audio request failed");
    expect(state.messages[0].content).toBe("总结所选 2 小节");
    const { readVideoTopics } = await import("./video_topics");
    expect(await readVideoTopics("Default")).toEqual({ "canvas:a": "CNN：池化" });
    expect((await readSummaryCache())[0]?.sources).toEqual(state.videoSummary?.sources);
  });

  it("overwrites an existing topic when generation is enabled", async () => {
    const { readVideoTopics, videoTopicIndex } = await import("./video_topics");
    await videoTopicIndex.forAccount("Default").set("canvas:a", { topic: "CNN：输出尺寸、池化", sourceHash: "original", policy: "v7" });
    mocks.invoke.mockImplementation(async (command) => command === "prepare_video_material" ? material
      : reply('总结正文。<video-topics>[{"key":"canvas:a","topic":"替换主题"}]</video-topics>'));
    await new CanvasAgentSession().startVideoSummary(request, "Default");
    expect(await readVideoTopics("Default")).toEqual({ "canvas:a": "替换主题" });
    const chat = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
    expect(chat.messages[0].content).toContain("video-topics");
  });

  it("updates a topic created while the summary request was in flight when generation is enabled", async () => {
    const { readVideoTopics, videoTopicIndex } = await import("./video_topics");
    mocks.invoke.mockImplementation(async (command) => {
      if (command === "prepare_video_material") return material;
      await videoTopicIndex.forAccount("Default").set("canvas:a", { topic: "LR：分析、项目集", sourceHash: "proofread", policy: "v7" });
      return reply('总结正文。<video-topics>[{"key":"canvas:a","topic":"替换主题"}]</video-topics>');
    });
    await new CanvasAgentSession().startVideoSummary(request, "Default");
    expect(await readVideoTopics("Default")).toEqual({ "canvas:a": "替换主题" });
  });
  it("generates section topics in the summary request, persists them and hides metadata from chat", async () => {
    const { readVideoTopics } = await import("./video_topics");
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "prepare_video_material") return material;
      args.onEvent.onmessage({ type: "text", text: "总结正文。\n<video-to" });
      args.onEvent.onmessage({ type: "text", text: 'pics>[{"key":"canvas:a","topic":"语法分析"}]</video-topics>' });
      return reply('总结正文。\n<video-topics>[{"key":"canvas:a","topic":"语法分析"}]</video-topics>');
    });
    const session = new CanvasAgentSession();
    await session.startVideoSummary(request, "Default");
    expect(session.getSnapshot().messages[session.getSnapshot().messages.length - 1]?.content).toBe("总结正文。");
    expect(await readVideoTopics("Default")).toEqual({ "canvas:a": "语法分析" });
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat")).toHaveLength(1);
    const [saved] = await readSummaryCache();
    expect(saved.messages[saved.messages.length - 1]?.content).not.toContain("video-topics");
  });
  it("only starts transcription when enabled and retains that preference in history", async () => {
    mocks.invoke.mockImplementation(async (command) => {
      if (command === "prepare_video_material") return { ...material, srt: "", subtitleAvailable: false, text: "PPT 内容", ocrAvailable: true };
      if (command === "transcribe_video_material") return { ...material, srt: "", subtitleAvailable: false, transcriptAvailable: true, text: "补齐的转录" };
      return reply("总结");
    });
    const session = new CanvasAgentSession();
    await session.startVideoSummary({ ...request, transcribeMissing: false }, "Default");
    expect(mocks.invoke.mock.calls.some(([command]) => command === "transcribe_video_material")).toBe(false);
    expect((await readSummaryCache())[0]?.transcribeMissing).toBe(false);
    const restored = new CanvasAgentSession(); await restored.openVideoSummary((await readSummaryCache())[0], "Default");
    expect(restored.getSnapshot().videoSummary?.transcribeMissing).toBe(false);
    await session.startVideoSummary({ ...request, transcribeMissing: true }, "Default");
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "transcribe_video_material")).toHaveLength(1);
    expect(session.getSnapshot().videoSummary?.text).toContain("补齐的转录");
    expect((await readSummaryCache())).toHaveLength(2);
  });

  it("uses previously saved untimed text even when new transcription is disabled", async () => {
    let transcript = "";
    mocks.invoke.mockImplementation(async (command) => command === "prepare_video_material"
      ? { ...material, srt: "", subtitleAvailable: false, transcriptAvailable: !!transcript, ocrAvailable: true, text: `PPT 内容\n${transcript}` }
      : reply("总结"));
    const session = new CanvasAgentSession();
    await session.startVideoSummary({ ...request, transcribeMissing: false }, "Default");
    expect(session.getSnapshot().videoSummary?.text).toContain("PPT 内容");
    transcript = "本地保存的转录";
    await session.startVideoSummary({ ...request, transcribeMissing: false, sessionKey: "another-summary" }, "Default");
    expect(session.getSnapshot().videoSummary?.text).toContain(transcript);
    expect(mocks.invoke.mock.calls.some(([command]) => command === "transcribe_video_material")).toBe(false);
    expect(mocks.invoke.mock.calls.some(([command]) => command === "canvas_agent_chat")).toBe(true);
  });
  it("summarizes available subtitles directly without a separate proofreading call", async () => {
    mocks.invoke.mockImplementation(async (command) => command === "prepare_video_material"
      ? { ...material, subtitleSource: "canvas", text: "有识别错误的原始字幕与 PPT OCR" } : reply("结合上下文的总结"));
    const session = new CanvasAgentSession();
    await session.startVideoSummary(request, "Default");
    expect(mocks.invoke.mock.calls.some(([command]) => command === "proofread_video_subtitles")).toBe(false);
    expect(session.getSnapshot().videoSummary?.text).toContain("有识别错误的原始字幕与 PPT OCR");
    expect(mocks.invoke.mock.calls.some(([command]) => command === "canvas_agent_chat")).toBe(true);
  });
  it("does not summarize a caption track whose entire text was excluded, but can still use PPT evidence", async () => {
    mocks.invoke.mockResolvedValue({ ...material, text: "## 课堂", summarySubtitleAvailable: false });
    const session = new CanvasAgentSession();
    await session.startVideoSummary(request, "Default");
    expect(mocks.invoke.mock.calls.some(([command]) => command === "canvas_agent_chat")).toBe(false);
    const messages = session.getSnapshot().messages;
    expect(messages[messages.length - 1]?.content).toContain("均无可用字幕");
    mocks.invoke.mockImplementation(async (command) => command === "prepare_video_material"
      ? { ...material, text: "PPT 教学资料", summarySubtitleAvailable: false, ocrAvailable: true }
      : reply("根据 PPT 总结"));
    await session.startVideoSummary({ ...request, force: true }, "Default");
    const args = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
    expect(args.task.text).toContain("PPT 教学资料");
  });

  it("refreshes materials from an older PPT cleanup policy and reuses only the current policy", async () => {
    const options = videoSummaryOptions();
    await writeSummaryCache({ key: summaryCacheKey(request.namespace, scopes, request.organization, options),
      namespace: request.namespace, scopes, organization: request.organization, title: "旧总结",
      text: "旧版清理后的资料", messages: [], coverage: "1/1", savedAt: "2026-01-01T00:00:00Z" });
    mocks.invoke.mockImplementation(async (command) => command === "prepare_video_material" ? material : reply("新总结"));
    const session = new CanvasAgentSession();
    await session.startVideoSummary(request, "Default");
    expect(session.getSnapshot().videoSummary?.namespace).toBe(`["Default",10,null]:${PPT_CLEANUP_POLICY}=0`);
    expect(session.getSnapshot().videoSummary?.text).toContain(material.text);
    expect(session.getSnapshot().videoSummary?.text).not.toContain("旧版清理后的资料");
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "prepare_video_material")).toHaveLength(1);
    const count = mocks.invoke.mock.calls.length;
    await session.startVideoSummary(request, "Default");
    expect(mocks.invoke.mock.calls).toHaveLength(count);
    await session.startVideoSummary({ ...request, cleanUpPpt: true }, "Default");
    expect(mocks.invoke).toHaveBeenCalledWith("prepare_video_material", expect.objectContaining({ cleanUpPpt: true }));
    expect(session.getSnapshot().videoSummary?.namespace).toBe(`["Default",10,null]:${PPT_CLEANUP_POLICY}=1`);
  });

  it("snapshots preferences, restores prepared notes for follow-ups, and bypasses caches when preferences change", async () => {
    const options = { ...videoSummaryOptions(), prompt: "详细推导公式" };
    const prepared = { sourceHash: "source", text: "压缩课堂笔记" };
    mocks.invoke.mockImplementation(async (command) => command === "prepare_video_material" ? material : { references: [], text: "总结正文", preparedContext: prepared });
    const session = new CanvasAgentSession();
    await session.startVideoSummary({ ...request, summaryOptions: options }, "Default");
    const firstArgs = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
    expect(firstArgs.task.options).toEqual(options);
    expect(firstArgs.messages[0].content).toContain("详细推导公式");
    expect(firstArgs.task.text).toContain(material.text);
    const cache = (await readSummaryCache())[0];
    expect(cache.preparedContext).toEqual(prepared);
    const restored = new CanvasAgentSession(); await restored.openVideoSummary(cache, "Default");
    await restored.send("继续解释这个条件");
    const followup = mocks.invoke.mock.calls[mocks.invoke.mock.calls.length - 1][1];
    expect(followup.task.options).toEqual(options);
    expect(followup.task.preparedContext).toEqual(prepared);
    expect(followup.task.text).toBe(cache.text);
    expect(followup.messages.at(-1)).toEqual({ role: "user", content: "继续解释这个条件" });
    const calls = mocks.invoke.mock.calls.length;
    await session.startVideoSummary({ ...request, summaryOptions: { ...options, prompt: "只列考试重点" } }, "Default");
    expect(mocks.invoke.mock.calls.length).toBeGreaterThan(calls);
    expect(await readSummaryCache()).toHaveLength(2);
    expect(session.getSnapshot().videoSummary?.preparedContext).toEqual(prepared);
  });
  it("continues preparation and streaming while unmounted, caches the result and reuses context", async () => {
    const session = new CanvasAgentSession(); const preparation = deferred<typeof material>(); const answer = deferred<ReturnType<typeof reply>>();
    mocks.invoke.mockImplementation((command) => command === "prepare_video_material" ? preparation.promise : answer.promise);
    const view = renderHook(() => useAISession(session));
    let running!: Promise<void>;
    act(() => { running = session.startVideoSummary(request, "Default"); }); view.unmount();
    preparation.resolve(material);
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("canvas_agent_chat", expect.anything()));
    const args = mocks.invoke.mock.calls.find(([command]) => command === "canvas_agent_chat")![1];
    args.onEvent.onmessage({ type: "status", text: "正在思考" }); args.onEvent.onmessage({ type: "text", text: "一部分" });
    const returned = renderHook(() => useAISession(session));
    expect(returned.result.current.messages[1].content).toContain("一部分");
    expect(returned.result.current.loading).toBe(true); returned.unmount();
    answer.resolve(reply("完整总结")); await running;
    expect(session.getSnapshot().loading).toBe(false);
    expect((await readSummaryCache())[0].messages[1].content).toContain("完整总结");
    mocks.invoke.mockResolvedValue(reply("追问回复")); await session.send("继续解释");
    const chatCalls = mocks.invoke.mock.calls.filter(([command]) => command === "canvas_agent_chat");
    const followUp = chatCalls[chatCalls.length - 1][1];
    expect(followUp.task.text).toBe(args.task.text);
    expect((await readSummaryCache())[0].messages[3].content).toBe("追问回复");
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "prepare_video_material")).toHaveLength(1);
  });

  it("does not continue preparation or write a stale cache after reset", async () => {
    const session = new CanvasAgentSession(); const preparation = deferred<typeof material>();
    mocks.invoke.mockReturnValue(preparation.promise);
    const running = session.startVideoSummary(request, "Default"); session.reset(); preparation.resolve(material); await running;
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(session.getSnapshot().messages).toEqual([]);
    expect(await readSummaryCache()).toEqual([]);
  });

  it("retains a failed reply without caching it and allows another request", async () => {
    const session = new CanvasAgentSession();
    mocks.invoke.mockImplementation((command) => command === "prepare_video_material" ? Promise.resolve(material) : Promise.reject(new Error("模型不可用")));
    await session.startVideoSummary(request, "Default");
    expect(session.getSnapshot().loading).toBe(false);
    expect(session.getSnapshot().messages[1]).toMatchObject({ error: true });
    expect(await readSummaryCache()).toEqual([]);
    mocks.invoke.mockResolvedValue(reply("重试成功")); await session.send("请重试");
    expect(session.getSnapshot().messages[3].content).toBe("重试成功");
  });
});
