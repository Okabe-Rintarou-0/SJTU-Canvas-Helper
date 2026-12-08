
import { invoke } from "@tauri-apps/api/core";
import { getOutputFile, type FileOutputFormat } from "./file_conversion";
import { joinCloudPath, type CloudConflictStrategy, type CloudSyncRecord } from "./file_sync";
import type { File } from "./model";
import type { TaskSpec } from "./task_manager";

interface UploadOptions {
  conflictStrategy?: CloudConflictStrategy;
  syncRecord?: CloudSyncRecord;
  overrideName?: string;
  sync?: boolean;
}

export function createCloudUploadTask(
  file: File, outputFormat: FileOutputFormat, saveDir: string, context: string, options: UploadOptions = {},
): TaskSpec {
  const { conflictStrategy, syncRecord, overrideName, sync } = options;
  const name = overrideName ?? getOutputFile(file, outputFormat).display_name;
  const command = outputFormat === "pdf" ? "upload_file_as_pdf" : "upload_file";
  return {
    id: JSON.stringify(["upload", syncRecord?.account, saveDir, file.uuid, outputFormat, conflictStrategy, name]),
    name, source: "files", kind: sync ? "sync" : outputFormat === "pdf" ? "upload-pdf" : "upload",
    context, outputPath: joinCloudPath("交大云盘", saveDir, name),
    data: { file, outputFormat },
    stage: outputFormat === "pdf" ? "正在转换 PDF 并上传" : "正在上传至云盘",
    event: { channel: "file_upload://progress", id: file.uuid },
    locks: ["jbox-upload"],
    run: async ({ update }) => {
      try {
        const result = await invoke<{ path?: string[] }>(command, { file, saveDir, ...(conflictStrategy && { conflictStrategy }), ...(syncRecord && { syncRecord }), ...(overrideName && { overrideName }) });
        if (result?.path?.length) update({ outputPath: joinCloudPath("交大云盘", ...result.path) });
      } catch (error) {
        if (outputFormat === "pdf" && /Document conversion failed|Unsupported file extension/.test(String(error))) {
          throw Object.assign(new Error("转换 PDF 失败：" + String(error) + "。请确认系统已安装 Microsoft Office 或 LibreOffice。"), { cause: error });
        }
        throw error;
      }
    },
  };
}
