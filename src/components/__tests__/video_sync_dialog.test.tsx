import { invoke } from "@tauri-apps/api/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CanvasVideo } from "../../lib/model";
import type { VideoSyncItemResult, VideoSyncPlan, VideoSyncProgress } from "../../lib/video_sync";
import VideoSyncDialog from "../video_sync_dialog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class { onmessage = () => {}; } }));

const settings = { localDir: "D:/秋季/课程 [10]/视频", cloudDir: "Canvas/秋季/课程/视频", conflict: "rename" };
const recording = (videoId: string, courseBeginTime: string) => ({
  videoId, courseBeginTime, courseEndTime: courseBeginTime.replace(":00", ":45"), videoName: `录像 ${videoId}`, source: "canvas", playable: true,
} as CanvasVideo);
const first = recording("a", "2026-12-09 08:00");
const second = recording("b", "2026-12-09 09:00");
const third = recording("c", "2026-12-07 08:00");
const dates = [
  { id: "2026-12-09", label: "第13周 周三 · 12-09", recordings: [first, second] },
  { id: "2026-12-07", label: "第13周 周一 · 12-07", recordings: [third] },
];
const plan: VideoSyncPlan = { cancelled: false, items: [{ key: "canvas:a", title: "录像 a", asset: { kind: "video", track: 1 }, state: "new" }] };
const result: VideoSyncItemResult = { status: "completed", path: "D:/同步.mp4", notes: ["录像 a：未找到可用字幕，已导出原视频"] };

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "get_video_sync_settings") return settings as never;
    if (command === "is_ffmpeg_installed") return true as never;
    if (command === "plan_video_sync") return plan as never;
    if (command === "run_video_sync_item") return result as never;
    if (command === "get_video_play_info") return { videoPlayResponseVoList: [{}, {}, {}] } as never;
  });
});
afterEach(cleanup);

async function show(overrides: Partial<Parameters<typeof VideoSyncDialog>[0]> = {}) {
  const view = render(<VideoSyncDialog account="Default" course={{ id: "10", name: "课程", term: "秋季" }}
    dates={dates} recordings={[first, second, third]} selected={[]} close={vi.fn()} visible {...overrides} />);
  await screen.findByText("课程 [10]", { exact: false });
  return view;
}

function preset(name: string) {
  return within(screen.getByRole("group", { name: "快捷范围预设" })).getByRole("button", { name });
}

function expectPlanKeys(...keys: string[]) {
  expect(invoke).toHaveBeenLastCalledWith("plan_video_sync", expect.objectContaining({
    request: expect.objectContaining({ recordings: keys.map((key) => expect.objectContaining({ key: `canvas:${key}` })) }),
  }));
}

it("uses a height-constrained dialog and a horizontal stepper on a compact desktop", async () => {
  await show();
  const dialog = screen.getByRole("dialog", { name: "同步课堂录像与资料" });
  expect(dialog).toHaveStyle({ maxHeight: "calc(100vh - 32px)" });
  expect(dialog.querySelector(".MuiStepper-horizontal")).toBeInTheDocument();
  expect(dialog.querySelector(".MuiStepper-alternativeLabel")).not.toBeInTheDocument();
});

it("preselects the latest date when the list and player have no selection", async () => {
  await show();
  expect(preset("最近 1 次课")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("checkbox", { name: /周三 · 12-09/ })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /周一 · 12-07/ })).not.toBeChecked();
  const preview = screen.getByRole("button", { name: "预览差异" });
  fireEvent.click(preset("清空"));
  expect(preview).toBeDisabled();
  fireEvent.click(preset("最近 3 次课"));
  expect(screen.getByText("已选 2 天 · 3 小节")).toBeVisible();
  fireEvent.click(preset("最近 1 次课"));
  fireEvent.click(preview);
  await screen.findByText("待同步 1");
  expectPlanKeys("a", "b");
  expect(vi.mocked(invoke).mock.calls.map(([command]) => command).filter((command) => command !== "is_ffmpeg_installed"))
    .toEqual(["get_video_sync_settings", "plan_video_sync"]);
});

