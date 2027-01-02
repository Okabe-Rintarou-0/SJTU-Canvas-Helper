import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import VideoLibraryPlayer from "../video_library_player";
import { Link, MemoryRouter } from "react-router-dom";
import RetainedVideoWorkspace from "../retained_video_workspace";
import type { CanvasVideo } from "../../lib/model";

const mocks = vi.hoisted(() => ({ download: vi.fn(), resolve: vi.fn(), port: 9999 }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({ srt: "" })), Channel: class { onmessage = () => {}; } }));
vi.mock("../../lib/config", () => ({ getConfig: async () => ({ proxy_port: mocks.port }) }));
vi.mock("../../lib/video_library_tasks", () => ({ resolveRecording: mocks.resolve, recordingRequest: () => ({}), enqueueVideoTrack: mocks.download }));
const recording = { source: "canvas", videoId: "a", videoName: "第一节", courseBeginTime: "2026-09-28 08:00", playable: true } as CanvasVideo;
const downloadCourse = { id: "10", name: "课程", term: "2026-2027 秋" };
function captions(srt = "", source: "canvas" | "canvasAi" | "local" = "canvas") {
  return { tracks: srt ? [{ source, srt, fullSrt: srt, chatterCount: 0 }] : [], warnings: [] };
}
const tracks = [{ id: 1, rtmpUrlHdv: "https://example.test/one.mp4" }, { id: 2, rtmpUrlHdv: "https://example.test/two.mp4" }];
beforeEach(() => {
  localStorage.clear();
  mocks.port = 9999;
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.mocked(invoke).mockImplementation(async () => captions() as never);
  mocks.resolve.mockResolvedValue({ source: "canvas", info: { videoPlayResponseVoList: tracks } });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { Object.defineProperty(this, "paused", { configurable: true, value: false }); return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { Object.defineProperty(this, "paused", { configurable: true, value: true }); });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); });
