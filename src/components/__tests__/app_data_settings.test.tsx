import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PropsWithChildren } from "react";
import AppDataSettings from "../app_data_settings";
import { createDataMock } from "../../test/app_data_mock";
import { defineDataCollection } from "../../lib/app_data";
import { writeSummaryCache, readSummaryCache, type VideoSummaryCache } from "../../lib/video_summary_cache";
import type { CanvasVideo } from "../../lib/model";
import { canvasAgentSession } from "../../lib/canvas_agent_session";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open }));
vi.mock("../layout", () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock("../../lib/hooks", () => ({ useConfigSelector: () => undefined, useCourses: () => ({ data: [] }) }));
vi.mock("../../lib/message", () => ({ useAppMessage: () => [{ success: vi.fn(), error: vi.fn() }] }));
const data = createDataMock();
const whilePremise = "\\{P\\land e\\}\\,c\\,\\{P\\}";
const entry: VideoSummaryCache = {
  key: "summary", namespace: "legacy-test", title: "测试总结", text: "原始上下文", coverage: "1/1", organization: "combined", savedAt: "2026-10-29T00:00:00Z",
  scopes: [
    { id: "first", title: "第一堂课", videos: [{ source: "canvas", videoId: "a", videoName: "第一堂课录像", playable: true, courseBeginTime: "2026-09-25 08:00", courseEndTime: "2026-09-25 08:45" } as CanvasVideo] },
    { id: "day", title: "课堂（部分小节）", videos: [{ source: "canvas", videoId: "b", videoName: "第二小节录像", playable: true, courseBeginTime: "2026-09-28 08:55", courseEndTime: "2026-09-28 09:40" } as CanvasVideo] },
  ],
  messages: [{ id: "m", role: "assistant", content: `完整总结正文\n\n若 \`$${whilePremise}$\`，不变量为 $P$。\n\n[00:00:12](#video=canvas%3Ab&t=12)`, createdAt: "2026-10-29T00:00:00Z" }],
};
const state = defineDataCollection({ category: "state", name: "positions", version: 1, validate: (v: unknown): v is number => typeof v === "number" }).forAccount("Default");

beforeEach(async () => {
  vi.clearAllMocks(); canvasAgentSession.reset(); data.reset(); localStorage.clear();
  mocks.invoke.mockImplementation(async (command, args) => command === "read_account_info" ? { current_account: "Default" }
    : command === "list_external_agents" ? [] : data.invoke(args));
  await writeSummaryCache(entry); await state.set("video", 100);
});
afterEach(cleanup);

it("opens a saved summary in Canvas Agent and removes it from history only after confirmation", async () => {
  render(<AppDataSettings active />);
  await screen.findByText("测试总结");
  fireEvent.click(screen.getByRole("button", { name: "管理已保存的 AI 内容" }));
  expect(screen.getByText("第二小节录像")).toBeVisible();
  expect(screen.getByText("2026-09-28 08:55 — 2026-09-28 09:40")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "在 Agents 查看" }));
  expect(await screen.findByText("完整总结正文", {}, { timeout: 5000 })).toBeVisible();
  const preview = screen.getByRole("log", { name: "Agent 对话" });
  expect([...preview.querySelectorAll("math annotation")].map((node) => node.textContent)).toContain("P");
  expect(within(preview).getByText("00:00:12")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "收起 Agents 侧栏" }));
  fireEvent.click(screen.getByRole("button", { name: /^删除$/ }));
  expect(await readSummaryCache()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "确认操作" }));
  await screen.findByText("操作已完成。");
  expect(await readSummaryCache()).toEqual([]);
  expect(await state.get("video")).toBe(100);
  expect(canvasAgentSession.getSnapshot().conversations).toEqual([]);
  await canvasAgentSession.openVideoSummary(entry, "Default");
  expect(canvasAgentSession.getSnapshot().conversations).toEqual([]);
});

