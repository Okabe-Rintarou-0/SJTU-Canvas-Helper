import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type Scope = { account: string; conversationId: string; workspaceCourseId?: number };
export type Entry = { name: string; size: number; modified: number; directory: boolean; revision: string; sample?: string };
export type Change = { kind: "新增" | "修改" | "移除"; entry: Entry; previous?: Entry };
export const parent = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf("/")));
export const leaf = (name: string) => name.slice(name.lastIndexOf("/") + 1);
export const child = (path: string, name: string) => path ? path + "/" + name : name;

// In-memory only. A bounded baseline survives navigating between an Agent dock,
// the full page and another course. File text never enters persisted chat state.
const reviewed = new Map<string, Entry[]>();
let owner: string | undefined;
function remember(account: string, key: string, entries: Entry[]) {
  if (account !== owner) return;
  reviewed.delete(key);
  if (reviewed.size >= 6) reviewed.delete(reviewed.keys().next().value!);
  reviewed.set(key, entries);
}

function changesSince(before: Entry[], after: Entry[]): Change[] {
  const old = new Map(before.filter(entry => !entry.directory).map(entry => [entry.name, entry]));
  const changes: Change[] = [];
  for (const entry of after) {
    if (entry.directory) continue;
    const previous = old.get(entry.name);
    if (!previous) changes.push({ kind: "新增", entry });
    else if (previous.revision !== entry.revision || (previous.sample !== undefined && entry.sample !== undefined && previous.sample !== entry.sample)) {
      changes.push({ kind: "修改", entry, previous });
    }
    old.delete(entry.name);
  }
  for (const entry of old.values()) changes.push({ kind: "移除", entry, previous: entry });
  return changes;
}

export type TurnFile = { name: string; kind: Change["kind"] };

// Track each reply independently of the file browser's review baseline.
// A shared course folder can also change from another session during this time.
export async function trackTurnFiles({ account, conversationId, workspaceCourseId }: Scope) {
  const workspace = { account, conversationId, workspaceCourseId };
  const list = async () => {
    try {
      const entries = await invoke<Entry[]>("conversation_files", { workspace, action: "list" });
      return Array.isArray(entries) ? entries : undefined;
    } catch { return undefined; }
  };
  const before = await list();
  if (!before) return;
  return async (reported: string[] = []) => {
    const after = await list();
    if (!after) return;
    // Tool paths are hints, never a source of permission to open arbitrary files.
    const names = new Set(reported.map(path => path.replace(/\\/g, "/").replace(/^\.\//, "")));
    const changes = changesSince(before, after).filter(change => !names.size || names.has(change.entry.name));
    if (!changes.length) return;
    // Keep only paths and actions, never file contents or text samples.
    return changes.map(({ kind, entry }): TurnFile => ({ name: entry.name, kind }));
  };
}

export function useWorkspaceFiles(workspace: Scope, watch: boolean, loading: boolean, onFiles: (id: string, present: boolean) => void) {
  const { account, conversationId, workspaceCourseId } = workspace;
  const area = JSON.stringify([account, workspaceCourseId ?? conversationId]);
  const [current, setCurrent] = useState<{ area: string; entries: Entry[]; baseline: Entry[] }>();
  const [error, setError] = useState("");
  const loaded = useRef<Entry[] | undefined>(undefined);
  const request = useRef(0);
  const active = useRef("");
  const refresh = useCallback(async (poll = false) => {
    if (active.current !== area) return;
    const seq = ++request.current;
    const workspace = { account, conversationId, workspaceCourseId };
    try {
      // Poll metadata only. Fetch bounded UTF-8 samples once per changed tree.
      if (poll && loaded.current) {
        const result = await invoke<Entry[]>("conversation_files", { workspace, action: "list" });
        if (seq !== request.current || active.current !== area) return;
        const previous = loaded.current;
        if (previous && previous.length === result.length && result.every((entry, index) =>
          previous[index].name === entry.name && previous[index].revision === entry.revision)) {
          setError("");
          return;
        }
      }
      const entries = await invoke<Entry[]>("conversation_files", { workspace, action: "snapshot" });
      if (seq !== request.current || active.current !== area) return;
      loaded.current = entries;
      const baseline = reviewed.get(area) ?? entries;
      remember(account, area, baseline);
      setError("");
      setCurrent({ area, entries, baseline });
      onFiles(conversationId, !!entries.length && !workspaceCourseId);
    } catch (e) {
      if (seq === request.current && active.current === area) setError(String(e));
    }
  }, [area, account, conversationId, workspaceCourseId, onFiles]);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    active.current = area;
    if (account !== owner) {
      reviewed.clear();
      owner = account;
    }
    loaded.current = undefined;
    setError("");
    void refresh();
    const reload = () => void refresh(true);
    window.addEventListener("focus", reload);
    return () => {
      active.current = "";
      window.removeEventListener("focus", reload);
    };
  }, [area, account, refresh, loading]);

  useEffect(() => {
    if (!watch && !loading) return;
    let live = true;
    let timer: number;
    const tick = async () => {
      if (!document.hidden) await refresh(true);
      if (live) timer = window.setTimeout(tick, 1800);
    };
    if (loaded.current) void tick();
    else timer = window.setTimeout(tick, 1800);
    return () => { live = false; window.clearTimeout(timer); };
  }, [watch, loading, refresh]);

  const changes = useMemo(() => current?.area === area ? changesSince(current.baseline, current.entries) : [], [current, area]);
  const acknowledge = () => {
    if (current?.area !== area) return;
    remember(account, area, current.entries);
    setCurrent({ ...current, baseline: current.entries });
  };
  return { files: current?.area === area ? current.entries : undefined, error, changes, acknowledge, refresh };
}

// Trim common prefix/suffix first. Bound quadratic LCS work for generated
// documents, minified data and very large replacements.
export function diffLines(before: string, after: string) {
  const split = (s: string) => s ? s.replace(/\r\n/g, "\n").split("\n") : [];
  const a = split(before), b = split(after);
  let from = 0, end = a.length, to = b.length;
  while (from < Math.min(end, to) && a[from] === b[from]) from++;
  while (end > from && to > from && a[end - 1] === b[to - 1]) { end--; to--; }
  const rows: string[] = [];
  if (from > 3) rows.push("…");
  for (const line of a.slice(Math.max(0, from - 3), from)) rows.push(" " + line);
  const width = to - from + 1;
  if ((end - from + 1) * width <= 600_000) {
    const lengths = new Uint32Array((end - from + 1) * width);
    const at = (i: number, j: number) => (i - from) * width + j - from;
    for (let i = end - 1; i >= from; --i) {
      for (let j = to - 1; j >= from; --j) {
        lengths[at(i, j)] = a[i] === b[j] ? lengths[at(i + 1, j + 1)] + 1
          : Math.max(lengths[at(i + 1, j)], lengths[at(i, j + 1)]);
      }
    }
    let i = from, j = from;
    while (i < end || j < to) {
      if (i < end && j < to && a[i] === b[j]) { rows.push(" " + a[i++]); ++j; }
      else if (i < end && (j === to || lengths[at(i + 1, j)] >= lengths[at(i, j + 1)])) rows.push("-" + a[i++]);
      else rows.push("+" + b[j++]);
    }
  } else {
    for (const line of a.slice(from, end)) rows.push("-" + line);
    for (const line of b.slice(from, to)) rows.push("+" + line);
  }
  for (const line of a.slice(end, end + 3)) rows.push(" " + line);
  if (end + 3 < a.length) rows.push("…");
  return rows;
}
