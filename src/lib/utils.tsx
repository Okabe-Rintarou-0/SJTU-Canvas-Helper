import { invoke } from "@tauri-apps/api/core";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import FolderZipOutlinedIcon from "@mui/icons-material/FolderZipOutlined";
import PictureAsPdfOutlinedIcon from "@mui/icons-material/PictureAsPdfOutlined";
import SlideshowOutlinedIcon from "@mui/icons-material/SlideshowOutlined";
import TableChartOutlinedIcon from "@mui/icons-material/TableChartOutlined";
import { Box, LinearProgress, Stack, Typography } from "@mui/material";
import type { SvgIconComponent } from "@mui/icons-material";
import { relaunch } from '@tauri-apps/plugin-process';
import { check } from "@tauri-apps/plugin-updater";
import dayjs, { Dayjs } from "dayjs";
import { toUint8Array } from "js-base64";
import {
  File as FileGlyph, FileCode, FileImage, FileText, FileVideoCamera, FileVolume,
  type LucideIcon,
} from "lucide-react";
import { getConfig } from "./config";
import {
  Assignment,
  AssignmentDate,
  Attachment,
  File as FileModel,
  LOG_LEVEL_ERROR,
  ModuleItem,
  Option
} from "./model";
import { AppMessageApi } from "./message";
import { logDiagnostic } from "./diagnostics";
export { consoleLog } from "./diagnostics";

export function isMergableFileType(fileType: string): boolean {
  for (const ext of ["pptx", "pdf", "docx"]) {
    if (fileType.toLowerCase().endsWith(ext)) {
      return true;
    }
  }
  return false;
}

export function formatDate(inputDate: Option<string>): string {
  if (!inputDate) {
    return "";
  }
  const date = new Date(inputDate);
  const year = date.getFullYear();
  const month = (date.getMonth() + 1).toString().padStart(2, "0");
  const day = date.getDate().toString().padStart(2, "0");
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  return `${year}/${month}/${day} ${hours}:${minutes}`;
}

export function formatCompactDate(inputDate: Option<string>): string {
  if (!inputDate) return "";
  const date = dayjs(inputDate);
  if (!date.isValid()) return "";
  return date.format(date.isSame(dayjs(), "year") ? "M月D日 HH:mm" : "YYYY年M月D日 HH:mm");
}

export function sleep(time: number) {
  return new Promise((resolve) => setTimeout(resolve, time));
}

