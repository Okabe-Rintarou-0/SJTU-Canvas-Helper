import { useEffect, useRef, useState } from "react";
import { recordingKey, type VideoSession } from "./video_library";
import { resolveRecording } from "./video_library_tasks";

export function withTimeout<T>(promise: Promise<T>, timeout = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("请求超时，请刷新重试")), timeout);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

type Probe = {
  scopes: VideoSession[]; count: number; failed: number; total: number; checked: number;
  loading: boolean; sampled: boolean; error?: string;
};

export function useVideoTrackAvailability(scopes?: VideoSession[]) {
  const [probe, setProbe] = useState<Probe>();
  const [scan, setScan] = useState(0);
  // Only keep counts while this dialog is open. Never cache signed playback URLs.
  const counts = useRef(new Map<string, number>());
  useEffect(() => {
    if (!scopes) { counts.current.clear(); setProbe(undefined); return; }
    let cancelled = false;
    const all = scopes.flatMap(scope => scope.videos)
      .filter(video => video.playable || video.alternatives?.some(candidate => candidate.playable));
    const sampled = all.length > 3;
    const items = sampled ? [all[0], all[Math.floor(all.length / 2)], all[all.length - 1]] : all;
    const load = async () => {
      let count = 0, failed = 0, checked = 0;
      let error: string | undefined;
      const report = (loading: boolean) => {
        if (!cancelled) setProbe({ scopes, loading, checked, failed, error, count, sampled, total: all.length });
      };
      report(true);
      for (const video of items) {
        if (cancelled) return;
        const key = recordingKey(video);
        try {
          let size = counts.current.get(key);
          if (size === undefined) {
            const result = await withTimeout(resolveRecording(video), 45_000);
            if (cancelled) return;
            size = Math.min(100, result.info.videoPlayResponseVoList.length);
            counts.current.set(key, size);
          }
          count = Math.max(count, size);
        } catch (reason) {
          failed++;
          error = reason instanceof Error ? reason.message : String(reason);
        }
        checked++;
        if (error?.includes("频繁")) break;
      }
      report(false);
    };
    void load();
    return () => { cancelled = true; };
  }, [scopes, scan]);

  const availability = probe?.scopes === scopes ? probe : undefined;
  return {
    availability,
    retry: () => setScan(value => value + 1),
  };
}
