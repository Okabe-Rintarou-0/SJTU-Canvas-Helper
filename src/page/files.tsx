import { downloadCourseContext } from "../lib/downloads";
import { DownloadCourseContext } from "../lib/download_context";
import PageTaskLists from "../components/page_task_lists";
import { enqueueTask } from "../lib/task_runtime";
import { taskManager } from "../lib/task_manager";
import { createCloudUploadTask } from "../lib/upload_tasks";
import { useLegacyTasks, useTasks } from "../lib/task_hooks";
import { enqueuePDFMerge } from "../lib/pdf_tasks";
import TaskItem from "../components/task_item";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import FileSyncDialog from "../components/file_sync_dialog";
import GlobalSyncDialog from "../components/global_sync_dialog";
import JBoxDirPickerDialog from "../components/jbox_dir_picker_dialog";
import JBoxUploadDialog, { type JBoxUploadConfirmation } from "../components/jbox_upload_dialog";
import { WorkspaceHero } from "../components/workspace_hero";
import { joinCloudPath, safeFileSegment, type GlobalSyncSelection, type LocalFileStatus, type ScopedFile, type SyncSelection, type SyncTarget, type SyncTargetSettings, type SyncTargets } from "../lib/file_sync";
import ArrowDropDownRoundedIcon from "@mui/icons-material/ArrowDropDownRounded";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import CloudDoneRoundedIcon from "@mui/icons-material/CloudDoneRounded";
import CloudRoundedIcon from "@mui/icons-material/CloudRounded";
import CloudSyncRoundedIcon from "@mui/icons-material/CloudSyncRounded";
import DescriptionRoundedIcon from "@mui/icons-material/DescriptionRounded";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import EditRoundedIcon from "@mui/icons-material/EditRounded";
import ErrorRoundedIcon from "@mui/icons-material/ErrorRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import SyncRoundedIcon from "@mui/icons-material/SyncRounded";
import UpdateRoundedIcon from "@mui/icons-material/UpdateRounded";
import UploadFileRoundedIcon from "@mui/icons-material/UploadFileRounded";
import {
  Alert,
  Box,
  Breadcrumbs,
  Button,
  Card,
  CardContent,
  Checkbox,
  Divider,
  FormControlLabel,
  IconButton,
  InputAdornment,
  Link as MuiLink,
  Menu,
  MenuItem,
  ListSubheader,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableSortLabel,
  TextField,
  Tooltip,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { useInRouterContext, useSearchParams } from "react-router-dom";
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
import CourseSelect from "../components/course_select";
import FileDownloadTable from "../components/file_download_table";
import FileOrderSelectModal from "../components/file_order_select_modal";
import { useReferencedFile } from "../lib/agent_reference_resources";
import { useReferenceLocation } from "../lib/agent_reference_location";
import { positiveReferenceId } from "../lib/agent_references";
import {
  useBaseURL,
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
  FileDownloadTask,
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
import { surfaceCardSx } from "../lib/styles";

interface FileActionMenuState {
  action: "row" | "download";
  anchorEl?: HTMLElement;
  anchorPosition?: { top: number; left: number };
  files: File[];
}

const syncStatusButtonSx = {
  width: 24,
  height: 24,
  p: 0,
  "& .MuiSvgIcon-root": { fontSize: 16 },
} as const;

type FileSortKey = "size" | "modified";
type FileSort = { key: FileSortKey; direction: "asc" | "desc" };

const fileSortColumns = [
  { key: "size", label: "文件大小", width: 118 },
  { key: "modified", label: "修改日期", width: 154 },
] as const;

const entryLinkSx = {
  fontWeight: 600,
  textAlign: "left",
  overflowWrap: "anywhere",
  border: 0,
  background: "transparent",
  cursor: "pointer",
  p: 0,
} as const;

function parentLocalDir(path: string) {
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (separator < 0) return undefined;
  const parent = path.slice(0, separator);
  return separator === 0 || /^[a-z]:$/i.test(parent) ? path.slice(0, separator + 1) : parent;
}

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
const directoryButtonSx = { minWidth: 0, px: 0.75, whiteSpace: "nowrap" } as const;
const localIndicators = {
  synced: { label: "本地已同步", Icon: CheckCircleRoundedIcon, color: "success" },
  remote_updated: { label: "本地有更新", Icon: UpdateRoundedIcon, color: "warning" },
  local_modified: { label: "本地已修改", Icon: EditRoundedIcon, color: "warning" },
  conflict: { label: "本地冲突", Icon: ErrorRoundedIcon, color: "error" },
} as const;
const EXPLAINABLE_FILE_EXTS = [".pdf", ".docx"];
const fileActionSx = {
  minWidth: { xs: 28, xl: 0 }, px: { xs: 0.25, xl: 1 }, whiteSpace: "nowrap",
  "& .MuiButton-startIcon": { mx: { xs: 0, xl: 0.5 } },
  "& .MuiButton-endIcon": { display: { xs: "none", xl: "inherit" }, ml: 0.25 },
};
const fileActionLabelSx = { display: { xs: "none", xl: "inline" } };

const PreviewModal = lazy(() => import("../components/preview_modal"));
const FilePreviewContent = lazy(() => import("../components/preview_modal").then(({ FilePreviewContent }) => ({ default: FilePreviewContent })));

function FileReferenceRoute() {
  const [params, setParams] = useSearchParams();
  const { agentConversationId } = useReferenceLocation();
  const fileId = positiveReferenceId(params.get("fileId"));
  const courseId = positiveReferenceId(params.get("courseId"));
  const { setSelectedCourseId } = useSelectedCourse();
  const result = useReferencedFile(fileId, courseId, params.get("moduleItem") === "1");
  const files = useMemo(() => result?.data ? [result.data] : [], [result?.data]);
  const inlinePreview = useRef<HTMLElement>(null);
  useEffect(() => {
    if (courseId && result?.data) setSelectedCourseId(courseId);
  }, [courseId, result?.data, setSelectedCourseId]);
  useEffect(() => {
    inlinePreview.current?.scrollIntoView?.({ block: "start" });
  }, [agentConversationId, fileId, result?.data]);
  if (!fileId) return null;
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete("fileId");
    next.delete("courseId");
    next.delete("moduleItem");
    setParams(next, { replace: true });
  };
  if (result?.error) return <Alert severity="error" onClose={close}>无法打开引用文件。{result.error}</Alert>;
  if (!files.length) return <Alert severity="info" onClose={close}>正在打开引用文件…</Alert>;
  if (agentConversationId) return <Card component="section" ref={inlinePreview} aria-label="引用文件预览"
    sx={{ ...surfaceCardSx, mb: 2, scrollMarginTop: 12 }}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} sx={{ p: 1.5 }}>
      <Typography variant="subtitle2" sx={{ overflowWrap: "anywhere" }}>{files[0].display_name}</Typography>
      <Button size="small" aria-label="关闭引用文件预览" onClick={close} sx={{ flexShrink: 0 }}>关闭</Button>
    </Stack>
    <Suspense fallback={<Alert severity="info">正在加载文件预览…</Alert>}>
      <FilePreviewContent files={files} bodyStyle={{ height: "clamp(300px, 65dvh, 720px)" }} />
    </Suspense>
  </Card>;
  return <Suspense fallback={<Alert severity="info">正在加载文件预览…</Alert>}>
    <PreviewModal open files={files} title={files[0].display_name} handleCancelPreview={close} />
  </Suspense>;
}

