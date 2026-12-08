import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCloudUploadTask } from "./upload_tasks";
import { TaskManager, taskKindLabels } from "./task_manager";
import type { File } from "./model";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("./diagnostics", () => ({ logDiagnostic: vi.fn() }));
const file = { uuid: "file-id", display_name: "讲义.docx", filename: "lecture.docx" } as File;

describe("cloud upload tasks", () => {
  beforeEach(() => { mocks.invoke.mockReset().mockResolvedValue(undefined); });

  it("captures the destination and exposes uploads without pretending they are local downloads", async () => {
    const manager = new TaskManager();
    const spec = createCloudUploadTask(file, "original", "课程 A/讲义", "课程 A");
    manager.enqueue(spec);
    await vi.waitFor(() => expect(manager.getSnapshot()[0].status).toBe("succeeded"));
    expect(spec).toMatchObject({ source: "files", kind: "upload", event: { channel: "file_upload://progress", id: file.uuid } });
    expect(mocks.invoke).toHaveBeenCalledWith("upload_file", { file, saveDir: "课程 A/讲义" });
    expect(manager.getSnapshot()[0]).toMatchObject({ canOpen: false, unreadCompletion: true });
  });


  it("passes the overwrite strategy and scoped manifest metadata to the backend", async () => {
    const manager = new TaskManager();
    const syncRecord = { rootDir: "课程 A", relativeFolder: "讲义", account: "Default" };
    manager.enqueue(createCloudUploadTask(file, "original", "课程 A/讲义", "课程 A", {
      conflictStrategy: "overwrite", syncRecord, sync: true,
    }));
    await vi.waitFor(() => expect(manager.getSnapshot()[0].status).toBe("succeeded"));
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("upload_file", { file, saveDir: "课程 A/讲义", conflictStrategy: "overwrite", syncRecord });
  });

  it("runs distinct cloud destinations in parallel and serializes same paths and PDF conversions", async () => {
    mocks.invoke.mockReturnValue(new Promise(() => {}));
    const manager = new TaskManager();
    const enqueue = (id: string, format: "original" | "pdf", dir: string, overrideName?: string) =>
      manager.enqueue(createCloudUploadTask({ ...file, uuid: id }, format, dir, "课程", { overrideName }));
    const ids = [
      enqueue("original-1", "original", "Canvas/讲义"),
      enqueue("different", "original", "Canvas/讲义", "习题.docx"),
      enqueue("same-path", "original", "canvas/讲义"),
      enqueue("pdf-1", "pdf", "Canvas/讲义"),
      enqueue("pdf-2", "pdf", "Canvas/其他目录"),
    ];
    const statuses = Object.fromEntries(manager.getSnapshot().map((task) => [task.id, task.status]));
    expect(ids.map((id) => statuses[id])).toEqual(["running", "running", "queued", "running", "queued"]);
  });

  it("retains failed uploads for explicit retry and does not flag them as completed", async () => {
    mocks.invoke.mockRejectedValue(new Error("network unavailable"));
    const manager = new TaskManager();
    const spec = createCloudUploadTask(file, "original", "课程 A", "课程 A");
    manager.enqueue(spec);
    await vi.waitFor(() => expect(manager.getSnapshot()[0].status).toBe("failed"));
    expect(manager.getSnapshot()[0].unreadCompletion).not.toBe(true);
    mocks.invoke.mockResolvedValue(undefined);
    manager.retry(spec.id);
    await vi.waitFor(() => expect(manager.getSnapshot()[0].status).toBe("succeeded"));
  });

  it("uses accurate PDF action labels and does not re-login for conversion errors", async () => {
    const exportFailure = "PowerPoint: ExportAsFixedFormat: invalid slide";
    mocks.invoke.mockRejectedValue(new Error("Document conversion failed: " + exportFailure));
    const manager = new TaskManager();
    const spec = createCloudUploadTask(file, "pdf", "课程 A", "课程 A");
    manager.enqueue(spec);
    await vi.waitFor(() => expect(manager.getSnapshot()[0].status).toBe("failed"));
    expect(manager.getSnapshot()[0].error).toBe("Error: 转换 PDF 失败：" + exportFailure);
    expect(spec.kind).toBe("upload-pdf");
    expect(spec.name).toBe("讲义.pdf");
    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(["upload_file_as_pdf"]);
    expect(mocks.invoke).toHaveBeenCalledWith("upload_file_as_pdf", { file, saveDir: "课程 A" });
    expect(taskKindLabels.conversion).toBe("转换为 PDF 并下载");
  });
});
