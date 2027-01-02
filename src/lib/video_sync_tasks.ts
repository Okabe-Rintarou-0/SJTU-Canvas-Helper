import { Channel, invoke } from "@tauri-apps/api/core";
import { useTasks } from "./task_hooks";
import { isTaskActive, taskManager, type Task, type TaskContext } from "./task_manager";
import { videoErrorMessage } from "./video_errors";
import {
  assetLabel, notifyVideoSync, openVideoSyncDestination, type VideoSyncItemResult, type VideoSyncPlanItem,
  type VideoSyncProgress, type VideoSyncRequest,
} from "./video_sync";

export type VideoSyncTaskEntry = { id: string; item: VideoSyncPlanItem };

export function useVideoSyncBatch(entries: VideoSyncTaskEntry[]) {
  const tasks = useTasks();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const rows = entries.map(({ id, item }) => ({ item, task: byId.get(id) }));
  const queued = rows.filter(({ task }) => task?.status === "queued").length;
  const running = rows.filter(({ task }) => task?.status === "running").length;
  const completed = rows.filter(({ task }) => task?.status === "succeeded" && !task.outcome).length;
  const failed = rows.flatMap(({ task }) => task?.status === "failed" ? [task.id] : []);
  const cancelled = rows.filter(({ task }) => !task || task.outcome === "cancelled").length;
  const skipped = rows.filter(({ task }) => task?.outcome === "skipped").length;
  return { rows, queued, running, completed, failed, cancelled, skipped, active: queued + running > 0 };
}

export const saveVideoSyncSettings = (request: VideoSyncRequest) => invoke("save_video_sync_settings", { request });

export function selectedVideoSyncItems(request: VideoSyncRequest): VideoSyncPlanItem[] {
  return request.recordings.flatMap(({ key, title }) => request.assets.map((asset) => ({ key, title, asset, state: "new" })));
}

function reportTransfer(target: VideoSyncRequest["target"], update: TaskContext["update"]) {
  const phases = new Map<NonNullable<VideoSyncProgress["transfer"]>, { processed: number; total: number }>();
  let progress: number | undefined;
  let preparing = false;
  return ({ stage, processed, total, transfer, fraction }: VideoSyncProgress) => {
    // Direct uploads have no preparation phase. For generated media reserve half for upload.
    if (transfer !== "upload" && (fraction !== undefined || total > 0)) preparing = true;
    const ratio = fraction ?? (total > 0 ? processed / total : undefined);
    if (ratio !== undefined && Number.isFinite(ratio)) {
      const completed = target === "cloud" && preparing ? (Number(transfer === "upload") + ratio) / 2 : ratio;
      progress = Math.max(progress ?? 0, Math.min(99, Math.floor(100 * completed)));
    }
    if (transfer) {
      phases.set(transfer, { processed: Math.max(phases.get(transfer)?.processed ?? 0, processed), total });
    }

    // Include the upcoming upload once the downloaded file size is known.
    const bytes = [...phases.values()];
    const expectedUpload = target === "cloud" && !phases.has("upload") ? phases.get("download")?.total ?? 0 : 0;
    update({
      stage, progress,
      processedBytes: bytes.reduce((sum, phase) => sum + phase.processed, 0),
      totalBytes: bytes.reduce((sum, phase) => sum + phase.total, expectedUpload),
    });
  };
}

