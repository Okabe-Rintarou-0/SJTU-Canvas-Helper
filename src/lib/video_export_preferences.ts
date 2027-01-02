import type { VideoExportOptions } from "./video_library";

type Materials = Pick<VideoExportOptions, "video" | "ppt" | "subtitle">;
type Destination = "local" | "cloud";

export function lastMaterials(target: Destination): Materials {
  try {
    const saved = JSON.parse(localStorage.getItem("video-materials:" + target) ?? "null");
    if (saved && [saved.video, saved.ppt, saved.subtitle].every(value => typeof value === "boolean")
      && (saved.video || saved.ppt || saved.subtitle)) {
      return { video: saved.video, ppt: saved.ppt, subtitle: saved.subtitle };
    }
  } catch { /* Preferences are optional. */ }
  return { video: true, ppt: false, subtitle: false };
}

// Never remember an authorization to transcribe or overwrite files.
export function rememberMaterials(target: Destination, { video, ppt, subtitle }: Materials) {
  try { localStorage.setItem("video-materials:" + target, JSON.stringify({ video, ppt, subtitle })); }
  catch { /* Storage may be disabled. */ }
}