it("prioritizes list selections and can expand to their dates or the full course", async () => {
  await show({ selected: [first], activeVideo: third });
  expect(preset("列表已选（1）")).toHaveAttribute("aria-pressed", "true");
  const day = screen.getByRole("checkbox", { name: /周三 · 12-09/ });
  expect(day).toBePartiallyChecked();
  expect(screen.getByRole("checkbox", { name: "第 1 节 · 08:00–08:45" })).toBeChecked();
  const secondSection = screen.getByRole("checkbox", { name: "第 2 节 · 09:00–09:45" });
  expect(secondSection).not.toBeChecked();
  fireEvent.click(preset("已选对应日期"));
  expect(day).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: /收起日期.*12-09/ }));
  expect(screen.queryByRole("checkbox", { name: "第 2 节 · 09:00–09:45" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /展开日期.*12-09/ }));
  fireEvent.click(secondSection);
  expect(day).toBePartiallyChecked();
  fireEvent.click(screen.getByRole("button", { name: "预览差异" }));
  await screen.findByText("待同步 1");
  expectPlanKeys("a");
  fireEvent.click(screen.getByRole("button", { name: "返回上一步" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /周三 · 12-09/ }));
  fireEvent.click(screen.getByRole("button", { name: "预览差异" }));
  await screen.findByText("待同步 1");
  expectPlanKeys("a", "b");
  fireEvent.click(screen.getByRole("button", { name: "返回上一步" }));
  fireEvent.click(preset("当前课程全部"));
  expect(preset("当前课程全部")).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "预览差异" }));
  await screen.findByText("待同步 1");
  expectPlanKeys("a", "b", "c");
});

it("shows the backend reason for a pending PPT in the sync preview", async () => {
  const reason = "PPT 切片暂未生成（交大平台通常晚于回放生成）";
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) => command === "plan_video_sync"
    ? Promise.resolve({ cancelled: false, items: [{ key: "canvas:a", title: "录像 a", asset: { kind: "ppt", track: 0 }, state: "unavailable", reason }] }) as Promise<never>
    : original(command, args));
  const pending = { ...first, pptAvailable: false, subtitleAvailable: true };
  await show({ selected: [pending], recordings: [pending, second, third] });
  fireEvent.click(screen.getByRole("checkbox", { name: "视频" }));
  expect(screen.queryByRole("combobox", { name: "字幕内嵌方式" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /PPT/ }));
  expect(within(screen.getByRole("group", { name: "PPT PDF" })).getByText(new RegExp("PPT 切片暂未生成"))).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "预览差异" }));
  const unavailable = await screen.findByRole("button", { name: "不可用（1）" });
  expect(unavailable).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText(reason)).not.toBeInTheDocument();
  expect(screen.getByText("所选范围内没有待同步的新资料")).toBeVisible();
  fireEvent.click(unavailable);
  expect(await screen.findByText(reason)).toBeVisible();
  expect(screen.getByRole("button", { name: "保存目标设置" })).toBeEnabled();
});

