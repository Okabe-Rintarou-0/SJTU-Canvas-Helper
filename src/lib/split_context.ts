import { createContext } from "react";
import type { AgentReference } from "./agent_references";

export type OpenRecording = (reference: Extract<AgentReference, { kind: "video" | "videoLesson" }>) => boolean;

export const SplitContext = createContext<{ open: boolean; setPage: (page: string) => void }>({ open: false, setPage: () => {} });
export const PaneSurface = createContext<HTMLElement | null>(null);
export const PaneCourse = createContext<{
  selectedCourseId: number;
  setSelectedCourseId: (id: number) => void;
} | null>(null);

// Both panes edit the same Agents session. Only one composer should be visible.
export const SplitDock = createContext<{
  target: HTMLElement | null;
  secondaryFocused: { current: boolean };
  inAgent: boolean;
  openRecording: OpenRecording;
  registerRecording: (open: OpenRecording) => () => void;
  revealConversation: () => void;
  revealId: number;
  registerAgent: (element: HTMLDivElement | null) => void;
  claim: (close: () => void) => () => void;
  active: boolean;
} | null>(null);

// Snapshot the active recording's Canvas course when a new companion pane opens.
export const VideoCourseBridge = createContext<{ current: number | undefined } | null>(null);