async function load(onTopicChange?: (key: string, topic: string) => void) {
  render(<VideoLibraryPlayer course={downloadCourse} session={{ id: "a", title: "课堂", videos: [recording] }} initialKey="canvas:a" onTopicChange={onTopicChange} onClose={() => {}} onSummarize={() => {}} />);
  await screen.findByRole("button", { name: "倍速" });
}
function closePanel(name: string) {
  fireEvent.keyDown(screen.getByRole("dialog", { name }).parentElement!, { key: "Escape" });
}
describe("video player compatibility", () => {
  it("refreshes a stuck playing video once after the latest speed change", async () => {
    await load();
    const video = document.querySelector("video")!;
    await video.play();
    Object.defineProperty(video, "readyState", { value: 4 });
    const seek = vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set");
    vi.useFakeTimers();
    fireEvent.keyDown(window, { key: "]" });
    act(() => vi.advanceTimersByTime(200));
    fireEvent.keyDown(window, { key: "]" });
    act(() => vi.advanceTimersByTime(200));
    expect(seek).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(500));
    expect(video.playbackRate).toBe(1.5);
    expect(seek).toHaveBeenCalledExactlyOnceWith(0);
    expect(video.paused).toBe(false);
    fireEvent.keyDown(window, { key: "]" });
    fireEvent.pause(video);
    act(() => vi.advanceTimersByTime(500));
    expect(seek).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["https://live.sjtu.edu.cn/vod/0_track.mp4", 0, false],
    ["https://videos.sjtu.edu.cn/vod/archive/7_track.mp4", 7, false],
    ["https://videos.sjtu.edu.cn/vod/archive/0_track.mp4", 0, false],
    ["https://videos.sjtu.edu.cn/vod/archive/unknown.mp4", 3, true],
  ] as const)("only probes Web Audio for unknown tracks without companion audio (%s)", async (rtmpUrlHdv, cdviChannelNum, observe) => {
    const createMediaElementSource = vi.fn(() => ({ connect: vi.fn() }));
    vi.stubGlobal("AudioContext", class {
      createMediaElementSource = createMediaElementSource;
      state = "running";
      close = async () => {};
      createAnalyser = () => ({ fftSize: 32, getFloatTimeDomainData: () => {} });
    });
    vi.mocked(invoke).mockImplementation(async (command) => command === "prepare_proxy" ? true : captions());
    mocks.resolve.mockResolvedValue({ source: "legacy", info: { videoPlayResponseVoList: [tracks[0], { id: 2, rtmpUrlHdv, cdviChannelNum }] } });
    await load();
    fireEvent.click(screen.getByRole("button", { name: "机位与播放源" }));
    fireEvent.click(screen.getByRole("button", { name: "机位 2" }));
    fireEvent.playing(document.querySelector("video")!);
    expect(createMediaElementSource).toHaveBeenCalledTimes(observe ? 1 : 0);
  });
  it("retries a sidebar citation when the target becomes seekable without starting playback", async () => {
    const props = { compact: true, session: { id: "a", title: "课堂", videos: [recording] },
      initialKey: "canvas:a", onClose: vi.fn() };
    const view = render(<VideoLibraryPlayer {...props} seconds={12.54} />);
    const video = await waitFor(() => {
      const element = document.querySelector("video");
      expect(element).toBeInTheDocument();
      return element!;
    });
    let bufferedEnd = 2;
    Object.defineProperty(video, "seekable", {
      configurable: true, get: () => ({ length: 1, start: () => 0, end: () => bufferedEnd }),
    });
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(0);
    expect(screen.getByText(/正在定位.*00:12/)).toBeVisible();
    bufferedEnd = 80;
    fireEvent.progress(video);
    expect(video.currentTime).toBe(12.54);

    let seeking = true;
    Object.defineProperty(video, "seeking", { configurable: true, get: () => seeking });
    view.rerender(<VideoLibraryPlayer {...props} seconds={37.8} />);
    expect(video.currentTime).toBe(12.54);
    seeking = false;
    fireEvent.seeked(video);
    expect(video.currentTime).toBe(37.8);
    Object.defineProperty(video, "readyState", { configurable: true, value: 3 });
    fireEvent.canPlay(video);
    expect(screen.queryByText(/正在定位/)).not.toBeInTheDocument();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("reports the current section to the timeline when switching lessons", async () => {
    const onActiveChange = vi.fn();
    const onSummarize = vi.fn();
    const onAsk = vi.fn(() => true);
    const next = { ...recording, videoId: "b", courseBeginTime: "2026-09-28 08:55" };
    render(<VideoLibraryPlayer session={{ id: "day", title: "课堂", videos: [recording, next] }} initialKey="canvas:a"
      onActiveChange={onActiveChange} onClose={() => {}} onSummarize={onSummarize} onAsk={onAsk} />);
    await screen.findByRole("button", { name: "倍速" });
    expect(onActiveChange).toHaveBeenLastCalledWith("canvas:a");
    fireEvent.click(screen.getByRole("button", { name: "第 2 节 · 08:55" }));
    await waitFor(() => expect(onActiveChange).toHaveBeenLastCalledWith("canvas:b"));
    fireEvent.click(screen.getByRole("button", { name: "总结当前小节" }));
    expect(onSummarize).toHaveBeenCalledWith(next);
    const player = document.querySelector("video")!;
    player.currentTime = 125.125;
    await player.play();
    fireEvent.click(screen.getByRole("button", { name: "问 Agents" }));
    expect(onAsk).toHaveBeenCalledWith(next, 125125);
    expect(player.paused).toBe(true);
  });
  it("switches day playlists without reading the previous selection from the new day", async () => {
    const props = { onClose: vi.fn(), onSummarize: vi.fn() };
    const first = { id: "date:2026-09-28", title: "第一天", videos: [recording] };
    const nextRecording = { ...recording, videoId: "next-day", courseBeginTime: "2026-09-29 08:00" };
    const second = { id: "date:2026-09-29", title: "第二天", videos: [nextRecording] };
    const view = render(<VideoLibraryPlayer {...props} session={first} initialKey="canvas:a" />);
    await screen.findByRole("button", { name: "倍速" });
    view.rerender(<VideoLibraryPlayer {...props} session={second} initialKey="canvas:next-day" />);
    await waitFor(() => expect(mocks.resolve).toHaveBeenLastCalledWith(nextRecording));
    expect(screen.getByRole("button", { name: "总结当前小节" })).toBeEnabled();
    view.rerender(<VideoLibraryPlayer {...props} session={first} initialKey="missing-key" />);
    await waitFor(() => expect(mocks.resolve).toHaveBeenLastCalledWith(recording));
    expect(screen.getByRole("button", { name: "第 1 节 · 08:00" })).toHaveAttribute("aria-current", "true");
    view.rerender(<VideoLibraryPlayer {...props} session={{ ...first, videos: [] }} initialKey="missing-key" />);
    expect(screen.getByText("此播放范围内没有录像。")).toBeVisible();
  });
  it("shows Canvas AI+ and omits another proofreading action", async () => {
    vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:optimized"; static revokeObjectURL = vi.fn(); });
    vi.mocked(invoke).mockResolvedValue(captions("1\n00:00:01,000 --> 00:00:02,000\n精校字幕\n", "canvasAi") as never);
    await load();
    fireEvent.click(screen.getByRole("button", { name: "字幕" }));
    expect(await screen.findByRole("button", { name: "Canvas AI+" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "AI 精校字幕" })).not.toBeInTheDocument();

  });
  it("proofreads only on request and replaces the caption track without restarting playback", async () => {
    let count = 0;
    const revoke = vi.fn();
    vi.stubGlobal("URL", class extends URL { static createObjectURL = vi.fn(() => `blob:caption-${++count}`); static revokeObjectURL = revoke; });
    const original = "1\n00:00:01,000 --> 00:00:02,000\n一路规约\n";
    const corrected = original.replace("一路规约", "移入规约");
    vi.mocked(invoke).mockImplementation(async (command: string) => command === "proofread_video_subtitles"
      ? { material: { srt: corrected }, report: { topic: "移入规约与语法分析", lineCount: 1, changedLines: 1, elapsedMs: 1234, cached: false, excludeFromSummary: [{id:0,reason:"chatter"}] } } as never
      : captions(original) as never);
    const onTopicChange = vi.fn();
    await load(onTopicChange);
    fireEvent.click(screen.getByRole("button", { name: "字幕" }));
    const button = await screen.findByRole("button", { name: "AI 精校字幕" });
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "proofread_video_subtitles")).toBe(false);
    const video = document.querySelector("video")!;
    video.currentTime = 40;
    fireEvent.click(button);
    expect(await screen.findByText(/精校完成 · 1.2 秒/)).toBeVisible();
    expect(onTopicChange).toHaveBeenCalledWith("canvas:a", "移入规约与语法分析");
    expect(document.querySelector("video")).toBe(video);
    expect(video.currentTime).toBe(40);
    await waitFor(() => expect(video.querySelector("track")).toHaveAttribute("src", "blob:caption-2"));
    expect(revoke).toHaveBeenCalledWith("blob:caption-1");
  });
  it("cancels only the active proofreading turn and allows another attempt", async () => {
    vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:original"; static revokeObjectURL = vi.fn(); });
    const turns: string[] = [];
    let cancel: () => void;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const data = args as { requestId: string; canvasCourseId: number };
      if (command === "proofread_video_subtitles") {
        expect(data.canvasCourseId).toBe(10);
        turns.push(data.requestId);
        if (turns.length > 1) throw new Error("retry reached model");
        return new Promise<never>((_, reject) => { cancel = () => reject(new Error("精校已取消")); });
      }
      if (command === "stop_canvas_agent") {
        expect(data.requestId).toBe(turns[0]);
        cancel();
        return undefined as never;
      }
      return captions("1\n00:00:01,000 --> 00:00:02,000\n原文\n") as never;
    });
    await load();
    fireEvent.click(screen.getByRole("button", { name: "字幕" }));
    fireEvent.click(await screen.findByRole("button", { name: "AI 精校字幕" }));
    fireEvent.click(await screen.findByRole("button", { name: "取消精校" }));
    fireEvent.click(await screen.findByRole("button", { name: "AI 精校字幕" }));
    await screen.findByText(/retry reached model/);
    expect(new Set(turns).size).toBe(2);
    expect(document.querySelector("track")).toHaveAttribute("src", "blob:original");
  });
  it("keeps the existing caption track when proofreading fails", async () => {
    vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:original"; static revokeObjectURL = vi.fn(); });
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "proofread_video_subtitles") throw new Error("LLM error: 无效字幕编号");
      return captions("1\n00:00:01,000 --> 00:00:02,000\n原文\n") as never;
    });
    await load();
    fireEvent.click(screen.getByRole("button", { name: "字幕" }));
    fireEvent.click(await screen.findByRole("button", { name: "AI 精校字幕" }));
    expect(await screen.findByText("字幕精校失败：无效字幕编号；继续使用当前字幕。")).toBeVisible();
    expect(document.querySelector("track")).toHaveAttribute("src", "blob:original");
  });
  it("switches subtitle versions reversibly and can include marked chatter without restarting playback", async () => {
    let count = 0;
    vi.stubGlobal("URL", class extends URL { static createObjectURL = () => `blob:${++count}`; static revokeObjectURL = vi.fn(); });
    vi.mocked(invoke).mockResolvedValue({ tracks: [
      { source: "local", srt: "精校授课", fullSrt: "片头、精校授课、片尾", chatterCount: 2 },
      { source: "canvas", srt: "原始字幕", fullSrt: "原始字幕", chatterCount: 0 },
    ], warnings: [] } as never);
    await load();
    const video = document.querySelector("video")!;
    video.currentTime = 12;
    fireEvent.click(screen.getByRole("button", { name: "字幕" }));
    fireEvent.click(await screen.findByRole("button", { name: "Canvas 原始字幕" }));
    expect(video.querySelector("track")).toHaveAttribute("src", "blob:2");
    fireEvent.click(await screen.findByRole("button", { name: "AI 精校字幕" }));
    expect(video.querySelector("track")).toHaveAttribute("src", "blob:3");
    fireEvent.click(screen.getByRole("switch", { name: "显示课前课后字幕" }));
    expect(video.querySelector("track")).toHaveAttribute("src", "blob:4");
    expect(document.querySelector("video")).toBe(video);
    expect(video.currentTime).toBe(12);
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "reset_video_subtitle_proofread")).toBe(false);
  });
  it("guides proxy failures to port settings and retries with the updated port", async () => {
    mocks.resolve.mockResolvedValue({ source: "canvas", info: { videoPlayResponseVoList: [
      { id: 1, rtmpUrlHdv: "https://videos.sjtu.edu.cn/vod/a.mp4" },
    ] } });
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "prepare_proxy") throw new Error("Failed to download video 播放代理无法绑定 127.0.0.1:9999：error creating server listener (os error 10013)");
      return captions() as never;
    });
    render(<MemoryRouter><VideoLibraryPlayer session={{ id: "a", title: "课堂", videos: [recording] }} initialKey="canvas:a" onClose={() => {}} onSummarize={() => {}} /></MemoryRouter>);
    expect(await screen.findByRole("link", { name: "配置播放代理端口" })).toHaveAttribute("href", "/settings?focus=proxy-port");
    expect(screen.getByText("播放代理端口 9999 无法使用，请更换端口后重试。")).toBeVisible();
    expect(screen.queryByText(/Failed to download video/)).not.toBeInTheDocument();
    expect(screen.queryByText(/请前往「设置/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("技术详情"));
    expect(screen.getByText(/os error 10013/)).toBeVisible();
    mocks.port = 3031;
    vi.mocked(invoke).mockImplementation(async (command: string) => command === "prepare_proxy" ? true as never : captions() as never);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("button", { name: "倍速" });
    expect(document.querySelector("video")).toHaveAttribute("src", "http://localhost:3031/canvas-vod/a.mp4");
    expect(screen.queryByRole("link", { name: "配置播放代理端口" })).not.toBeInTheDocument();
    expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "prepare_proxy")).toHaveLength(2);
    fireEvent.error(document.querySelector("video")!);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "prepare_proxy")).toHaveLength(3));
  });
  it("explicitly releases media when closed, without stopping the shared proxy", async () => {
    const view = render(<VideoLibraryPlayer session={{ id: "a", title: "课堂", videos: [recording] }} initialKey="canvas:a" onClose={() => {}} onSummarize={() => {}} />);
    await screen.findByRole("button", { name: "倍速" });
    const media = document.querySelector("video")!;
    await media.play(); view.unmount();
    expect(media.paused).toBe(true); expect(media).not.toHaveAttribute("src");
    expect(media.load).toHaveBeenCalled(); expect(invoke).not.toHaveBeenCalledWith("stop_proxy");
  });

  it("does not start a proxy or fetch subtitles after the player was closed during resolution", async () => {
    let finish!: (value: unknown) => void;
    mocks.resolve.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = render(<VideoLibraryPlayer session={{ id: "a", title: "课堂", videos: [recording] }} initialKey="canvas:a" onClose={() => {}} onSummarize={() => {}} />);
    view.unmount();
    finish({ source: "canvas", info: { videoPlayResponseVoList: [{ id: 1, rtmpUrlHdv: "https://videos.sjtu.edu.cn/vod/a.mp4" }] } });
    await Promise.resolve(); await Promise.resolve();
    expect(invoke).not.toHaveBeenCalled();
  });
  it("keeps the same playing or paused media element, timestamp and speed when navigating", async () => {
    const session = { id: "a", title: "课堂", videos: [recording] };
    render(<MemoryRouter initialEntries={["/video"]}>
      <Link to="/settings">离开视频</Link><Link to="/video">返回视频</Link>
      <RetainedVideoWorkspace>{() => <VideoLibraryPlayer session={session} initialKey="canvas:a" onClose={() => {}} onSummarize={() => {}} />}</RetainedVideoWorkspace>
    </MemoryRouter>);
    await screen.findByRole("button", { name: "倍速" });
    const media = document.querySelector("video")!;
    media.currentTime = 123; media.playbackRate = 1.5; await media.play();
    fireEvent.click(screen.getByRole("link", { name: "离开视频" }));
    expect(document.querySelector("video")).toBe(media);
    expect(media.paused).toBe(false);
    media.currentTime = 130;
    fireEvent.click(screen.getByRole("link", { name: "返回视频" }));
    expect(document.querySelector("video")).toBe(media);
    expect(media.currentTime).toBe(130); expect(media.playbackRate).toBe(1.5);
    media.pause();
    fireEvent.click(screen.getByRole("link", { name: "离开视频" }));
    fireEvent.click(screen.getByRole("link", { name: "返回视频" }));
    expect(media.paused).toBe(true); expect(mocks.resolve).toHaveBeenCalledOnce();
  });
  it("allows audio transcription and summary before Canvas AI materials exist", async () => {
    const onSummarize = vi.fn();
    render(<VideoLibraryPlayer session={{ id: "a", title: "课堂", videos: [{ ...recording, aiAvailable: false }] }} initialKey="canvas:a" onClose={() => {}} onSummarize={onSummarize} />);
    await screen.findByRole("button", { name: "倍速" });
    const reads = vi.mocked(invoke).mock.calls.length;
    expect(screen.getByRole("button", { name: "总结当前小节" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "总结当前小节" }));
    expect(onSummarize).toHaveBeenCalledOnce();
    expect(vi.mocked(invoke).mock.calls).toHaveLength(reads);
  });
  it("keeps transcription in the summary workflow, away from caption controls", async () => {
    await load();
    expect(screen.queryByRole("button", { name: "AI 音视频转录" })).not.toBeInTheDocument();
    expect(vi.mocked(invoke).mock.calls.some(([command]) => command === "transcribe_video_material")).toBe(false);
    expect(document.querySelector("video track")).toBeNull();
  });
  it("plays without fetching or displaying PPT OCR", async () => {
    await load();
    expect(invoke).not.toHaveBeenCalledWith("get_recording_slides", expect.anything());
    expect(invoke).toHaveBeenCalledWith("get_video_subtitle_versions", { request: {} });
    expect(screen.queryByRole("region", { name: "PPT 面板" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /显示 PPT|收起 PPT/ })).not.toBeInTheDocument();
  });
  it("keeps the same video mounted when seeking citations", async () => {
    const props = { session: { id: "a", title: "课堂", videos: [recording] }, initialKey: "canvas:a", onClose: () => {}, onSummarize: vi.fn() };
    const view = render(<VideoLibraryPlayer {...props} seconds={0} seekRequest="first" />);
    await screen.findByRole("button", { name: "倍速" });
    expect(invoke).toHaveBeenCalledWith("get_video_subtitle_versions", { request: {} });
    const video = document.querySelector("video")!;
    video.currentTime = 35;
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "迷你播放" })).not.toBeInTheDocument();
    view.rerender(<VideoLibraryPlayer {...props} seconds={90} seekRequest="citation" />);
    expect(document.querySelector("video")).toBe(video);
    expect(video.currentTime).toBe(90);
    expect(mocks.resolve).toHaveBeenCalledOnce();
    const summarize = screen.getByRole("button", { name: "总结当前小节" });
    expect(within(summarize).getByTestId("AutoAwesomeRoundedIcon")).toBeInTheDocument();
    fireEvent.click(summarize);
    expect(props.onSummarize).toHaveBeenCalledOnce();
    expect(document.querySelector("video")).toBe(video);
  });
  it("uses the citation time when switching recordings after a track change", async () => {
    const props = { session: { id: "a", title: "课堂", videos: [recording, { ...recording, videoId: "b" }] }, onClose: () => {}, onSummarize: () => {} };
    const view = render(<VideoLibraryPlayer {...props} initialKey="canvas:a" seconds={0} seekRequest="first" />);
    await screen.findByRole("button", { name: "倍速" });
    document.querySelector("video")!.currentTime = 40;
    fireEvent.click(screen.getByRole("button", { name: "机位与播放源" }));
    fireEvent.click(screen.getByRole("button", { name: "机位 2" }));
    view.rerender(<VideoLibraryPlayer {...props} initialKey="canvas:b" seconds={12} seekRequest="next" />);
    await waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(2));
    await screen.findByRole("button", { name: "倍速" });
    fireEvent.loadedMetadata(document.querySelector("video")!);
    expect(document.querySelector("video")!.currentTime).toBe(12);
  });
  it("downloads the selected track only after confirmation", async () => {
    await load();
    fireEvent.click(screen.getByRole("button", { name: "机位与播放源" }));
    fireEvent.click(screen.getByRole("button", { name: "机位 2" }));
    closePanel("机位与播放源");
    const download = screen.getByRole("button", { name: "下载当前小节" });
    fireEvent.click(download);
    const dialog = within(screen.getByRole("dialog", { name: "下载当前小节" }));
    expect(dialog.getByText("第一节 · 机位 2")).toBeVisible();
    expect(mocks.download).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "取消" }));
    expect(mocks.download).not.toHaveBeenCalled();
    fireEvent.click(download);
    fireEvent.click(dialog.getByRole("button", { name: "确认下载" }));
    expect(mocks.download).toHaveBeenCalledWith(recording, tracks[1], 1, downloadCourse);
  });
  it("resizes the secondary picture-in-picture camera by dragging its corner handle", async () => {
    await load();
    fireEvent.click(screen.getByRole("button", { name: "机位与播放源" }));
    fireEvent.click(screen.getByRole("button", { name: "副屏机位 2" }));
    closePanel("机位与播放源");
    const stage = screen.getByLabelText("录像播放画面");
    const handle = screen.getByRole("separator", { name: "调整副屏大小" });
    const overlay = handle.parentElement!;
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({ width: 1000, height: 562, top: 0, left: 0, right: 1000, bottom: 562, x: 0, y: 0, toJSON: () => ({}) });
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue({ width: 250, height: 140, top: 12, left: 12, right: 262, bottom: 152, x: 12, y: 12, toJSON: () => ({}) });
    fireEvent.pointerDown(handle, { clientX: 262, clientY: 152 });
    fireEvent.pointerMove(window, { clientX: 412, clientY: 230 });
    fireEvent.pointerUp(window, { clientX: 412, clientY: 230 });
    expect(overlay).toHaveStyle({ width: "40%" });
  });
  it("swaps unsynchronized screens while preserving each position and the shared rate", async () => {
    await load();
    fireEvent.click(screen.getByRole("button", { name: "机位与播放源" }));
    fireEvent.click(screen.getByRole("button", { name: "副屏机位 2" }));
    closePanel("机位与播放源");
    fireEvent.click(screen.getByRole("button", { name: "播放设置" }));
    fireEvent.click(await screen.findByLabelText("双屏同步"));
    const before = document.querySelectorAll("video");
    before[0].currentTime = 40; before[0].playbackRate = 1.5; before[0].pause();
    before[1].currentTime = 90; before[1].playbackRate = 2; await before[1].play();
    closePanel("播放设置");
    fireEvent.click(screen.getByRole("button", { name: "交换主副屏" }));
    const after = document.querySelectorAll("video");
    fireEvent.loadedMetadata(after[0]); fireEvent.loadedMetadata(after[1]);
    await waitFor(() => expect(after[0].currentTime).toBe(90));
    expect(after[0].playbackRate).toBe(1.5); expect(after[0].paused).toBe(false);
    expect(after[1].currentTime).toBe(40); expect(after[1].playbackRate).toBe(1.5); expect(after[1].paused).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "播放设置" }));
    expect(screen.getByRole("slider", { name: "副屏大小" })).toHaveAttribute("min", "0");
    expect(screen.getByRole("slider", { name: "副屏透明度" })).toHaveAttribute("min", "0.1");
  });
});

