import { hasModifier, shortcuts } from "../lib/shortcuts";
import { usePageContext } from "../lib/page_agent_context";
import { DownloadIcon, SaveToCloudIcon, SyncIcon } from "../lib/action_icons";
import { useCallback, useContext } from "react";
import { PaneSurface } from "../lib/split_context";
import { WorkspaceActivity } from "../lib/workspace_activity";
import PageActivity from "../components/page_activity";
import { usePageState } from "../lib/page_memory";
import { courseTitle } from "../lib/course_terms";
import { downloadCourseContext } from "../lib/downloads";
import { DownloadCourseContext } from "../lib/download_context";
import { enqueueTask } from "../lib/task_runtime";
import { createCloudUploadTask } from "../lib/upload_tasks";
import { useTasks } from "../lib/task_hooks";
import { enqueuePDFMerge } from "../lib/pdf_tasks";
import { invoke } from "@tauri-apps/api/core";
import { open as pickDirectory, save } from "@tauri-apps/plugin-dialog";
import ButtonGroup from "@mui/material/ButtonGroup";
import FolderOpenOutlinedIcon from "@mui/icons-material/FolderOpenOutlined";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import FileSyncDialog from "../components/file_sync_dialog";
import JBoxUploadDialog, { type JBoxUploadConfirmation } from "../components/jbox_upload_dialog";
import { WorkspaceHero } from "../components/workspace_hero";
import { joinCloudPath, safeFileSegment, type GlobalSyncSelection, type LocalFileStatus, type ScopedFile, type SyncSelection, type SyncPlanSelection, type CloudConflictStrategy, type SyncTargets } from "../lib/file_sync";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import CloudDoneRoundedIcon from "@mui/icons-material/CloudDoneRounded";
import CloudRoundedIcon from "@mui/icons-material/CloudRounded";
import CloudSyncRoundedIcon from "@mui/icons-material/CloudSyncRounded";
import { ArrowUp, ArrowDown, ArrowUpDown, LayoutGrid, List, FolderSearch, SlidersHorizontal } from "lucide-react";
import { FileArtwork, FolderArtwork } from "../components/file_artwork";
import EditRoundedIcon from "@mui/icons-material/EditRounded";
import ErrorRoundedIcon from "@mui/icons-material/ErrorRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import UpdateRoundedIcon from "@mui/icons-material/UpdateRounded";

import {
  Alert,
  Box,
  Breadcrumbs,
  Button,
  Checkbox,
  FormControlLabel,
  IconButton,
  InputAdornment,
  Link as MuiLink,
  Skeleton,
  Stack,
  Popover,
  TextField,
  Tooltip,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { useSearchParams } from "react-router-dom";
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import BasicLayout from "../components/layout";
import CanvasAgentDock, { CanvasAgentReferenceButton } from "../components/canvas_agent_dock";
import { useCanvasAgentDock } from "../lib/use_canvas_agent_dock";
import CourseDirectory from "../components/course_directory";
import CourseSelect from "../components/course_select";
import FileOrderSelectModal from "../components/file_order_select_modal";
import { useReferencedFile } from "../lib/agent_reference_resources";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { canReferenceFile, positiveReferenceId } from "../lib/agent_references";
import {
  useBaseURL,
  useConfigSelector,
  useCourses,
  useExternalFiles,
  usePreview,
  useSelectedCourse,
} from "../lib/hooks";
import { useAppMessage } from "../lib/message";
import {
  canConvertFileToPdf,
  getOutputFile,
} from "../lib/file_conversion";
import type { FileOutputFormat } from "../lib/file_conversion";
import {
  type Course,
  Entry,
  File,
  Folder,
  LOG_LEVEL_ERROR,
  entryName,
  isFile,
} from "../lib/model";
import {
  consoleLog,
  formatCompactDate,
  formatSize,
  getFileIcon,
  isMergableFileType,
} from "../lib/utils";
import type { FileSummaryReference } from "../lib/agent_summaries";

const syncStatusButtonSx = {
  width: 24,
  height: 24,
  p: 0,
  "& .MuiSvgIcon-root": { fontSize: 16 },
} as const;

type FileSortKey = "name" | "size" | "modified";
type FileSort = { key: FileSortKey; direction: "asc" | "desc" };

const fileSorts = [
  { key: "name", label: "名称" }, { key: "size", label: "文件大小" }, { key: "modified", label: "修改日期" },
] as const;
const collator = new Intl.Collator("zh-CN", { numeric: true });

const entryLinkSx = {
  fontWeight: 600,
  textAlign: "left",
  overflowWrap: "anywhere",
  border: 0,
  background: "transparent",
  cursor: "pointer",
  p: 0,
} as const;

function modificationDate(entry: Entry) {
  if (isFile(entry) && entry.modified_at && Number.isFinite(Date.parse(entry.modified_at))) {
    return entry.modified_at;
  }
  return entry.updated_at;
}

function entrySize(entry: Entry) {
  return isFile(entry) && !entry.external_type && Number.isFinite(entry.size) ? entry.size : undefined;
}

function compareEntries(left: Entry, right: Entry, sort: FileSort) {
  // Keep folders together above files and unavailable values at the end of each group.
  if (isFile(left) !== isFile(right)) return isFile(left) ? 1 : -1;
  if (sort.key === "name") {
    return collator.compare(entryName(left), entryName(right)) * (sort.direction === "asc" ? 1 : -1);
  }
  const value = sort.key === "size"
    ? entrySize
    : (entry: Entry) => Date.parse(modificationDate(entry) ?? "");
  const a = value(left);
  const b = value(right);
  if (a === undefined || !Number.isFinite(a)) return b !== undefined && Number.isFinite(b) ? 1 : 0;
  if (b === undefined || !Number.isFinite(b)) return -1;
  return sort.direction === "asc" ? a - b : b - a;
}

type SnackSeverity = "success" | "info" | "warning" | "error";

const COURSE_FILES = "course files";
const MY_FILES = "my files";
const JBOX_URL = "https://pan.sjtu.edu.cn/web/desktop/personalSpace";
const localIndicators = {
  synced: { health: "已同步", Icon: CheckCircleRoundedIcon, color: "success" },
  remote_updated: { health: "有更新", Icon: UpdateRoundedIcon, color: "warning" },
  local_modified: { health: "已修改", Icon: EditRoundedIcon, color: "warning" },
  conflict: { health: "冲突", Icon: ErrorRoundedIcon, color: "error" },
} as const;

const syncFormatNames = { original: "原文件", pdf: "PDF 版" } as const;

function SyncStatusTooltip({ file, label, formats, primaryFormat, legacy }: {
  file: File;
  label: string;
  formats?: { format: FileOutputFormat; health: string }[];
  primaryFormat?: FileOutputFormat | null;
  legacy?: boolean;
}) {
  let summary = label;
  let open = "单击打开";
  if (canConvertFileToPdf(file) || primaryFormat === "pdf" || formats?.some(({ format }) => format === "pdf")) {
    const primary = primaryFormat ?? formats?.[0]?.format ?? "original";
    const versions = formats?.length ? formats : [{ format: primary }];
    if (formats?.length === 2 && formats[0].health !== formats[1].health) {
      summary = formats.map(({ format, health }) => syncFormatNames[format] + health).join(" · ");
    } else {
      summary += " · " + versions.map(({ format }) => syncFormatNames[format]).join("、");
    }
    open += primary === "pdf" ? " PDF" : "原文件";
  }
  return <>
    <div>{summary}{legacy ? "（旧目录）" : ""}</div>
    <div>{open} · {shortcuts.click}打开目录</div>
  </>;
}

const PreviewModal = lazy(() => import("../components/preview_modal"));

function FileReferenceRoute({ courses, show }: { courses: readonly Course[]; show?: ReturnType<typeof useCanvasAgentDock>["show"] }) {
  const [params, setParams] = useSearchParams();
  const { locationKey } = useReferenceLocation();
  const fileId = positiveReferenceId(params.get("fileId"));
  const courseId = positiveReferenceId(params.get("courseId"));
  const pdfPage = positiveReferenceId(params.get("pdfPage"));
  const moduleItem = params.get("moduleItem") === "1";
  const result = useReferencedFile(fileId, courseId, moduleItem);
  const files = useMemo(() => result?.data ? [result.data] : [], [result?.data]);
  const course = courses.find(({ id }) => id === courseId);
  const syncedSource = useMemo(() => ({ course }), [course]);
  if (!fileId) return null;
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete("fileId");
    next.delete("courseId");
    next.delete("moduleItem");
    next.delete("pdfPage");
    next.delete("sheet");
    setParams(next, { replace: true });
  };
  if (result?.error) return <Alert severity="error" onClose={close}>无法打开引用文件。{result.error}</Alert>;
  if (!files.length) return <Alert severity="info" onClose={close}>正在打开引用文件…</Alert>;
  const pdfSource = { fileId, courseId: courseId ?? null, moduleItem };
  const sheet = params.get("sheet") || undefined;
  const pageRequest = pdfPage || sheet ? { page: pdfPage ?? 1, sheet, key: locationKey ?? String(sheet ?? pdfPage) } : undefined;
  return <Suspense fallback={<Alert severity="info">正在加载文件预览…</Alert>}>
    <PreviewModal open dockable files={files} title={files[0].display_name} handleCancelPreview={close}
      askFile={show && ((file, page) => show({ ...pdfSource, kind: "file", id: "ui-file-" + fileId, label: file.display_name, page }))}
      pdfSource={pdfSource} pageRequest={pageRequest} syncedSource={syncedSource} referenceLoadMs={result?.elapsedMs} />
  </Suspense>;
}

