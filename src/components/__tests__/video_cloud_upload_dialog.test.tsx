import { invoke } from "@tauri-apps/api/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CanvasVideo } from "../../lib/model";
import VideoCloudUploadDialog from "../video_cloud_upload_dialog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class { onmessage = () => {}; } }));

const recording = { videoId: "a", source: "canvas", videoName: "第一节", playable: true, pptAvailable: false, subtitleAvailable: false } as CanvasVideo;
const second = { ...recording, videoId: "b", videoName: "第二节" };
const settings = { localDir: "D:/录像", cloudDir: "Canvas/课堂", conflict: "rename" };
const course = { id: "10", name: "课程", term: "秋季" };

beforeEach(() => {
  localStorage.clear();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "get_video_sync_settings") return settings as never;
    if (command === "get_video_play_info") return { videoPlayResponseVoList: [{}, {}] } as never;
    if (command === "is_ffmpeg_installed") return true as never;
    if (command === "browse_jbox_directory") return {
      path: settings.cloudDir, requestedPath: settings.cloudDir, fellBack: false,
      entries: [{ name: "新目录", type: "dir", path: settings.cloudDir + "/新目录" }],
    } as never;
    if (command === "list_jbox_directory") return [] as never;
    if (command === "run_video_sync_item") return { status: "completed", path: "Canvas/课堂/机位 1.mp4", notes: [] } as never;
  });
});
afterEach(cleanup);

it("probes tracks, browses a cloud directory, and directly queues the chosen materials", async () => {
  const onQueued = vi.fn();
  const close = vi.fn();
  render(<VideoCloudUploadDialog account="Default" course={course} scopes={[{ id: "lesson", title: "课堂标题", videos: [recording] }]}
    close={close} onQueued={onQueued} />);
  expect(screen.getByRole("dialog", { name: "小节资料存到交大云盘" })).toBeVisible();
  expect(screen.getByText("课堂标题")).toBeVisible();
  expect(await screen.findByRole("checkbox", { name: "机位 1（教师）" })).toBeChecked();
  fireEvent.click(screen.getByRole("checkbox", { name: "机位 2（屏幕）" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "PPT PDF" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "字幕" }));
  expect(within(screen.getByRole("group", { name: "PPT PDF" })).getByText(/PPT 切片暂未生成/)).toBeVisible();
  expect(within(screen.getByRole("group", { name: "字幕" })).getByText(/字幕.*暂未生成/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "更改目录" }));
  fireEvent.click(await screen.findByRole("button", { name: "新目录" }));
  fireEvent.click(await screen.findByRole("button", { name: "选择此目录" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "选择此目录" })).not.toBeInTheDocument());
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "遇到同名文件" }));
  fireEvent.click(screen.getByRole("option", { name: "覆盖已有文件" }));
  const upload = screen.getByRole("button", { name: "存到云盘" });
  expect(upload).toBeEnabled();
  fireEvent.click(upload);
  await waitFor(() => expect(onQueued).toHaveBeenCalledExactlyOnceWith(3));
  expect(close).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalledWith("plan_video_sync", expect.anything());
  expect(invoke).not.toHaveBeenCalledWith("save_video_sync_settings", expect.anything());
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("run_video_sync_item", expect.objectContaining({ request: expect.objectContaining({
    target: "cloud", settings: { ...settings, cloudDir: settings.cloudDir + "/新目录", conflict: "overwrite" },
  }) })));
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "run_video_sync_item")
    .map(([, args]) => (args as { request: { assets: unknown[] } }).request.assets[0])).toEqual([
    { kind: "video", track: 1 }, { kind: "ppt", track: 0 }, { kind: "subtitle", track: 0 },
  ]);
});

it("retries a failed probe and submits the same recordings directly", async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  let failures = 2;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === "get_video_play_info" && failures-- > 0) return Promise.reject("读取失败");
    return original(command, args);
  });
  const close = vi.fn();
  render(<VideoCloudUploadDialog account="Default" course={course} scopes={[{ id: "lesson", title: "课堂标题", videos: [recording, second] }]}
    close={close} onQueued={vi.fn()} />);
  expect(screen.getByRole("dialog", { name: "将 1 堂课 · 2 小节存到交大云盘" })).toBeVisible();
  expect(screen.getByRole("progressbar", { name: "正在读取可用机位" })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "重试" }));
  expect(await screen.findByRole("checkbox", { name: "机位 1（教师）" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "存到云盘" }));
  await waitFor(() => expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "run_video_sync_item")).toHaveLength(4));
  expect(close).toHaveBeenCalledOnce();
});
