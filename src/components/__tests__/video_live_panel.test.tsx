import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VideoLivePanel from "../video_live_panel";
import type { CanvasLiveList } from "../../lib/model";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../video_live_player", () => ({ default: ({ session, onClose }: { session: { id: string }; onClose: () => void }) => <div data-testid="live-player">直播 {session.id}<button onClick={onClose}>关闭直播</button></div> }));
const now = Date.parse("2026-10-12T14:00:00+08:00");
const list: CanvasLiveList = { serverTime: now, sessions: [
  { id: "live", teachingClassId: 2, title: "课程", teacherName: "老师", classroomName: "教室", beginTime: "2026-10-12 13:55", endTime: "2026-10-12 14:50", startTime: now - 60_000, finishTime: now + 600_000, enabled: true },
  { id: "next", teachingClassId: 2, title: "课程", teacherName: "老师", classroomName: "教室", beginTime: "2026-10-12 14:50", endTime: "2026-10-12 15:45", startTime: now + 600_000, finishTime: now + 1200_000, enabled: true },
] };
const tomorrow = {
  ...list.sessions[1], id: "tomorrow", beginTime: "2026-10-13 08:00", endTime: "2026-10-13 08:45",
  startTime: Date.parse("2026-10-13T08:00:00+08:00"), finishTime: Date.parse("2026-10-13T08:45:00+08:00"),
};
beforeEach(() => { vi.clearAllMocks(); mocks.invoke.mockResolvedValue(list); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
describe("live course panel", () => {
  it("keeps the empty schedule mounted during silent polling and manual refresh", async () => {
    vi.useFakeTimers();
    const emptyList = { sessions: [], serverTime: now };
    const message = "本课程今天暂无待播或正在进行的直播。";
    const progress = { name: "正在读取直播" };
    mocks.invoke.mockResolvedValueOnce(emptyList);
    const view = render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />);
    expect(screen.getByRole("progressbar", progress)).toBeInTheDocument();
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    await act(async () => {});
    const empty = screen.getByText(message);

    let finishPoll!: (value: CanvasLiveList) => void;
    mocks.invoke.mockReturnValueOnce(new Promise<CanvasLiveList>((resolve) => { finishPoll = resolve; }));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("progressbar", progress)).not.toBeInTheDocument();
    expect(screen.getByText(message)).toBe(empty);
    await act(async () => finishPoll(emptyList));

    mocks.invoke.mockResolvedValueOnce(emptyList);
    view.rerender(<VideoLivePanel canvasCourseId={10} refresh={1} playback="live" onModeChange={() => {}} />);
    expect(screen.getByRole("progressbar", progress)).toBeVisible();
    expect(screen.getByText(message)).toBe(empty);
    await act(async () => {});
    expect(screen.queryByRole("progressbar", progress)).not.toBeInTheDocument();
  });
  it("keeps the schedule out of replay and exposes it on switching to live", async () => {
    mocks.invoke.mockResolvedValueOnce({ sessions: [tomorrow], serverTime: now });
    const onModeChange = vi.fn();
    const view = render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="recording" onModeChange={onModeChange} />);
    await waitFor(() => expect(screen.queryByRole("progressbar")).not.toBeInTheDocument());
    expect(screen.queryByText(/2026-10-13 08:00/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "课堂直播" }));
    expect(onModeChange).toHaveBeenCalledWith("live");
    view.rerender(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={onModeChange} />);
    expect(screen.getByText(/2026-10-13 08:00/)).toBeVisible();
  });
  it("reveals ongoing live lessons in the live view", async () => {
    const onPlay = vi.fn();
    render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={onPlay} />);
    expect(await screen.findByText("直播中")).toBeVisible();
    const buttons = screen.getAllByRole("button", { name: "观看直播" });
    fireEvent.click(buttons[0]);
    expect(onPlay).toHaveBeenCalledOnce();
    expect(screen.getByTestId("live-player")).toHaveTextContent("直播 live");
  });
  it("opens a single live lesson from Today once and respects closing it across refreshes", async () => {
    const panel = (refresh: number) => <VideoLivePanel canvasCourseId={10} refresh={refresh} playback="live" joinKey="today" onModeChange={() => {}} />;
    const view = render(panel(0));
    await screen.findByTestId("live-player");
    fireEvent.click(screen.getByRole("button", { name: "关闭直播" }));
    view.rerender(panel(1));
    await waitFor(() => expect(screen.queryByRole("progressbar")).not.toBeInTheDocument());
    expect(screen.queryByTestId("live-player")).not.toBeInTheDocument();
  });
  it("keeps following the live schedule off-page and pauses polling after closing", async () => {
    vi.useFakeTimers();
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />); });
    fireEvent.click(screen.getAllByRole("button", { name: "观看直播" })[0]);
    const player = screen.getByTestId("live-player");
    view.rerender(<VideoLivePanel visible={false} canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(mocks.invoke).toHaveBeenCalledTimes(3); expect(screen.getByTestId("live-player")).toBe(player);
    await act(async () => { view.rerender(<VideoLivePanel visible canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />); });
    expect(mocks.invoke).toHaveBeenCalledTimes(3); expect(screen.getByTestId("live-player")).toBe(player);
    fireEvent.click(screen.getByRole("button", { name: "关闭直播" }));
    view.rerender(<VideoLivePanel visible={false} canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />);
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(mocks.invoke).toHaveBeenCalledTimes(3);
  });
  it("waits through the break and follows the next lesson off-page without remounting", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const schedule = [
      { ...list.sessions[0], finishTime: now + 2000 },
      { ...list.sessions[1], startTime: now + 4000, finishTime: now + 8000 },
    ];
    mocks.invoke.mockResolvedValue({ sessions: schedule, serverTime: now });
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />); });
    fireEvent.click(screen.getAllByRole("button", { name: "观看直播" })[0]);
    const player = screen.getByTestId("live-player");
    view.rerender(<VideoLivePanel visible={false} canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />);
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(player).toHaveTextContent("直播 live");
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(screen.getByTestId("live-player")).toBe(player);
    expect(player).toHaveTextContent("直播 next");
  });
  it("does not reopen a closed live player when the next lesson starts", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    mocks.invoke.mockResolvedValue({ sessions: [
      { ...list.sessions[0], finishTime: now + 2000 },
      { ...list.sessions[1], startTime: now + 4000, finishTime: now + 8000 },
    ], serverTime: now });
    await act(async () => { render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />); });
    fireEvent.click(screen.getAllByRole("button", { name: "观看直播" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "关闭直播" }));
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByTestId("live-player")).not.toBeInTheDocument();
  });
  it("stops background polling after the day's final lesson", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    mocks.invoke.mockResolvedValue({ sessions: [{ ...list.sessions[0], finishTime: now + 2000 }], serverTime: now });
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />); });
    fireEvent.click(screen.getByRole("button", { name: "观看直播" }));
    view.rerender(<VideoLivePanel visible={false} canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    const calls = mocks.invoke.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(mocks.invoke).toHaveBeenCalledTimes(calls);
  });
  it("shows today's lessons and lets users expand and collapse later lessons", async () => {
    mocks.invoke.mockResolvedValue({ ...list, sessions: [...list.sessions, tomorrow] });
    const onPlay = vi.fn();
    const view = render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={onPlay} />);
    await screen.findByText("直播中");
    expect(mocks.invoke).toHaveBeenCalledWith("get_video_live_sessions", { canvasCourseId: 10, teachingClassId: undefined });
    const buttons = screen.getAllByRole("button", { name: "观看直播" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toBeEnabled(); expect(screen.getByText("未开始")).toBeVisible();
    const schedule = screen.getByRole("button", { name: "查看安排" });
    expect(schedule).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(schedule);
    expect(screen.getByText(/2026-10-13 08:00/)).toBeVisible();
    expect(screen.getAllByRole("button", { name: "观看直播" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "收起安排" }));
    expect(screen.queryByText(/2026-10-13 08:00/)).not.toBeInTheDocument();
    fireEvent.click(buttons[0]); expect(onPlay).toHaveBeenCalledOnce();
    expect(screen.getByTestId("live-player")).toHaveTextContent("直播 live");
    view.rerender(<VideoLivePanel canvasCourseId={10} refresh={0} playback="recording" onModeChange={onPlay} />);
    expect(screen.queryByTestId("live-player")).not.toBeInTheDocument();
  });
  it("provides retry after a list error and shows a real empty state", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("连接失败"));
    render(<VideoLivePanel teachingClassId={2} refresh={0} playback="live" onModeChange={() => {}} />);
    await screen.findByText(/读取直播失败/);
    mocks.invoke.mockResolvedValueOnce({ sessions: [], serverTime: now });
    fireEvent.click(screen.getByRole("button", { name: "刷新直播" }));
    await screen.findByText("本课程今天暂无待播或正在进行的直播。");
    expect(screen.queryByText(/读取直播失败/)).not.toBeInTheDocument();
  });
  it("ignores stale list requests when the course changes", async () => {
    let finish!: (value: CanvasLiveList) => void;
    mocks.invoke.mockImplementationOnce(() => new Promise<CanvasLiveList>((resolve) => { finish = resolve; }));
    const view = render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />);
    view.rerender(<VideoLivePanel canvasCourseId={20} refresh={0} playback="live" onModeChange={() => {}} />);
    await screen.findByText("直播中");
    finish({ sessions: [], serverTime: now });
    await waitFor(() => expect(screen.getByText("直播中")).toBeInTheDocument());
  });
});

it("treats an unconfigured course as empty and stops automatic polling until manually refreshed", async () => {
  vi.useFakeTimers();
  mocks.invoke.mockRejectedValueOnce("Error: Failed to download video 当前课程暂未安排直录播。。");
  await act(async () => { render(<VideoLivePanel canvasCourseId={10} refresh={0} playback="live" onModeChange={() => {}} />); });
  expect(screen.getByText("当前课程暂未安排直录播。")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
  expect(mocks.invoke).toHaveBeenCalledOnce();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "刷新直播" })); });
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("当前课程暂未安排直录播。")).not.toBeInTheDocument();
});
