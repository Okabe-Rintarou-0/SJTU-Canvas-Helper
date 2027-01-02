import type { AppConfig } from "./model";

export const EXTERNAL_AGENT_NAMES = {
  opencode: "OpenCode",
  codex: "Codex CLI",
  "grok-build": "Grok Build",
  "claude-code": "Claude Code CLI",
  dsh: "DeepSeek Harness",
} as const;

// Opaque, backend-selected locations. Never persist or accept arbitrary CLI paths.
export type NativeWorkspace = "project" | "classic" | "classicOpenCode";

export type ExternalAgentProvider = keyof typeof EXTERNAL_AGENT_NAMES;
export const externalAgentProviders = Object.keys(EXTERNAL_AGENT_NAMES) as ExternalAgentProvider[];

export function modelDisplayName(label: string) {
  const match = label.trim().match(/^(.+?)\s+\((.+)\)$/);
  return match && match[1].toLowerCase() === match[2].toLowerCase() ? match[1] : label;
}

export function isExternalAgentProvider(value: string): value is ExternalAgentProvider {
  return Object.prototype.hasOwnProperty.call(EXTERNAL_AGENT_NAMES, value);
}

export function requiresExternalAgentOptIn(provider: ExternalAgentProvider) {
  return provider !== "opencode" && provider !== "codex";
}

export function externalAgentEnabled(provider: ExternalAgentProvider, config?: AppConfig | null) {
  return !config?.disabled_external_agents?.includes(provider)
    && (!requiresExternalAgentOptIn(provider) || !!config?.enabled_additional_external_agents?.includes(provider));
}

export function setExternalAgentEnabled(config: AppConfig, provider: ExternalAgentProvider, enabled: boolean): AppConfig {
  if (externalAgentEnabled(provider, config) === enabled) return config;
  const disabled = config.disabled_external_agents ?? [];
  if (!requiresExternalAgentOptIn(provider)) {
    return { ...config, disabled_external_agents: enabled ? disabled.filter((entry) => entry !== provider) : [...disabled, provider] };
  }

  const optedIn = (config.enabled_additional_external_agents ?? []).filter((entry) => entry !== provider);
  const updated = { ...config, enabled_additional_external_agents: enabled ? [...optedIn, provider] : optedIn };
  if (enabled && disabled.includes(provider)) updated.disabled_external_agents = disabled.filter((entry) => entry !== provider);
  return updated;
}
