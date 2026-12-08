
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