it("shares the rate across recordings and persists it when reopening the player", async () => {
  const next = { ...recording, videoId: "next" };
  const props = { session: { id: "day", title: "课堂", videos: [recording, next] }, initialKey: "canvas:a", onClose: () => {} };
  const view = render(<VideoLibraryPlayer {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "倍速" }));
  fireEvent.click(screen.getByRole("button", { name: "3.5x" }));
  fireEvent.click(screen.getByRole("button", { name: /第 2 节/ }));
  await waitFor(() => expect(document.querySelector("video")).toBeTruthy());
  const nextVideo = document.querySelector("video")!;
  fireEvent.loadedMetadata(nextVideo);
  expect(nextVideo.playbackRate).toBe(3.5);
  const input = document.createElement("input");
  document.body.append(input);
  fireEvent.keyDown(input, { key: "]" });
  input.remove();
  expect(nextVideo.playbackRate).toBe(3.5);
  fireEvent.keyDown(document.body, { key: "]" });
  expect(nextVideo.playbackRate).toBe(4);
  view.unmount();
  render(<VideoLibraryPlayer {...props} />);
  expect(await screen.findByRole("button", { name: "倍速" })).toHaveTextContent("4.0x");
});

it("reuses the picture-in-picture camera as the companion and restores the course offset", async () => {
  mocks.resolve.mockResolvedValue({ source: "legacy", info: { videoPlayResponseVoList: [
    { id: 1, rtmpUrlHdv: "https://videos.sjtu.edu.cn/vod/1_123-456.mp4", cdviChannelNum: 1 },
    { id: 2, rtmpUrlHdv: "https://videos.sjtu.edu.cn/vod/0_123-456.mp4", cdviChannelNum: 0 },
  ] } });
  vi.mocked(invoke).mockImplementation(async (command) => command === "prepare_proxy" ? true : captions());
  await load();
  fireEvent.click(screen.getByRole("button", { name: "机位与播放源" }));
  fireEvent.click(screen.getByRole("button", { name: "机位 2" }));
  expect(within(screen.getByRole("dialog", { name: "机位与播放源" })).getByText("已借用机位 1 声音")).toBeVisible();
  expect(document.querySelector("video[hidden]")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "副屏机位 1" }));
  closePanel("机位与播放源");
  const [primary, companion] = document.querySelectorAll("video");
  expect(document.querySelectorAll("video")).toHaveLength(2);
  expect(primary.muted).toBe(true);
  expect(companion.muted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "播放设置" }));
  fireEvent.click(screen.getByRole("button", { name: "+0.5 秒" }));
  fireEvent.click(screen.getByLabelText("保留当前机位原声（混音）"));
  expect(primary.muted).toBe(false);
  cleanup();
  await load();
  fireEvent.click(screen.getByRole("button", { name: "机位与播放源" }));
  fireEvent.click(screen.getByRole("button", { name: "机位 2" }));
  closePanel("机位与播放源");
  fireEvent.click(screen.getByRole("button", { name: "播放设置" }));
  expect(await screen.findByText("伴音偏移 +0.50 秒")).toBeVisible();
});

