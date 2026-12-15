import { afterEach, describe, expect, it, vi } from "vitest";
import { alignedTime, audioOffset, followerAlignment, hasKnownAudio, observeSilentVideo, recordingEdges, suggestedAudioTrack, synchronizeMedia, watchPlaybackAfterRateChange } from "./video_playback";

afterEach(() => vi.useRealTimers());

it("uses proofread edge flags and applies the playback buffers", () => {
  const track = {
    source: "local", srt: "", fullSrt: "", chatterCount: 2,
    hasLeadingExcluded: true, contentStartMs: 5000, hasTrailingExcluded: true, contentEndMs: 12000,
  } as const;
  expect(recordingEdges(track, true)).toEqual({ start: 4, end: 14 });
  expect(recordingEdges(track, false)).toEqual({});
  expect(recordingEdges({ ...track, source: "canvasAi" }, true)).toEqual({});
  expect(recordingEdges({ ...track, contentStartMs: 4999, hasTrailingExcluded: false }, true))
    .toEqual({ start: undefined, end: undefined });
});

describe("recording companion audio", () => {
  const track = (url: string, cdviChannelNum: number) => ({ rtmpUrlHdv: url, cdviChannelNum });
  it("borrows audio only for a secondary camera with a known silent old-system track", () => {
    const old = "https://videos.sjtu.edu.cn/vod/archive/";
    expect(suggestedAudioTrack(1, true, track(old + "0_128-1234.mp4?key=1", 7))).toBe(0);
    expect(suggestedAudioTrack(1, true, track(old + "recording.mp4", 0))).toBe(0);
    expect(suggestedAudioTrack(1, true, track(old + "1_128-1234.mp4", 1))).toBe(-1);
    expect(suggestedAudioTrack(1, true, track(old + "7_128-1234.mp4", 7))).toBe(-1);
    expect(suggestedAudioTrack(1, true, track("https://live.sjtu.edu.cn/mnt/record1/0_1-2.mp4", 0))).toBe(-1);
    expect(suggestedAudioTrack(0, true, track(old + "0_128-1234.mp4", 0))).toBe(-1);
    expect(suggestedAudioTrack(1, false, track(old + "0_128-1234.mp4", 0))).toBe(-1);
  });

  it("clamps short tracks and gently corrects only small drift", () => {
    expect(alignedTime(0, -2, 10)).toBe(0);
    expect(alignedTime(400, 0.5, 7)).toBe(7);
    expect(audioOffset(5.1)).toBe(5);
    expect(audioOffset(-1.27)).toBe(-1.25);
    expect(followerAlignment(10, 0, 20, 9.96, 2)).toEqual({ target: 10, seek: false, rate: 2 });
    expect(followerAlignment(10, 0.25, 20, 10, 2)).toMatchObject({ target: 10.25, seek: false, rate: 2.2 });
    expect(followerAlignment(10, 0, 20, 9.5, 2)).toMatchObject({ target: 10, seek: true });
    expect(followerAlignment(10, 0, 20, 9.85, 4)).toEqual({ target: 10, seek: false, rate: 4 });
    expect(followerAlignment(10, 0, 20, 9.75, 4)).toEqual({ target: 10, seek: true, rate: 4 });
  });

  it("recognizes audio on modern recordings and legacy channels 1 and 7", () => {
    expect(hasKnownAudio("https://live.sjtu.edu.cn/vod/0_track.mp4")).toBe(true);
    expect(hasKnownAudio("https://videos.sjtu.edu.cn/vod/1_track.mp4")).toBe(true);
    expect(hasKnownAudio("https://videos.sjtu.edu.cn/vod/year/7_track.mp4")).toBe(true);
    expect(hasKnownAudio("https://videos.sjtu.edu.cn/vod/year/0_track.mp4")).toBe(false);
  });

  it("resumes stalled playback when buffering clears without a media event", () => {
    vi.useFakeTimers();
    const media = () => {
      const video = document.createElement("video");
      let paused = false;
      Object.defineProperties(video, { readyState: { value: 4, writable: true }, paused: { get: () => paused }, duration: { value: 18 } });
      video.play = vi.fn(async () => { paused = false; });
      video.pause = vi.fn(() => { paused = true; video.dispatchEvent(new Event("pause")); });
      return video;
    };
    const primary = media();
    const follower = media();
    const ready = (element: HTMLVideoElement, value: number) => Object.defineProperty(element, "readyState", { value });
    primary.currentTime = 10;
    const cleanup = synchronizeMedia(primary, [{ element: follower, offset: 0.5 }]);
    expect(follower.currentTime).toBe(10.5);
    ready(follower, 2);
    follower.dispatchEvent(new Event("waiting"));
    expect(primary.paused).toBe(true);
    expect(follower.paused).toBe(true);
    ready(follower, 4);
    vi.advanceTimersByTime(250);
    expect(primary.paused).toBe(false);
    expect(follower.paused).toBe(false);
    ready(primary, 2);
    primary.dispatchEvent(new Event("waiting"));
    expect(follower.paused).toBe(true);
    ready(primary, 4);
    primary.dispatchEvent(new Event("canplaythrough"));
    expect(follower.paused).toBe(false);
    primary.currentTime = 32;
    vi.advanceTimersByTime(250);
    expect(follower.currentTime).toBe(18);
    expect(follower.paused).toBe(true);
    expect(primary.paused).toBe(false);
    cleanup?.();
  });

  it.each(["advancing", "seeking", "paused", "disposed", "buffering"])("does not refresh a %s video", (state) => {
    vi.useFakeTimers();
    const video = document.createElement("video");
    Object.defineProperties(video, { paused: { value: false }, readyState: { value: state === "buffering" ? 1 : 4 } });
    video.play = vi.fn(async () => {});
    const stop = watchPlaybackAfterRateChange(video);
    if (state === "advancing") video.currentTime = 0.2;
    if (state === "seeking") video.dispatchEvent(new Event("seeking"));
    if (state === "paused") video.dispatchEvent(new Event("pause"));
    if (state === "disposed") stop?.();
    vi.advanceTimersByTime(1000);
    expect(video.play).not.toHaveBeenCalled();
  });

  it("requires several seconds of played media before suggesting a missing audio track", () => {
    vi.useFakeTimers();
    const video = document.createElement("video");
    Object.defineProperties(video, { readyState: { value: 4 }, paused: { value: false }, webkitAudioDecodedByteCount: { value: 0 } });
    const onSilence = vi.fn();
    const cleanup = observeSilentVideo(video, onSilence);
    vi.advanceTimersByTime(250);
    video.currentTime = 4;
    vi.advanceTimersByTime(250);
    expect(onSilence).not.toHaveBeenCalled();
    video.currentTime = 5.5;
    vi.advanceTimersByTime(250);
    expect(onSilence).toHaveBeenCalledOnce();
    cleanup();
  });
});