function isExplainableFile(file: File) {
  const dotPos = file.display_name.lastIndexOf(".");
  if (dotPos === -1) {
    return false;
  }
  const ext = file.display_name.slice(dotPos).toLowerCase();
  return file.id > 0 && EXPLAINABLE_FILE_EXTS.includes(ext);
}

export default function FilesPage() {
  const inRouter = useInRouterContext();
  const agentDock = useCanvasAgentDock();
  const theme = useTheme();
  const [section, setSection] = useState<typeof COURSE_FILES | typeof MY_FILES>(COURSE_FILES);
  const { selectedCourseId, setSelectedCourseId } = useSelectedCourse();
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [sort, setSort] = useState<FileSort | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [allFolders, setAllFolders] = useState<Folder[]>([]);
  const [downloadableOnly, setDownloadableOnly] = useState<boolean>(true);
  const [showExternal, setShowExternal] = useState<boolean>(false);
  const downloadTasks = useLegacyTasks<FileDownloadTask>("files", ["file", "conversion", "upload", "upload-pdf"]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const operating = loadingFolders || loadingEntries;
  const [currentFolderId, setCurrentFolderId] = useState(0);
  const [syncDialog, setSyncDialog] = useState<{ target: SyncTarget; folder?: string } | null>(null);
  const [globalSyncOpen, setGlobalSyncOpen] = useState(false);
  const [cloudPickerOpen, setCloudPickerOpen] = useState(false);
  const [uploadDialog, setUploadDialog] = useState<{ files: File[]; batch: boolean } | null>(null);
  const [targetState, setTargetState] = useState<{ scope: string; value: SyncTargets }>();
  const [selectedFolderIds, setSelectedFolderIds] = useState<number[]>([]);
  const [searchTree, setSearchTree] = useState(false);
  const [tree, setTree] = useState<{ scope: string; files: ScopedFile[] }>();
  const [loadingTree, setLoadingTree] = useState(false);
  const [treeError, setTreeError] = useState("");
  const [localStatuses, setLocalStatuses] = useState(new Map<string, LocalFileStatus>());
  const [openingCloudFiles, setOpeningCloudFiles] = useState(() => new Set<string>());
  const [keyword, setKeyword] = useState<string>("");
  const [openFileOrderSelectModal, setOpenFileOrderSelectModal] =
    useState<boolean>(false);
  const [fileActionMenu, setFileActionMenu] =
    useState<FileActionMenuState | null>(null);
  const [messageApi] = useAppMessage();
  const courses = useCourses();
  const selectedDownloadCourse = section === COURSE_FILES ? courses.data.find((course) => course.id === selectedCourseId) : undefined;
  const fileReference = (file: File): FileSummaryReference => ({
    id: file.external_type ? `ui-module-file-${selectedCourseId}-${file.id}` : `ui-file-${file.id}`,
    kind: "file", fileId: file.id, label: file.display_name,
    courseId: section === COURSE_FILES && selectedCourseId > 0 ? selectedCourseId : null,
    ...(file.external_type === "File" && { moduleItem: true }),
  });
  const downloadCourse = selectedDownloadCourse ? downloadCourseContext(selectedDownloadCourse) : undefined;
  const { previewer, onHoverEntry, onLeaveEntry, setPreviewEntry, setEntries } =
    usePreview();
  const tasks = useTasks();
  const fileTasks = tasks.filter((task) => task.source === "files");
  const standaloneTasks = fileTasks.filter((task) => task.kind === "sync" || task.kind === "pdf-merge" || task.kind === "pdf-save");
  const baseURL = useBaseURL();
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
  useEffect(() => {
    setSelectedFiles([]);
    setSelectedFolderIds([]);
    setSyncDialog(null);
    setCloudPickerOpen(false);
    setUploadDialog(null);
    setTree(undefined);
    setTreeError("");
    setLoadingTree(false);
    setLocalStatuses(new Map());
    setFileActionMenu(null);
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
        setCurrentFolderId(root.id);
      }
    }).catch((error) => {
      if (active) consoleLog(LOG_LEVEL_ERROR, error);
    }).finally(() => {
      if (active) setLoadingFolders(false);
    });
    return () => { active = false; };
  }, [section, courseForFolders]);

  const handleFolderOpen = (folderId: number) => {
    if (folderId === currentFolderId) return;
    setSelectedFiles([]);
    setSelectedFolderIds([]);
    setFileActionMenu(null);
    setFiles([]);
    setFolders([]);
    setLoadingEntries(true);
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
    if (sort) entries.sort((a, b) => compareEntries(a, b, sort));
    return entries;
  }, [folders, files, externalFiles.data, keyword, downloadableOnly, sort, searchTree, treeFiles]);

  const visibleFiles = useMemo(() => filteredEntries.filter(isFile), [filteredEntries]);
  useEffect(() => { setEntries(visibleFiles); }, [visibleFiles, setEntries]);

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

  async function changeTargets(patch: Partial<SyncTargetSettings>) {
    if (!targets) return;
    const value = await invoke<SyncTargets>("set_file_sync_targets", {
      course: selectedDownloadCourse, account: targets.account, settings: { ...targets.settings, ...patch },
    });
    setTargetState({ scope: scopeKey, value });
  }

  function reportError(error: unknown) {
    notify(String(error), "error");
  }

  function openDirectory(folder = currentRelative) {
    void invoke("open_sync_target_dir", { course: selectedDownloadCourse, folderPath: folder }).catch(reportError);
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
    const target = folder && path ? parentLocalDir(path) : path;
    if (target) void invoke("open_local_path", { path: target }).catch(reportError);
  }

  async function selectLocalDirectory() {
    const path = await open({ directory: true, multiple: false, defaultPath: targets?.localDir });
    if (typeof path === "string") await changeTargets({ localDir: path });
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
    enqueueTask({
      id: JSON.stringify(["download", account, scope, file.uuid, outputFormat, path, destination.keepBoth]),
      name, source: "files", kind: sync ? "sync" : outputFormat === "pdf" ? "conversion" : "file",
      context: course?.name ?? "我的 Canvas 文件", outputPath: path,
      locks: [outputLock, ...(outputFormat === "pdf" ? ["office-pdf-convert"] : [])],
      event: outputFormat === "original" ? { channel: "download://progress", id: file.uuid } : undefined,
      stage: outputFormat === "pdf" ? "正在转换 PDF" : "正在下载",
      data: { file, outputFormat },
      run: async ({ setOpen, update }) => {
        const saved = await invoke<string>(command, {
          file, ...(course && { course }), folderPath: folder, account, ...destination,
          ...(root && { targetDir: root }),
        });
        if (typeof saved === "string") update({ outputPath: saved });
        setOpen(() => invoke("open_local_path", { path: saved }));
      },
    });
  }

  function enqueueUpload(file: File, outputFormat: FileOutputFormat = "original", options: {
    root?: string; folder?: string; strategy?: "overwrite" | "rename" | "ask"; overrideName?: string; sync?: boolean;
  } = {}, syncScope?: { course?: Course; account: string }) {
    const rootDir = options.root ?? targets?.cloudDir;
    const account = syncScope?.account ?? targets?.account;
    if (rootDir === undefined || account === undefined) return;
    const course = syncScope ? syncScope.course : selectedDownloadCourse;
    const folder = options.folder ?? relativeFolder(file);
    const syncRecord = { course, rootDir, relativeFolder: folder, account };
    enqueueTask(createCloudUploadTask(file, outputFormat, joinCloudPath(rootDir, folder), course?.name ?? "我的 Canvas 文件", {
      conflictStrategy: options.strategy ?? targets?.settings.cloudConflictStrategy, syncRecord, overrideName: options.overrideName, sync: options.sync,
    }));
  }

  function queueSync(selection: SyncSelection, scope: { course?: Course; account: string }) {
    for (const { item, resolution } of selection.items) {
      if (selection.target === "local") {
        enqueueDownload(item.file, item.outputFormat, item.relativeFolder, {
          targetDir: selection.targetDir, overrideName: item.outputName, keepBoth: resolution === "keep", legacyPath: item.legacyPath, sync: true,
        }, scope);
      } else {
        enqueueUpload(item.file, item.outputFormat, {
          root: selection.targetDir, folder: item.relativeFolder, strategy: resolution === "keep" ? "rename" : "overwrite",
          overrideName: item.outputName, sync: true,
        }, scope);
      }
    }
    if (selection.removed.length) {
      enqueueTask({
        id: "sync-delete:" + crypto.randomUUID(), name: "删除 " + selection.removed.length + " 个本地文件",
        kind: "sync", source: "files", locks: ["local-file-sync"], stage: "正在核对并删除文件",
        run: () => invoke("delete_sync_local_files", { ...scope, files: selection.removed }),
      });
    }
  }

  function startSync(selection: SyncSelection) {
    if (!targets) return;
    queueSync(selection, { course: selectedDownloadCourse, account: targets.account });
    setSyncDialog(null);
  }

  function startGlobalSync(scopes: GlobalSyncSelection[], account: string) {
    for (const { course, selection } of scopes) queueSync(selection, { course, account });
    setGlobalSyncOpen(false);
  }

  const batchFiles = useMemo(() => {
    if (!selectedFolderIds.length || !treeFiles) return selectedFiles;
    const prefixes = selectedFolderIds.map((id) => relativeFolders.get(id)).filter((path) => path !== undefined);
    const selected = new Map(selectedFiles.map((file) => [file.uuid, file]));
    for (const { file, relativeFolder } of treeFiles) {
      if (prefixes.some((prefix) => !prefix || relativeFolder === prefix || relativeFolder.startsWith(prefix + "/"))) selected.set(file.uuid, file);
    }
    return [...selected.values()];
  }, [selectedFiles, selectedFolderIds, treeFiles, relativeFolders]);
  const supportedMergeFiles = useMemo(() => batchFiles.filter((file) => file.url && isMergableFileType(file.display_name)), [batchFiles]);
  const selectedKeys = new Set(selectedFiles.map((file) => file.key));
  const visibleKeys = new Set(visibleFiles.map((file) => file.key));
  const selectedVisibleCount = visibleFiles.filter((file) => selectedKeys.has(file.key)).length;
  const hiddenSelected = selectedFiles.length - selectedVisibleCount;
  const transferableFiles = batchFiles.filter((file) => file.url);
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

  async function promptDownloadFiles(
    files: File[],
    batch: boolean,
    outputFormat: FileOutputFormat = "original",
  ) {
    if (batch) {
      const defaultPath = await prepareDefaultLocalDir("");
      const targetDir = await open({ directory: true, multiple: false, defaultPath });
      if (typeof targetDir !== "string") return;
      const targetsToDownload = outputFormat === "pdf" ? files.filter(canConvertFileToPdf) : files;
      targetsToDownload.forEach((file) =>
        enqueueDownload(file, outputFormat, relativeFolder(file), { targetDir }),
      );
      return;
    }
    const file = files[0];
    if (!file) return;
    const folder = relativeFolder(file);
    const dir = await prepareDefaultLocalDir(folder);
    const outputName = safeFileSegment(
      getOutputFile(file, outputFormat).display_name || file.filename,
    );
    const sep = dir?.includes("\\") ? "\\" : "/";
    const defaultPath = dir ? `${dir.replace(/[/\\]+$/, "")}${sep}${outputName}` : outputName;
    const explicitPdf = outputFormat === "pdf";
    const convertible = canConvertFileToPdf(file);
    const extension = outputName.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
    const filters = [];
    if (explicitPdf) {
      filters.push({ name: "PDF 文档", extensions: ["pdf"] });
    } else {
      if (extension) {
        filters.push({ name: extension.toUpperCase() + " 文件", extensions: [extension] });
        if (convertible) filters.push({ name: "PDF 文档（转换后下载）", extensions: ["pdf"] });
      }
      filters.push({ name: "所有文件", extensions: ["*"] });
    }
    const savePath = await save({ defaultPath, filters });
    if (!savePath) return;
    const format = explicitPdf || (convertible && /\.pdf$/i.test(savePath)) ? "pdf" : "original";
    enqueueDownload(file, format, folder, { savePath });
  }

  function confirmCloudUpload(result: JBoxUploadConfirmation) {
    if (!uploadDialog || !targets) return;
    const { files: targetFiles, batch } = uploadDialog;
    setUploadDialog(null);
    for (const file of targetFiles) {
      const format: FileOutputFormat =
        result.outputFormat === "pdf" && canConvertFileToPdf(file) ? "pdf" : "original";
      const folder = batch
        ? relativeFolder(file)
        : result.customDir
          ? ""
          : relativeFolder(file);
      const root = batch
        ? result.targetDir
        : result.customDir
          ? result.targetDir
          : targets.cloudDir;
      enqueueUpload(file, format, {
        root,
        folder,
        strategy: result.strategy,
      });
    }
  }

  function runMenu(action: (files: File[], batch: boolean) => void | Promise<unknown>) {
    if (!fileActionMenu) return;
    const { files, action: mode } = fileActionMenu;
    setFileActionMenu(null);
    void Promise.resolve(action(files, mode !== "row")).catch(reportError);
  }

  const menuFile = fileActionMenu?.action === "row" ? fileActionMenu.files[0] : undefined;
  const menuLink = menuFile && fileLink(menuFile);
  const menuStatus = menuFile && localStatus(menuFile);

  return (
    <BasicLayout><CanvasAgentDock {...agentDock} courses={courses.data}
      priorityCourseId={section === COURSE_FILES && selectedCourseId > 0 ? selectedCourseId : undefined}>
      <DownloadCourseContext.Provider value={downloadCourse}>
        {previewer}
        {inRouter && <FileReferenceRoute />}
      </DownloadCourseContext.Provider>

      {syncDialog && targets && (
        <FileSyncDialog course={selectedDownloadCourse} currentFolder={currentRelative}
          initialFolder={syncDialog.folder} initialTarget={syncDialog.target}
          targets={targets} changeTargets={changeTargets} close={() => setSyncDialog(null)} start={startSync} />
      )}
      {globalSyncOpen && <GlobalSyncDialog courses={courses.data}
        close={() => setGlobalSyncOpen(false)} start={startGlobalSync} />}
      {cloudPickerOpen && targets && (
        <JBoxDirPickerDialog initialPath={targets.cloudDir} close={() => setCloudPickerOpen(false)}
          select={async (path) => { await changeTargets({ cloudDir: path }); }} />
      )}
      {uploadDialog && targets && (
        <JBoxUploadDialog
          files={uploadDialog.files}
          batch={uploadDialog.batch}
          defaultDir={
            uploadDialog.batch
              ? targets.cloudDir
              : joinCloudPath(targets.cloudDir, relativeFolder(uploadDialog.files[0]))
          }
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

      <Menu
        anchorEl={fileActionMenu?.anchorEl}
        anchorReference={fileActionMenu?.anchorPosition ? "anchorPosition" : "anchorEl"}
        anchorPosition={fileActionMenu?.anchorPosition}
        open={Boolean(fileActionMenu)}
        onClose={() => setFileActionMenu(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        {menuFile && [
          <ListSubheader key="view">查看</ListSubheader>,
          <MenuItem key="preview" onClick={() => runMenu(([file]) => setPreviewEntry(file))}>预览</MenuItem>,
          menuLink && <MenuItem key="canvas" onClick={() => runMenu(() => openExternal(menuLink))}>
            {menuFile.external_type && !menuFile.canvas_url ? "打开外部来源" : "在 Canvas 打开"}
          </MenuItem>,
          menuStatus?.path && <MenuItem key="open-local" onClick={() => runMenu(([file]) => openLocal(file))}>打开本地文件</MenuItem>,
          menuStatus?.path && <MenuItem key="open-folder" onClick={() => runMenu(([file]) => openLocal(file, true))}>打开所在目录</MenuItem>,
          menuStatus?.cloudSynced && <MenuItem key="open-cloud" disabled={openingCloudFiles.has(menuFile.key)}
            onClick={() => runMenu(([file]) => openCloudFile(file))}>在交大云盘打开</MenuItem>,
          menuStatus?.cloudSynced && <MenuItem key="open-cloud-folder"
            onClick={() => runMenu(([file]) => openCloudFolder(cloudParentDir(file)))}>打开云盘所在目录</MenuItem>,
          menuFile.url && <ListSubheader key="transfer">传输</ListSubheader>,
          menuFile.url && <MenuItem key="download" onClick={() => runMenu((files, batch) => promptDownloadFiles(files, batch))}>下载…</MenuItem>,
        ]}
        {fileActionMenu?.files.some((file) => file.url && canConvertFileToPdf(file)) && (
          <MenuItem onClick={() => runMenu((files, batch) => promptDownloadFiles(files, batch, "pdf"))}>
            {menuFile ? "转换为 PDF 后下载…" : "Office 转 PDF 下载"}
          </MenuItem>
        )}
        {menuFile?.url && <MenuItem disabled={!targets}
          onClick={() => runMenu((files, batch) => setUploadDialog({ files, batch }))}>上传到云盘…</MenuItem>}
      </Menu>

      <Stack spacing={2} sx={{ width: "100%" }}>
        <WorkspaceHero
          chipLabel="文件管理"
          chipIcon={<FolderOpenRoundedIcon />}
          title="文件浏览与下载"
          description="按目录浏览和预览 Canvas 文件，下载、上传云盘或按目录同步。"
          aside={section === COURSE_FILES && (
            <Box sx={{ width: { xs: "100%", lg: 440 } }}>
              <CourseSelect
                onChange={setSelectedCourseId}
                disabled={operating}
                courses={courses.data}
                value={selectedCourseId > 0 ? selectedCourseId : undefined}
              />
            </Box>
          )}
          footer={
            <Stack gap={1.25}>
              <Stack role="group" aria-label="同步操作" direction="row" alignItems="center" flexWrap="wrap" gap={1}>
                <ToggleButtonGroup
                  exclusive value={section} aria-label="文件来源" size="small" disabled={operating}
                  onChange={(_, value: typeof section | null) => { if (value) setSection(value); }}
                  sx={{
                    p: 0.375, gap: 0.25, flexShrink: 0,
                    border: "1px solid", borderColor: "divider", borderRadius: "12px", bgcolor: "action.hover",
                    "& .MuiToggleButtonGroup-grouped.MuiToggleButton-root": {
                      m: 0, border: 0, borderRadius: "8px", whiteSpace: "nowrap",
                      px: 1.5, py: 0.375, minHeight: 30, textTransform: "none", color: "text.secondary",
                      "&.Mui-selected": { color: "primary.main", bgcolor: "background.paper", fontWeight: 600, boxShadow: 1 },
                    },
                  }}
                >
                  <ToggleButton value={COURSE_FILES}>课程文件</ToggleButton>
                  <ToggleButton value={MY_FILES}>我的文件</ToggleButton>
                </ToggleButtonGroup>
                <Stack direction="row" flexWrap="wrap" gap={0.75} sx={{ ml: "auto" }}>
                  <Button variant="outlined" size="small" startIcon={<DownloadRoundedIcon />} disabled={!targets}
                    onClick={() => setSyncDialog({ target: "local" })}>同步到本地</Button>
                  <Button variant="outlined" size="small" startIcon={<CloudSyncRoundedIcon />} disabled={!targets}
                    onClick={() => setSyncDialog({ target: "cloud" })}>同步到云盘</Button>
                  <Button variant="contained" size="small" startIcon={<SyncRoundedIcon />}
                    onClick={() => setGlobalSyncOpen(true)}>全局同步</Button>
                </Stack>
              </Stack>
              <Stack role="group" aria-label="目录设置" direction="row" alignItems="center" flexWrap="wrap" gap={{ xs: 0.75, sm: 1.25 }}
                sx={{ pt: 1, borderTop: 1, borderColor: "divider", color: "text.secondary" }}>
                <Stack direction="row" alignItems="center" flexWrap="wrap" gap={0.5}>
                  <FolderOpenRoundedIcon sx={{ fontSize: 16 }} />
                  <Typography variant="body2" sx={{ mr: 0.5 }}>本地目录</Typography>
                  <Tooltip describeChild title={targets ? "当前本地目录：" + targets.localDir : ""}>
                    <Button color="inherit" size="small" aria-label="更改本地目录" sx={directoryButtonSx} disabled={!targets}
                      onClick={() => void selectLocalDirectory().catch(reportError)}>更改目录</Button>
                  </Tooltip>
                  <Tooltip describeChild title={targets ? "打开本地同步目录 · " + targets.localDir : ""}>
                    <Button color="inherit" size="small" aria-label="打开本地同步目录" sx={directoryButtonSx}
                      disabled={!targets} onClick={() => openDirectory("")}>打开目录</Button>
                  </Tooltip>
                </Stack>
                <Divider orientation="vertical" flexItem sx={{ display: { xs: "none", sm: "block" } }} />
                <Stack direction="row" alignItems="center" flexWrap="wrap" gap={0.5}>
                  <CloudRoundedIcon sx={{ fontSize: 16 }} />
                  <Typography variant="body2" sx={{ mr: 0.5 }}>交大云盘</Typography>
                  <Tooltip describeChild title={targets ? "当前云盘目录：交大云盘 / " + (targets.cloudDir || "根目录") : ""}>
                    <Button color="inherit" size="small" aria-label="选择云盘目录" sx={directoryButtonSx} disabled={!targets}
                      onClick={() => setCloudPickerOpen(true)}>更改目录</Button>
                  </Tooltip>
                  <Tooltip describeChild title={targets
                    ? "打开云盘同步目录 · " + joinCloudPath("交大云盘", targets.cloudDir)
                    : "打开交大云盘个人空间"}>
                    <Button color="inherit" size="small" aria-label="打开交大云盘" sx={directoryButtonSx}
                      onClick={() => {
                        const opening = targets ? openCloudFolder(targets.cloudDir, true) : openExternal(JBOX_URL);
                        void opening.catch(reportError);
                      }}>打开云盘</Button>
                  </Tooltip>
                </Stack>
              </Stack>
            </Stack>
          }
        />

        <Card sx={surfaceCardSx}>
          <CardContent sx={{ p: { xs: 2, md: 2.5 } }}>
            <Stack spacing={2}>
              <Stack direction={{ xs: "column", md: "row" }} gap={1.5} alignItems={{ md: "center" }}>
                <TextField
                  fullWidth size="small"
                  placeholder="输入文件关键词…"
                  inputProps={{ "aria-label": "搜索文件" }}
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  InputProps={{
                    startAdornment: (
                      <InputAdornment position="start"><SearchRoundedIcon color="action" /></InputAdornment>
                    ),
                  }}
                />
                <Stack direction="row" gap={1.25} flexWrap="wrap" sx={{ flexShrink: 0 }}>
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
              </Stack>

              <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap">
                <Breadcrumbs aria-label="目录路径" sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
                  {folderPath.length ? folderPath.map((folder, index) => {
                    const name = index === 0 && folder.name === section ? (section === COURSE_FILES ? "课程文件" : "我的文件") : folder.name;
                    return index === folderPath.length - 1 ? (
                      <Typography key={folder.id} variant="body2" color="text.primary" fontWeight={600} aria-current="page">{name}</Typography>
                    ) : (
                      <MuiLink key={folder.id} component="button" type="button" variant="body2" underline="hover" onClick={() => handleFolderOpen(folder.id)}>{name}</MuiLink>
                    );
                  }) : <Typography variant="body2" color="text.secondary">未选择目录</Typography>}
                </Breadcrumbs>
              </Stack>
              {searchTree && loadingTree && <Typography variant="body2" color="text.secondary">正在搜索全部子目录…</Typography>}
              {treeError && (searchTree || selectedFolderIds.length > 0) && <Alert severity="error">{treeError}</Alert>}

              <TableContainer sx={{ borderRadius: "8px", border: "1px solid", borderColor: "divider" }}>
                <Table size="small" sx={{
                  minWidth: agentDock.open ? 460 : 560,
                  tableLayout: "fixed",
                  "& .MuiTableCell-root": { px: { xs: 0.75, md: 1.25 } },
                  "& .MuiTableCell-paddingCheckbox": { width: 38, px: 0 },
                }}>
                  <TableHead>
                    <TableRow sx={{ bgcolor: alpha(theme.palette.primary.main, 0.05) }}>
                      <TableCell padding="checkbox">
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
                      </TableCell>
                      <TableCell>文件</TableCell>
                      {fileSortColumns.map(({ key, label, width }) => (
                        <TableCell key={key} align="right" sortDirection={sort?.key === key ? sort.direction : false} sx={{ width, whiteSpace: "nowrap" }}>
                          <TableSortLabel
                            active={sort?.key === key}
                            direction={sort?.key === key ? sort.direction : "asc"}
                            onClick={() => setSort((current) => ({
                              key, direction: current?.key === key && current.direction === "asc" ? "desc" : "asc",
                            }))}
                          >
                            {label}
                          </TableSortLabel>
                        </TableCell>
                      ))}
                      <TableCell align="right" sx={{ width: { xs: 142, xl: 304 } }}>操作</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {filteredEntries.map((entry) => {
                      const date = formatCompactDate(modificationDate(entry)) || "—";
                      if (isFile(entry)) {
                        const file = entry;
                        const checked = selectedKeys.has(file.key);
                        const status = localStatus(file);
                        const localIndicator = status?.path && status.status !== "not_synced" ? localIndicators[status.status] : undefined;
                        const cloudLabel = status?.cloudOutdated ? "云盘有更新" : "云盘已同步";
                        const CloudIndicator = status?.cloudOutdated ? CloudSyncRoundedIcon : CloudDoneRoundedIcon;
                        const size = entrySize(file);
                        const canReference = file.id > 0 && (!file.external_type || isExplainableFile(file));
                        const dragging = canReference && agentDock.referenceDrag?.reference.id === fileReference(file).id;
                        const opensExternalSource = Boolean(file.external_type && !file.canvas_url);
                        const href = fileLink(file);
                        const filePrefix = file.external_title ? "[外部文件] " : "";
                        return (
                          <TableRow key={entry.key} hover selected={checked} onContextMenu={(event) => {
                            event.preventDefault();
                            setFileActionMenu({ action: "row", anchorPosition: { top: event.clientY, left: event.clientX }, files: [file] });
                          }}>
                            <TableCell padding="checkbox">
                              <Checkbox
                                checked={checked}
                                size="small"
                                inputProps={{ "aria-label": `选择 ${file.display_name}` }}
                                onChange={(_, nextChecked) => setSelectedFiles((previous) => nextChecked
                                  ? [...previous, file]
                                  : previous.filter((item) => item.key !== file.key))}
                              />
                            </TableCell>
                            <TableCell>
                              <Stack direction="row" spacing={1.25} alignItems="center">
                                <Box
                                  sx={{ display: { xs: "none", sm: "grid" }, placeItems: "center", width: 28, height: 28, flexShrink: 0 }}
                                >
                                  {getFileIcon(file)}
                                </Box>
                                <Box sx={{ minWidth: 0, display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: 0.75, rowGap: 0.25 }}>
                                  <MuiLink
                                    component="button"
                                    type="button"
                                    underline="hover"
                                    color="inherit"
                                    title={["单击预览",
                                      href && (opensExternalSource ? "Ctrl+单击打开外部来源" : "Ctrl+单击在 Canvas 打开")].filter(Boolean).join(" · ")}
                                    onClick={(event) => {
                                      if ((event.ctrlKey || event.metaKey) && href) {
                                        event.preventDefault();
                                        void openExternal(href).catch(reportError);
                                        return;
                                      }
                                      if (!event.detail || !agentDock.isReferenceDragClick(event.currentTarget)) setPreviewEntry(file);
                                    }}
                                    onPointerDown={canReference ? (event) => {
                                      if (!event.ctrlKey && !event.metaKey) agentDock.beginReferenceDrag(event, fileReference(file));
                                    } : undefined}
                                    onMouseEnter={() => onHoverEntry(file)}
                                    onMouseLeave={onLeaveEntry}
                                    sx={canReference ? {
                                      ...entryLinkSx, userSelect: "none", cursor: dragging ? "grabbing" : "grab", opacity: dragging ? 0.5 : 1,
                                    } : entryLinkSx}
                                  >
                                    {filePrefix}
                                    {file.display_name}
                                  </MuiLink>
                                  {localIndicator && (
                                    <Tooltip describeChild title={<>
                                      <div>{localIndicator.label}{status?.legacy ? "（旧目录）" : ""}</div>
                                      <div>{status?.path}</div>
                                      <div>单击打开本地文件 · Ctrl+单击打开所在目录</div>
                                    </>}>
                                      <IconButton size="small" aria-label={localIndicator.label} sx={syncStatusButtonSx}
                                        onClick={(event) => openLocal(file, event.ctrlKey || event.metaKey)}>
                                        <localIndicator.Icon color={localIndicator.color} />
                                      </IconButton>
                                    </Tooltip>
                                  )}
                                  {status?.cloudSynced && (
                                    <Tooltip describeChild title={<>
                                      <div>{cloudLabel}</div>
                                      <div>{joinCloudPath("交大云盘", cloudFilePath(file))}</div>
                                      <div>单击在云盘打开文件 · Ctrl+单击在云盘打开所在目录</div>
                                    </>}>
                                      <Box component="span" sx={{ display: "inline-flex" }}>
                                        <IconButton size="small" aria-label={cloudLabel} sx={syncStatusButtonSx}
                                          loading={openingCloudFiles.has(file.key)} onClick={(event) => {
                                            if (event.ctrlKey || event.metaKey) void openCloudFolder(cloudParentDir(file)).catch(reportError);
                                            else void openCloudFile(file);
                                          }}>
                                          <CloudIndicator color={status.cloudOutdated ? "warning" : "success"} />
                                        </IconButton>
                                      </Box>
                                    </Tooltip>
                                  )}
                                  {searchTree && relativeFolder(file) && (
                                    <Typography component="span" variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
                                      {relativeFolder(file)}
                                    </Typography>
                                  )}
                                </Box>
                              </Stack>
                            </TableCell>
                            <TableCell align="right" sx={{ color: "text.secondary" }}>
                              {size === undefined ? "—" : formatSize(size)}
                            </TableCell>
                            <TableCell align="right" sx={{ color: "text.secondary" }}>{date}</TableCell>
                            <TableCell align="right">
                              <Stack
                                direction="row"
                                spacing={{ xs: 0.25, xl: 0.75 }}
                                justifyContent="flex-end"
                                useFlexGap
                              >
                                {file.url && <>
                                  <Button size="small" aria-label="下载" title="下载" sx={fileActionSx}
                                    startIcon={<DownloadRoundedIcon />} onClick={() => void promptDownloadFiles([file], false).catch(reportError)}>
                                    <Box component="span" sx={fileActionLabelSx}>下载</Box>
                                  </Button>
                                  <Button size="small" aria-label="上传云盘" title="上传云盘" sx={fileActionSx} disabled={!targets}
                                    startIcon={<UploadFileRoundedIcon />} onClick={() => setUploadDialog({ files: [file], batch: false })}>
                                    <Box component="span" sx={fileActionLabelSx}>上传云盘</Box>
                                  </Button>
                                </>}
                                {href && (
                                  <IconButton
                                    component="a"
                                    href={href}
                                    target="_blank"
                                    rel="noreferrer"
                                    size="small"
                                    color="primary"
                                    aria-label={opensExternalSource ? "打开外部来源" : "在 Canvas 打开"}
                                    title={opensExternalSource ? "打开外部来源" : "在 Canvas 打开"}
                                  >
                                    <OpenInNewRoundedIcon fontSize="small" />
                                  </IconButton>
                                )}
                                {canReference && <CanvasAgentReferenceButton onClick={() => agentDock.show(fileReference(file))} />}
                              </Stack>
                            </TableCell>
                          </TableRow>
                        );
                      }

                      const folder = entry;
                      const selected = selectedFolderIds.includes(folder.id);
                      return (
                        <TableRow key={entry.key} hover selected={selected}>
                          <TableCell padding="checkbox">
                            <Checkbox size="small" checked={selected} inputProps={{ "aria-label": "选择目录 " + folder.name }}
                              onChange={(_, check) => setSelectedFolderIds((previous) => check ? [...previous, folder.id] : previous.filter((id) => id !== folder.id))} />
                          </TableCell>
                          <TableCell>
                            <Stack direction="row" spacing={1.25} alignItems="center">
                              <FolderOpenRoundedIcon color="primary" sx={{ display: { xs: "none", sm: "block" }, flexShrink: 0 }} />
                              <MuiLink
                                component="button"
                                type="button"
                                underline="hover"
                                color="inherit"
                                onMouseEnter={() => onHoverEntry(entry)}
                                onMouseLeave={onLeaveEntry}
                                title="单击进入目录"
                                onClick={() => handleFolderOpen(folder.id)}
                                sx={{ ...entryLinkSx, minWidth: 0 }}
                              >
                                {folder.name}
                              </MuiLink>
                            </Stack>
                          </TableCell>
                          <TableCell align="right" sx={{ color: "text.secondary" }}>—</TableCell>
                          <TableCell align="right" sx={{ color: "text.secondary" }}>{date}</TableCell>
                          <TableCell align="right">
                            <Button size="small" disabled={!targets} onClick={() => setSyncDialog({ target: "local", folder: relativeFolders.get(folder.id) ?? currentRelative })}>同步此目录</Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}

                    {operating && filteredEntries.length === 0 ? (
                      Array.from({ length: 6 }).map((_, i) => (
                        <TableRow key={`skeleton-${i}`}>
                          <TableCell padding="checkbox">
                            <Skeleton variant="circular" width={18} height={18} />
                          </TableCell>
                          <TableCell>
                            <Skeleton variant="text" width="55%" sx={{ fontSize: 20 }} />
                          </TableCell>
                          <TableCell><Skeleton /></TableCell>
                          <TableCell><Skeleton /></TableCell>
                          <TableCell align="right">
                            <Stack direction="row" spacing={{ xs: 0.5, md: 1.5 }} justifyContent="flex-end">
                              <Skeleton variant="rounded" width={56} height={30} />
                              <Skeleton variant="rounded" width={80} height={30} />
                            </Stack>
                          </TableCell>
                        </TableRow>
                      ))
                    ) : null}

                    {!operating && filteredEntries.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5}>
                          <Stack alignItems="center" spacing={1.5} sx={{ py: 8, textAlign: "center" }}>
                            <Box
                              sx={{
                                width: 56,
                                height: 56,
                                borderRadius: "18px",
                                display: "grid",
                                placeItems: "center",
                                color: "text.secondary",
                                bgcolor: alpha(theme.palette.primary.main, 0.06),
                                "& svg": { fontSize: 28 },
                              }}
                            >
                              <DescriptionRoundedIcon />
                            </Box>
                            <Typography variant="body2" color="text.secondary">
                              当前条件下没有找到可显示的文件或文件夹。
                            </Typography>
                            <Typography variant="caption" color="text.disabled">
                              可尝试切换目录、关闭「只显示可下载文件」或更换搜索关键词。
                            </Typography>
                          </Stack>
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </TableContainer>


              {(selectedFiles.length > 0 || selectedFolderIds.length > 0) && (
                <Stack
                  direction="row" alignItems="center" gap={1} flexWrap="wrap"
                  sx={{ position: "sticky", bottom: 0, zIndex: 5, pt: 1.5, pb: 0.5, bgcolor: "background.paper", borderTop: 1, borderColor: "divider" }}
                >
                  <Box sx={{ flex: "1 0 auto" }}>
                    <Typography variant="body2">
                      {batchBusy ? (treeError ? "无法读取所选目录" : "正在读取所选目录…") :
                        "已选 " + batchFiles.length + " 个文件" + (selectedFolderIds.length ? " · " + selectedFolderIds.length + " 个目录" : "")}
                    </Typography>
                    {hiddenSelected > 0 && <Typography variant="caption" color="text.secondary">其中 {hiddenSelected} 个不在当前筛选结果中</Typography>}
                  </Box>
                  <Stack direction="row" gap={0.5} flexWrap="wrap">
                    <Button size="small" onClick={() => { setSelectedFiles([]); setSelectedFolderIds([]); }}>清空选择</Button>
                    <Button size="small" startIcon={<DownloadRoundedIcon />} disabled={batchBusy || !transferableFiles.length}
                      onClick={() => void promptDownloadFiles(transferableFiles, true).catch(reportError)}>批量下载</Button>
                    {transferableFiles.some(canConvertFileToPdf) && (
                      <IconButton size="small" aria-label="批量下载选项" disabled={batchBusy}
                        onClick={(event) => setFileActionMenu({ action: "download", anchorEl: event.currentTarget, files: transferableFiles })}>
                        <ArrowDropDownRoundedIcon fontSize="small" />
                      </IconButton>
                    )}
                    <Button size="small" startIcon={<UploadFileRoundedIcon />} disabled={batchBusy || !transferableFiles.length || !targets}
                      onClick={() => setUploadDialog({ files: transferableFiles, batch: true })}>批量上传云盘</Button>
                    <Button size="small" disabled={batchBusy || supportedMergeFiles.length < 2}
                      onClick={() => setOpenFileOrderSelectModal(true)}>合并 Word/PDF/PPTX</Button>
                  </Stack>
                </Stack>
              )}
            </Stack>
          </CardContent>
        </Card>

        {(downloadTasks.length > 0 || standaloneTasks.length > 0) && <PageTaskLists>
          <Card sx={surfaceCardSx}>
            <CardContent sx={{ p: { xs: 2, md: 2.5 } }}>
              <Stack spacing={2}>
                <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
                  <Typography variant="h6">文件任务</Typography>
                  <Stack direction="row" alignItems="center" gap={0.5}>
                    {fileTasks.some((task) => task.status === "queued") &&
                      <Button size="small" onClick={() => taskManager.cancelQueued("files")}>取消排队中任务</Button>}
                    {targets && <Button size="small" onClick={() => openDirectory()}>打开当前目录</Button>}
                  </Stack>
                </Stack>
                {downloadTasks.length > 0 && <FileDownloadTable tasks={downloadTasks} />}
                {standaloneTasks.map((task) => (
                  <TaskItem key={task.id} task={task} onPreview={() => {
                    if (task.result) setPreviewEntry({ url: task.result.url, display_name: task.result.name } as File);
                  }} />
                ))}
              </Stack>
            </CardContent>
          </Card>
        </PageTaskLists>}
      </Stack>
    </CanvasAgentDock></BasicLayout>
  );
}
