import type { VideoPlayInfo } from "./model";
import type { VideoChapterSegment, VideoSubtitleTrack } from "./video_library";

export const videoRates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4];
export const audioOffset = (value: number) => Number.isFinite(value) ? Math.max(-5, Math.min(5, Math.round(value * 20) / 20)) : 0;

export function recordingEdges(track: VideoSubtitleTrack | undefined, enabled: boolean) {
  if (!enabled || track?.source !== "local") return {};
  const { contentStartMs, contentEndMs } = track;
  return {
    start: track.hasLeadingExcluded && contentStartMs !== undefined && contentStartMs >= 5000 && Number.isFinite(contentStartMs)
      ? Math.max(0, contentStartMs / 1000 - 1) : undefined,
    end: track.hasTrailingExcluded && contentEndMs !== undefined && contentEndMs >= 0 && Number.isFinite(contentEndMs)
      ? contentEndMs / 1000 + 2 : undefined,
  };
}

export function playbackTime(seconds: number) {
  const total = Number.isFinite(seconds) ? Math.floor(Math.max(0, seconds)) : 0;
  const minutes = Math.floor(total / 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(total % 60)}`
    : `${pad(minutes)}:${pad(total % 60)}`;
}

export function subtitleCues(vtt: string) {
  const timestamp = (value: string) => {
    const [hours, minutes, seconds] = value.split(":").map(Number);
    return hours * 3600 + minutes * 60 + seconds;
  };
  return vtt.split(/\n{2,}/).flatMap((block) => {
    const lines = block.split("\n");
    const index = lines.findIndex((line) => /^\d{2,}:\d{2}:\d{2}\.\d{3} --> /.test(line));
    if (index < 0) return [];
    const [start, end] = lines[index].split(" --> ");
    const text = lines.slice(index + 1).join("\n")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    return [{ start: timestamp(start), end: timestamp(end.trim().split(/\s+/)[0]), text }];
  });
}

export function suggestedAudioTrack(main: number, fallback: boolean, track?: Pick<VideoPlayInfo, "rtmpUrlHdv" | "cdviChannelNum">) {
  if (main <= 0 || !fallback || !track) return -1;
  try {
    const url = new URL(track.rtmpUrlHdv);
    if (url.hostname === "videos.sjtu.edu.cn" && url.pathname.startsWith("/vod/")
      && (track.cdviChannelNum === 0 || /\/0_[^/]+\.mp4$/i.test(url.pathname))) return 0;
  } catch { /* An invalid URL cannot identify the recording system. */ }
  return -1;
}

export function alignedTime(time: number, offset: number, duration: number) {
  return Math.max(0, Math.min(time + offset, Number.isFinite(duration) ? duration : Infinity));
}

export function hasKnownAudio(url: string | undefined) {
  if (!url) return false;
  try {
    const { hostname, pathname } = new URL(url);
    return hostname === "live.sjtu.edu.cn" || (hostname === "videos.sjtu.edu.cn"
      && pathname.startsWith("/vod/") && /^[17]_/.test(pathname.split("/").pop() ?? ""));
  } catch { return false; }
}

export function followerAlignment(time: number, offset: number, duration: number, current: number, rate: number) {
  const target = alignedTime(time, offset, duration);
  const error = target - current;
  const corrected = Math.abs(error) < 0.08 ? rate : rate * (1 + Math.max(-0.12, Math.min(0.12, error * 0.4)));
  return { target, seek: Math.abs(error) > (rate >= 4 && error > 0 ? 0.2 : 0.35), rate: Math.min(4, corrected) };
}

export function synchronizeMedia(primary: HTMLVideoElement, followers: { element: HTMLVideoElement; offset: number }[]) {
  if (!followers.length) return;
  const elements = [primary, ...followers.map(({ element }) => element)];
  const stalled = new Set<HTMLVideoElement>();
  let wantsPlayback = !primary.paused;
  let heldPrimary = false;
  const play = (element: HTMLVideoElement) => { if (element.paused && !element.ended) void element.play().catch(() => {}); };
  const pause = (element: HTMLVideoElement) => { if (!element.paused) element.pause(); };
  const inRange = ({ element, offset }: typeof followers[number]) =>
    primary.currentTime + offset >= 0 && (!Number.isFinite(element.duration) || primary.currentTime + offset < element.duration);
  const align = (force = false) => {
    for (const { element, offset } of followers) {
      if (element.error || element.readyState < 1) continue;
      const adjustment = followerAlignment(primary.currentTime, offset, element.duration, element.currentTime, primary.playbackRate);
      const seek = force || adjustment.seek;
      if (seek && !element.seeking && Math.abs(element.currentTime - adjustment.target) > 0.02) element.currentTime = adjustment.target;
      const rate = seek ? Math.min(4, primary.playbackRate) : adjustment.rate;
      if (element.playbackRate !== rate) element.playbackRate = rate;
    }
  };

  const tick = () => {
    align();
    for (const element of elements) {
      if (element.readyState >= 3 && !element.seeking) stalled.delete(element);
    }
    const blockedByFollower = followers.some((follower) => inRange(follower) && !follower.element.error
      && (stalled.has(follower.element) || follower.element.readyState < 3 || follower.element.seeking));
    const blocked = stalled.has(primary) || primary.seeking || blockedByFollower;
    if (wantsPlayback && blockedByFollower && !primary.paused) {
      heldPrimary = true;
      primary.pause();
    }
    if (wantsPlayback && !blocked && heldPrimary) { heldPrimary = false; play(primary); }
    for (const follower of followers) {
      if (wantsPlayback && !blocked && inRange(follower) && !follower.element.error) play(follower.element);
      else pause(follower.element);
    }
  };
  const onPlay = () => { wantsPlayback = true; tick(); };
  const onPause = () => { if (primary.paused && !heldPrimary) wantsPlayback = false; tick(); };
  const onSeek = () => { align(true); tick(); };
  const onRate = () => { align(); };
  const listeners = elements.map((element) => {
    const wait = () => { stalled.add(element); tick(); };
    const ready = () => { stalled.delete(element); tick(); };
    const events = ["canplay", "canplaythrough", "playing", "error", "ended"] as const;
    element.addEventListener("waiting", wait);
    events.forEach((event) => element.addEventListener(event, ready));
    return () => {
      element.removeEventListener("waiting", wait);
      events.forEach((event) => element.removeEventListener(event, ready));
    };
  });
  primary.addEventListener("play", onPlay);
  primary.addEventListener("pause", onPause);
  primary.addEventListener("seeked", onSeek);
  primary.addEventListener("ratechange", onRate);
  const timer = window.setInterval(tick, 250);
  onSeek();
  return () => {
    window.clearInterval(timer);
    listeners.forEach((remove) => remove());
    primary.removeEventListener("play", onPlay);
    primary.removeEventListener("pause", onPause);
    primary.removeEventListener("seeked", onSeek);
    primary.removeEventListener("ratechange", onRate);
    if (heldPrimary && wantsPlayback) play(primary);
    for (const { element } of followers) element.playbackRate = Math.min(4, primary.playbackRate);
  };
}

export function watchPlaybackAfterRateChange(element: HTMLVideoElement) {
  if (element.paused || element.ended) return;
  const start = element.currentTime;
  const cancel = () => {
    window.clearTimeout(timer);
    element.removeEventListener("pause", cancel);
    element.removeEventListener("seeking", cancel);
  };
  const timer = window.setTimeout(() => {
    cancel();
    const time = element.currentTime;
    if (element.paused || element.ended || element.seeking || element.readyState < 2 || Math.abs(time - start) >= 0.01) return;
    element.currentTime = time;
    void element.play().catch(() => {});
  }, 350);
  element.addEventListener("pause", cancel);
  element.addEventListener("seeking", cancel);
  return cancel;
}

// Chromium exposes decoded bytes for silent-track detection. Web Audio also
// detects AAC tracks that decode normally but contain only digital silence.
export function observeSilentVideo(element: HTMLVideoElement, onSilence: () => void) {
  let context: AudioContext | undefined;
  let analyser: AnalyserNode | undefined;
  let samples: Float32Array<ArrayBuffer> | undefined;
  const start = () => {
    if (!context && !element.muted && navigator.userActivation?.hasBeenActive !== false && typeof AudioContext !== "undefined") {
      try {
        context = new AudioContext();
        const source = context.createMediaElementSource(element);
        source.connect(context.destination);
        analyser = context.createAnalyser();
        source.connect(analyser);
        samples = new Float32Array(analyser.fftSize);
      } catch { /* Decoded-byte detection remains available without Web Audio. */ }
    }
    if (context?.state === "suspended") void context.resume().catch(() => {});
  };
  element.addEventListener("playing", start);
  if (!element.paused) start();
  let quietSince: number | undefined;
  const timer = window.setInterval(() => {
    const bytes = (element as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount;
    if (element.paused || element.muted || element.seeking || element.readyState < 3) {
      quietSince = undefined;
      return;
    }
    let quiet = bytes === 0;
    if (context?.state === "running" && analyser && samples) {
      analyser.getFloatTimeDomainData(samples);
      const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample ** 2, 0) / samples.length);
      quiet ||= rms < 0.0003;
    }
    quietSince = quiet ? quietSince ?? element.currentTime : undefined;
    if (quietSince !== undefined && element.currentTime - quietSince >= 5) {
      window.clearInterval(timer);
      onSilence();
    }
  }, 125);
  return () => { window.clearInterval(timer); element.removeEventListener("playing", start); void context?.close().catch(() => {}); };
}

export function chapterAt(chapters: readonly VideoChapterSegment[], seconds: number) {
  return chapters.find((chapter) => seconds >= chapter.startSec && seconds < chapter.endSec);
}
