import { createContext, useContext, useId, useLayoutEffect } from "react";
import { WorkspaceActivity } from "./workspace_activity";

export type Activity = { label: string; detail?: string };
export type Register = (id: string, activity: Activity) => () => void;
export const Registry = createContext<Register | null>(null);

export function usePageActivity(label?: string, detail?: string) {
  const register = useContext(Registry);
  const active = useContext(WorkspaceActivity);
  const id = useId();
  useLayoutEffect(() => {
    if (active && label && register) return register(id, { label, detail });
  }, [active, register, id, label, detail]);
  return active && !register;
}