it("prefers the registered local stream, falls back online, and keeps the timeline on cloud switch", async () => {
  const local = "http://localhost:9999/local-media/token-local";
  const cloud = "http://localhost:9999/jbox-media/token-cloud";
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:captions"; static revokeObjectURL = vi.fn(); });
  vi.mocked(invoke).mockImplementation(async (command) => command === "prepare_proxy" ? true : command === "get_video_media" ? [
    { asset: { kind: "video", track: 1 }, target: "local", url: local },
    { asset: { kind: "video", track: 1 }, target: "cloud", url: cloud },
  ] : captions("1\n00:00:00,000 --> 00:00:03,000\n字幕\n"));
  render(<VideoLibraryPlayer account="test" session={{ id: "a", title: "课堂", videos: [recording] }} initialKey="canvas:a" onClose={() => {}} />);
  await waitFor(() => expect(document.querySelector("video")).toHaveAttribute("src", local));
  const first = document.querySelector("video")!;
  first.currentTime = 25;
  first.playbackRate = 2.5;
  fireEvent.rateChange(first);
  await waitFor(() => expect(first.querySelector("track")).toHaveAttribute("src", "blob:captions"));
  fireEvent.error(first);
  const online = document.querySelector("video")!;
  expect(online).toHaveAttribute("src", tracks[0].rtmpUrlHdv);
  fireEvent.loadedMetadata(online);
  expect(online.currentTime).toBe(25);
  fireEvent.click(screen.getByRole("button", { name: "机位与播放源" }));
  fireEvent.click(screen.getByRole("button", { name: "云盘" }));
  const final = document.querySelector("video")!;
  fireEvent.loadedMetadata(final);
  expect(final).toHaveAttribute("src", cloud);
  expect(final.currentTime).toBe(25);
  expect(final.playbackRate).toBe(2.5);
  expect(final.querySelector("track")).toHaveAttribute("src", "blob:captions");
});

