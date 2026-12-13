import { invoke } from "@tauri-apps/api/core";
import { AppConfig } from "./model";
import { configSlice, configStore } from "./store";

export const { updateConfig } = configSlice.actions;

let CONFIG: AppConfig | null = null;

function publishConfig(config: AppConfig) {
  const mode = config.theme === "dark" ? "dark" : "light";
  try {
    localStorage.setItem("sjtu-canvas-theme", mode);
  } catch {
    // The app can load when WebView storage is unavailable.
  }
  if (typeof document !== "undefined") document.documentElement.dataset.theme = mode;
  configStore.dispatch(updateConfig(typeof structuredClone === "function"
    ? structuredClone(config)
    : JSON.parse(JSON.stringify(config)) as AppConfig));
}

// TODO: change it to redux
export async function getConfig(revalidate = false) {
  if (!CONFIG || revalidate) {
    CONFIG = (await invoke("get_config")) as AppConfig;
    publishConfig(CONFIG);
  }
  return CONFIG;
}

// TODO: change it to redux
export async function saveConfig(config: AppConfig) {
  await invoke("save_config", { config });
  CONFIG = config;
  publishConfig(CONFIG);
}

export async function listNetworkLogs() {
  return (await invoke("list_network_logs")) as import("./model").NetworkRequestLog[];
}

export async function clearNetworkLogs() {
  await invoke("clear_network_logs");
}
