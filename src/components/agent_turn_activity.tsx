import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import ChecklistRoundedIcon from "@mui/icons-material/ChecklistRounded";
import LightbulbOutlinedIcon from "@mui/icons-material/LightbulbOutlined";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import TuneRoundedIcon from "@mui/icons-material/TuneRounded";
import { Box, Stack, Typography } from "@mui/material";
import { Fragment } from "react";
import AgentInteractionCard from "./agent_interaction_card";
import type { AgentInteraction, CanvasAgentActivity, CanvasAgentChatMessage, CanvasAgentSubagent, CanvasAgentToolCall } from "../lib/model";

const disclosure = {
  display: "flex", alignItems: "center", gap: 0.75, py: 0.5,
  cursor: "pointer", listStyle: "none", "&::-webkit-details-marker": { display: "none" },
  "&:hover": { color: "text.primary" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
  "& .agent-chevron": { fontSize: 17, flexShrink: 0 },
  "details[open] > & > .agent-chevron": { transform: "rotate(90deg)" },
} as const;

const toolStatus = {
  running: "查询中",
  completed: "已完成",
  failed: "失败",
  interrupted: "未完成",
};

const paramNames: Record<string, string> = {
  course_id: "课程 ID", assignment_id: "作业 ID", file_id: "文件 ID", folder_id: "文件夹 ID",
  topic_id: "讨论 ID", teaching_class_id: "教学班 ID", start_date: "开始日期", end_date: "结束日期", context_count: "查询范围数",
};

function ToolDetails({ tool }: { tool: CanvasAgentToolCall }) {
  const { name, input, resultCount, durationMs, failure } = tool;
  const entries = Object.entries(input);
  const result = failure ?? (resultCount != null ? `返回 ${resultCount} 项` : toolStatus[tool.status]);
  return (
    <Stack component="dl" spacing={0.5} sx={{ mt: 0, mb: 0.75, pl: 5.5, fontSize: "0.8125rem" }}>
      <Stack component="div" direction="row" spacing={1.25}>
        <Box component="dt">工具</Box>
        <Box component="dd" sx={{ m: 0, fontFamily: "monospace" }}>{name}</Box>
      </Stack>
      {entries.length > 0 && (
        <Stack component="div" direction="row" spacing={1.25}>
          <Box component="dt" sx={{ flexShrink: 0 }}>参数</Box>
          <Box component="dd" sx={{ m: 0 }}>{entries.map(([key, value]) => `${paramNames[key] ?? key} ${value}`).join(" · ")}</Box>
        </Stack>
      )}
      {tool.detail && <Box component="dd" sx={{ m: 0, minWidth: 0 }}>
        <Box component="pre" dir="ltr" sx={{ maxHeight: 280, m: 0, overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}>
          {tool.detail}
        </Box>
      </Box>}
      {tool.status !== "running" && (
        <Stack component="div" direction="row" spacing={1.25}>
          <Box component="dt" sx={{ flexShrink: 0 }}>结果</Box>
          <Box component="dd" sx={{ m: 0 }}>{result}{durationMs != null && ` · ${(durationMs / 1000).toFixed(durationMs < 1000 ? 2 : 1)} 秒`}</Box>
        </Stack>
      )}
    </Stack>
  );
}

const subagentStatus: Record<CanvasAgentSubagent["status"], string> = {
  running: "进行中", completed: "已完成", failed: "失败", interrupted: "未完成", delegated: "已委派",
};

function SubagentDetails({ activity }: { activity: CanvasAgentSubagent }) {
  return (
    <Stack spacing={0.75} sx={{ ml: 5.5, mb: 0.75, typography: "body2", overflowWrap: "anywhere" }}>
      {activity.agent && <Typography variant="caption">{activity.agent}</Typography>}
      {activity.tools.length > 0 && (
        <Stack component="ul" spacing={0.25} sx={{ pl: 2, m: 0 }}>
          {activity.tools.map((tool) => <Box component="li" key={tool}>{tool}</Box>)}
        </Stack>
      )}
      {activity.reasoning && (
        <Box component="details">
          <Box component="summary">子 Agent 推理</Box>
          <Box sx={{ whiteSpace: "pre-wrap" }}>{activity.reasoning}</Box>
        </Box>
      )}
      {activity.output && <Box sx={{ whiteSpace: "pre-wrap" }}>{activity.output}</Box>}
    </Stack>
  );
}

function ActivityEntry({ activity, live, thinking }: { activity: CanvasAgentActivity; live: boolean; thinking: boolean }) {
  const { kind } = activity;
  const Icon = kind === "tool" ? TuneRoundedIcon : kind === "subagent" ? AccountTreeOutlinedIcon
    : kind === "plan" ? ChecklistRoundedIcon : LightbulbOutlinedIcon;
  const label = kind === "tool" || kind === "subagent" ? activity.label : kind === "plan" ? "执行计划"
    : activity.id === "proofread-basis" ? "校订依据" : thinking ? "推理中" : "推理";
  return (
    <Box component="details" open={live && kind === "plan"}>
      <Box component="summary" sx={disclosure}>
        <ChevronRightRoundedIcon className="agent-chevron" aria-hidden />
        <Icon sx={{ fontSize: 16 }} aria-hidden />
        <Typography component="span" variant="body2">{label}</Typography>
        {kind === "tool" && (
          <Typography component="span" variant="caption" color={activity.status === "failed" ? "error.main" : "text.secondary"} sx={{ ml: "auto" }}>
            {toolStatus[activity.status]}
          </Typography>
        )}
        {kind === "subagent" && (
          <Typography component="span" variant="caption" color={activity.status === "failed" ? "error.main" : "text.secondary"} sx={{ ml: "auto", flexShrink: 0 }}>
            {subagentStatus[activity.status]}
          </Typography>
        )}
        {kind === "plan" && (
          <Typography component="span" variant="caption" sx={{ ml: "auto" }}>
            {activity.steps.filter(({ status }) => status === "completed").length}/{activity.steps.length} 完成
          </Typography>
        )}
      </Box>
      {kind === "tool" && <ToolDetails tool={activity} />}
      {kind === "subagent" && <SubagentDetails activity={activity} />}
      {kind === "plan" && (
        <Stack component="ol" spacing={0.5} sx={{ mt: 0, mb: 0.75, ml: 5.5, pl: 2, typography: "body2" }}>
          {activity.steps.map(({ text, status }, i) => (
            <Box component="li" key={i}>
              {text}
              <Typography component="span" variant="caption" sx={{ ml: 1 }}>
                {status === "completed" ? "已完成" : status === "running" ? (live ? "进行中" : "未完成") : "待执行"}
              </Typography>
            </Box>
          ))}
        </Stack>
      )}
      {kind === "reasoning" && (
        <Typography variant="body2" sx={{ pl: 5.5, pb: 0.75, whiteSpace: "pre-wrap" }}>{activity.text}</Typography>
      )}
    </Box>
  );
}

export default function AgentTurnActivity({ message, agent, pending }: {
  message: CanvasAgentChatMessage; agent?: string; pending?: AgentInteraction[];
}) {
  const activities = (message.activities ?? []).filter((item) => item.kind !== "plan" || item.steps.length);
  const history = message.interactions ?? [];
  if (!activities.length && !history.length && !pending?.length) return null;
  const records = (id?: string) => history.filter(request => id ? request.afterActivityId === id :
    !activities.some(step => step.id === request.afterActivityId)).map(request =>
      <AgentInteractionCard key={request.id} request={request} response={request.response} agent={agent} />);
  const calls = activities.filter(({ kind }) => kind === "tool").length;
  const subagents = activities.filter(({ kind }) => kind === "subagent").length;
  return (
    <Box sx={{ mb: 1.5 }}>
    {(!!activities.length || !!history.length) && <Box component="details" open={!!message.pending} sx={{ color: "text.secondary" }}>
      <Box component="summary" sx={disclosure}>
        <ChevronRightRoundedIcon className="agent-chevron" aria-hidden />
        <Typography variant="body2" component="span" fontWeight={600}>工作过程</Typography>
        <Typography variant="caption" component="span" sx={{ ml: 0.5 }}>
          {activities.length + history.length} 个步骤{calls > 0 && ` · ${calls} 次工具调用`}{subagents > 0 && ` · ${subagents} 个子 Agent`}
        </Typography>
      </Box>
      <Box sx={{ ml: 1, mt: 0.25, pl: 1.25, borderLeft: 1, borderColor: "divider" }}>
        {activities.map((activity, index) => (
          <Fragment key={activity.id}>
            <ActivityEntry activity={activity} live={!!message.pending} thinking={!!message.pending && index === activities.length - 1} />
            {records(activity.id)}
          </Fragment>
        ))}
        {records()}
      </Box>
    </Box>}
    {pending?.map(request => <AgentInteractionCard key={request.id} request={request} agent={agent} />)}
    </Box>
  );
}
