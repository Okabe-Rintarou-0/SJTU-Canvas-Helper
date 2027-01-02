import { hasModifier } from "../lib/shortcuts";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { useContext, useState, type KeyboardEvent, type MutableRefObject } from "react";
import { DownloadCourseContext } from "../lib/download_context";
import { defaultDownloadPath } from "../lib/downloads";
import type { File } from "../lib/model";
import type { SyncedPreviewSource } from "../lib/preview_loader";
import type { ReadingPosition } from "./preview_pdf_question";

export function usePreviewActions(file: File, originalBytes?: ArrayBuffer, position?: MutableRefObject<ReadingPosition>,
  syncedSource?: SyncedPreviewSource) {
  const course = useContext(DownloadCourseContext);
  const [saving, setSaving] = useState(false);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const name = file.display_name;
  const temporary = file.url?.startsWith("blob:") || !file.url;
  const readOriginal = async () => {
    if (originalBytes) return originalBytes;
    const response = await fetch(file.url);
    if (!response.ok) throw new Error("原文件已失效。");
    return response.arrayBuffer();
  };
  const download = async () => {
    if (saving) return;
    setSaving(true);
    setNotice(undefined);
    try {
      const defaultPath = await defaultDownloadPath(name, course ? "attachment" : "export", course).catch(() => name);
      const path = await save({ defaultPath, title: "保存原文件" });
      if (!path) return;
      if (originalBytes || temporary) {
        await invoke("save_preview_bytes", await readOriginal(), { headers: { "x-preview-path": encodeURIComponent(path) } });
      } else {
        await invoke("download_preview_original", { file, path });
      }
      setNotice({ error: false, message: "原文件已保存。" });
    } catch {
      setNotice({ error: true, message: "无法保存原文件，请检查网络、保存路径和可用空间后重试。" });
    } finally {
      setSaving(false);
    }
  };
  const openWindow = async (canvas = false) => {
    if (opening) return;
    setOpening(true);
    setNotice(undefined);
    try {
      const page = position?.current.page ?? 1;
      if (canvas) {
        await invoke("open_file_preview_window", { fileId: file.id, title: name });
      } else if (temporary) {
        await invoke("open_local_preview_window", await readOriginal(), {
          headers: {
            "x-preview-name": encodeURIComponent(name),
            "x-preview-position": encodeURIComponent(JSON.stringify({ ...position?.current, page })),
          },
        });
      } else {
        await invoke("open_local_preview_window", { name, file, syncedSource, course, page, position: position?.current });
      }
    } catch {
      setNotice({ error: true, message: "无法打开独立窗口，请重试。" });
    } finally {
      setOpening(false);
    }
  };
  return { download, saving, opening, openWindow, notice, dismiss: () => setNotice(undefined) };
}

// Dispatch to controls in the focused preview only. In particular an inactive
// reference tab must never take Ctrl+F away from the chat editor.
export function previewShortcut(event: KeyboardEvent<HTMLElement>, toggleSize?: () => void, close?: () => void,
  stepFile?: (step: number) => void) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey) return;
  const target = event.target as HTMLElement;
  if (!event.currentTarget.contains(target) || target.closest('[contenteditable="true"],textarea,video,audio,[role="tree"],[role="separator"],[role="tablist"]')) return;
  const modifier = hasModifier(event);
  const input = target.closest("input,select,[role=combobox],[role=slider]");
  const control = target.closest('button,a,[role="button"],[role="switch"],[role="checkbox"]');
  const key = event.key;
  let action: (() => void) | undefined;
  let command: string | undefined;
  if (modifier) {
    if (key.toLowerCase() === "f") command = "find";
    else if (!input && (key === "+" || key === "=")) command = "zoom-in";
    else if (!input && key === "-") command = "zoom-out";
    else if (!input && key === "0") command = "reset";
    else if (!input && key.toLowerCase() === "s") command = "download";
  } else if (!event.shiftKey && !input) {
    if (key === "F11" && !event.repeat) action = toggleSize;
    else if (key === " " && !event.repeat && !control) action = close;
    else if (key === "PageDown") command = "next-page";
    else if (key === "PageUp") command = "previous-page";
    else if (stepFile && !event.repeat && (!control || control.hasAttribute("data-preview-action")) && (key === "ArrowLeft" || key === "ArrowRight")) {
      action = () => stepFile(key === "ArrowLeft" ? -1 : 1);
    }
  }
  if (command) {
    const element = event.currentTarget.querySelector<HTMLElement>('[data-preview-action="' + command + '"]');
    if (element) action = () => element instanceof HTMLInputElement ? element.focus() : element.click();
  }
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  action();
}