export function enqueueVideoSyncItems(request: VideoSyncRequest, items: readonly VideoSyncPlanItem[]): VideoSyncTaskEntry[] {
  const recordings = new Map(request.recordings.map((recording) => [recording.key, recording]));
  const batch = crypto.randomUUID();
  const entries = items.filter((item) => item.state === "new" && recordings.has(item.key))
    .map((item, index) => ({ id: `video-sync:${batch}:${index}`, item }));
  const videos = new Map<string, string[]>();
  const composing = new Set(entries.filter(({ item }) => item.asset.kind === "composite").map(({ item }) => item.key));
  if (request.dubSilentTracks || composing.size) {
    for (const { item, id } of entries) {
      if (!request.dubSilentTracks && !composing.has(item.key)) continue;
      if (item.asset.kind === "video" || item.asset.kind === "composite") videos.set(item.key, [...(videos.get(item.key) ?? []), id]);
    }
  }
  const caches = new Map<string, Promise<number>>();

  // Keep clean inputs alive until the last consumer finishes, including for cloud-only exports.
  const rank = ({ item: { asset } }: VideoSyncTaskEntry) => asset.kind === "composite" ? 2 : asset.track === 1 ? 0 : 1;
  const order = new Map([...recordings.keys()].map((key, i) => [key, i]));
  const queue = [...entries].sort((a, b) => order.get(a.item.key)! - order.get(b.item.key)! || rank(a) - rank(b));
  for (const { id, item } of queue) {
    const { asset, key, title } = item;
    const oneItem = { ...request, composition: composing.has(key) ? request.composition : undefined, recordings: [recordings.get(key)!], assets: [asset] };
    const shared = (asset.kind === "video" || asset.kind === "composite") && (videos.get(key)?.length ?? 0) > 1;
    const targetPath = request.target === "local" ? request.settings.localDir : request.settings.cloudDir;
    const destinationKey = JSON.stringify([request.account, request.target, targetPath, key, asset.kind, asset.track]);
    const locks = [`video-sync-destination:${destinationKey}`];
    if (asset.kind === "composite") locks.push("ffmpeg");
    if (oneItem.composition && request.target === "local" && (asset.kind === "video" || asset.kind === "composite")) {
      locks.push("video-local-inputs:" + JSON.stringify([request.account, key]));
    }
    if (shared) locks.push(`video-sync-inputs:${JSON.stringify([request.account, key])}`);
    let operationId: string | undefined;
    let cancelled = false;

    taskManager.enqueue({
      id, source: "video", kind: "video-sync", name: `${title} · ${assetLabel(asset)}`, context: request.course.name,
      outputDirectory: request.target === "local" ? targetPath : undefined,
      stage: "准备资料", locks,
      pool: asset.kind === "video" || asset.kind === "composite" ? { key: "video-sync", concurrency: 3 } : undefined,
      cancel: () => {
        cancelled = true;
        return operationId ? invoke("cancel_video_sync", { operationId }) : Promise.resolve();
      },
      run: async ({ update, setOpen }) => {
        cancelled = false;
        try {
          let cacheId: number | undefined;
          if (shared && videos.has(key)) {
            if (!caches.has(key)) {
              const cache = invoke<number>("create_video_sync_cache", { account: request.account, key });
              caches.set(key, cache);
              void cache.catch(() => { if (caches.get(key) === cache) caches.delete(key); });
            }
            cacheId = await caches.get(key);
          }
          if (cancelled) {
            update({ outcome: "cancelled" });
            return;
          }
          const attemptId = crypto.randomUUID();
          operationId = attemptId;
          const onProgress = new Channel<VideoSyncProgress>();
          const report = reportTransfer(request.target, update);
          onProgress.onmessage = (progress) => { if (operationId === attemptId) report(progress); };
          const result = await invoke<VideoSyncItemResult>("run_video_sync_item", { request: oneItem, operationId: attemptId, onProgress, cacheId });
          if (result.status === "completed") {
            if (result.notes.length) update({ log: result.notes.join("\n") });
            if (request.target === "local") update({ outputPath: result.path });
            setOpen(() => openVideoSyncDestination(request.target, result.path, true));
          } else if (result.status === "skipped") {
            update({ outcome: "skipped", log: result.reason });
          } else {
            update({ outcome: "cancelled" });
          }
          notifyVideoSync();
        } catch (reason) {
          throw videoErrorMessage(reason);
        } finally {
          operationId = undefined;
        }
      },
    });
  }

  // Release temporary source files once the recording's queued and active tracks are done.
  // A later retry can reuse the local manifest or obtain the teacher audio again.
  if (videos.size) {
    const release = () => {
      const active = new Set(taskManager.getSnapshot().filter(isTaskActive).map((task) => task.id));
      for (const [key, ids] of videos) {
        if (ids.some((id) => active.has(id))) continue;
        const cache = caches.get(key);
        videos.delete(key);
        caches.delete(key);
        void cache?.then((rid) => invoke("plugin:resources|close", { rid })).catch(() => {});
      }
      if (!videos.size) unsubscribe();
    };
    const unsubscribe = taskManager.subscribe(release);
    release();
  }
  return entries;
}

export type VideoSyncTransferSample = { time: number; processed: number; remaining: number };
export type VideoSyncEstimate = { sample: VideoSyncTransferSample; speed: number; since: number; seconds?: number };

export function sampleVideoSyncTransfer(tasks: readonly Task[], entries: readonly VideoSyncTaskEntry[], time: number): VideoSyncTransferSample {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const sizes = new Map<string, { total: number; count: number }>();
  for (const { id, item } of entries) {
    const total = byId.get(id)?.totalBytes;
    if (total && total > 0) {
      const known = sizes.get(item.asset.kind) ?? { total: 0, count: 0 };
      sizes.set(item.asset.kind, { total: known.total + total, count: known.count + 1 });
    }
  }
  let processed = 0;
  let remaining = 0;
  for (const { id, item } of entries) {
    const task = byId.get(id);
    if (!task) continue;
    processed += task.processedBytes ?? 0;
    if (!isTaskActive(task)) continue;
    const known = sizes.get(item.asset.kind);
    const total = task.totalBytes || (known ? known.total / known.count : 0);
    remaining += Math.max(0, total - (task.processedBytes ?? 0));
  }
  return { time, processed, remaining };
}

export function estimateVideoSyncTransfer(sample: VideoSyncTransferSample, previous?: VideoSyncEstimate): VideoSyncEstimate {
  if (!previous || sample.processed < previous.sample.processed) {
    return { sample, speed: 0, since: sample.time };
  }
  const elapsed = (sample.time - previous.sample.time) / 1000;
  if (elapsed <= 0) return previous;
  const rate = (sample.processed - previous.sample.processed) / elapsed;
  const weight = 1 - Math.exp(-elapsed / 4);
  const speed = previous.speed ? previous.speed + weight * (rate - previous.speed) : rate;
  const seconds = sample.remaining / speed;
  return {
    sample, speed, since: previous.since,
    seconds: sample.time - previous.since >= 1500 && sample.processed >= 256 * 1024
      && speed >= 16 * 1024 && sample.remaining > 0 && Number.isFinite(seconds) ? seconds : undefined,
  };
}

export function formatVideoSyncEta(seconds: number) {
  const rounded = Math.max(1, Math.round(seconds / 5) * 5);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor(rounded / 60) % 60;
  const remainder = rounded % 60;
  if (hours) return `约 ${hours} 小时${minutes ? ` ${minutes} 分` : ""}`;
  if (minutes) return `约 ${minutes} 分${remainder ? ` ${remainder} 秒` : ""}`;
  return `约 ${rounded} 秒`;
}
