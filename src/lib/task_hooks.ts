import { useSyncExternalStore } from "react";
import { taskManager } from "./task_manager";

export function useTasks() {
  return useSyncExternalStore(taskManager.subscribe, taskManager.getSnapshot);
}