it("shows chapter markers and hover details and makes chapters seekable in fullscreen", async () => {
  const chapterData = [
    { title: "第一部分", startSec: 0, endSec: 60 },
    { title: "第二部分", overview: "第二部分概述", startSec: 60, endSec: 120 },
  ];
  vi.mocked(invoke).mockImplementation(async (command) => (command === "get_video_chapters" ? chapterData : captions()) as never);
  await load();
  await screen.findByRole("button", { name: "分段" });
  const stage = screen.getByLabelText("录像播放画面");
  const media = stage.querySelector("video")!;
  Object.defineProperty(media, "duration", { configurable: true, value: 120 });
  media.currentTime = 30;
  fireEvent.timeUpdate(media);
  const seekbar = screen.getByRole("slider", { name: "播放进度" }).closest(".MuiSlider-root")!.parentElement!;
  vi.spyOn(seekbar, "getBoundingClientRect").mockReturnValue({ width: 200, left: 0 } as DOMRect);
  expect(seekbar.querySelector('[data-chapter-boundary="60"]')).toBeInTheDocument();
  fireEvent.pointerMove(seekbar, { clientX: 150 });
  expect(screen.getByRole("tooltip")).toHaveTextContent(/01:30.*第二部分/);
  fireEvent.pointerLeave(seekbar);
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  const descriptor = Object.getOwnPropertyDescriptor(document, "fullscreenElement");
  const exitDescriptor = Object.getOwnPropertyDescriptor(document, "exitFullscreen");
  let active: Element | null = null;
  const request = vi.fn(async () => { active = stage; document.dispatchEvent(new Event("fullscreenchange")); });
  const exit = vi.fn(async () => { active = null; document.dispatchEvent(new Event("fullscreenchange")); });
  Object.defineProperty(stage, "requestFullscreen", { value: request });
  Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => active });
  try {
    expect(media.controls).toBe(false);
    fireEvent.keyDown(window, { key: "f" });
    expect(request).toHaveBeenCalledOnce();
    for (const label of ["倍速", "机位与播放源", "字幕", "播放设置"]) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(stage).toContainElement(screen.getByRole("dialog", { name: label }));
      closePanel(label);
    }
    fireEvent.click(screen.getByRole("button", { name: "分段" }));
    const chapters = screen.getByRole("dialog", { name: "视频分段" });
    expect(stage).toContainElement(chapters);
    expect(within(chapters).getByRole("button", { name: /第一部分/ })).toHaveAttribute("aria-current", "true");
    fireEvent.click(within(chapters).getByRole("button", { name: /01:00–02:00.*第二部分/ }));
    expect(media.currentTime).toBe(60);
    fireEvent.click(screen.getByRole("button", { name: "退出全屏" }));
    expect(exit).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "倍速" }));
    expect(stage).not.toContainElement(screen.getByRole("dialog", { name: "倍速" }));
  } finally {
    for (const [key, property] of [["fullscreenElement", descriptor], ["exitFullscreen", exitDescriptor]] as const) {
      if (property) Object.defineProperty(document, key, property);
      else Reflect.deleteProperty(document, key);
    }
  }
});

