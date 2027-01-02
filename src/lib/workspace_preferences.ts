import { createContext, useContext, useState } from "react";

export const NavigationContext = createContext<{ side: boolean; onSide: (side: boolean) => void }>({
  side: false, onSide: () => {},
});

export type WorkspaceRole = "student" | "teaching";
export type WorkspaceLayout = "main" | "equal" | "reverse";
export interface WorkspacePreferences {
  role: WorkspaceRole;
  hasTeaching: boolean;
  layout: WorkspaceLayout;
  setLayout: (layout: WorkspaceLayout) => void;
  setRole: (role: WorkspaceRole) => void;
}
export const WorkspaceContext = createContext<WorkspacePreferences>({
  role: "student", hasTeaching: false, layout: "main", setRole: () => {}, setLayout: () => {},
});
export const useWorkspace = () => useContext(WorkspaceContext);

export function usePreference<T extends string>(name: string, options: readonly T[]) {
  const [value, set] = useState<T>(() => {
    try {
      const previous = localStorage.getItem(name);
      return options.find(option => option === previous) ?? options[0];
    } catch { return options[0]; }
  });
  return [value, (next: T) => {
    set(next);
    try { localStorage.setItem(name, next); } catch { /* Session only. */ }
  }] as const;
}

// Keep DOM order (and the mounted reader/player) intact as the columns change.
export function splitColumns(layout: WorkspaceLayout, side: string, sideFirst = false) {
  const main = "minmax(0, 1fr)";
  const first = layout === "reverse" ? !sideFirst : sideFirst;
  return {
    gridTemplateColumns: layout === "equal" ? "repeat(2, minmax(0, 1fr))" : first ? side + " " + main : main + " " + side,
    ...(layout === "reverse" && { "& > :first-child": { order: 1 } }),
  };
}
