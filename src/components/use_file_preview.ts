import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { File } from "../lib/model";
import { canUseCanvas } from "../lib/preview_format";
import { canRetryWithBytes, preparePreview, type PreparedFile, type PreviewPhase, type SyncedPreviewSource } from "../lib/preview_loader";
import { configStore } from "../lib/store";

export type PreviewMode = "canvas" | "local";

type Attempt = {
  mode: PreviewMode;
  id: number;
  failed: PreviewMode[];
  forceBytes?: boolean;
  reconnect?: boolean;
  error?: string;
};

export function useFilePreview(file: File, source: SyncedPreviewSource | undefined, options: {
  suspended?: boolean; allowCanvas: boolean; preferLocal: boolean; requestKey?: string; sourceBytes?: ArrayBuffer;
}) {
  const config = useSyncExternalStore(configStore.subscribe, () => configStore.getState().config.data);
  const canSwitch = options.allowCanvas && canUseCanvas(file);
  const preferred = config?.file_preview_mode;
  const [attempt, setAttempt] = useState<Attempt>(() => ({
    mode: !options.preferLocal && canSwitch && preferred === "canvas"
      ? "canvas" : "local",
    failed: [], id: 0,
  }));
  const [phase, setPhase] = useState<PreviewPhase>("identify");
  const [loaded, setLoaded] = useState<PreparedFile & { id: number; prepareMs: number }>();
  const [connected, setConnected] = useState<number>();
  const prepared = loaded?.id === attempt.id ? loaded : undefined;
  const { requestKey, sourceBytes, suspended } = options;
  useEffect(() => {
    if (requestKey === undefined) return;
    setAttempt(previous => previous.mode === "local" && !previous.error ? previous
      : { mode: "local", id: previous.id + 1, failed: [] });
  }, [requestKey]);

  const start = (mode: PreviewMode, reconnect = false) => {
    setAttempt(current => ({ mode, reconnect, failed: [], id: current.id + 1 }));
  };

  const fail = useCallback((message?: string) => {
    setAttempt(current => {
      if (current !== attempt || current.error) return current;
      const { mode, id } = current;
      if (mode === "local" && prepared && !current.forceBytes && canRetryWithBytes(file, prepared.document)) {
        return { ...current, id: id + 1, forceBytes: true };
      }
      const alternative = mode === "canvas" ? "local" : "canvas";
      if (!current.reconnect && !current.failed.includes(alternative) &&
        (alternative === "local" || (canSwitch && preferred !== "inline"))) {
        return { mode: alternative, id: id + 1, failed: [...current.failed, mode] };
      }
      return { ...current, error: message ?? (mode === "canvas"
        ? "Canvas 预览连接失败，请重新连接或切换到内置预览。" : "无法读取此文件，请重试或下载原文件。") };
    });
  }, [attempt, canSwitch, file, preferred, prepared]);

  // Snapshot inputs once per open/retry. Background sync status and course
  // refreshes shouldn't replace a document that the user is already reading.
  const inputs = useRef({ file, source, plaintext: config?.serve_as_plaintext, fail });
  useEffect(() => { inputs.current = { file, source, plaintext: config?.serve_as_plaintext, fail }; });
  useEffect(() => {
    if (suspended || attempt.error) return;
    setLoaded(undefined);
    if (attempt.mode !== "local") return;
    const controller = new AbortController();
    const { signal } = controller;
    const start = performance.now();
    const { file, source, plaintext, fail } = inputs.current;
    void preparePreview(file, {
      signal, syncedSource: source, plaintext, sourceBytes, forceBytes: attempt.forceBytes,
      onPhase: phase => { if (!signal.aborted) setPhase(phase); },
    }).then(result => {
      if (!signal.aborted) setLoaded({ ...result, id: attempt.id, prepareMs: performance.now() - start });
    }).catch((reason: unknown) => {
      if (!signal.aborted) fail(reason instanceof Error ? reason.message : undefined);
    });
    return () => controller.abort();
  }, [attempt, sourceBytes, suspended]);

  return {
    attempt, phase, prepared, fail, canSwitch, start, connected: connected === attempt.id,
    onReady: () => setConnected(attempt.id),
  };
}
