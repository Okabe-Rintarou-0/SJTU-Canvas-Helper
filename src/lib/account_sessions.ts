import { invoke } from "@tauri-apps/api/core";
import { runAccountTransition } from "./account_transition";
import { resetAISessions } from "./ai_sessions";
import { canvasAgentSession } from "./canvas_agent_session";
import { finishConfigSave } from "./config";
import type { AccountInfo } from "./model";
import { configStore, resetAccountView } from "./store";
import { resetVideoWorkspace } from "./video_workspace";

function resetWorkspace() {
  resetAISessions();
  resetVideoWorkspace();
}

export function changeSessionAccount(previousAccount: string, change: () => Promise<unknown>) {
  return runAccountTransition(async () => {
    configStore.dispatch(resetAccountView());
    // An already-issued native save has to settle under the old account.
    await finishConfigSave();
    try {
      return await change();
    } catch (error) {
      // A rejected native mutation need not mean that the account stayed put.
      // Preserve its unsent AI drafts only if the original identity is confirmed.
      const info = await invoke<AccountInfo>("read_account_info").catch(() => null);
      if (!info || info.current_account !== previousAccount) resetWorkspace();
      throw error;
    }
  },
    () => canvasAgentSession.busy(),
    resetWorkspace);
}