export function base64ToBuffer(base64: string) {
  const binaryString = atob(base64);
  const length = binaryString.length;
  const bytes = new Uint8Array(length);

  for (let i = 0; i < length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  return bytes;
}

const aliasMap: Record<string, string> = {
  cjs: "js",
  gitignore: "txt",
  mp4: "video/mp4",
  mov: "video/quicktime",
  qt: "video/quicktime",
  m4v: "video/mp4",
};

export function resolveFileType(filename: string, serveAsPlaintext = "") {
  const dockerfile = /^dockerfile(?:\..+)?$/i.test(filename);
  const extension = dockerfile ? "dockerfile" : filename.split(".").pop()?.toLowerCase() ?? "";
  if (extension && aliasMap[extension]) {
    return aliasMap[extension];
  } else if (
    serveAsPlaintext.split(",").find((supportedExt) => supportedExt.trim() === extension)
  ) {
    // serve as txt
    return "txt";
  }
  return extension;
}

export async function getFileType(filename: string) {
  return resolveFileType(filename, (await getConfig()).serve_as_plaintext);
}

export function getBase64Data(raw?: string) {
  if (!raw) {
    return "";
  }
  if (raw.startsWith("data:") && raw.indexOf(",") !== -1) {
    return raw.split(",")[1];
  }
  return raw;
}

export function decodeBase64DataAsBinary(raw: string) {
  const base64 = getBase64Data(raw);
  let data;
  try {
    data = atob(base64);
  } catch {
    data = raw;
  }
  return data;
}

export function decodeBase64Data(raw: string) {
  const base64 = getBase64Data(raw);
  let data;
  try {
    const bytes = toUint8Array(base64);
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
    data = new TextDecoder(encoding).decode(bytes);
  } catch {
    data = raw;
  }
  return data;
}

export function dataURLtoFile(dataurl: string, filename: string) {
  const arr = dataurl.split(",");
  const mime = arr[0].match(/:(.*?);/)?.[1];
  const bstr = atob(arr[arr.length - 1]);
  let n = bstr.length;
  const u8arr = new Uint8Array(n);
  while (n--) {
    u8arr[n] = bstr.charCodeAt(n);
  }
  return new File([u8arr], filename, { type: mime });
}

export function firstDayOfMonth(date: Dayjs) {
  return date.startOf("month").toISOString();
}

export function lastDayOfMonth(date: Dayjs) {
  return date.endOf("month").toISOString();
}

export function attachmentToFile(attachment: Attachment) {
  const prefix = attachment.user ? attachment.user + "_" : "";
  return {
    id: attachment.id,
    uuid: attachment.uuid,
    url: attachment.url,
    display_name: prefix + attachment.display_name,
    folder_id: attachment.folder_id ?? 0,
    locked: attachment.locked,
    filename: attachment.filename,
    size: attachment.size,
    mime_class: attachment.mime_class,
  } as FileModel;
}

export function getBaseDate(dates: AssignmentDate[]) {
  return dates.find((date) => date.base);
}

export function assignmentIsEnded(assignment: Assignment) {
  const baseDate = getBaseDate(assignment.all_dates);
  const dued = dayjs(baseDate?.due_at).isBefore(dayjs());
  const locked = dayjs(baseDate?.lock_at).isBefore(dayjs());
  return dued || locked;
}

export async function savePathValidator(_: unknown, savePath: string) {
  const valid = await invoke("check_path", { path: savePath });
  return valid
    ? Promise.resolve()
    : Promise.reject(new Error("保存路径无效！请检查目录是否存在！"));
}

export function assignmentIsNotUnlocked(assignment: Assignment) {
  const baseDate = getBaseDate(assignment.all_dates);
  if (!baseDate?.unlock_at) {
    return false;
  }
  const locked = dayjs(baseDate.unlock_at).isAfter(dayjs());
  return locked;
}

export function assignmentSubmissionState({ submission, submission_types: types }: Assignment) {
  const required = !types?.some((type) => type === "none" || type === "not_graded");
  // Canvas can retain the previous timestamp and grade when asking for a resubmission.
  const redo = submission?.redo_request === true;
  const submitted = Boolean(submission?.submitted_at) ||
    submission?.workflow_state === "submitted" || submission?.workflow_state === "pending_review";
  const graded = submission?.workflow_state === "graded";
  const missing = submission?.missing === true || submission?.late_policy_status === "missing";
  const unfinished = required && !submission?.excused && (redo || missing || (!submitted && !graded));
  return { required, redo, submitted, graded, missing, unfinished };
}

type FileIconStyle = { color: string } & ({ MuiIcon: SvgIconComponent } | { Icon: LucideIcon });

const fileIconCategories: (FileIconStyle & { extensions: string[]; mime?: string })[] = [
  { MuiIcon: PictureAsPdfOutlinedIcon, color: "#dc2626", extensions: ["pdf"] },
  { MuiIcon: DescriptionOutlinedIcon, color: "#2563eb", extensions: ["doc", "docx", "rtf", "odt", "wps"] },
  { MuiIcon: SlideshowOutlinedIcon, color: "#ea580c", extensions: ["ppt", "pptx", "key", "odp", "dps"] },
  { MuiIcon: TableChartOutlinedIcon, color: "#16a34a", extensions: ["xls", "xlsx", "csv", "ods", "et"] },
  {
    Icon: FileCode, color: "#4f46e5",
    extensions: ["py", "js", "jsx", "ts", "tsx", "c", "cc", "cpp", "h", "hpp", "rs", "go", "java",
      "kt", "swift", "sh", "bash", "sql", "html", "css", "scss", "xml", "yaml", "yml", "toml", "ini",
      "ipynb", "tex", "m", "r", "vue", "php", "rb", "json"],
  },
  { Icon: FileText, color: "#64748b", extensions: ["md", "txt", "log"] },
  { MuiIcon: FolderZipOutlinedIcon, color: "#a16207", extensions: ["zip", "7z", "rar", "tar", "gz", "bz2", "xz"] },
  { Icon: FileImage, color: "#0891b2", mime: "image", extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "heic"] },
  { Icon: FileVideoCamera, color: "#7c3aed", mime: "video", extensions: ["mp4", "mov", "mkv", "avi", "flv", "webm", "m4v"] },
  { Icon: FileVolume, color: "#0f766e", mime: "audio", extensions: ["mp3", "wav", "flac", "aac", "ogg", "m4a"] },
];

