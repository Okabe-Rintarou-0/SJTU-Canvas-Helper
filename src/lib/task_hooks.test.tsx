import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useTasks } from "./task_hooks";
import { taskManager } from "./task_manager";

describe("task subscriptions", () => {
  it("keeps progress across unmounts without starting another job", async () => {
    let resolve!: () => void;
    let starts = 0;
    const id = "hook-test-file";
    const center = renderHook(() => useTasks());
    act(() => {
      taskManager.enqueue({
        id, name: "lecture.pdf", kind: "file", source: "files",
        event: { channel: "download://progress", id },
        run: () => { starts++; return new Promise<void>((done) => { resolve = done; }); },
      });
      taskManager.progress("download://progress", id, 2, 4);
    });
    expect(center.result.current.find((task) => task.id === id)?.progress).toBe(50);
    center.unmount();
    act(() => taskManager.progress("download://progress", id, 3, 4));
    const remounted = renderHook(() => useTasks().find(task => task.id === id));
    expect(remounted.result.current?.progress).toBe(75);
    expect(starts).toBe(1);
    await act(async () => resolve());
    expect(remounted.result.current?.status).toBe("succeeded");
    act(() => taskManager.remove(id));
    expect(remounted.result.current).toBeUndefined();
    remounted.unmount();
  });
});