it("seeks, changes volume and speed, and toggles custom subtitles from the keyboard", async () => {
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:captions"; static revokeObjectURL = vi.fn(); });
  vi.mocked(invoke).mockResolvedValue(captions("1\n00:00:01,000 --> 00:00:04,000\n课堂字幕\n") as never);
  await load();
  const video = document.querySelector("video")!;
  const press = (key: string) => fireEvent.keyDown(window, { key });
  expect(video.paused).toBe(true);
  press(" ");
  expect(video.paused).toBe(false);
  press("k");
  expect(video.paused).toBe(true);
  video.currentTime = 2;
  fireEvent.timeUpdate(video);
  expect(await screen.findByText("课堂字幕")).toBeVisible();
  press("c");
  expect(screen.queryByText("课堂字幕")).not.toBeInTheDocument();
  press("c");
  expect(screen.getByText("课堂字幕")).toBeVisible();
  press("ArrowRight");
  expect(video.currentTime).toBe(7);
  press("ArrowLeft");
  expect(video.currentTime).toBe(2);
  press("ArrowDown");
  expect(video.volume).toBe(0.9);
  press("ArrowUp");
  expect(video.volume).toBe(1);
  press("m");
  expect(video.muted).toBe(true);
  press("m");
  expect(video.muted).toBe(false);
  press("[");
  expect(video.playbackRate).toBe(0.75);
  press("]");
  expect(localStorage.getItem("video-playback-rate")).toBe("1");
});