export function renderFileNameIcon(fileName: string, size = 20, mimeClass?: string) {
  const name = fileName.toLowerCase();
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : "";
  const category: FileIconStyle = fileIconCategories.find(({ extensions }) => extensions.includes(extension))
    ?? fileIconCategories.find(({ mime }) => mime && mimeClass?.startsWith(mime))
    ?? { Icon: FileGlyph, color: "#64748b" };

  return (
    <Box component="span" sx={{ width: size, height: size, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", verticalAlign: "middle" }}>
      {"MuiIcon" in category ? (
        <category.MuiIcon aria-hidden="true" sx={{ fontSize: size + 2, color: category.color }} />
      ) : (
        <category.Icon size={size} color={category.color} strokeWidth={1.75} aria-hidden="true" />
      )}
    </Box>
  );
}

export function getFileIcon(file: FileModel) {
  return renderFileNameIcon(file.display_name || file.filename || "", 20, file.mime_class);
}

export function getBigFileIcon(file: FileModel) {
  return renderFileNameIcon(file.display_name || file.filename || "", 36, file.mime_class);
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function scrollToTop() {
  window.scrollTo(0, 0);
}

export function scrollToEnd() {
  window.scrollTo(0, document.body.scrollHeight);
}

export async function checkForUpdates(
  messageApi: AppMessageApi,
  onAvailabilityChange?: (version: string | null) => void
) {
  const messageKey = "checking";
  const renderProgress = (percent: number) => (
    <Stack spacing={0.75} sx={{ width: "100%" }}>
      <Box sx={{ display: "flex", justifyContent: "space-between" }}>
        <Typography variant="body2">正在更新…</Typography>
        <Typography variant="body2">{percent}%</Typography>
      </Box>
      <LinearProgress
        variant="determinate"
        value={percent}
        sx={{ height: 6, borderRadius: 999 }}
      />
    </Stack>
  );
  let update: Awaited<ReturnType<typeof check>> | null = null;

  try {
    messageApi.open({
      key: messageKey,
      type: "loading",
      content: "检查中🚀...",
    });
    update = await check();
    if (!update) {
      messageApi.destroy(messageKey);
      onAvailabilityChange?.(null);
      messageApi.warning("已经是最新版，无需更新😁");
      return;
    }

    onAvailabilityChange?.(update.version);

    let downloaded = 0;
    let contentLength: undefined | number = 0;
    const report = (percent: number) =>
      messageApi.open({
        key: messageKey,
        type: "loading",
        content: renderProgress(percent),
        duration: 0,
      });
    report(0);
    // alternatively we could also call update.download() and update.install() separately
    await update.downloadAndInstall((event) => {
      switch (event.event) {
        case 'Started':
          contentLength = event.data.contentLength;
          console.log(`started downloading ${event.data.contentLength} bytes`);
          break;
        case 'Progress':
          downloaded += event.data.chunkLength;
          console.log(`downloaded ${downloaded} from ${contentLength}`);
          if (contentLength) {
            report(Math.min(100, Math.floor((downloaded / contentLength) * 100)));
          }
          break;
        case 'Finished':
          console.log('download finished');
          break;
      }
    });
    messageApi.destroy(messageKey);
    messageApi.success("更新完成，即将重启🚀");
    await relaunch();
  } catch (error) {
    logDiagnostic(LOG_LEVEL_ERROR, "frontend.updater.check_or_install", error);
    messageApi.destroy(messageKey);
    messageApi.error("🥹出现错误：" + error);
  } finally {
    try {
      await update?.close();
    } catch (error) {
      logDiagnostic(LOG_LEVEL_ERROR, "frontend.updater.close", error);
    }
  }
}

export { srtToVtt } from "./subtitle_format";

export function detectExternalType(item: ModuleItem) {
  const supportedExt = [".pdf", ".doc", ".docx", ".ppt", ".pptx", ".txt", ".zip", ".7z", ".tar"];
  if (!item.external_url) return ["", undefined];
  const path = item.external_url.split(/[?#]/, 1)[0];
  let idx = path.lastIndexOf('/');
  const fileName = path.slice(idx + 1);
  idx = fileName.lastIndexOf('.');
  if (idx == -1) {
    return [fileName, "Link"];
  }
  const ext = fileName.slice(idx).toLowerCase();
  if (supportedExt.indexOf(ext) !== -1) {
    return [fileName, "File"];
  }
  return [fileName, "Link"];
}

export function moduleItem2File(item: ModuleItem): FileModel {
  const [fileName, externalType] = detectExternalType(item);
  return {
    key: item.id.toString(),
    id: item.id,
    uuid: item.id.toString(),
    folder_id: 0,
    url: item.external_url,
    display_name: fileName,
    locked: false,
    filename: fileName,
    mime_class: "",
    "content-type": "",
    size: 0,
    external_type: externalType,
    external_title: item.title,
    canvas_url: item.html_url,
  } as FileModel;
}
