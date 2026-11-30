import PsychologyRoundedIcon from "@mui/icons-material/PsychologyRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import SmartDisplayOutlinedIcon from "@mui/icons-material/SmartDisplayOutlined";
import { Box, Stack, Tooltip } from "@mui/material";
import { SUMMARY_KIND_LABELS } from "../lib/agent_summaries";
import type { ExternalAgentProvider } from "../lib/external_agents";
import LlmBrandIcon from "./llm_brand_icon";

export default function AgentProviderIcon({ provider, size = 18 }: { provider: "canvas" | ExternalAgentProvider; size?: number }) {
  if (provider === "canvas") return <PsychologyRoundedIcon sx={{ fontSize: size }} />;
  if (provider === "claude-code") return <TerminalRoundedIcon sx={{ fontSize: size }} />;
  return <LlmBrandIcon provider={provider === "grok-build" ? "grok" : provider} size={size} />;
}

export function AgentConversationIcons({ provider, agentLabel, summaryKind }: {
  provider: "canvas" | ExternalAgentProvider;
  agentLabel: string;
  summaryKind?: keyof typeof SUMMARY_KIND_LABELS;
}) {
  const SummaryIcon = summaryKind === "fileSummary" ? DescriptionOutlinedIcon : SmartDisplayOutlinedIcon;
  return <Stack direction="row" alignItems="center" gap={0.5} aria-hidden="true" sx={{ flexShrink: 0, color: "text.secondary" }}>
    <Tooltip title={agentLabel}><Box sx={{ display: "flex" }}><AgentProviderIcon provider={provider} size={15} /></Box></Tooltip>
    {summaryKind && <Tooltip title={SUMMARY_KIND_LABELS[summaryKind]}>
      <Box sx={{ display: "flex" }}><SummaryIcon sx={{ fontSize: 15 }} /></Box>
    </Tooltip>}
  </Stack>;
}
