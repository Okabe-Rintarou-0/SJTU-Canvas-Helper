import { logDiagnostic } from "./diagnostics";
import { LOG_LEVEL_ERROR, LOG_LEVEL_INFO } from "./model";

export type TaskStatus = "queued" | "running" | "succeeded" | "failed";
export type TaskKind = "file" | "sync" | "video-sync" | "conversion" | "upload" | "upload-pdf" | "attachment" | "video" | "ppt" | "subtitle" | "pdf-merge" | "pdf-save" | "video-merge";
export type TaskSource = "files" | "submissions" | "video";
export const taskKindLabels: Record<TaskKind, string> = {
  subtitle: "字幕导出",
  file: "文件下载", sync: "文件同步", "video-sync": "课堂资料同步", conversion: "转换为 PDF 并下载", upload: "上传云盘", "upload-pdf": "转换为 PDF 并上传云盘", attachment: "附件下载", video: "视频下载",
  ppt: "PPT 下载与合并", "pdf-merge": "PDF 合并", "pdf-save": "合并结果保存", "video-merge": "视频合成",
};
export const taskSourceLabels: Record<TaskSource, string> = { files: "文件管理", submissions: "提交批改", video: "视频管理" };
export interface Task {
  id: string;
  name: string;
  kind: TaskKind;
  source: TaskSource;
  context?: string;
  outputPath?: string;
  outputDirectory?: string;
  status: TaskStatus;
  stage: string;
  progress?: number;
  processedBytes?: number;
  totalBytes?: number;
  outcome?: "skipped" | "cancelled";
  error?: string;
  actionError?: string;
  log?: string;
  createdAt: number;
  finishedAt?: number;
  batch?: number;
  unreadCompletion?: boolean;
  attempt: number;
  data?: unknown;
  result?: { url: string; name: string };
  canOpen: boolean;
  canSave: boolean;
}
export interface TaskContext {
  update: (patch: Partial<Pick<Task, "stage" | "progress" | "processedBytes" | "totalBytes" | "outcome" | "log" | "result" | "outputPath">>) => void;
  setOpen: (action: () => Promise<unknown>) => void;
  setSave: (action: () => Promise<unknown>) => void;
}
export interface TaskSpec {
  id: string;
  name: string;
  kind: TaskKind;
  source: TaskSource;
  context?: string;
  outputPath?: string;
  outputDirectory?: string;
  data?: unknown;
  /** Tasks sharing an event ID or destination must not execute together. */
  locks?: string[];
  pool?: { key: string; concurrency: number };
  cancel?: () => Promise<unknown>;
  event?: { channel: string; id: string };
  stage?: string;
  run: (context: TaskContext) => Promise<unknown>;
  open?: () => Promise<unknown>;
  save?: () => Promise<unknown>;
  dispose?: () => void;
}

export const isTaskActive = (task: Task) => task.status === "queued" || task.status === "running";

const diagnosticStages = new Set([
  "等待执行", "等待重试", "正在处理", "正在下载", "正在上传至云盘", "正在合并 PDF",
  "正在转换 PDF", "正在转换 PDF 并上传", "正在重新登录交大云盘", "正在检查文件差异",
  "准备合并", "正在生成合并结果", "正在保存 PDF", "正在合成视频", "准备资料",
  "正在下载 PPT 切片", "正在导出视频", "正在导出PPT 切片 PDF", "正在导出字幕 SRT", "正在导出整堂课字幕文本",
]);
function diagnosticStage(stage: string): string {
  if (diagnosticStages.has(stage)) return stage;
  // UI stages may embed filenames or course titles; only retain the operation label.
  if (stage.startsWith("正在添加 ")) return "正在添加文件";
  if (stage.startsWith("正在下载机位 ")) return "正在下载机位";
  return "其他处理阶段";
}

