import type { CanvasAgentActivity, CanvasAgentChatMessage } from "./model";
import { aiMessage } from "./ai_session_store";
import { referencePrompt } from "./agent_references";

export type NativeTurn = { id?: string | null; prompt: string; reply: string; activities: CanvasAgentActivity[] };

// Earlier builds did not record native child threads or requests refused
// before reaching MCP. Recover those events without losing local citations,
// tool timings, or the child's streamed output. Replay must be idempotent.
function recoverActivities(message: CanvasAgentChatMessage, turn: NativeTurn) {
  const current = message.activities ?? [];
  const missing = turn.activities.filter(item => {
    if (item.kind === "subagent") return !current.some(old => old.id === item.id ||
      (old.kind === "subagent" && !!item.sessionId && old.sessionId === item.sessionId));
    return item.kind === "tool" && item.id.startsWith("codex-refusal-") && !current.some(old => old.id === item.id);
  });
  return missing.length ? { ...message, activities: [...current, ...missing] } : message;
}

/** Reconcile only a verified prefix. The native session owns model history; the app owns its annotations. */
export function mergeNativeHistory(local: CanvasAgentChatMessage[], native: NativeTurn[]) {
  const messages: CanvasAgentChatMessage[] = [];
  let index = 0;
  for (const turn of native) {
    const user = local[index];
    if (!user) {
      messages.push(aiMessage("user", turn.prompt, turn.id ? { nativeTurnId: turn.id } : {}));
      if (turn.reply || turn.activities.length) messages.push(aiMessage("assistant", turn.reply, { activities: turn.activities }));
      continue;
    }
    if (user.role !== "user" || (user.nativeTurnId && turn.id ? user.nativeTurnId !== turn.id
      : turn.prompt !== referencePrompt(user.content, user.references) && turn.prompt !== user.content)) {
      return { messages: local, conflict: true };
    }
    messages.push(turn.id && !user.nativeTurnId ? { ...user, nativeTurnId: turn.id } : user);
    index++;
    const assistant = local[index];
    if (assistant?.role === "assistant") {
      messages.push((assistant.error || assistant.pending || assistant.stopped) && turn.reply && assistant.content !== turn.reply
        ? { ...assistant, content: turn.reply, pending: false, error: false, stopped: false, stopSource: undefined,
          activities: turn.activities.length ? turn.activities : assistant.activities } : recoverActivities(assistant, turn));
      index++;
    } else if (turn.reply || turn.activities.length) {
      messages.push(aiMessage("assistant", turn.reply, { activities: turn.activities }));
    }
  }
  if (index < local.length) return { messages: local, conflict: true };
  return { messages, conflict: false };
}
