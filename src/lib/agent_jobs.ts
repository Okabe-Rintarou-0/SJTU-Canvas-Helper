import { useSyncExternalStore } from "react";

export type AgentJob = { id: string; waiting?: string; title: string; queued: number; canStop: boolean };
type Conversation = { id: string; title: string; unread?: boolean; archived?: boolean };
let snapshot: { running: AgentJob[]; completed: Conversation[] } = { running: [], completed: [] };
let previous: Conversation[] | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function publishAgentJobs(running: AgentJob[], conversations: Conversation[]) {
  if (running === snapshot.running && previous === conversations) return;
  previous = conversations;
  const completed = conversations.filter(chat => chat.unread && !chat.archived && !running.some(job => job.id === chat.id));
  snapshot = { running, completed };
  listeners.forEach(listener => listener());
}
export function useAgentJobs() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