/** Session-scoped executor. UI mounts never start, restart or own a job. */
export class TaskManager {
  private tasks: Task[] = [];
  private specs = new Map<string, TaskSpec>();
  private listeners = new Set<() => void>();
  private executing = new Set<string>();
  private actionBusy = new Set<string>();
  private failureStages = new Map<string, string>();
  private draining = false;
  private batch = 0;
  constructor(private readonly concurrency = 5) {}
  getSnapshot = () => this.tasks;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private emit() { this.listeners.forEach((listener) => listener()); }
  private patch(id: string, patch: Partial<Task>) {
    const current = this.tasks.find((task) => task.id === id);
    if (!current || Object.entries(patch).every(([key, value]) => current[key as keyof Task] === value)) return;
    this.tasks = this.tasks.map((task) => task.id === id ? { ...task, ...patch } : task);
    this.emit();
  }
  private currentBatch() {
    if (!this.tasks.some(isTaskActive)) this.batch++;
    return this.batch;
  }
  enqueue(spec: TaskSpec): string {
    const existing = this.tasks.find((task) => task.id === spec.id);
    if (existing) {

      if (existing.status === "failed") this.retry(existing.id);
      if (existing.status !== "succeeded" || this.executing.has(spec.id) || this.actionBusy.has(spec.id)) {
        return existing.id;
      }
      this.specs.get(spec.id)?.dispose?.();
    }
    this.specs.set(spec.id, spec);
    const next: Task = {
      id: spec.id, name: spec.name, kind: spec.kind, source: spec.source,
      context: spec.context, outputPath: spec.outputPath, outputDirectory: spec.outputDirectory, data: spec.data,
      status: "queued", stage: "等待执行", batch: this.currentBatch(), createdAt: Date.now(), attempt: 0,
      canOpen: !!spec.open, canSave: !!spec.save,
    };
    this.tasks = existing ? this.tasks.map((task) => task.id === spec.id ? next : task) : [...this.tasks, next];
    this.emit();
    this.drain();
    return spec.id;
  }
  retry(id: string) {
    const task = this.tasks.find((item) => item.id === id);
    if (task?.status !== "failed" || this.executing.has(id)) return;
    logDiagnostic(LOG_LEVEL_INFO, "frontend.task.retry", {
      kind: task.kind, source: task.source, stage: this.failureStages.get(id),
      attempt: task.attempt, error: task.error,
    });
    this.failureStages.delete(id);
    this.patch(id, { status: "queued", stage: "等待重试", batch: this.currentBatch(), progress: undefined, processedBytes: undefined, totalBytes: undefined, outcome: undefined, error: undefined, actionError: undefined, finishedAt: undefined, log: undefined });
    this.drain();
  }
  remove(id: string) {
    const task = this.tasks.find((item) => item.id === id);
    if (!task || isTaskActive(task) || this.executing.has(id) || this.actionBusy.has(id)) return;
    this.discard(new Set([id]));
  }
  cancel(id: string) {
    if (!this.tasks.some((task) => task.id === id && task.status === "queued")) return;
    this.discard(new Set([id]));
    this.drain();
  }
  async cancelTasks(ids: readonly string[], includeRunning = false) {
    const queued = new Set<string>();
    const running: (() => Promise<unknown>)[] = [];
    for (const id of ids) {
      const task = this.tasks.find((item) => item.id === id);
      if (task?.status === "queued") queued.add(id);
      const cancel = this.specs.get(id)?.cancel;
      if (includeRunning && task?.status === "running" && cancel) running.push(cancel);
    }
    if (queued.size) this.discard(queued);
    const cancelling = running.map((cancel) => cancel());
    this.drain();
    await Promise.all(cancelling);
  }
  cancelQueued(source?: TaskSource) {
    const queued = this.tasks.filter((task) => task.status === "queued" && (source === undefined || task.source === source));
    if (!queued.length) return;
    this.discard(new Set(queued.map((task) => task.id)));
    this.drain();
  }
  private discard(ids: Set<string>) {
    for (const id of ids) {
      this.specs.get(id)?.dispose?.();
      this.specs.delete(id);
      this.failureStages.delete(id);
    }
    this.tasks = this.tasks.filter((task) => !ids.has(task.id));
    this.emit();
  }
  markCompletionsRead() {
    if (!this.tasks.some((task) => task.unreadCompletion)) return;
    this.tasks = this.tasks.map((task) => task.unreadCompletion ? { ...task, unreadCompletion: false } : task);
    this.emit();
  }
  async action(id: string, action: "open" | "save") {
    const task = this.tasks.find((item) => item.id === id);
    if (task?.status !== "succeeded" || this.actionBusy.has(id)) return;
    const handler = this.specs.get(id)?.[action];
    if (!handler) return;
    this.actionBusy.add(id);
    this.patch(id, { actionError: undefined });
    try { await handler(); }
    catch (error) {
      logDiagnostic(LOG_LEVEL_ERROR, "frontend.task.output_action", { kind: task.kind, source: task.source, action, attempt: task.attempt }, error);
      this.patch(id, { actionError: String(error) });
    }
    finally { this.actionBusy.delete(id); }
  }
  progress(channel: string, id: string, processed: number, total: number) {
    for (const task of this.tasks) {
      const event = this.specs.get(task.id)?.event;
      if (task.status !== "running" || event?.channel !== channel || event.id !== id) continue;
      const percent = total > 0 && Number.isFinite(processed / total) ? Math.max(0, Math.min(100, Math.floor(processed / total * 100))) : undefined;
      // A transfer reaching 100% is not command completion (PPT still merges).
      this.patch(task.id, {
        progress: task.kind === "ppt" && percent === 100 ? undefined : percent,
        stage: task.kind === "ppt" && percent === 100 ? "正在合并 PDF" : channel === "file_upload://progress" ? "正在上传至云盘" : "正在下载",
      });
    }
  }
  appendVideoLog(text: string) {
    const task = this.tasks.find((item) => item.kind === "video-merge" && item.status === "running");
    if (task) this.patch(task.id, { log: ((task.log ?? "") + text).slice(-64000) });
  }
  private locks(spec: TaskSpec) {
    return [...(spec.locks ?? []), ...(spec.event ? [`event:${spec.event.channel}:${spec.event.id}`] : [])];
  }
  private drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.executing.size < this.concurrency) {
        const occupied = new Set([...this.executing].flatMap((id) => this.locks(this.specs.get(id)!)));
        const task = this.tasks.find((item) => {
          if (item.status !== "queued" || this.executing.has(item.id)) return false;
          const spec = this.specs.get(item.id)!;
          if (this.locks(spec).some((lock) => occupied.has(lock))) return false;
          const pool = spec.pool;
          return !pool || [...this.executing].filter((id) => this.specs.get(id)?.pool?.key === pool.key).length < pool.concurrency;
        });
        if (!task) break;
        this.executing.add(task.id);
        void this.execute(task, this.specs.get(task.id)!);
      }
    } finally { this.draining = false; }
  }
  private async execute(task: Task, spec: TaskSpec) {
    this.patch(task.id, { status: "running", stage: spec.stage ?? "正在处理", attempt: task.attempt + 1 });
    try {
      await spec.run({
        update: (patch) => this.patch(task.id, patch),
        setOpen: (action) => { spec.open = action; this.patch(task.id, { canOpen: true }); },
        setSave: (action) => { spec.save = action; this.patch(task.id, { canSave: true }); },
      });
      const outcome = this.tasks.find((item) => item.id === task.id)?.outcome;
      this.patch(task.id, {
        status: "succeeded", stage: outcome === "cancelled" ? "已取消" : outcome === "skipped" ? "已跳过" : "已完成",
        progress: outcome ? undefined : 100, finishedAt: Date.now(), unreadCompletion: outcome !== "cancelled",
      });
    } catch (error) {
      const current = this.tasks.find((item) => item.id === task.id) ?? task;
      const stage = diagnosticStage(current.stage);
      this.failureStages.set(task.id, stage);
      logDiagnostic(LOG_LEVEL_ERROR, "frontend.task.failed", {
        kind: current.kind, source: current.source, stage, attempt: current.attempt,
      }, error);
      this.patch(task.id, { status: "failed", stage: "执行失败", error: String(error), finishedAt: Date.now() });
    } finally {
      this.executing.delete(task.id);
      this.drain();
    }
  }
}

export const taskManager = new TaskManager();
