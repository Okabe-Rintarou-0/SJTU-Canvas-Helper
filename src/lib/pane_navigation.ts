import { createPath, parsePath, type Location, type To } from "react-router-dom";

export type PaneId = "primary" | "secondary";
export type PaneState = { id: PaneId; entries: Location[]; index: number; course?: number };
export type Workspace = { panes: PaneState[]; active: PaneId };
export type Action =
  | { type: "focus" | "close"; id: PaneId }
  | { type: "go"; id: PaneId; delta: number }
  | { type: "open"; id: PaneId; location: Location; replace?: boolean; beside?: boolean; course?: number }
  | { type: "reset" };

// These pages keep their reader, selection, course and filters in the pane.
// Other pages still own shared resources (notably the player and Agent session).
export const canOpenTwice = (path: string) => path === "/files" || path === "/assignments";

export const current = (pane: PaneState) => pane.entries[pane.index];

export function entry(to: To, state?: unknown): Location {
  const { pathname = "/", search = "", hash = "" } = typeof to === "string" ? parsePath(to) : to;
  return { pathname, search, hash, state: state ?? null, key: crypto.randomUUID() };
}

export function start(location: Location): Workspace {
  return { active: "primary", panes: [{ id: "primary", entries: [location], index: 0 }] };
}

// Only skip a history entry while a single-instance page is occupied elsewhere.
export function destination(pane: PaneState, delta: number, occupied?: string) {
  for (let index = pane.index + delta; delta && pane.entries[index]; index += Math.sign(delta)) {
    const location = pane.entries[index];
    if ((occupied !== location.pathname || canOpenTwice(location.pathname)) && createPath(location) !== createPath(current(pane))) {
      return { index, location };
    }
  }
}

export function navigateWorkspace(workspace: Workspace, action: Action): Workspace {
  const { panes, active } = workspace;
  if (action.type === "reset") return start(entry(current(panes.find(p => p.id === active)!).pathname));
  const source = panes.find(p => p.id === action.id);
  if (!source) return workspace;
  const other = panes.find(p => p !== source);
  const focus = (id: PaneId) => id === active ? workspace : { panes, active: id };
  const update = (next: PaneState, activate = true) => ({
    panes: panes.map(p => p.id === next.id ? next : p), active: activate ? next.id : active,
  });
  if (action.type === "focus") return focus(source.id);
  if (action.type === "close") return other ? { panes: [other], active: other.id } : workspace;
  if (action.type === "go") {
    const target = destination(source, action.delta, other && current(other).pathname);
    return target ? update({ ...source, index: target.index }) : workspace;
  }
  if (action.type !== "open") return workspace;
  const { location, replace, beside, course } = action;
  const target = beside ? other : source;
  const existing = panes.find(p => current(p).pathname === location.pathname
    && (p === target || !canOpenTwice(location.pathname)));
  if (existing && !replace && !location.search && !location.hash && !location.state) return focus(existing.id);
  const pane = existing ?? target;
  if (!pane) {
    const id = source.id === "primary" ? "secondary" : "primary";
    return { panes: [...panes, { id, course, entries: [location], index: 0 }], active: id };
  }
  // Replacing a query belongs to the calling page, even in a background pane.
  if ((replace && pane === source) || createPath(current(pane)) === createPath(location)) {
    const entries = pane.entries.slice();
    entries[pane.index] = location;
    return update({ ...pane, entries }, !replace);
  }
  const entries = [...pane.entries.slice(0, pane.index + 1), location];
  return update({ ...pane, entries, index: entries.length - 1 });
}
