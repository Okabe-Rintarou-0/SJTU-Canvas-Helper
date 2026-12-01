import { canvasAgentSession } from "./canvas_agent_session";

/** Account changes must discard old context and ignore late responses. */
export function resetAISessions() {
  canvasAgentSession.reset();
}
