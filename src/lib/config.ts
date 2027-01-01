import { invoke } from "@tauri-apps/api/core";
import { currentAccountSession } from "./account_transition";
import type { AppConfig } from "./model";
import { configSlice, configStore } from "./store";

export const { updateConfig } = configSlice.actions;

// Spreads in the settings form keep this key; JSON and the native config do not.
const owner = Symbol("account session");
type Draft = AppConfig & { [owner]?: number };
type ConfigView = { session: number; pending: Promise<void>; config?: AppConfig };
let view: ConfigView | undefined;
let activeWrite = Promise.resolve();
export const finishConfigSave = () => activeWrite;

const copyConfig = (config: AppConfig): AppConfig => typeof structuredClone === "function"
  ? structuredClone(config)
  : JSON.parse(JSON.stringify(config));

function checkSession(session: number | null | undefined): asserts session is number {
  if (session == null || session !== currentAccountSession()) throw new Error("账号已切换，请重新打开当前页面。");
}

// Order reads and writes within a session. A slow read for A must not block B.
async function inView<T>(session: number | null | undefined, operation: (current: ConfigView) => Promise<T>): Promise<T> {
  checkSession(session);
  if (view?.session !== session) view = { session, pending: Promise.resolve() };
  const current = view;
  const result = current.pending.then(() => {
    checkSession(session);
    return operation(current);
  });
  current.pending = result.then(() => {}, () => {});
  return result;
}

function publishConfig(current: ConfigView, config: AppConfig) {
  checkSession(current.session);
  current.config = config;
  const mode = config.theme === "dark" ? "dark" : "light";
  try {
    localStorage.setItem("sjtu-canvas-theme", mode);
  } catch {
    // The app can load when WebView storage is unavailable.
  }
  if (typeof document !== "undefined") document.documentElement.dataset.theme = mode;
  configStore.dispatch(updateConfig(config));
  return config;
}

export function getConfig(revalidate = false): Promise<Draft> {
  return inView(currentAccountSession(), async (current) => {
    const config = !revalidate && current.config
      ? current.config
      : publishConfig(current, await invoke<AppConfig>("get_config"));
    return { ...copyConfig(config), [owner]: current.session };
  });
}

export function saveConfig(draft: Draft): Promise<void> {
  const { [owner]: session, ...values } = draft;
  const config = copyConfig(values);
  return inView(session, async (current) => {
    // The next read must check the native state even if a partial write failed.
    current.config = undefined;
    const write = invoke<void>("save_config", { config });
    activeWrite = write.catch(() => {});
    await write;
    publishConfig(current, config);
  });
}

export async function listNetworkLogs() {
  return (await invoke("list_network_logs")) as import("./model").NetworkRequestLog[];
}

export async function clearNetworkLogs() {
  await invoke("clear_network_logs");
}