it("uses the current playback date without a list selection and probes extra tracks only on request", async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) => command === "plan_video_sync"
    ? Promise.resolve({ ...plan, items: [{ ...plan.items[0], key: "canvas:c", title: "录像 c" }] }) as Promise<never>
    : original(command, args));
  await show({ activeVideo: third });
  expect(preset("当前播放日")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("checkbox", { name: "机位 1（教师）" })).toBeChecked();
  const screenTrack = screen.getByRole("checkbox", { name: "机位 2（屏幕）" });
  expect(screenTrack).not.toBeChecked();
  expect(screen.getByText(/缺少所选机位的小节会自动跳过/)).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: "机位 3" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "检查更多机位" }));
  expect(invoke).toHaveBeenLastCalledWith("get_video_play_info", { source: "canvas", videoId: "c" });
  expect(await screen.findByRole("checkbox", { name: "机位 3" })).not.toBeChecked();
  fireEvent.click(screenTrack);
  const dub = screen.getByRole("checkbox", { name: /为无声 PPT 机位补录/ });
  expect(dub).toBeEnabled();
  expect(dub).not.toBeChecked();
  fireEvent.click(dub);
  fireEvent.mouseDown(within(screen.getByRole("group", { name: "视频" })).getByRole("combobox", { name: "字幕内嵌方式" }));
  fireEvent.click(screen.getByRole("option", { name: /封装软字幕轨道/ }));
  fireEvent.click(screen.getByRole("button", { name: "预览差异" }));
  await screen.findByText("待同步 1");
  expectPlanKeys("c");
  expect(invoke).toHaveBeenLastCalledWith("plan_video_sync", expect.objectContaining({ request: expect.objectContaining({
    assets: [{ kind: "video", track: 1 }, { kind: "video", track: 2 }],
    dubSilentTracks: true,
    subtitleEmbed: "soft",
  }) }));
  fireEvent.click(screen.getByRole("button", { name: "开始同步（1）" }));
  expect(await screen.findByText("已完成 1 项 · 失败 0 项 · 跳过 0 项")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("run_video_sync_item", expect.objectContaining({ request: expect.objectContaining({ dubSilentTracks: true, subtitleEmbed: "soft" }) }));
  expect(screen.getByText(/未找到可用字幕，已导出原视频/)).toBeVisible();
  expect(screen.getByRole("button", { name: "打开本地目录" })).toBeEnabled();
});

it("selects the sync target by keyboard and previews the edited cloud destination", async () => {
  await show();
  const local = screen.getByRole("radio", { name: "同步到本地目录" });
  const cloud = screen.getByRole("radio", { name: "同步到交大云盘" });
  expect(local).toBeChecked();
  fireEvent.keyDown(local, { key: "ArrowRight" });
  expect(cloud).toBeChecked();
  expect(cloud).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "更改目录" }));
  const directory = screen.getByRole("textbox", { name: "云盘目录" });
  expect(directory).toHaveValue(settings.cloudDir);
  fireEvent.change(directory, { target: { value: "录像/本周" } });
  fireEvent.click(screen.getByRole("button", { name: "预览差异" }));
  expect(await screen.findByText("待同步 1")).toBeVisible();
  expect(invoke).toHaveBeenLastCalledWith("plan_video_sync", expect.objectContaining({ request: expect.objectContaining({
    target: "cloud", settings: { ...settings, cloudDir: "录像/本周" },
  }) }));
  fireEvent.click(screen.getByRole("button", { name: "配置同步选项" }));
  expect(screen.getByRole("textbox", { name: "云盘目录" })).toHaveValue("录像/本周");
});

it("cancels a pending comparison, restores controls, and ignores stale IPC messages", async () => {
  await show();
  const preview = screen.getByRole("button", { name: "预览差异" });
  const original = vi.mocked(invoke).getMockImplementation()!;
  let resolve!: (value: VideoSyncPlan) => void;
  const pending = new Promise<VideoSyncPlan>((resolvePending) => { resolve = resolvePending; });
  vi.mocked(invoke).mockImplementation((name, args) => name === "plan_video_sync" ? pending as Promise<never> : original(name, args));
  fireEvent.click(preview);
  const [, args] = vi.mocked(invoke).mock.lastCall!;
  const { operationId, onProgress } = args as { operationId: string; onProgress: { onmessage: (update: VideoSyncProgress) => void } };
  const progress = { item: 1, count: 2, title: "录像 a", stage: "正在处理资料", processed: 5, total: 10 };
  act(() => onProgress.onmessage(progress));
  expect(screen.getByRole("progressbar", { name: "比对进度" })).toHaveAttribute("aria-valuenow", "50");
  fireEvent.click(screen.getByRole("button", { name: "取消比对" }));
  expect(invoke).toHaveBeenLastCalledWith("cancel_video_sync", { operationId });
  expect(screen.getByText("已取消比对")).toBeVisible();
  expect(screen.getByRole("button", { name: "预览差异" })).toBeEnabled();
  await act(async () => { onProgress.onmessage(progress); resolve(plan); });
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  expect(screen.queryByText("待同步 1")).not.toBeInTheDocument();
});

