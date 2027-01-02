import { invoke, Channel } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import type { CanvasVideo, VideoInfo, VideoPlayInfo } from "./model";
import { enqueueTask } from "./task_runtime";
import { taskManager } from "./task_manager";
import { defaultDownloadPath, downloadDirectory, type DownloadCourse } from "./downloads";
import { notifyVideoSync } from "./video_sync";
import { recordingKey, recordingMaterialAvailability, videoMaterialMessages, type VideoExportOptions, type VideoSession } from "./video_library";
import { videoErrorMessage } from "./video_errors";

export function enqueueVideoTrack(video: CanvasVideo, track: VideoPlayInfo, index: number, course?: DownloadCourse) {
  const name = `${Array.from(video.videoName, (c) => c.charCodeAt(0) < 32 ? "_" : c).join("").replace(/[<>:"/\\|?*]/g, "_")}_机位${index + 1}.mp4`;
  enqueueTask({
    id: `video:${course?.id ?? "other"}:${track.id}:${name}`, name, source: "video", kind: "video", context: course?.name,
    event: { channel: "video_download://progress", id: String(track.id) },
    locks: [`save:${name}`], stage: "正在下载",
    run: async () => {
      await invoke("download_video", { video: { ...track, name, key: track.id, index }, saveName: name, trackNumber: index + 1, recording: recordingRequest(video), ...(course ? { course } : {}) });
      notifyVideoSync();
    },
    open: () => invoke("open_file", { name, kind: "video", ...(course ? { course } : {}) }),
  });
}

export async function saveRecordingMaterial(video: CanvasVideo, kind: "ppt" | "subtitle", course?: DownloadCourse) {
  const extension = kind === "ppt" ? "pdf" : "srt";
  const outputPath = await save({ defaultPath: await defaultDownloadPath(`${video.videoName}.${extension}`, kind, course), filters: [{ name: kind === "ppt" ? "PDF" : "字幕", extensions: [extension] }] });
  if (!outputPath) return false;
  const name = outputPath.split(/[/\\]/).pop()!;
  enqueueTask({
    id: `${kind}:${crypto.randomUUID()}`, name, outputPath, kind, source: "video", locks: [`path:${outputPath.toLowerCase()}`],
    event: kind === "ppt" ? { channel: "ppt_download://progress", id: `ppt_${name}` } : undefined,
    run: async ({ update }) => {
      if (kind === "subtitle") {
        const srt = await invoke<string>("get_video_subtitle_srt", { request: recordingRequest(video) });
        if (!srt) throw new Error("暂无可用字幕（交大平台可能尚未生成字幕）");
        await invoke("save_path_file", { path: outputPath, content: Array.from(new TextEncoder().encode(srt)), recording: recordingRequest(video) });
        notifyVideoSync();
      } else {
        const availability = recordingMaterialAvailability(video, "ppt");
        if (availability === "legacy") throw new Error(videoMaterialMessages.legacy);
        const ids = [...new Set([video, ...(video.alternatives ?? [])]
          .filter((candidate) => candidate.source !== "legacy")
          .map((candidate) => Number(candidate.videoId))
          .filter((id) => Number.isSafeInteger(id) && id > 0))];
        if (!ids.length) throw new Error("录像来源缺少可用于获取 PPT 的小节编号");
        const errors = new Set<string>();
        for (const courseId of ids) {
          try {
            const notes = await invoke<string[]>("download_ppt", { courseId, savePath: outputPath, recording: recordingRequest(video) });
            notifyVideoSync();
            if (notes?.length) update({ log: notes.join("\n") });
            return;
          } catch (error) { errors.add(videoErrorMessage(error)); }
        }
        throw new Error([...errors].join("；"));
      }
    },
    open: () => invoke("open_local_path", { path: outputPath }),
  });
  return true;
}

export const recordingRequest = (video: CanvasVideo, title = video.videoName) => ({
  key: recordingKey(video), title,
  candidates: [video, ...(video.alternatives ?? [])].map(({ alternatives: _alternatives, ...candidate }) => candidate),
});

export async function resolveRecording(video: CanvasVideo): Promise<{ info: VideoInfo; source: CanvasVideo["source"] }> {
  const errors: string[] = [];
  for (const candidate of [video, ...(video.alternatives ?? [])]) {
    try {
      const info = await invoke<VideoInfo>("get_video_play_info", { source: candidate.source, videoId: candidate.videoId });
      if (info.videoPlayResponseVoList.length) return { info, source: candidate.source };
      errors.push("暂无可播放机位");
    } catch (error) { errors.push(videoErrorMessage(error)); }
  }
  throw new Error(errors.join("；"));
}

