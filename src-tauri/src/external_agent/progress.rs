use serde::Serialize;
use serde_json::Value;
use tauri::ipc::Channel;

use crate::canvas_agent::activity::{ToolActivity, ToolStatus};

use super::{provider_errors::Problem, subagent::SubagentActivity, Event};

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum Activity {
    Reasoning {
        id: String,
        text: String,
    },
    Tool(ToolActivity),
    Subagent(SubagentActivity),
    Plan {
        id: &'static str,
        steps: Vec<PlanStep>,
    },
}

#[derive(Clone, Serialize)]
pub(crate) struct PlanStep {
    text: String,
    status: &'static str,
}

// A preflight refusal never reaches the private MCP server, so no ordinary
// tool event will be emitted. Keep the same identity in live and replayed turns.
pub(super) fn codex_refusal(item: &Value) -> Option<ToolActivity> {
    if item["type"] != "mcpToolCall" || item["status"] != "failed"
        || !item["error"]["message"].as_str()?.contains("MCP tool call requires approval") {
        return None;
    }
    let mut tool = ToolActivity::start(item["tool"].as_str()?, item["arguments"].as_object())
        .finish(None, Some("Codex 在调用前拦截了这项操作，未发送请求。"));
    tool.id = format!("codex-refusal-{}", item["id"].as_str()?);
    Some(tool)
}

pub(super) struct TurnProgress<'a> {
    events: &'a Channel<Event>,
    activities: &'a mut Vec<Activity>,
    references: &'a mut Vec<crate::agent_reference::AgentReference>,
    label: String,
    queries: usize,
}

impl<'a> TurnProgress<'a> {
    pub(super) fn new(
        events: &'a Channel<Event>,
        activities: &'a mut Vec<Activity>,
        references: &'a mut Vec<crate::agent_reference::AgentReference>,
    ) -> Self {
        let mut progress = Self {
            events,
            activities,
            references,
            label: String::new(),
            queries: 0,
        };
        progress.show("等待模型响应…");
        progress
    }

    fn show(&mut self, label: impl Into<String>) {
        let label = label.into();
        if self.label != label {
            self.label = label;
            let _ = self.events.send(Event::Status {
                text: self.label.clone(),
            });
        }
    }

    pub(super) fn reasoning(&mut self, text: Option<&str>, new_section: bool) {
        if self.queries == 0 {
            self.show("模型正在推理…");
        }
        if let Some(text) = text.filter(|text| !text.is_empty()) {
            let id = match self.activities.last_mut() {
                Some(Activity::Reasoning { id, text: previous }) if !new_section => {
                    previous.push_str(text);
                    id.clone()
                }
                _ => {
                    let id = format!("reasoning-{}", self.activities.len());
                    self.activities.push(Activity::Reasoning {
                        id: id.clone(),
                        text: text.to_owned(),
                    });
                    id
                }
            };
            let _ = self.events.send(Event::Reasoning {
                id,
                text: text.to_owned(),
            });
        }
    }

    pub(super) fn writing(&mut self) {
        self.show("正在生成回复…");
    }

    pub(super) fn child_update(&mut self, session: &str, update: &Value, sanitize: impl Fn(&str) -> String) {
        if let Some(subagent) = SubagentActivity::child(self.activities, session, update, sanitize) {
            let _ = self.events.send(Event::Subagent { subagent, replaces: None });
        }
    }

    pub(super) fn codex_child(&mut self, session: &str, params: &Value, sanitize: impl Fn(&str) -> String) {
        if let Some(subagent) = SubagentActivity::codex_child(self.activities, session, params, sanitize) {
            let _ = self.events.send(Event::Subagent { subagent, replaces: None });
        }
    }

    pub(super) fn codex_subagents(&mut self, call: &Value, sanitize: impl Fn(&str) -> String) {
        for subagent in SubagentActivity::codex(self.activities, call, sanitize) {
            let _ = self.events.send(Event::Subagent { subagent, replaces: None });
        }
    }

    pub(super) fn acp_subagent(&mut self, update: &Value, sanitize: impl Fn(&str) -> String) -> bool {
        let Some((subagent, replaces)) = SubagentActivity::apply(self.activities, update, sanitize) else {
            return false;
        };
        if subagent.status == "running" && self.queries == 0 {
            self.show("子 Agent 正在工作…");
        }
        let _ = self.events.send(Event::Subagent { subagent, replaces });
        true
    }

    pub(super) fn canvas(&mut self, mut tool: ToolActivity) {
        if !tool.references.is_empty() {
            self.references.extend(tool.references.iter().cloned());
            let _ = self.events.send(Event::References { references: std::mem::take(&mut tool.references) });
        }
        let label = tool.label;
        match tool.status {
            ToolStatus::Running => {
                self.queries += 1;
                self.show(format!("{label}…"));
            }
            ToolStatus::Completed | ToolStatus::Failed => {
                self.queries = self.queries.saturating_sub(1);
                let state = if tool.status == ToolStatus::Completed {
                    "查询完成"
                } else {
                    "查询失败"
                };
                if self.queries == 0 {
                    self.show(format!("{state}，等待模型回复…"));
                } else {
                    self.show(format!("{state}，仍有 Canvas 查询进行中…"));
                }
            }
        }
        self.record_tool(tool);
    }

    pub(super) fn lookup(&self, id: &str) -> Option<ToolActivity> {
        self.activities.iter().find_map(|item| match item {
            Activity::Tool(tool) if tool.id == id => Some(tool.clone()),
            _ => None,
        })
    }

    pub(super) fn record_tool(&mut self, tool: ToolActivity) {
        if let Some(Activity::Tool(previous)) = self
            .activities
            .iter_mut()
            .find(|activity| matches!(activity, Activity::Tool(previous) if previous.id == tool.id))
        {
            *previous = tool.clone();
        } else {
            self.activities.push(Activity::Tool(tool.clone()));
        }
        let _ = self.events.send(Event::Tool { tool });
    }

    pub(super) fn plan(&mut self, entries: &Value, text_key: &str) {
        let Some(entries) = entries.as_array() else {
            return;
        };
        let steps: Vec<_> = entries
            .iter()
            .filter_map(|entry| {
                let text = entry[text_key].as_str()?.trim();
                let status = match entry["status"].as_str() {
                    Some("in_progress" | "inProgress") => "running",
                    Some("completed") => "completed",
                    _ => "pending",
                };
                (!text.is_empty()).then(|| PlanStep {
                    text: text.to_owned(),
                    status,
                })
            })
            .collect();
        if let Some(Activity::Plan {
            steps: previous, ..
        }) = self
            .activities
            .iter_mut()
            .find(|activity| matches!(activity, Activity::Plan { .. }))
        {
            previous.clone_from(&steps);
        } else if !steps.is_empty() {
            self.activities.push(Activity::Plan {
                id: "plan",
                steps: steps.clone(),
            });
        }
        let _ = self.events.send(Event::Plan { steps });
    }

    pub(super) fn problem(&mut self, problem: Problem, will_retry: bool) {
        let state = if will_retry {
            "正在重试"
        } else {
            "等待 OpenCode 更新"
        };
        self.show(format!("{}，{state}…", problem.label()));
    }

    pub(super) fn retry_started(&mut self) {
        self.show("已开始重试，等待模型响应…");
    }
}