it("keeps saved history and playback-shaped state when clearing caches", async () => {
  render(<AppDataSettings active />);
  fireEvent.click(await screen.findByRole("button", { name: "清理缓存" }));
  fireEvent.click(screen.getByRole("button", { name: "确认操作" }));
  await screen.findByText("操作已完成。");
  expect(await readSummaryCache()).toHaveLength(1);
  expect(await state.get("video")).toBe(100);
  expect(data.calls.some(({ request }) => request.op === "clear" && request.category === "cache")).toBe(true);
});

it("clears saved summaries without clearing regular Canvas Agent conversations", async () => {
  const normal = { id: "normal-chat", title: "普通会话", provider: "canvas", updatedAt: "2026-10-29T00:00:00Z", messages: [] };
  const saved = { category: "history", collection: "canvas-agent", key: normal.id };
  await data.invoke({ account: "Default", request: { ...saved, op: "put", value: normal, version: 1 } });
  await canvasAgentSession.loadHistory();
  render(<AppDataSettings active />);
  fireEvent.click(await screen.findByRole("button", { name: "管理已保存的 AI 内容" }));
  const clear = screen.getByRole("button", { name: "删除总结和课堂资料" });
  await waitFor(() => expect(clear).toBeEnabled());
  fireEvent.click(clear);
  fireEvent.click(screen.getByRole("button", { name: "确认操作" }));
  await screen.findByText("操作已完成。");
  expect(await readSummaryCache()).toEqual([]);
  expect(await data.invoke({ account: "Default", request: { ...saved, op: "get" } })).toMatchObject({ value: normal });
  expect(canvasAgentSession.getSnapshot().conversations).toEqual([normal]);
});

it("confirms relocation, reports the retained source, and handles folder cancellation", async () => {
  render(<AppDataSettings active />);
  const choose = await screen.findByRole("button", { name: "选择应用数据目录" });
  const apply = screen.getByRole("button", { name: "应用并迁移" });
  mocks.open.mockResolvedValueOnce(null);
  fireEvent.click(choose);
  await waitFor(() => expect(mocks.open).toHaveBeenCalledOnce());
  expect(data.calls.some(({ request }) => request.op === "relocate")).toBe(false);
  fireEvent.change(screen.getByLabelText("应用数据保存目录"), { target: { value: "D:\\手动目录" } });
  fireEvent.click(apply);
  await screen.findByRole("dialog");
  expect(data.calls.some(({ request }) => request.op === "relocate")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  mocks.open.mockResolvedValueOnce("D:\\新目录");
  fireEvent.click(choose);
  await waitFor(() => expect(screen.getByLabelText("应用数据保存目录")).toHaveValue("D:\\新目录"));
  expect(data.calls.some(({ request }) => request.op === "relocate")).toBe(false);
  fireEvent.click(apply);
  await screen.findByRole("dialog");
  expect(data.calls.some(({ request }) => request.op === "relocate")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "确认操作" }));
  expect(await screen.findByText(/原目录保留为副本，可确认后自行删除/)).toBeVisible();
  expect(data.calls).toContainEqual({ account: "Default", request: { op: "relocate", directory: "D:\\新目录" } });
});

it("keeps the data folder accessible when legacy history is corrupt", async () => {
  localStorage.setItem("video-material-summaries-v7", "{bad json");
  render(<AppDataSettings active />);
  expect(await screen.findByText(/旧视频总结数据损坏/)).toBeVisible();
  expect(screen.getByRole("button", { name: "打开应用数据目录" })).toBeEnabled();
});

it("blocks destructive management while a summary is generating", async () => {
  act(() => canvasAgentSession.update({ loading: true }));
  render(<AppDataSettings active />);
  expect(await screen.findByRole("button", { name: "应用并迁移" })).toBeDisabled();
  expect(screen.getByLabelText("应用数据保存目录")).toBeDisabled();
  expect(screen.getByRole("button", { name: "清理缓存" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "管理已保存的 AI 内容" }));
  expect(screen.getByRole("button", { name: "删除总结和课堂资料" })).toBeDisabled();
  expect(screen.queryByText("使用状态")).not.toBeInTheDocument();
});