it("groups the review by status and recording and enqueues only confirmed assets", async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  const items: VideoSyncPlan["items"] = [
    plan.items[0],
    { ...plan.items[0], asset: { kind: "ppt", track: 0 } },
    { ...plan.items[0], title: "录像 b", key: "canvas:b", state: "current" },
    { ...plan.items[0], title: "录像 c", key: "canvas:c", state: "unavailable", reason: "该小节暂无录像" },
  ];
  vi.mocked(invoke).mockImplementation((command, args) => command === "plan_video_sync"
    ? Promise.resolve({ ...plan, items }) as Promise<never> : original(command, args));
  await show({ selected: [first, second, third] });
  fireEvent.click(screen.getByRole("button", { name: "预览差异" }));
  expect(await screen.findByRole("button", { name: "待同步（2）" })).toHaveAttribute("aria-expanded", "true");
  const current = screen.getByRole("button", { name: "已最新（1）" });
  expect(current).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: "不可用（1）" })).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(current);
  expect(await screen.findByText("录像 b")).toBeVisible();
  expect(screen.getAllByText("录像 a")).toHaveLength(1);
  const selectAll = screen.getByRole("checkbox", { name: "全选待同步" });
  fireEvent.click(selectAll);
  expect(screen.getByRole("button", { name: "开始同步（0）" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "录像 a · 机位 1" }));
  expect(selectAll).toBePartiallyChecked();
  fireEvent.click(screen.getByRole("button", { name: "开始同步（1）" }));
  expect(await screen.findByText("已完成 1 项 · 失败 0 项 · 跳过 0 项")).toBeVisible();
  const calls = vi.mocked(invoke).mock.calls.filter(([name]) => name === "run_video_sync_item");
  expect(calls).toEqual([["run_video_sync_item", expect.objectContaining({
    request: expect.objectContaining({ assets: [{ kind: "video", track: 1 }], recordings: [expect.objectContaining({ key: "canvas:a" })] }),
  })]]);
});

it("runs different recordings in parallel, retries failures, and cancels the queued and running tasks", async () => {
  type Running = {
    operationId: string;
    onProgress: { onmessage: (update: VideoSyncProgress) => void };
    resolve: (result: VideoSyncItemResult) => void;
    reject: (reason: string) => void;
  };
  const items: VideoSyncPlan["items"] = [first, second, third, recording("d", "2026-12-07 10:00")]
    .map((video) => ({ ...plan.items[0], key: "canvas:" + video.videoId, title: video.videoName }));
  const running: Running[] = [];
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === "plan_video_sync") return Promise.resolve({ ...plan, items }) as Promise<never>;
    if (command === "run_video_sync_item") return new Promise((resolve, reject) => {
      running.push({ ...(args as Pick<Running, "operationId" | "onProgress">), resolve, reject });
    });
    if (command === "cancel_video_sync") running.find(({ operationId }) => operationId === (args as Running).operationId)?.resolve({ status: "cancelled" });
    return original(command, args);
  });
  const fourth = recording("d", "2026-12-07 10:00");
  await show({ selected: [first, second, third, fourth], recordings: [first, second, third, fourth] });
  fireEvent.click(screen.getByRole("button", { name: "预览差异" }));
  fireEvent.click(await screen.findByRole("button", { name: "开始同步（4）" }));
  await waitFor(() => expect(running).toHaveLength(3));
  expect(screen.getByText("运行中 3 · 排队 1 · 失败 0")).toBeVisible();
  act(() => running[0].onProgress.onmessage({ item: 1, count: 1, title: "", stage: "正在下载机位 1", processed: 1024, total: 2048, transfer: "download" }));
  expect(screen.getByText("正在下载机位 1 · 50%")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "取消排队中任务" }));
  await act(async () => running[0].reject("连接已断开"));
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(running).toHaveLength(4));
  expect(running[3].operationId).not.toBe(running[0].operationId);
  fireEvent.click(screen.getByRole("button", { name: "取消同步" }));
  expect(await screen.findByText(/已取消 4 项/)).toBeVisible();
  for (const { operationId } of running.slice(1)) {
    expect(invoke).toHaveBeenCalledWith("cancel_video_sync", { operationId });
  }
});
