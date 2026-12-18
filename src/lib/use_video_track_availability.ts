import { useEffect, useState } from "react";
import type { VideoSession } from "./video_library";
import { resolveRecording } from "./video_library_tasks";

export function withTimeout<T>(promise: Promise<T>, timeout = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("请求超时，请刷新重试")), timeout);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

export function useVideoTrackAvailability(scopes?: VideoSession[]) {
  const [probe, setProbe] = useState<{ scopes: VideoSession[]; attempt: number; count: number; failed: number }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!scopes) return;
    let cancelled = false;
    const recordings = scopes.flatMap((scope) => scope.videos)
      .filter((video) => video.playable || video.alternatives?.some((candidate) => candidate.playable));
    const load = async () => {
      let count = 0;
      let failed = 0;
      for (let index = 0; index < recordings.length && !cancelled; index += 4) {
        const results = await Promise.allSettled(recordings.slice(index, index + 4).map((video) => withTimeout(resolveRecording(video))));
        for (const result of results) {
          if (result.status === "fulfilled") count = Math.max(count, result.value.info.videoPlayResponseVoList.length);
          else failed++;
        }
      }
      if (!cancelled) setProbe({ scopes, attempt, count: Math.min(100, count), failed });
    };
    void load();
    return () => { cancelled = true; };
  }, [scopes, attempt]);

  const availability = probe?.scopes === scopes && probe?.attempt === attempt ? probe : undefined;
  return { availability, retry: () => setAttempt((value) => value + 1) };
}