export async function enqueueVideoExports(scopes: VideoSession[], options: VideoExportOptions, directory: string, course: DownloadCourse) {
  const batch = crypto.randomUUID();
  const folders = new Map<string, string>();
  const kinds = (Object.entries({ video: options.video || !!options.composition, ppt: options.ppt, subtitle: options.subtitle }) as ["video" | "ppt" | "subtitle", boolean][]).filter(([, enabled]) => enabled).map(([kind]) => kind);
  // Prepare all destinations before enqueueing any transfer.
  for (const kind of kinds) {
    const root = await downloadDirectory(kind, course, directory);
    for (const scope of scopes) {
      folders.set(`${scope.id}:${kind}`, await invoke<string>("create_video_export_directory", { directory: root, course: scope.title }));
    }
  }
  let count = 0;
  for (const scope of scopes) {
    const requests = scope.videos.map((video) => recordingRequest(video, `${video.courseBeginTime || video.videoName} ${video.videoId}`));
    const bundle = options.subtitle && options.transcribeMissing;
    const add = (kind: "video" | "composite" | "ppt" | "subtitle" | "reading", items: typeof requests, name: string) => {
      const folder = folders.get(`${scope.id}:${kind === "reading" ? "subtitle" : kind === "composite" ? "video" : kind}`)!;
      const isVideo = kind === "video" || kind === "composite";
      const labels = { composite: "合成机位", video: options.composition ? "原机位与合成机位" : "视频", ppt: "PPT 切片 PDF", subtitle: bundle ? "字幕与转录文本" : "字幕 SRT", reading: "整堂课字幕文本" };
      count++;
      taskManager.enqueue({
        id: `${batch}:${scope.id}:${kind}:${count}`, name: `${name} · ${labels[kind]}`,
        source: "video", kind: isVideo ? "video" : kind === "ppt" ? "ppt" : "subtitle",
        context: course.name, outputDirectory: folder, stage: "准备资料", locks: [`video-export:${folder}:${kind === "composite" ? "video" : kind}`, ...(isVideo && options.composition ? ["ffmpeg"] : [])],
        run: async ({ update, setOpen }) => {
          update({ stage: `正在导出${labels[kind]}` });
          const onProgress = new Channel<{ processed: number; total: number; stage: string; fraction?: number }>();
          let progress: number | undefined;
          onProgress.onmessage = ({ stage, fraction, processed, total }) => {
            const ratio = fraction ?? (total > 0 ? processed / total : undefined);
            if (ratio !== undefined) progress = Math.max(progress ?? 0, Math.min(99, Math.floor(ratio * 100)));
            update({ stage, progress: stage === "正在合并 PDF" ? undefined : progress });
          };
          const result = await invoke<{ paths: string[]; warnings: string[]; notes?: string[] }>("export_video_materials", {
            requests: items, kind: bundle && kind === "subtitle" ? "subtitleWithTranscript" : kind, directory: folder, name, onProgress, allTracks: options.tracks === "all",
            ...(isVideo && options.composition ? { composition: options.composition } : {}),
            ...(kind === "video" && Array.isArray(options.tracks) ? { trackNumbers: options.tracks } : {}),
            ...(kind === "video" && options.dubSilentTracks ? { dubSilentTracks: true } : {}),
            ...(isVideo && options.subtitleEmbed ? { subtitleEmbed: options.subtitleEmbed } : {}),
          });
          notifyVideoSync();
          if (result.paths.length) setOpen(() => invoke("open_local_path", { path: result.paths.length === 1 ? result.paths[0] : folder }));
          if (result.warnings.length) {
            const saved = result.paths.length ? ["已保存：", ...result.paths] : [];
            update({ log: [...saved, ...(result.notes ?? []), "未完成：", ...result.warnings].join("\n") });
            throw new Error(result.paths.length
              ? `部分资料未完成：已保存 ${result.paths.length} 个文件，${result.warnings.length} 项失败。请查看任务详情。`
              : "资料导出未完成。请查看任务详情。");
          }
          update({ stage: "已完成", progress: 100, log: [...result.paths, ...(result.notes ?? [])].join("\n") });
        },
      });
    };
    for (const request of requests) {
      if (options.video) add("video", [request], request.title);
      else if (options.composition) add("composite", [request], request.title);
      if (options.subtitle && !bundle) add("subtitle", [request], request.title);
      if (options.ppt && !options.pptPerSession) add("ppt", [request], request.title);
    }
    if (options.ppt && options.pptPerSession) add("ppt", requests, scope.title);
    if (options.subtitle) add(bundle ? "subtitle" : "reading", requests, scope.title);
  }
  return count;
}
