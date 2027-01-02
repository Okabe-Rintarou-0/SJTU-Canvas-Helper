import { type Dispatch, createContext, useContext, useLayoutEffect, useRef } from "react";
import type { PaneId, Action, Workspace } from "./pane_navigation";
import type { AgentReference } from "./agent_references";

export type OpenRecording = (reference: Extract<AgentReference, { kind: "video" | "videoLesson" }>) => boolean;

export type PanePositions = Record<PaneId, string> & { first: PaneId };
export type Controller = Workspace & {
  dispatch: Dispatch<Action>;
  courses: Partial<Record<PaneId, number>>;
  picker?: PaneId;
  setPicker: Dispatch<PaneId | undefined>;
  positions: PanePositions;
  setPositions: Dispatch<PanePositions>;
};
export const Navigation = createContext<Controller | null>(null);
export function usePanes() {
  return useContext(Navigation)!;
}

export const SplitContext = createContext<{
  open: boolean;
  peerLabel?: string;
  setPage: (page: string) => void;
  openCompanion?: () => void;
}>({ open: false, setPage: () => {} });
// Register transient destinations with the same Back control as their owning pane.
export type ContextLayer = { label: string; priority: number; back: () => void };
export const ContextLayers = createContext<((layer: ContextLayer) => () => void) | null>(null);
export function useContextBack(active: boolean, label: string, priority: number, back: () => void) {
  const register = useContext(ContextLayers);
  const action = useRef(back);
  useLayoutEffect(() => { action.current = back; });
  useLayoutEffect(() => {
    if (active && register) return register({ label, priority, back: () => action.current() });
  }, [active, label, priority, register]);
}

export const PaneSurface = createContext<HTMLElement | null>(null);
export const PaneCourse = createContext<{
  selectedCourseId: number;
  setSelectedCourseId: (id: number) => void;
} | null>(null);

// Reuse visible resources before opening another preview inside the conversation.
export type OpenResource = (reference: AgentReference) => boolean;
export const SplitDock = createContext<{
  inAgent: boolean;
  openResource: OpenResource;
  register: (open: OpenResource) => () => void;
} | null>(null);