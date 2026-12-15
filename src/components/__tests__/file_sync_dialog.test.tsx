import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { File } from "../../lib/model";
import type { SyncPlan, SyncTargets } from "../../lib/file_sync";
import { taskManager, type TaskSpec } from "../../lib/task_manager";
import FileSyncDialog from "../file_sync_dialog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async (command: string) => {
  if (command === "plan_files_sync") return plan;
}) }));

const targets: SyncTargets = {
  account: "Default",
  localDir: "D:/Canvas/我的Canvas文件",
  cloudDir: "Canvas/我的Canvas文件",
  settings: { cloudConflictStrategy: "overwrite" },
};
const plan: SyncPlan = {
  targetDir: targets.localDir,
  remoteRemoved: [],
  items: ["讲义.pdf", "资料.pdf", "笔记.pdf"].map((name, index) => ({
    file: { id: index, uuid: name, display_name: name, size: 256 } as File,
    relativeFolder: "", outputFormat: "original", outputName: name, status: "new", reason: "",
  })),
};

it.each([
  ["local", "\\\\server\\share\\课程/课件", "\\\\server\\share \\ 课程 \\ 课件"],
  ["local", "/home/course/课件", "/home / course / 课件"],
  ["cloud", "/Canvas//2024-2025 春/大学英语 (5)/课件/", "交大云盘 / Canvas / 2024-2025 春 / 大学英语 (5) / 课件"],
] as const)("shows the same %s path levels before and after scanning %s", async (target, path, formatted) => {
  vi.mocked(invoke).mockResolvedValueOnce({ ...plan, targetDir: path });
  const syncTargets = { ...targets, [target === "local" ? "localDir" : "cloudDir"]: path };
  render(<FileSyncDialog courses={[]} validScope currentFolder="" targets={syncTargets}
    changeCloudStrategy={async () => {}} close={vi.fn()} start={vi.fn()} />);

  if (target === "cloud") fireEvent.click(screen.getByRole("radio", { name: "同步到交大云盘" }));
  expect(screen.getByRole("group", { name: "同步目录预览" })).toHaveTextContent(formatted);
  fireEvent.click(screen.getByRole("button", { name: "下一步：检查差异" }));
  await screen.findByRole("button", { name: "开始同步（3）" });
  expect(screen.getByRole("dialog")).toHaveTextContent(formatted);
});

async function launchRun(specs: TaskSpec[]) {
  const openLocalDir = vi.fn();
  const start = vi.fn(() => specs.map((spec) => taskManager.enqueue(spec)));
  const renderDialog = (open: boolean) => open ? (
    <FileSyncDialog courses={[]} validScope currentFolder="" targets={targets} start={start}
      changeCloudStrategy={async () => {}} close={() => view.rerender(renderDialog(false))} openLocalDir={openLocalDir} />
  ) : null;
  const view = render(renderDialog(true));
  fireEvent.click(screen.getByRole("button", { name: "下一步：检查差异" }));
  fireEvent.click(await screen.findByRole("button", { name: "开始同步（3）" }));
  expect(start).toHaveBeenCalledTimes(1);
  return { ...view, openLocalDir };
}

function syncTask(id: string, name: string, run: TaskSpec["run"], locks?: string[]): TaskSpec {
  return { id, name, source: "files", kind: "sync", stage: "正在下载", locks, run };
}

it("tracks and retries run failures while cancelling only queued tasks from that run", async () => {
  let finishDownload!: () => void;
  const pending = new Promise<void>((resolve) => { finishDownload = resolve; });
  const retryable = vi.fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("连接超时"))
    .mockRejectedValueOnce(new Error("连接仍未恢复"))
    .mockResolvedValue(undefined);
  const neverRun = vi.fn(async () => {});
  const first = syncTask("tracked-download", "讲义.pdf", async ({ update }) => {
    update({ progress: 50 });
    await pending;
  }, ["download-lock"]);
  const second = syncTask("tracked-retry", "资料.pdf", retryable);
  const queued = syncTask("tracked-queued", "笔记.pdf", neverRun, ["download-lock"]);
  const unrelated = syncTask("unrelated", "其他任务.pdf", async () => {}, ["download-lock"]);
  const status = (id: string) => taskManager.getSnapshot().find((task) => task.id === id)?.status;

  try {
    const { openLocalDir } = await launchRun([first, second, queued]);
    act(() => { taskManager.enqueue(unrelated); });

    expect(screen.getByText("执行同步")).toBeVisible();
    expect(screen.queryByRole("button", { name: "配置同步选项" })).not.toBeInTheDocument();
    expect(screen.getByText(/同步正在后台执行，你可以随时安全关闭此窗口或切换到其他页面/)).toBeVisible();
    expect(await screen.findByRole("button", { name: "重试 资料.pdf" })).toBeVisible();
    const list = within(screen.getByRole("list", { name: "本次同步任务" }));
    expect(list.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "资料.pdf失败重试", "讲义.pdf正在下载 50%", "笔记.pdf等待执行",
    ]);
    expect(list.queryByText(unrelated.name)).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "同步总进度" })).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("已完成 1 / 3")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "取消排队中任务" }));
    expect(status(queued.id)).toBeUndefined();
    expect(status(unrelated.id)).toBe("queued");
    expect(status(first.id)).toBe("running");
    expect(neverRun).not.toHaveBeenCalled();
    expect(screen.getByText("已完成 1 / 2")).toBeVisible();
    expect(screen.getByText(/已移除 1/)).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "同步总进度" })).toHaveAttribute("aria-valuenow", "75");

    fireEvent.click(screen.getByRole("button", { name: "重试 资料.pdf" }));
    await waitFor(() => expect(retryable).toHaveBeenCalledTimes(2));
    await act(async () => finishDownload());
    expect(await screen.findByText("同步已结束：成功 1 项，失败 1 项。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "重试失败项" }));
    expect(await screen.findByText("同步已完成（共完成 2 项）。")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "同步总进度" })).toHaveAttribute("aria-valuenow", "100");
    fireEvent.click(screen.getByRole("button", { name: "打开本地目录" }));
    expect(openLocalDir).toHaveBeenCalledWith(targets.localDir, "");
  } finally {
    await act(async () => {
      taskManager.cancel(queued.id);
      finishDownload();
      await pending;
    });
    act(() => [first, second, queued, unrelated].forEach(({ id }) => taskManager.remove(id)));
  }
});

it("leaves running and queued tasks with the task manager after closing in the background", async () => {
  let finishDownload!: () => void;
  const pending = new Promise<void>((resolve) => { finishDownload = resolve; });
  const first = syncTask("background-download", "讲义.pdf", () => pending, ["background-lock"]);
  const next = syncTask("background-queued", "资料.pdf", async () => {}, ["background-lock"]);
  const snapshot = () => taskManager.getSnapshot().filter(({ id }) => id === first.id || id === next.id)
    .map(({ status }) => status);

  try {
    await launchRun([first, next]);
    fireEvent.click(screen.getByRole("button", { name: "后台运行并关闭" }));
    expect(screen.queryByRole("dialog", { name: "同步 Canvas 文件" })).not.toBeInTheDocument();
    expect(snapshot()).toEqual(["running", "queued"]);

    await act(async () => finishDownload());
    await waitFor(() => expect(snapshot()).toEqual(["succeeded", "succeeded"]));
  } finally {
    await act(async () => {
      finishDownload();
      await pending;
    });
    act(() => [first, next].forEach(({ id }) => taskManager.remove(id)));
  }
});
