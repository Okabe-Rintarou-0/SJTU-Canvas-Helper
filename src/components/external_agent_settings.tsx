import { useId } from "react";
import { Alert, Box, Button, Stack, Switch, Typography } from "@mui/material";
import { externalAgentEnabled, externalAgentProviders, EXTERNAL_AGENT_NAMES, type ExternalAgentProvider } from "../lib/external_agents";
import type { AppConfig } from "../lib/model";
import { useExternalAgentDetection } from "../lib/use_external_agent_detection";
import AgentProviderIcon from "./agent_provider_icon";

const ACP_ADAPTERS: Partial<Record<ExternalAgentProvider, string>> = {
  pi: "openma-pi-acp",
  "claude-code": "claude-agent-acp",
};

export function ExternalAgentOptions({ detection, isSelected, onToggle, busy, individualChecks = false }: {
  detection: ReturnType<typeof useExternalAgentDetection>;
  isSelected: (provider: ExternalAgentProvider) => boolean;
  onToggle: (provider: ExternalAgentProvider, enabled: boolean) => void;
  busy?: boolean;
  individualChecks?: boolean;
}) {
  const { installed, scanError, probes, probe, checking, rescan } = detection;
  const sectionId = useId();

  return (
    <Stack spacing={1.25}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
        <Typography variant="body2" color="text.secondary" role="status">
          {scanError ? "本机检测失败" : installed ? `检测到 ${installed.length} 个外部 Agent` : "正在检测本机 CLI…"}
        </Typography>
        <Button size="small" disabled={!installed || busy || checking} onClick={rescan} sx={{ flexShrink: 0 }}>重新检测</Button>
      </Stack>
      {scanError && <Alert severity="warning">请重新检测，或稍后在系统设置中配置。</Alert>}
      {installed?.length === 0 && !scanError && <Typography variant="body2" color="text.secondary">
        安装兼容的 CLI 或 ACP 适配器后，重新检测即可查看。</Typography>}
      <Stack divider={<Box sx={{ borderBottom: 1, borderColor: "divider" }} />} sx={{ border: 1, borderColor: "divider", borderRadius: 2 }}>
        {externalAgentProviders.map((provider) => {
          const name = EXTERNAL_AGENT_NAMES[provider];
          const statusId = `${sectionId}-${provider}`;
          const available = installed?.includes(provider) ?? false;
          const enabled = isSelected(provider);
          const result = probes[provider];
          const pending = result === "pending";
          const adapter = individualChecks ? ACP_ADAPTERS[provider] : undefined;
          const status = [
            !installed ? "正在检测…" : scanError ? "安装状态未知" : available ? "已检测到" : "未检测到",
            installed && !scanError && !available && adapter && `需要 ACP 适配器 ${adapter}`,
            result && !pending && result.version,
            pending ? "正在检查连接协议…" : result
              ? result.error ?? (result.protocolVersion ? `ACP v${result.protocolVersion} 握手通过` : "app-server 握手通过")
              : available && "待检查连接协议",
          ].filter(Boolean).join(" · ");
          return (
            <Stack key={provider} direction="row" alignItems="center" gap={1} sx={{ px: 1.5, py: 1, minHeight: 58 }}>
              <Box aria-hidden sx={{ display: "grid", placeItems: "center", width: 28, height: 28, flexShrink: 0,
                borderRadius: 1, bgcolor: "action.hover", color: "text.secondary" }}>
                <AgentProviderIcon provider={provider} />
              </Box>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" fontWeight={600}>{name}</Typography>
                <Typography id={statusId} variant="caption" color={result && !pending && result.error ? "error" : "text.secondary"}
                  aria-live="polite" sx={{ overflowWrap: "anywhere" }}>{status}</Typography>
              </Box>
              {individualChecks && available && <Button size="small" disabled={busy || pending} aria-label={`检测 ${name}`}
                onClick={() => void probe(provider)} sx={{ flexShrink: 0 }}>检测连接</Button>}
              <Switch size="small" slotProps={{ input: { role: "switch", "aria-label": name, "aria-describedby": statusId } }} checked={enabled}
                disabled={busy || pending || (!available && !enabled)} onChange={(_, next) => onToggle(provider, next)} />
            </Stack>
          );
        })}
      </Stack>
    </Stack>
  );
}

export default function ExternalAgentSettings({ config, onToggle }: {
  config: AppConfig;
  onToggle: (provider: ExternalAgentProvider, enabled: boolean) => void;
}) {
  const detection = useExternalAgentDetection();

  return <Stack spacing={1}>
    <Box>
      <Typography variant="subtitle1" component="h3" fontWeight={700}>外部 Agent</Typography>
      <Typography variant="body2" color="text.secondary">
        启用前会检查本机连接协议。请在各 Agent 中配置模型与凭据，确认修改后选择「保存全部设置」。
      </Typography>
    </Box>
    <ExternalAgentOptions detection={detection} isSelected={(provider) => externalAgentEnabled(provider, config)} individualChecks
      onToggle={async (provider, enabled) => {
        if (!enabled || await detection.probe(provider)) onToggle(provider, enabled);
      }} />
    <Typography variant="caption" color="text.secondary">
      如果 CLI 或适配器装在自定义目录，请将该目录加入应用启动环境的 <code>PATH</code>，然后完全退出并重新打开应用。
    </Typography>
    <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
      Claude Agent 通过 <code>claude-agent-acp</code> 适配器运行 Claude Code CLI。使用 Claude Console 时设置 <code>ANTHROPIC_API_KEY</code>。
      使用兼容的 HTTPS API 时，同时设置 <code>ANTHROPIC_BASE_URL</code> 与 <code>ANTHROPIC_AUTH_TOKEN</code>。
      配置后从同一环境启动应用。
    </Typography>
  </Stack>;
}