export default function FilesPage() {
  const { params: referenceParams, locationKey: referenceLocationKey } = useReferenceLocation();
  const referenceFileId = positiveReferenceId(referenceParams.get("fileId"));
  const referenceCourseId = positiveReferenceId(referenceParams.get("courseId"));
  const agentDock = useCanvasAgentDock();
  const [grid, setGrid] = useState(() => {
    try { return localStorage.getItem("canvas-file-view") !== "list"; } catch { return true; }
  });
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const [section, setSection] = usePageState<typeof COURSE_FILES | typeof MY_FILES>("files:section", COURSE_FILES);
  const { selectedCourseId, setSelectedCourseId } = useSelectedCourse();
  const browser = "files:" + (section === MY_FILES ? "mine" : selectedCourseId);
  const [savedFolder, saveFolder] = usePageState<number | undefined>(browser + ":folder", undefined);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [sort, setSort] = usePageState<FileSort>(browser + ":sort", { key: "name", direction: "asc" });
  const [files, setFiles] = useState<File[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [allFolders, setAllFolders] = useState<Folder[]>([]);
  const [downloadableOnly, setDownloadableOnly] = usePageState(browser + ":downloadable", true);
  const [showExternal, setShowExternal] = usePageState(browser + ":external", false);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const operating = loadingFolders || loadingEntries;
  const [currentFolderId, setCurrentFolderId] = useState(0);
  const [syncDialog, setSyncDialog] = useState<{ folder?: string; selection?: SyncPlanSelection } | null>(null);
  const [uploadDialog, setUploadDialog] = useState<{ files: File[]; batch: boolean } | null>(null);
  const [targetState, setTargetState] = useState<{ scope: string; value: SyncTargets }>();
  const [selectedFolderIds, setSelectedFolderIds] = useState<number[]>([]);
  const [searchTree, setSearchTree] = usePageState(browser + ":tree", false);
  const [tree, setTree] = useState<{ scope: string; files: ScopedFile[] }>();
  const [loadingTree, setLoadingTree] = useState(false);
  const [treeError, setTreeError] = useState("");
  const [localStatuses, setLocalStatuses] = useState(new Map<string, LocalFileStatus>());
  const [openingCloudFiles, setOpeningCloudFiles] = useState(() => new Set<string>());
  const [keyword, setKeyword] = usePageState(browser + ":query", "");
  const [openFileOrderSelectModal, setOpenFileOrderSelectModal] =
    useState<boolean>(false);
  const [messageApi] = useAppMessage();
  const courses = useCourses();
  const selectedDownloadCourse = section === COURSE_FILES ? courses.data.find((course) => course.id === selectedCourseId) : undefined;
  const fileReference = useCallback((file: File): FileSummaryReference => ({
    id: file.external_type ? `ui-module-file-${selectedCourseId}-${file.id}` : `ui-file-${file.id}`,
    kind: "file", fileId: file.id, label: file.display_name,
    courseId: section === COURSE_FILES && selectedCourseId > 0 ? selectedCourseId : null,
    ...(file.external_type === "File" && { moduleItem: true }),
  }), [section, selectedCourseId]);
  const downloadCourse = selectedDownloadCourse ? downloadCourseContext(selectedDownloadCourse) : undefined;
  const library = useMemo(() => currentFolderId ? {
    current: currentFolderId, folders: allFolders,
    children: [...folders].sort((a, b) => compareEntries(a, b, sort)),
    files: [...files].sort((a, b) => compareEntries(a, b, sort)),
  } : undefined, [currentFolderId, allFolders, folders, files, sort]);
  const { previewer, previewEntry, onHoverEntry, onLeaveEntry, setPreviewEntry } = usePreview({
    readerKey: browser, course: selectedDownloadCourse,
    askFile: agentDock.active ? (file, page) => agentDock.show({ ...fileReference(file), page }) : undefined,
    library,
  });
  useEffect(() => {
    if (!referenceFileId && !referenceCourseId) return;
    if (referenceFileId) setPreviewEntry(undefined);
    if (referenceCourseId) {
      setSection(COURSE_FILES);
      setSelectedCourseId(referenceCourseId);
    }
  }, [referenceFileId, referenceCourseId, referenceLocationKey, setPreviewEntry, setSelectedCourseId, setSection]);
  const tasks = useTasks();
  const fileTasks = tasks.filter((task) => task.source === "files");
  const baseURL = useBaseURL();
  const savePath = useConfigSelector((state) => state.config.data?.save_path);
  const externalFiles = useExternalFiles(section === COURSE_FILES && showExternal ? selectedCourseId : -1);

  const notify = (message: string, severity: SnackSeverity = "info") => {
    if (severity === "success") {
      messageApi.success(message);
      return;
    }
    if (severity === "error") {
      messageApi.error(message);
      return;
    }
    if (severity === "warning") {
      messageApi.warning(message);
      return;
    }
    messageApi.info(message);
  };

  useEffect(() => {
    if (!currentFolderId) {
      setLoadingEntries(false);
      return;
    }
    let active = true;
    setLoadingEntries(true);
    void Promise.allSettled([
      invoke<File[]>("list_folder_files", { folderId: currentFolderId }),
      invoke<Folder[]>("list_folder_folders", { folderId: currentFolderId }),
    ]).then(([nextFiles, nextFolders]) => {
      if (!active) return;
      setFiles(nextFiles.status === "fulfilled" ? nextFiles.value.map((file) => ({ ...file, key: file.uuid })) : []);
      const children = nextFolders.status === "fulfilled" ? nextFolders.value.map((folder) => ({ ...folder, key: String(folder.id) })) : [];
      setFolders(children);
      setAllFolders((known) => {
        const byId = new Map(known.map((folder) => [folder.id, folder]));
        for (const folder of children) byId.set(folder.id, folder);
        return [...byId.values()];
      });
      setLoadingEntries(false);
    });
    return () => { active = false; };
  }, [currentFolderId]);

  const courseForFolders = selectedDownloadCourse?.id;
  const restoreFolder = useRef(savedFolder);
  restoreFolder.current = savedFolder;
  useEffect(() => {
    setSelectedFiles([]);
    setSelectedFolderIds([]);
    setSyncDialog(null);
    setUploadDialog(null);
    setTree(undefined);
    setTreeError("");
    setLoadingTree(false);
    setLocalStatuses(new Map());
    setAllFolders([]);
    setFiles([]);
    setFolders([]);
    setCurrentFolderId(0);
    if (section === COURSE_FILES && !courseForFolders) {
      setLoadingFolders(false);
      return;
    }
    let active = true;
    setLoadingFolders(true);
    const request = section === MY_FILES
      ? invoke<Folder[]>("list_my_folders")
      : invoke<Folder[]>("list_course_folders", { courseId: courseForFolders });
    void request.then((nextFolders) => {
      if (!active) return;
      const root = nextFolders.find((folder) => folder.parent_folder_id == null && folder.name === section)
        ?? nextFolders.find((folder) => folder.parent_folder_id == null);
      if (root) {
        setAllFolders(nextFolders);
        setLoadingEntries(true);
        const restored = nextFolders.find(folder => folder.id === restoreFolder.current);
        if (!restored && restoreFolder.current !== undefined) saveFolder(undefined);
        setCurrentFolderId(restored?.id ?? root.id);
      }
    }).catch((error) => {
      if (active) consoleLog(LOG_LEVEL_ERROR, error);
    }).finally(() => {
      if (active) setLoadingFolders(false);
    });
    return () => { active = false; };
  }, [section, courseForFolders, saveFolder]);

  const handleFolderOpen = (folderId: number) => {
    setKeyword("");
    if (folderId === currentFolderId) return;
    setSelectedFiles([]);
    setSelectedFolderIds([]);
    setFiles([]);
    setFolders([]);
    setLoadingEntries(true);
    saveFolder(allFolders.find(folder => folder.id === folderId)?.parent_folder_id == null ? undefined : folderId);
    setCurrentFolderId(folderId);
  };

  const folderPath = useMemo(() => {
    const byId = new Map(allFolders.map((folder) => [folder.id, folder]));
    const path: Folder[] = [];
    const visited = new Set<number>();
    let folder = byId.get(currentFolderId);
    while (folder && !visited.has(folder.id)) {
      path.push(folder);
      visited.add(folder.id);
      folder = folder.parent_folder_id == null ? undefined : byId.get(folder.parent_folder_id);
    }
    return path.reverse();
  }, [allFolders, currentFolderId]);


  const relativeFolders = useMemo(() => {
    const byId = new Map(allFolders.map((folder) => [folder.id, folder]));
    return new Map(allFolders.map((folder) => {
      const parts: string[] = [];
      const seen = new Set<number>();
      let item: Folder | undefined = folder;
      while (item && item.parent_folder_id != null && !seen.has(item.id)) {
        seen.add(item.id);
        parts.unshift(safeFileSegment(item.name));
        item = byId.get(item.parent_folder_id);
      }
      return [folder.id, parts.join("/")] as const;
    }));
  }, [allFolders]);
  const currentRelative = relativeFolders.get(currentFolderId) ?? "";
  const scopeKey = selectedDownloadCourse ? "course:" + selectedDownloadCourse.id : section;
  const validScope = section === MY_FILES || !!selectedDownloadCourse;
  const selectedReferences = useMemo(() => selectedFiles.filter(canReferenceFile).map(fileReference),
    [selectedFiles, fileReference]);
  usePageContext(validScope ? {
    courseId: selectedDownloadCourse?.id,
    references: selectedReferences,
    note: !selectedFiles.length && folderPath.length > 1
      ? "当前文件夹 " + folderPath.map(folder => folder.name).join("/") : undefined,
  } : undefined);
  const needsTree = validScope && (searchTree || selectedFolderIds.length > 0);
  const targets = targetState?.scope === scopeKey ? targetState.value : undefined;

  useEffect(() => {
    if (!validScope) return;
    let active = true;
    void invoke<SyncTargets>("get_file_sync_targets", { course: selectedDownloadCourse }).then((value) => {
      if (active && value?.settings) setTargetState({ scope: scopeKey, value });
    }).catch((error) => { if (active) consoleLog(LOG_LEVEL_ERROR, error); });
    return () => { active = false; };
  }, [scopeKey, validScope, selectedDownloadCourse]);

  useEffect(() => {
    if (!needsTree) return;
    let active = true;
    setLoadingTree(true);
    setTreeError("");
    void invoke<ScopedFile[]>("list_scope_files", { courseId: selectedDownloadCourse?.id }).then((value) => {
      if (active) setTree({ scope: scopeKey, files: value.map((entry) => ({ ...entry, file: { ...entry.file, key: entry.file.uuid } })) });
    }).catch((reason) => { if (active) setTreeError(String(reason)); })
      .finally(() => { if (active) setLoadingTree(false); });
    return () => { active = false; };
  }, [needsTree, scopeKey, selectedDownloadCourse?.id]);

  const treeFiles = tree?.scope === scopeKey ? tree.files : undefined;
  const treeFoldersByFile = useMemo(() => new Map(treeFiles?.map(({ file, relativeFolder }) => [file.uuid, relativeFolder])), [treeFiles]);
  function relativeFolder(file: File) {
    return file.external_type ? "" : treeFoldersByFile.get(file.uuid) ?? relativeFolders.get(file.folder_id) ?? "";
  }

  const filteredEntries = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    const searchable = searchTree && treeFiles ? treeFiles.map(({ file }) => file) : files;
    const entries: Entry[] = [...folders, ...searchable, ...externalFiles.data].filter((entry) =>
      entryName(entry).toLowerCase().includes(query) && (!isFile(entry) || !downloadableOnly || entry.url)
    );
    entries.sort((a, b) => compareEntries(a, b, sort));
    return entries;
  }, [folders, files, externalFiles.data, keyword, downloadableOnly, sort, searchTree, treeFiles]);

  const visibleFolders = filteredEntries.filter((item): item is Folder => !isFile(item));
  const visibleFiles = useMemo(() => filteredEntries.filter(isFile), [filteredEntries]);

  const completed = fileTasks.filter((task) => task.finishedAt).map((task) => task.id + ":" + task.finishedAt).join("|");
  useEffect(() => {
    if (!validScope || !visibleFiles.length) return;
    let active = true;
    const scoped = visibleFiles.map((file) => ({
      file, relativeFolder: file.external_type ? "" : treeFoldersByFile.get(file.uuid) ?? relativeFolders.get(file.folder_id) ?? "",
    }));
    void invoke<LocalFileStatus[]>("inspect_files_local_status", { course: selectedDownloadCourse, files: scoped }).then((next) => {
      if (active) setLocalStatuses(new Map(next.map((item) => [item.id + ":" + item.uuid, item])));
    }).catch((error) => { if (active) consoleLog(LOG_LEVEL_ERROR, error); });
    return () => { active = false; };
  }, [validScope, selectedDownloadCourse, visibleFiles, treeFoldersByFile, relativeFolders, targets?.localDir, targets?.cloudDir, completed]);

  function localStatus(file: File) {
    return localStatuses.get(file.id + ":" + file.uuid);
  }

  async function changeCloudStrategy(cloudConflictStrategy: Exclude<CloudConflictStrategy, "ask">) {
    if (!targets) return;
    const value = await invoke<SyncTargets>("set_file_sync_targets", {
      course: selectedDownloadCourse, account: targets.account, settings: { cloudConflictStrategy },
    });
    setTargetState((previous) => previous?.scope === scopeKey ? { scope: scopeKey, value } : previous);
  }

  function reportError(error: unknown) {
    notify(String(error), "error");
  }

  function openDirectory(folder = currentRelative, targetDir?: string) {
    void invoke("open_sync_target_dir", {
      course: selectedDownloadCourse, folderPath: folder, ...(targetDir && { targetDir }),
    }).catch(reportError);
  }

  function fileLink(file: File) {
    if (file.external_type) return file.canvas_url || file.url;
    if (!baseURL.data) return undefined;
    if (section === MY_FILES) return baseURL.data + "/files/" + file.id;
    if (selectedDownloadCourse) return baseURL.data + "/courses/" + selectedDownloadCourse.id + "/files?preview=" + file.id;
  }

  function cloudFilePath(file: File) {
    return localStatus(file)?.cloudPath ?? joinCloudPath(targets?.cloudDir ?? "", relativeFolder(file), file.display_name);
  }

  function cloudParentDir(file: File) {
    const path = cloudFilePath(file);
    return path.slice(0, Math.max(0, path.lastIndexOf("/")));
  }

  async function openCloudFolder(path: string, fallbackToAncestor = false) {
    const url = await invoke<string>("get_jbox_folder_open_url", { path, fallbackToAncestor }).catch((error) => {
      if (fallbackToAncestor) return JBOX_URL;
      throw error;
    });
    await openExternal(url);
  }

  async function openCloudFile(file: File) {
    if (openingCloudFiles.has(file.key)) return;
    setOpeningCloudFiles((previous) => new Set(previous).add(file.key));
    try {
      const url = await invoke<string>("get_jbox_file_open_url", { path: cloudFilePath(file) });
      await openExternal(url);
    } catch (error) {
      reportError(error);
    } finally {
      setOpeningCloudFiles((previous) => {
        const next = new Set(previous);
        next.delete(file.key);
        return next;
      });
    }
  }

  function openLocal(file: File, folder = false) {
    const path = localStatus(file)?.path;
    if (path) void invoke(folder ? "reveal_local_path" : "open_local_path", { path }).catch(reportError);
  }

  function enqueueDownload(
    file: File, outputFormat: FileOutputFormat = "original", folder = relativeFolder(file),
    options: { targetDir?: string; overrideName?: string; savePath?: string; keepBoth?: boolean; sync?: boolean; legacyPath?: string | null } = {},
    syncScope?: { course?: Course; account: string },
  ) {
    const { sync, legacyPath, ...destination } = options;
    const course = syncScope ? syncScope.course : selectedDownloadCourse;
    const account = syncScope?.account ?? targets?.account;
    const scope = course ? "course:" + course.id : "my";
    const name = destination.overrideName ?? getOutputFile(file, outputFormat).display_name;
    const root = destination.targetDir ?? targets?.localDir;
    const path = destination.savePath ?? legacyPath ?? joinCloudPath(root ?? scope, folder, safeFileSegment(name));
    const outputLock = "file-output:" + path.replace(/\\/g, "/").replace(/\/+/g, "/").toLowerCase();
    const command = "download_" + (course ? "course" : "my") + "_file" + (outputFormat === "pdf" ? "_as_pdf" : "");
    const id = enqueueTask({
      id: JSON.stringify(["download", account, scope, file.uuid, outputFormat, path, destination.keepBoth]),
      name, source: "files", kind: sync ? "sync" : outputFormat === "pdf" ? "conversion" : "file",
      context: course?.name ?? "我的 Canvas 文件", outputPath: path,
      locks: [outputLock, ...(outputFormat === "pdf" ? ["office-pdf-convert"] : [])],
      event: outputFormat === "original" ? { channel: "download://progress", id: file.uuid } : undefined,
      stage: outputFormat === "pdf" ? "正在转换 PDF" : "正在下载",
      run: async ({ setOpen, update }) => {
        const saved = await invoke<string>(command, {
          file, ...(course && { course }), folderPath: folder, account, ...destination,
          ...(root && { targetDir: root }),
        });
        if (typeof saved === "string") update({ outputPath: saved });
        setOpen(() => invoke("open_local_path", { path: saved }));
      },
    });
    return [id];
  }

  function enqueueUpload(file: File, outputFormat: FileOutputFormat = "original", options: {
    root?: string; folder?: string; strategy?: "overwrite" | "rename" | "ask"; overrideName?: string; sync?: boolean;
  } = {}, syncScope?: { course?: Course; account: string }) {
    const rootDir = options.root ?? targets?.cloudDir;
    const account = syncScope?.account ?? targets?.account;
    if (rootDir === undefined || account === undefined) return [];
    const course = syncScope ? syncScope.course : selectedDownloadCourse;
    const folder = options.folder ?? relativeFolder(file);
    const syncRecord = { course, rootDir, relativeFolder: folder, account };
    const id = enqueueTask(createCloudUploadTask(file, outputFormat, joinCloudPath(rootDir, folder), course?.name ?? "我的 Canvas 文件", {
      conflictStrategy: options.strategy ?? targets?.settings.cloudConflictStrategy, syncRecord, overrideName: options.overrideName, sync: options.sync,
    }));
    return [id];
  }

  function queueSync(selection: SyncSelection, scope: { course?: Course; account: string }) {
    const ids = selection.items.flatMap(({ item, resolution }) => {
      if (selection.target === "local") {
        return enqueueDownload(item.file, item.outputFormat, item.relativeFolder, {
          targetDir: selection.targetDir, overrideName: item.outputName, keepBoth: resolution === "keep", legacyPath: item.legacyPath, sync: true,
        }, scope);
      }
      return enqueueUpload(item.file, item.outputFormat, {
        root: selection.targetDir, folder: item.relativeFolder, strategy: resolution === "keep" ? "rename" : "overwrite",
        overrideName: item.outputName, sync: true,
      }, scope);
    });
    if (selection.removed.length) {
      ids.push(enqueueTask({
        id: "sync-delete:" + crypto.randomUUID(), name: "删除 " + selection.removed.length + " 个本地文件",
        kind: "sync", source: "files", locks: ["local-file-sync"], stage: "正在核对并删除文件",
        run: () => invoke("delete_sync_local_files", { ...scope, files: selection.removed }),
      }));
    }
    return ids;
  }

  function startSync(scopes: GlobalSyncSelection[], account: string) {
    return scopes.flatMap(({ course, selection }) => queueSync(selection, { course, account }));
  }

  const selectedFolderPaths = useMemo(() =>
    selectedFolderIds.flatMap((id) => relativeFolders.get(id) ?? []), [selectedFolderIds, relativeFolders]);
  const batchFiles = useMemo(() => {
    if (!selectedFolderPaths.length || !treeFiles) return selectedFiles;
    const selected = new Map(selectedFiles.map((file) => [file.uuid, file]));
    for (const { file, relativeFolder } of treeFiles) {
      if (selectedFolderPaths.some((prefix) => !prefix || relativeFolder === prefix || relativeFolder.startsWith(prefix + "/"))) selected.set(file.uuid, file);
    }
    return [...selected.values()];
  }, [selectedFiles, selectedFolderPaths, treeFiles]);
  const downloadable = batchFiles.filter(file => file.url);
  function downloadSelection(targetDir?: string) {
    if (!targets || batchBusy || !downloadable.length) return;
    for (const file of downloadable) {
      enqueueDownload(file, "original", relativeFolder(file), { targetDir: targetDir ?? targets.localDir, keepBoth: true });
    }
    const skipped = batchFiles.length - downloadable.length;
    messageApi.success("已将 " + downloadable.length + " 个原文件加入下载队列" + (skipped ? "，跳过 " + skipped + " 个不可下载的文件" : ""));
    setSelectedFiles([]);
    setSelectedFolderIds([]);
  }
  async function chooseDownloadFolder() {
    const dir = await pickDirectory({ directory: true, multiple: false, defaultPath: targets?.localDir,
      title: "下载到其他目录（保留文件夹结构）" });
    if (dir && typeof dir === "string") downloadSelection(dir);
  }
  const supportedMergeFiles = useMemo(() => batchFiles.filter((file) => file.url && isMergableFileType(file.display_name)), [batchFiles]);
  const selectedKeys = new Set(selectedFiles.map((file) => file.key));
  const visibleKeys = new Set(visibleFiles.map((file) => file.key));
  const selectedVisibleCount = visibleFiles.filter((file) => selectedKeys.has(file.key)).length;
  const hiddenSelected = selectedFiles.length - selectedVisibleCount;
  const batchBusy = selectedFolderIds.length > 0 && !treeFiles;

  async function prepareDefaultLocalDir(folder: string) {
    const fallback = targets?.localDir ? joinCloudPath(targets.localDir, folder) : undefined;
    try {
      const prepared = await invoke<string>("prepare_sync_target_dir", {
        course: selectedDownloadCourse,
        folderPath: folder,
      });
      return typeof prepared === "string" && prepared.length > 0 ? prepared : fallback;
    } catch {
      return fallback;
    }
  }

  async function promptDownloadFile(file: File) {
    const folder = relativeFolder(file);
    const dir = await prepareDefaultLocalDir(folder);
    const outputName = safeFileSegment(
      file.display_name || file.filename,
    );
    const sep = dir?.includes("\\") ? "\\" : "/";
    const defaultPath = dir ? `${dir.replace(/[/\\]+$/, "")}${sep}${outputName}` : outputName;
    const convertible = canConvertFileToPdf(file);
    const extension = outputName.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
    const filters = [];
    if (extension) {
      filters.push({ name: extension.toUpperCase() + " 文件", extensions: [extension] });
      if (convertible) filters.push({ name: "PDF 文档（转换后下载）", extensions: ["pdf"] });
    }
    filters.push({ name: "所有文件", extensions: ["*"] });
    const savePath = await save({ defaultPath, filters });
    if (!savePath) return;
    const format = convertible && /\.pdf$/i.test(savePath) ? "pdf" : "original";
    enqueueDownload(file, format, folder, { savePath });
  }

  function confirmCloudUpload(result: JBoxUploadConfirmation) {
    if (!uploadDialog || !targets) return;
    const { files, batch } = uploadDialog;
    setUploadDialog(null);
    for (const file of files) {
      const format = result.outputFormat === "pdf" && canConvertFileToPdf(file) ? "pdf" : "original";
      enqueueUpload(file, format, {
        root: result.customDir ? result.targetDir : targets.cloudDir,
        folder: result.customDir && !batch ? "" : relativeFolder(file),
        strategy: result.strategy,
      });
    }
    if (batch) {
      setSelectedFiles([]);
      setSelectedFolderIds([]);
    }
    messageApi.success("已将 " + files.length + " 个文件加入云盘队列");
  }

  const coursePicker = section === COURSE_FILES && <CourseSelect asTitle
    onChange={setSelectedCourseId} disabled={operating} courses={courses.data}
    value={selectedCourseId > 0 ? selectedCourseId : undefined} />;

  const pane = useContext(PaneSurface);
  const pageActive = useContext(WorkspaceActivity);
  useEffect(() => {
    if (!pageActive || previewEntry || referenceFileId || syncDialog || loadingFolders || !validScope) return;
    const goUp = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.shiftKey || event.metaKey || event.ctrlKey ||
          !(event.key === "Backspace" && !event.altKey || event.key === "ArrowUp" && event.altKey)) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.isContentEditable || target.closest(
        'input,textarea,select,[role="textbox"],[role="combobox"],[role="dialog"],[role="menu"],[data-preview-root],aside'
      ) || document.querySelector('[aria-modal="true"]')) return;
      if (pane && !pane.closest("[data-active-pane]")) return;
      const parent = folderPath[folderPath.length - 2];
      if (!parent && !selectedDownloadCourse && !keyword) return;
      event.preventDefault();
      if (keyword) setKeyword("");
      else if (parent) handleFolderOpen(parent.id);
      else setSelectedCourseId(-1);
    };
    document.addEventListener("keydown", goUp);
    return () => document.removeEventListener("keydown", goUp);
  });

  return (
    <BasicLayout scrollKey={browser + ":" + (savedFolder ?? "root")}>
      {operating && <PageActivity label={loadingFolders ? "正在读取目录" : "正在读取文件"}/>}
      <CanvasAgentDock {...agentDock} courses={courses.data}
      priorityCourseId={section === COURSE_FILES && selectedCourseId > 0 ? selectedCourseId : undefined}>
      <DownloadCourseContext.Provider value={downloadCourse}>
        {referenceFileId ? <FileReferenceRoute courses={courses.data} show={agentDock.active ? agentDock.show : undefined} /> : previewer}
      </DownloadCourseContext.Provider>

      {syncDialog && (
        <FileSyncDialog course={selectedDownloadCourse} courses={courses.data} validScope={validScope}
          currentFolder={currentRelative} initialFolder={syncDialog.folder} selection={syncDialog.selection} targets={targets} savePath={savePath}
          changeCloudStrategy={changeCloudStrategy} close={() => setSyncDialog(null)} start={startSync}
          openLocalDir={(root, folder) => openDirectory(folder, root)}
          openCloudDir={(root, folder) => void openCloudFolder(joinCloudPath(root, folder), true).catch(reportError)} />
      )}
      {uploadDialog && targets && (
        <JBoxUploadDialog
          files={uploadDialog.files}
          batch={uploadDialog.batch}
          defaultDir={uploadDialog.batch ? targets.cloudDir : joinCloudPath(targets.cloudDir, relativeFolder(uploadDialog.files[0]))}
          defaultStrategy={targets.settings.cloudConflictStrategy}
          close={() => setUploadDialog(null)}
          confirm={confirmCloudUpload}
        />
      )}

      <FileOrderSelectModal
        open={openFileOrderSelectModal}
        handleOk={(orderedFiles, name) => {
          setOpenFileOrderSelectModal(false);
          enqueuePDFMerge(orderedFiles, name, downloadCourse);
        }}
        handleCancel={() => setOpenFileOrderSelectModal(false)}
        files={supportedMergeFiles}
      />

      <Stack spacing={2} sx={{ width: "100%" }}>
        <WorkspaceHero
          onBackToCourses={selectedDownloadCourse ? () => setSelectedCourseId(-1) : undefined}
          chipLabel="文件管理"

          title={selectedDownloadCourse ? courseTitle(selectedDownloadCourse.name) : (section === MY_FILES ? "个人空间" : "文件浏览与同步")}
          titleControl={selectedDownloadCourse && coursePicker}
          aside={!selectedDownloadCourse && coursePicker}
          footer={
            <Stack role="group" aria-label="文件目录与同步" sx={{ borderBottom: 1, borderColor: "divider", pb: { xs: 1, sm: 0 } }} direction="row" alignItems="center" flexWrap="wrap" gap={1}>
              <ToggleButtonGroup
                exclusive value={section} aria-label="文件来源" size="small" disabled={operating}
                onChange={(_, value: typeof section | null) => { if (value) setSection(value); }}
                sx={{
                  gap: 2.5, flexShrink: 0,
                  "& .MuiToggleButtonGroup-grouped.MuiToggleButton-root": {
                    m: 0, border: 0, borderBottom: "2px solid transparent", borderRadius: 0, whiteSpace: "nowrap",
                    px: 0, py: 1.25, fontSize: 14, textTransform: "none", color: "text.secondary",
                    "&.Mui-selected": { color: "primary.main", borderBottomColor: "currentColor", fontWeight: 600, bgcolor: "transparent" },
                  },
                }}
              >
                <ToggleButton value={COURSE_FILES}>课程文件</ToggleButton>
                <ToggleButton value={MY_FILES}>我的文件</ToggleButton>
              </ToggleButtonGroup>
              <Stack direction="row" flexWrap="wrap" gap={0.75} sx={{ ml: "auto" }}>
                <Tooltip describeChild title={targets?.localDir ?? ""}>
                  <span>
                    <Button color="inherit" size="small" startIcon={<FolderOpenRoundedIcon />} disabled={!targets}
                      sx={{ minHeight: 32 }} onClick={() => openDirectory("")}>打开本地目录</Button>
                  </span>
                </Tooltip>
                <Tooltip describeChild title={targets ? (targets.cloudDir === "Canvas/我的Canvas文件" ? "我的文件在交大云盘中的同步目录" :
                  "交大云盘 / " + targets.cloudDir.replace(/^[/\\]+/, "")) : "交大云盘个人空间"}>
                  <Button color="inherit" size="small" sx={{ minHeight: 32 }} startIcon={<CloudRoundedIcon />}
                    onClick={() => {
                      const opening = targets ? openCloudFolder(targets.cloudDir, true) : openExternal(JBOX_URL);
                      void opening.catch(reportError);
                    }}>打开云盘</Button>
                </Tooltip>
                <Button variant="contained" size="small" startIcon={<SyncIcon size={16} />}
                  onClick={() => setSyncDialog({ selection: validScope && (selectedFiles.length || selectedFolderIds.length) ? {
                    files: selectedFiles.map(file => ({ file, relativeFolder: relativeFolder(file) })),
                    folders: selectedFolderPaths,
                  } : undefined })}>同步</Button>
              </Stack>
            </Stack>
          }
        />

        {!validScope && courses.isLoading ? (
          <Stack gap={1.5} role="status" aria-label="正在加载课程">
            {[1, 2, 3, 4].map(row => <Skeleton key={row} height={52} />)}
          </Stack>
        ) : !validScope && !operating && courses.data.length > 0 ? (
          <CourseDirectory courses={courses.data} onSelect={setSelectedCourseId} />
        ) : (
            <Stack gap={2} sx={{ containerType: "inline-size" }}>
              {folderPath.length > 1 && (
                <Stack direction="row" alignItems="center" gap={1} sx={{ minWidth: 0 }}>
                  <Tooltip title="上一级（Backspace / Alt + ↑）">
                    <IconButton size="small" aria-label="上一级" onClick={() => handleFolderOpen(folderPath[folderPath.length - 2].id)}>
                      <ArrowUp size={17} />
                    </IconButton>
                  </Tooltip>
                  <Breadcrumbs aria-label="目录路径" sx={{ minWidth: 0, overflowWrap: "anywhere",
                    "& .MuiBreadcrumbs-li, & .MuiBreadcrumbs-separator": { display: "flex", alignItems: "center" },
                    "& .MuiTypography-root": { lineHeight: 1.5, display: "block", textAlign: "left" } }}>
                    {folderPath.map((folder, index) => {
                      const name = index === 0 && folder.name === section ? (section === COURSE_FILES ? "课程文件" : "我的文件") : folder.name;
                      return index === folderPath.length - 1 ? (
                        <Typography key={folder.id} variant="body2" color="text.primary" fontWeight={600} aria-current="page">{name}</Typography>
                      ) : (
                        <MuiLink key={folder.id} component="button" type="button" variant="body2" underline="hover" onClick={() => handleFolderOpen(folder.id)}>{name}</MuiLink>
                      );
                    })}
                  </Breadcrumbs>
                </Stack>
              )}
              <Stack direction="row" alignItems="center" flexWrap="wrap" gap={0.5}>
                <Checkbox
                  size="small"
                  inputProps={{ "aria-label": "选择所有可见文件" }}
                  checked={visibleFiles.length > 0 && selectedVisibleCount === visibleFiles.length}
                  indeterminate={selectedVisibleCount > 0 && selectedVisibleCount < visibleFiles.length}
                  disabled={operating || visibleFiles.length === 0}
                  onChange={(_, checked) => setSelectedFiles((previous) => {
                    if (!checked) return previous.filter((file) => !visibleKeys.has(file.key));
                    const previousKeys = new Set(previous.map((file) => file.key));
                    return [...previous, ...visibleFiles.filter((file) => !previousKeys.has(file.key))];
                  })}
                />
                <Typography variant="body2" color="text.secondary" sx={{ mr: "auto", pr: 1 }}>
                  {visibleFolders.length ? `${visibleFolders.length} 个文件夹 · ` : ""}{visibleFiles.length} 个文件
                </Typography>
                {fileSorts.map(({ key, label }) => {
                  const active = sort?.key === key;
                  const Arrow = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
                  return <Button key={key} size="small" color={active ? "primary" : "inherit"}
                    aria-pressed={active} endIcon={<Arrow size={13} />} sx={{ minWidth: 0, color: active ? "primary.main" : "text.secondary" }}
                    onClick={() => setSort({ key, direction: active && sort.direction === "asc" ? "desc" : "asc" })}>{label}</Button>;
                })}
                <Box sx={{ width: 10 }} />
                <TextField size="small" sx={{ flex: "0 1 270px", minWidth: 140 }}
                  placeholder={searchTree ? "搜索全部子目录…" : "搜索此目录…"} inputProps={{ "aria-label": "搜索文件" }}
                  value={keyword} onChange={event => setKeyword(event.target.value)}
                  InputProps={{ startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment> }} />
                <Button size="small" color={searchTree || showExternal || !downloadableOnly ? "primary" : "inherit"}
                  startIcon={<SlidersHorizontal size={15} />} aria-expanded={!!filterAnchor} onClick={event => setFilterAnchor(event.currentTarget)}>筛选</Button>
                <Popover open={!!filterAnchor} anchorEl={filterAnchor} onClose={() => setFilterAnchor(null)}
                  anchorOrigin={{ horizontal: "right", vertical: "bottom" }} transformOrigin={{ horizontal: "right", vertical: "top" }}>
                  <Stack sx={{ p: 1, "& .MuiFormControlLabel-label": { fontSize: 14 } }}>
                    <FormControlLabel sx={{ m: 0 }} label="搜索全部子目录"
                      control={<Checkbox size="small" checked={searchTree} disabled={!validScope}
                        onChange={(_, value) => { setSearchTree(value); if (!value) setLoadingTree(false); }} />} />
                    <FormControlLabel
                      sx={{ m: 0 }}
                      control={<Checkbox size="small" checked={downloadableOnly} disabled={operating}
                        onChange={(event) => setDownloadableOnly(event.target.checked)} />}
                      label="只显示可下载"
                    />
                    <FormControlLabel
                      sx={{ m: 0 }}
                      control={<Checkbox size="small" checked={showExternal} disabled={operating}
                        onChange={(event) => setShowExternal(event.target.checked)} />}
                      label="显示外部文件"
                    />
                  </Stack>
                </Popover>
                <ToggleButtonGroup size="small" aria-label="文件视图" exclusive value={grid ? "grid" : "list"}
                  onChange={(_, value) => {
                    if (!value) return;
                    setGrid(value === "grid");
                    try { localStorage.setItem("canvas-file-view", value); } catch { /* Session only. */ }
                  }} sx={{ "& button": { border: 0, p: 1 } }}>
                  <ToggleButton value="grid" aria-label="图标视图" title="图标视图"><LayoutGrid size={16} /></ToggleButton>
                  <ToggleButton value="list" aria-label="列表视图" title="列表视图"><List size={18} /></ToggleButton>
                </ToggleButtonGroup>
              </Stack>
              {searchTree && loadingTree && <PageActivity label="正在搜索子目录" />}
              {treeError && (searchTree || selectedFolderIds.length > 0) && <Alert severity="error">{treeError}</Alert>}
              <Box component="ul" aria-label="目录内容" sx={{
                display: "grid", listStyle: "none", p: 0, m: 0, alignItems: "stretch",
                gridTemplateColumns: grid ? "repeat(auto-fill,minmax(min(100%,168px),1fr))" : "minmax(0,1fr)",
                gap: grid ? 1.25 : 0,
                "& > li": { position: "relative", display: "flex", minWidth: 0, gap: 0.5,
                  flexDirection: grid ? "column" : "row", alignItems: "center", flexWrap: "wrap",
                  borderRadius: grid ? "9px" : "5px", px: grid ? 1.25 : 0.5, py: grid ? 1.5 : 0.75 },
                "& li:hover, & li:focus-within": { bgcolor: "action.hover" },
                "& li[data-selected=true]": { bgcolor: "action.selected" },
                "& .entry-main": { minWidth: 0, flex: grid ? undefined : "1 1 140px", maxWidth: "100%" },
                "& .entry-main > button": { display: "flex", flexDirection: grid ? "column" : "row", alignItems: "center",
                  textAlign: grid ? "center" : "left", gap: 1.25, fontSize: 14, fontWeight: 550, color: "text.primary", maxWidth: "100%", overflowWrap: "anywhere" },
                "& .entry-check": grid ? { position: "absolute", top: 0, left: 0, zIndex: 1 } : {},
                "& .entry-tools": { display: "flex", alignItems: "center", gap: 0.25, minHeight: 32, color: "text.secondary",
                  ...(grid ? { mt: "auto" } : { ml: "auto" }) },
                "& .entry-meta": { color: "text.secondary", fontVariantNumeric: "tabular-nums", textAlign: "center",
                  fontSize: 12, overflowWrap: "anywhere", maxWidth: "100%" },
                "@media (hover:hover) and (pointer:fine)": {
                  "& li:not(:hover):not(:focus-within):not([data-selected=true]) .entry-tools": { opacity: 0 },
                  "& li:not(:hover):not(:focus-within):not([data-selected=true]) .entry-check": { opacity: selectedFiles.length || selectedFolderIds.length ? 1 : 0 },
                },
                "@container (max-width: 620px)": { "& .entry-meta": grid ? {} : { order: 3, width: "100%", pl: 5, textAlign: "left" } },
              }}>
                {visibleFolders.map(folder => {
                  const selected = selectedFolderIds.includes(folder.id);
                  return <Box component="li" key={"folder:" + folder.id} data-selected={selected}>
                    <Box className="entry-check">
                      <Checkbox size="small" checked={selected} inputProps={{ "aria-label": "选择目录 " + folder.name }}
                        onChange={(_, check) => setSelectedFolderIds(previous => check ? [...previous, folder.id] : previous.filter(id => id !== folder.id))} />
                    </Box>
                    <Box className="entry-main">
                      <MuiLink component="button" type="button" underline="hover" sx={entryLinkSx}
                        onMouseEnter={() => onHoverEntry(folder)} onMouseLeave={onLeaveEntry}
                        onClick={() => handleFolderOpen(folder.id)}>
                        {grid ? <FolderArtwork /> : <FolderOpenRoundedIcon color="primary" />}
                        {folder.name}
                      </MuiLink>
                    </Box>
                    <Box className="entry-meta">{formatCompactDate(modificationDate(folder))}</Box>
                    <Box className="entry-tools">
                      <Button size="small" disabled={!targets} onClick={() => setSyncDialog({ folder: relativeFolders.get(folder.id) ?? currentRelative })}>同步此目录</Button>
                    </Box>
                  </Box>;
                })}
                {visibleFiles.map(entry => {
                  const file = entry;
                  const checked = selectedKeys.has(file.key);
                  const status = localStatus(file);
                  const localIndicator = status?.path && status.status !== "not_synced" ? localIndicators[status.status] : undefined;
                  const cloudLabel = status?.cloudOutdated ? "云盘有更新" : "云盘已同步";
                  const CloudIndicator = status?.cloudOutdated ? CloudSyncRoundedIcon : CloudDoneRoundedIcon;
                  const size = entrySize(file);
                  const canReference = canReferenceFile(file);
                  const dragging = canReference && agentDock.referenceDrag?.reference.id === fileReference(file).id;
                  const opensExternalSource = Boolean(file.external_type && !file.canvas_url);
                  const href = fileLink(file);
                  const filePrefix = file.external_title ? "[外部文件] " : "";
                  const date = formatCompactDate(modificationDate(file));
                  return <Box component="li" key={file.key} data-selected={checked} data-quick-look=""
                    onMouseEnter={event => onHoverEntry(file, visibleFiles, event.currentTarget)}
                    onMouseMove={event => onHoverEntry(file, visibleFiles, event.currentTarget)} onMouseLeave={onLeaveEntry}>
                    <Box className="entry-check">
                      <Checkbox
                        checked={checked}
                        size="small"
                        inputProps={{ "aria-label": `选择 ${file.display_name}` }}
                        onChange={(_, nextChecked) => setSelectedFiles((previous) => nextChecked
                          ? [...previous, file]
                          : previous.filter((item) => item.key !== file.key))}
                      />
                    </Box>
                    <Box className="entry-main">
                        <MuiLink
                          component="button"
                          type="button"
                          underline="hover"
                          color="inherit"
                          title={["单击或按空格预览", canReference && navigator.userAgent.includes("Windows") && "拖出窗口保存文件",
                            href && shortcuts.click + (opensExternalSource ? "打开外部来源" : "在 Canvas 打开")].filter(Boolean).join(" · ")}
                          onClick={(event) => {
                            if (hasModifier(event) && href) {
                              event.preventDefault();
                              void openExternal(href).catch(reportError);
                              return;
                            }
                            if (!event.detail || !agentDock.isReferenceDragClick(event.currentTarget)) setPreviewEntry(file, visibleFiles);
                          }}
                          onPointerDown={canReference ? (event) => {
                            if (!hasModifier(event)) agentDock.beginReferenceDrag(event, fileReference(file));
                          } : undefined}

                          sx={canReference ? {
                            ...entryLinkSx, userSelect: "none", cursor: dragging ? "grabbing" : "grab", opacity: dragging ? 0.5 : 1,
                          } : entryLinkSx}
                        >
                          {grid ? <FileArtwork file={file} /> : getFileIcon(file)}
                          <Box component="span" sx={{ minWidth: 0, overflowWrap: "anywhere" }}>{filePrefix}
                          {file.display_name}</Box>
                        </MuiLink>
                    </Box>
                    <Box className="entry-meta">
                      {searchTree && relativeFolder(file) && <Box>{relativeFolder(file)}</Box>}
                      {[size !== undefined && formatSize(size), date].filter(Boolean).join(" · ")}
                    </Box>
                    {(localIndicator || status?.cloudSynced) && <Stack direction="row" sx={grid ? { position: "absolute", top: 6, right: 4, flexDirection: "column" } : {}}>
                        {localIndicator && (
                          <Tooltip describeChild title={<SyncStatusTooltip file={file} label={"本地" + localIndicator.health}
                            formats={status?.localFormats?.map((variant) => ({ format: variant.format, health: localIndicators[variant.status].health }))}
                            primaryFormat={status?.primaryLocalFormat} legacy={status?.legacy} />}>
                            <IconButton size="small" aria-label={"本地" + localIndicator.health} sx={syncStatusButtonSx}
                              onClick={(event) => openLocal(file, hasModifier(event))}>
                              <localIndicator.Icon color={localIndicator.color} />
                            </IconButton>
                          </Tooltip>
                        )}
                        {status?.cloudSynced && (
                          <Tooltip describeChild title={<SyncStatusTooltip file={file} label={cloudLabel}
                            formats={status.cloudFormats?.map(({ format, outdated }) => ({ format, health: outdated ? "有更新" : "已同步" }))}
                            primaryFormat={status.primaryCloudFormat} />}>
                            <Box component="span" sx={{ display: "inline-flex" }}>
                              <IconButton size="small" aria-label={cloudLabel} sx={syncStatusButtonSx}
                                loading={openingCloudFiles.has(file.key)} onClick={(event) => {
                                  if (hasModifier(event)) void openCloudFolder(cloudParentDir(file)).catch(reportError);
                                  else void openCloudFile(file);
                                }}>
                                <CloudIndicator color={status.cloudOutdated ? "warning" : "success"} />
                              </IconButton>
                            </Box>
                          </Tooltip>
                        )}
                    </Stack>}
                    <Box className="entry-tools">
                      {file.url && <>
                        <IconButton size="small" aria-label="下载" title="下载" onClick={() => void promptDownloadFile(file).catch(reportError)}>
                          <DownloadIcon size={16} />
                        </IconButton>
                        <IconButton size="small" aria-label="存到云盘" title="存到交大云盘" disabled={!targets} onClick={() => setUploadDialog({ files: [file], batch: false })}>
                          <SaveToCloudIcon size={16} />
                        </IconButton>
                      </>}
                      {canReference && <CanvasAgentReferenceButton onClick={() => agentDock.show(fileReference(file))} />}
                    </Box>
                  </Box>;
                })}
              </Box>
              {!filteredEntries.length && (operating ? <Skeleton height={120} /> :
                <Stack alignItems="center" gap={1.5} sx={{ py: 6, color: "text.secondary" }}>
                  <FolderSearch size={32} strokeWidth={1.5} />
                  <Typography variant="body2">{!validScope ? "暂无可用课程" : keyword ? "没有找到匹配的文件" : "这里没有可显示的文件"}</Typography>
                  {validScope && (keyword || downloadableOnly) && <Button size="small"
                    onClick={() => { setKeyword(""); setDownloadableOnly(false); }}>清除搜索并显示全部文件</Button>}
                </Stack>)}
              {(selectedFiles.length > 0 || selectedFolderIds.length > 0) && (
                <Stack
                  direction="row" alignItems="center" gap={1} flexWrap="wrap"
                  sx={{ position: "sticky", bottom: 0, zIndex: 5, pt: 1.5, pb: 0.5, bgcolor: "background.paper", borderTop: 1, borderColor: "divider" }}
                >
                  <Box sx={{ flex: "1 0 auto" }}>
                    <Typography variant="body2">
                      已选 {selectedFiles.length} 个文件{selectedFolderIds.length > 0 && ` / ${selectedFolderIds.length} 个文件夹`}
                    </Typography>
                    {!batchBusy && batchFiles.length > downloadable.length && <Typography variant="caption" color="text.secondary">
                      {batchFiles.length - downloadable.length} 个文件没有下载地址，将跳过
                    </Typography>}
                    {hiddenSelected > 0 && <Typography variant="caption" color="text.secondary">其中 {hiddenSelected} 个不在当前筛选结果中</Typography>}
                  </Box>
                  <Stack direction="row" gap={0.5} flexWrap="wrap">
                    <Button size="small" onClick={() => { setSelectedFiles([]); setSelectedFolderIds([]); }}>清空选择</Button>
                    <ButtonGroup size="small" variant="contained" disabled={!targets || batchBusy || !downloadable.length}>
                      <Button startIcon={<DownloadIcon size={16} />}
                        title={"下载原文件到 " + (targets?.localDir ?? "本地目录") + "，保留目录结构，同名文件自动编号"}
                        onClick={() => downloadSelection()}>下载</Button>
                      <Button aria-label="下载到其他目录" title="下载到其他目录" sx={{ px: 0.75 }}
                        onClick={() => void chooseDownloadFolder().catch(reportError)}><FolderOpenOutlinedIcon fontSize="small" /></Button>
                    </ButtonGroup>
                    <Button size="small" startIcon={<SaveToCloudIcon size={16} />} disabled={!targets || batchBusy || !downloadable.length}
                      onClick={() => setUploadDialog({ files: downloadable, batch: true })}>存到云盘</Button>
                    {supportedMergeFiles.length >= 2 && <Button size="small" disabled={batchBusy}
                      onClick={() => setOpenFileOrderSelectModal(true)}>合并 Word/PDF/PPTX</Button>}
                  </Stack>
                </Stack>
              )}
            </Stack>
        )}
      </Stack>
    </CanvasAgentDock></BasicLayout>
  );
}
