import { CircleHelp, CircleCheck, CircleAlert, RefreshCw } from "lucide-react";
import { useId } from "react";
import { Alert, Checkbox, Box, Button, IconButton, Stack, Switch, Tooltip, Typography } from "@mui/material";
import { externalAgentEnabled, externalAgentProviders, EXTERNAL_AGENT_NAMES, type ExternalAgentProvider } from "../lib/external_agents";
import type { AppConfig } from "../lib/model";
import { useExternalAgentDetection } from "../lib/use_external_agent_detection";
import AgentProviderIcon from "./agent_provider_icon";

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
          const problem = result && !pending && result.error;
          const status = pending ? "连接中…" : [result && result.version, problem].filter(Boolean).join(" ") || (
            available || !installed || scanError ? "" : "未找到 CLI"
          );
          return (
            <Stack key={provider} direction="row" alignItems="center" gap={1} sx={{ px: 1.5, py: 1, minHeight: 48 }}>
              <Box aria-hidden sx={{ display: "grid", placeItems: "center", width: 28, height: 28, flexShrink: 0,
                borderRadius: 1, bgcolor: "action.hover", color: "text.secondary" }}>
                <AgentProviderIcon provider={provider} />
              </Box>
              <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexWrap: "wrap", columnGap: 1.5, alignItems: "center" }}>
                <Stack direction="row" alignItems="center">
                  <Typography variant="body2" fontWeight={600}>{name}</Typography>
                  {individualChecks && provider === "claude-code" && (
                    <Tooltip describeChild title="需安装 claude-agent-acp 适配器。Claude Console 使用 ANTHROPIC_API_KEY。兼容 HTTPS API 使用 ANTHROPIC_BASE_URL 和 ANTHROPIC_AUTH_TOKEN。配置后从同一环境启动应用。">
                      <IconButton size="small" aria-label="Claude Code CLI 接入说明"><CircleHelp size={15} /></IconButton>
                    </Tooltip>
                  )}
                </Stack>
                <Typography id={statusId} variant="caption" color={problem ? "error" : "text.secondary"}
                  aria-live="polite" sx={{ overflowWrap: "anywhere" }}>{status}</Typography>
              </Box>
              {individualChecks && available && <Tooltip title={pending ? "连接中" : problem ? "重试连接" : result ? "连接正常，点击重新检查" : "检查连接"}>
                <span><IconButton size="small" disabled={busy || pending} aria-label={`检测 ${name}`}
                  color={problem ? "error" : result && !pending ? "success" : "default"} onClick={() => void probe(provider)}>
                  {problem ? <CircleAlert size={16} /> : result && !pending ? <CircleCheck size={16} /> : <RefreshCw size={16} />}
                </IconButton></span>
              </Tooltip>}
              <Switch size="small" slotProps={{ input: { role: "switch", "aria-label": name, "aria-describedby": statusId } }} checked={enabled}
                disabled={busy || pending || (!available && !enabled)} onChange={(_, next) => onToggle(provider, next)} />
            </Stack>
          );
        })}
      </Stack>
    </Stack>
  );
}

export default function ExternalAgentSettings({ config, onToggle, onTrustChange }: {
  onTrustChange: (providers: ExternalAgentProvider[]) => void;
  config: AppConfig;
  onToggle: (provider: ExternalAgentProvider, enabled: boolean) => void;
}) {
  const detection = useExternalAgentDetection();
  const trusted = config.trusted_external_agents ?? [];
  const profiles = [
    ["codex", "MCP 服务、应用和插件"],
    ["opencode", "用户配置、Skills 和 MCP 服务"],
    ["claude-code", "用户级设置和 Skills"],
  ] as const;

  return <Stack id="setting-external" spacing={1}>
    <Box>
      <Stack direction="row" alignItems="center">
        <Typography variant="subtitle1" component="h3" fontWeight={700}>外部 Agent</Typography>
        <Tooltip describeChild title="启用前会检查连接协议。如果未检测到已安装的 CLI 或适配器，请将其目录加入 PATH，完全退出并重新打开应用。">
          <IconButton size="small" aria-label="外部 Agent 检测说明"><CircleHelp size={15} /></IconButton>
        </Tooltip>
      </Stack>
      <Typography variant="body2" color="text.secondary">请在各自的客户端登录并配置模型，外部 Agent 不读取下方的 API Key。</Typography>
    </Box>
    <ExternalAgentOptions detection={detection} isSelected={(provider) => externalAgentEnabled(provider, config)} individualChecks
      onToggle={async (provider, enabled) => {
        if (!enabled || await detection.probe(provider)) onToggle(provider, enabled);
      }} />
    <Box component="details" sx={{ "& summary": { cursor: "pointer", typography: "body2", py: .75 } }}>
      <summary>信任本机 CLI 配置{trusted.length ? ` · ${trusted.length} 项` : ""}</summary>
      <Typography variant="caption" color="text.secondary">
        仅勾选你信任的配置。扩展可能运行本机程序或向外部服务发送数据。新连接生效。
      </Typography>
      {profiles.map(([id, scope]) => <Stack key={id} component="label" direction="row" alignItems="center" gap={1} sx={{ cursor: "pointer", py: .25 }}>
        <Checkbox size="small" checked={trusted.includes(id)} onChange={(_, checked) =>
          onTrustChange(checked ? [...trusted, id] : trusted.filter(item => item !== id))} />
        <Typography variant="body2">{EXTERNAL_AGENT_NAMES[id]}</Typography>
        <Typography variant="caption" color="text.secondary">{scope}</Typography>
      </Stack>)}
    </Box>
  </Stack>;
}
