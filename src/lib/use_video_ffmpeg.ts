import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

let ffmpegProbe: Promise<boolean> | undefined;

export function useVideoFfmpeg(open: boolean) {
  const [available, setAvailable] = useState<boolean>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    let current = true;
    ffmpegProbe ??= invoke<boolean>("is_ffmpeg_installed").then(Boolean, () => false);
    void ffmpegProbe.then((installed) => { if (current) setAvailable(installed); });
    return () => { current = false; };
  }, [open, attempt]);
  return {
    available,
    recheck: () => {
      ffmpegProbe = undefined;
      setAvailable(undefined);
      setAttempt((previous) => previous + 1);
    },
  };
}