async function loadEdgePlaylist(seconds = 0) {
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:proofread"; static revokeObjectURL = vi.fn(); });
  vi.mocked(invoke).mockResolvedValue({ tracks: [{
    ...captions("1\n00:00:10,000 --> 00:01:00,000\n授课内容\n", "local").tracks[0],
    chatterCount: 2, contentStartMs: 10_000, contentEndMs: 60_000, hasLeadingExcluded: true, hasTrailingExcluded: true,
  }], warnings: [] } as never);
  const onActiveChange = vi.fn();
  const next = { ...recording, videoId: "b", courseBeginTime: "2026-09-28 08:55" };
  render(<VideoLibraryPlayer session={{ id: "day", title: "课堂", videos: [recording, next] }}
    initialKey="canvas:a" seconds={seconds} onActiveChange={onActiveChange} onClose={() => {}} />);
  await waitFor(() => expect(document.querySelector("track")).toBeInTheDocument());
  const video = document.querySelector("video")!;
  Object.defineProperty(video, "duration", { configurable: true, value: 90 });
  return { video, onActiveChange };
}

it("skips the leading segment once and honors going back to the start", async () => {
  const { video } = await loadEdgePlaylist();
  await video.play();
  fireEvent.play(video);
  expect(video.currentTime).toBe(9);
  expect(screen.getByText("已跳过课前非授课片段（00:00–00:09）")).toBeVisible();
  expect(screen.getByTitle("课前非授课片段")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "回到开头" }));
  fireEvent.timeUpdate(video);
  expect(video.currentTime).toBe(0);
  expect(screen.queryByText(/已跳过课前非授课片段/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "字幕" }));
  expect(screen.getByRole("switch", { name: "显示课前课后字幕" })).toBeEnabled();
  expect(document.body).not.toHaveTextContent("闲聊");
  expect(document.querySelector('[aria-label*="闲聊"], [title*="闲聊"]')).toBeNull();
});

