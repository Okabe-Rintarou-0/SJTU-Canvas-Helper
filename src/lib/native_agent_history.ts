import type { CanvasAgentActivity, CanvasAgentChatMessage } from "./model";
import { aiMessage } from "./ai_session_store";
import { referencePrompt } from "./agent_references";

export type NativeTurn = { id?: string | null; prompt: string; reply: string; activities: CanvasAgentActivity[] };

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
          activities: turn.activities.length ? turn.activities : assistant.activities } : assistant);
      index++;
    } else if (turn.reply || turn.activities.length) {
      messages.push(aiMessage("assistant", turn.reply, { activities: turn.activities }));
    }
  }
  if (index < local.length) return { messages: local, conflict: true };
  return { messages, conflict: false };
}
