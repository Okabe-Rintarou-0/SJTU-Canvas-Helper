
import type { FileOutputFormat } from "./file_conversion";
import type { Course, File } from "./model";

export type SyncTarget = "local" | "cloud";
export type CloudConflictStrategy = "overwrite" | "rename" | "ask";
export type SyncResolution = "overwrite" | "keep" | "skip";
export type PlanStatus = "new" | "remote_updated" | "conflict" | "up_to_date" | "unavailable";

export interface SyncTargetSettings {
  localDir?: string | null;
  cloudDir?: string | null;
  cloudConflictStrategy: CloudConflictStrategy;
  localAutoConvertPdf: boolean;
  cloudAutoConvertPdf: boolean;
  lastLocalSyncAt?: string | null;
  lastCloudSyncAt?: string | null;
}

export interface SyncTargets {
  settings: SyncTargetSettings;
  localDir: string;
  cloudDir: string;
  account: string;
}

export interface ScopedFile {
  file: File;
  relativeFolder: string;
}

export interface SyncPlanItem extends ScopedFile {
  outputFormat: FileOutputFormat;
  outputName: string;
  status: PlanStatus;
  reason: string;
  legacyPath?: string | null;
}

export interface RemovedSyncFile {
  key: string;
  name: string;
  relativeFolder: string;
  size: number;
  mtimeMs: number;
  path: string;
  canDelete: boolean;
  folderPrefix: string;
}

export interface SyncPlan {
  targetDir: string;
  items: SyncPlanItem[];
  remoteRemoved: RemovedSyncFile[];
  cloudConflictStrategy?: CloudConflictStrategy;
}

export interface GlobalSyncScopePlan {
  scopeKey: string;
  label: string;
  course?: Course | null;
  plan?: SyncPlan | null;
  error?: string | null;
}

export interface GlobalSyncPlan {
  account: string;
  scopes: GlobalSyncScopePlan[];
}

export interface GlobalSyncSelection {
  course?: Course;
  selection: SyncSelection;
}

export interface SyncSelection {
  target: SyncTarget;
  targetDir: string;
  items: { item: SyncPlanItem; resolution: SyncResolution }[];
  removed: RemovedSyncFile[];
}

export interface CloudSyncRecord {
  course?: Course;
  rootDir: string;
  relativeFolder: string;
  account: string;
}

export interface LocalFileStatus {
  id: number;
  uuid: string;
  status: "synced" | "remote_updated" | "local_modified" | "conflict" | "not_synced";
  path?: string | null;
  cloudSynced: boolean;
  cloudPath?: string | null;
  legacy: boolean;
}

export function joinCloudPath(...parts: string[]) {
  return parts.filter(Boolean).join("/");
}

export function safeFileSegment(name: string) {

  const safe = Array.from(name, (char) => {
    const code = char.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159) || '<>:"/\\|?*'.includes(char) ? "_" : char;
  }).join("").trim().replace(/\.+$/, "");
  if (!safe) return "未命名";
  return /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(safe) ? "_" + safe : safe;
}

export const diffGroups: { status: PlanStatus; title: string }[] = [
  { status: "new", title: "新增" }, { status: "remote_updated", title: "远端更新" },
  { status: "conflict", title: "冲突" }, { status: "up_to_date", title: "已最新" },
  { status: "unavailable", title: "不可下载" },
];

export const isActionableDiff = (item: SyncPlanItem) =>
  item.status === "new" || item.status === "remote_updated" || item.status === "conflict";
export const syncItemKey = (item: SyncPlanItem) => item.file.id + ":" + item.file.uuid;

export function initialSyncChoices(items: SyncPlanItem[], defaultResolution: SyncResolution) {
  return Object.fromEntries(items.filter((item) => item.status === "new" || item.status === "remote_updated")
    .map((item): [string, SyncResolution] => [syncItemKey(item), item.status === "new" ? "overwrite" : defaultResolution]));
}
