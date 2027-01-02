import { createContext, useContext, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { WorkspaceActivity } from "./workspace_activity";
import type { AgentReference } from "./agent_references";

export type PageContext = {
  courseId?: number;
  references?: AgentReference[];
  note?: string;
};

type Source = {
  context: PageContext;
  // Read volatile positions only when the user asks for them.
  capture?: () => PageContext;
};

export function createPageSource() {
  const sources = new Map<number, Source>();
  const listeners = new Set<() => void>();
  let snapshot: PageContext | undefined;
  let key: string | undefined;
  function resolve(capture: boolean) {
    const page = sources.get(0)?.context;
    const detail = sources.get(1);
    if (!detail) return page;
    const item = capture && detail.capture ? detail.capture() : detail.context;
    const parent = page?.references?.find(ref => ref.kind === "assignment");
    return {
      ...item, courseId: item.courseId ?? page?.courseId,
      references: parent ? [...(item.references ?? []), parent] : item.references,
    };
  }
  function publish() {
    const next = resolve(false);
    const nextKey = JSON.stringify(next);
    if (key === nextKey) return;
    key = nextKey;
    snapshot = next;
    listeners.forEach(notify => notify());
  }
  return {
    read: () => resolve(true),
    snapshot: () => snapshot,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    set(level: number, source: Source) {
      sources.set(level, source);
      publish();
    },
    clear(level: number, source: Source) {
      if (sources.get(level) !== source) return;
      sources.delete(level);
      publish();
    },
  };
}

type PageSource = ReturnType<typeof createPageSource>;
export const PageSources = createContext<{ self: PageSource; peer?: PageSource } | null>(null);

export function usePageContext(context?: PageContext, capture?: () => PageContext) {
  const panes = useContext(PageSources);
  const self = useContext(WorkspaceActivity) ? panes?.self : undefined;
  const level = capture ? 1 : 0;
  const source = useRef<Source>({ context: {} });
  useLayoutEffect(() => {
    if (!self) return;
    if (!context) return self.clear(level, source.current);
    source.current.context = context;
    source.current.capture = capture;
    self.set(level, source.current);
  });
  useLayoutEffect(() => {
    const owner = source.current;
    return () => self?.clear(level, owner);
  }, [self, level]);
}

const empty = createPageSource();
export function useCompanionContext(embedded: boolean) {
  const panes = useContext(PageSources);
  const source = (embedded ? panes?.self : panes?.peer) ?? empty;
  return { available: source !== empty, context: useSyncExternalStore(source.subscribe, source.snapshot), read: source.read };
}
