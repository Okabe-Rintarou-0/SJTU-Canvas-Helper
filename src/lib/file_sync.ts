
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

export interface SyncPlanSelection {
  files: ScopedFile[];
  folders: string[];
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

export interface LocalFormatStatus {
  format: FileOutputFormat;
  status: "synced" | "remote_updated" | "local_modified" | "conflict";
  path: string;
  legacy: boolean;
  previewCached?: boolean;
}

export interface CloudFormatStatus {
  format: FileOutputFormat;
  outdated: boolean;
  path: string;
}

export interface LocalFileStatus {
  id: number;
  uuid: string;
  status: LocalFormatStatus["status"] | "not_synced";
  path?: string | null;
  cloudSynced: boolean;
  cloudOutdated?: boolean;
  cloudPath?: string | null;
  legacy: boolean;
  localFormats?: LocalFormatStatus[];
  cloudFormats?: CloudFormatStatus[];
  primaryLocalFormat?: FileOutputFormat | null;
  primaryCloudFormat?: FileOutputFormat | null;
}

/** Keep the course path preview in sync with term_name in src-tauri/src/utils/download.rs. */
export function formatTermName(value: string) {
  const years = /(20[0-9]{2})\s*[-_/]\s*(20[0-9]{2})/.exec(value);
  if (!years) return value.trim();

  const suffix = value.slice(years.index + years[0].length);
  const lower = suffix.toLowerCase();
  const semester = /第?\s*([一二三123])\s*学期/.exec(suffix)?.[1];
  const tail = suffix.trim().replace(/^[-_/]+/, "").trim();

  const seasons = [
    { name: "秋", english: "fall", ordinal: "一", number: "1" },
    { name: "春", english: "spring", ordinal: "二", number: "2" },
    { name: "夏", english: "summer", ordinal: "三", number: "3" },
  ];
  const season = seasons.find(({ name, english, ordinal, number }) =>
    suffix.includes(name) || lower.includes(english) || semester === ordinal || semester === number || tail === number);
  return season ? years[1] + "-" + years[2] + " " + season.name : value.trim();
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
