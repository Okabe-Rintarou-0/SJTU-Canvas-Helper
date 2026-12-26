import SubtitlesOutlinedIcon from "@mui/icons-material/SubtitlesOutlined";
import PsychologyRoundedIcon from "@mui/icons-material/PsychologyRounded";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import SmartDisplayOutlinedIcon from "@mui/icons-material/SmartDisplayOutlined";
import { Box, Tooltip } from "@mui/material";
import { SUMMARY_KIND_LABELS } from "../lib/agent_summaries";
import type { ExternalAgentProvider } from "../lib/external_agents";
import LlmBrandIcon from "./llm_brand_icon";

export function UnreadDot() {
  return <Box component="span" role="img" aria-label="未读" title="未读"
    sx={{ width: 7, height: 7, flexShrink: 0, borderRadius: "50%", bgcolor: "primary.main" }} />;
}

const agentBrand = {
  "claude-code": "claude",
  "grok-build": "grok",
  codex: "codex",
  dsh: "dsh",
  opencode: "opencode",
} satisfies Record<ExternalAgentProvider, string>;

export default function AgentProviderIcon({ provider, size = 18 }: { provider: "canvas" | ExternalAgentProvider; size?: number }) {
  if (provider === "canvas") return <PsychologyRoundedIcon sx={{ fontSize: size }} />;
  return <LlmBrandIcon provider={agentBrand[provider]} size={size} />;
}

export function AgentConversationProvider({ provider, agentLabel }: {
  provider: "canvas" | ExternalAgentProvider;
  agentLabel: string;
}) {
  return <Tooltip title={agentLabel}>
    <Box component="span" aria-hidden="true" sx={{ display: "flex", flexShrink: 0, color: "text.secondary" }}>
      <AgentProviderIcon provider={provider} size={15} />
    </Box>
  </Tooltip>;
}

export function AgentConversationTitle({ title, summaryKind }: { title: string; summaryKind?: keyof typeof SUMMARY_KIND_LABELS }) {
  const SummaryIcon = summaryKind === "subtitleProofread" ? SubtitlesOutlinedIcon : summaryKind === "fileSummary" ? DescriptionOutlinedIcon : SmartDisplayOutlinedIcon;
  return <>{summaryKind && <SummaryIcon titleAccess={SUMMARY_KIND_LABELS[summaryKind]}
    aria-hidden="true" sx={{ fontSize: 15, mr: 0.5, verticalAlign: "-3px", color: "text.secondary" }} />}{title}</>;
}