it.each([0, 5])("honors a manual or citation seek into the leading segment (%s)", async (seconds) => {
  const { video } = await loadEdgePlaylist(seconds);
  if (seconds === 0) fireEvent.keyDown(window, { key: "ArrowRight" });
  else fireEvent.loadedMetadata(video);
  await video.play();
  fireEvent.play(video);
  expect(video.currentTime).toBe(5);
  expect(screen.queryByRole("button", { name: "回到开头" })).not.toBeInTheDocument();
});

it.each([false, true])("counts down at the trailing boundary and supports staying in the section (%s)", async (stay) => {
  const { video, onActiveChange } = await loadEdgePlaylist();
  vi.useFakeTimers();
  await video.play();
  video.currentTime = 62;
  fireEvent.timeUpdate(video);
  expect(screen.getByText("本节授课已结束 · 4 秒后播放第 2 节")).toBeVisible();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("本节授课已结束 · 3 秒后播放第 2 节")).toBeVisible();
  if (stay) fireEvent.click(screen.getByRole("button", { name: "留在本节" }));
  await act(async () => { vi.advanceTimersByTime(3000); });
  expect(onActiveChange).toHaveBeenLastCalledWith(stay ? "canvas:a" : "canvas:b");
  if (stay) {
    fireEvent.ended(video);
    expect(screen.queryByRole("button", { name: "立即播放" })).not.toBeInTheDocument();
  }
});

it("prompts after normal playback ends and can advance immediately", async () => {
  const onActiveChange = vi.fn();
  const next = { ...recording, videoId: "b" };
  render(<VideoLibraryPlayer session={{ id: "day", title: "课堂", videos: [recording, next] }}
    initialKey="canvas:a" onActiveChange={onActiveChange} onClose={() => {}} />);
  await screen.findByRole("button", { name: "倍速" });
  fireEvent.ended(document.querySelector("video")!);
  expect(screen.getByText("本节播放结束 · 3 秒后播放第 2 节")).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "立即播放" })); });
  expect(onActiveChange).toHaveBeenLastCalledWith("canvas:b");
});

it("keeps playing the post-class recording when continuous playback is disabled", async () => {
  const { video } = await loadEdgePlaylist();
  fireEvent.click(screen.getByRole("button", { name: "播放设置" }));
  fireEvent.click(screen.getByRole("switch", { name: "连续播放下一节" }));
  closePanel("播放设置");
  await video.play();
  video.currentTime = 62;
  fireEvent.timeUpdate(video);
  expect(screen.getByText("本节授课已结束（剩余为课后录像）")).toBeVisible();
  expect(video.paused).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "知道了" }));
  expect(screen.queryByText("本节授课已结束（剩余为课后录像）")).not.toBeInTheDocument();
});
