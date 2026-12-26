import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Alert, Stack } from "@mui/material";
import { useEffect, useState } from "react";
import { getConfig } from "../lib/config";
import { DownloadCourseContext } from "../lib/download_context";
import type { DownloadCourse } from "../lib/downloads";
import type { File } from "../lib/model";
import { generatedPreviewFile } from "../lib/preview_format";
import type { SyncedPreviewSource } from "../lib/preview_loader";
import { FilePreviewContent } from "./preview_modal";
import type { ReadingPosition } from "./preview_pdf_question";
import { PreviewLoading } from "./renderers";

interface Source {
  name: string;
  file: File;
  binary?: boolean;
  bytes?: ArrayBuffer;
  position?: ReadingPosition;
  page?: number;
  syncedSource?: SyncedPreviewSource;
  course?: DownloadCourse;
}

export default function LocalPreviewWindow() {
  const [source, setSource] = useState<Source>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const [value] = await Promise.all([invoke<Source>("local_preview_source"), getConfig().catch(() => undefined)]);
      if (value.binary) {
        const data = await invoke<ArrayBuffer>("local_preview_bytes");
        if (!alive) return;
        value.bytes = data;
        value.file = generatedPreviewFile(value.name, "", data.byteLength);
      }
      if (alive) setSource(value);
    })().catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);
  return <Stack sx={{ height: "100vh", overflow: "hidden" }}>
    {failed ? <Alert severity="error">无法读取预览数据，请从原页面重新打开文件。</Alert>
      : !source ? <PreviewLoading />
      : <DownloadCourseContext.Provider value={source.course}>
        <FilePreviewContent standalone files={[source.file]} sourceBytes={source.bytes} syncedSource={source.syncedSource} initialPosition={source.position}
          pageRequest={source.page ? { key: "window", page: source.page } : undefined}
          handleCancelPreview={() => void getCurrentWebviewWindow().close()} />
      </DownloadCourseContext.Provider>}
  </Stack>;
}
