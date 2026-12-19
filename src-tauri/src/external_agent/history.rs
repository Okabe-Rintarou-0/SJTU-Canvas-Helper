use serde::Serialize;
use serde_json::{json, Value};

use super::{catalog::AcpTextBoundary, CANVAS_INSTRUCTIONS, USER_MESSAGE_SEPARATOR};

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct NativeTurn {
    pub(super) id: Option<String>,
    pub(super) prompt: String,
    pub(super) reply: String,
    pub(super) activities: Vec<Value>,
}

pub(super) fn normalized_prompt(text: &str) -> &str {
    if text.starts_with(CANVAS_INSTRUCTIONS) {
        if let Some((_, prompt)) = text.split_once(USER_MESSAGE_SEPARATOR) {
            return prompt;
        }
    }
    text
}

pub(super) fn plain_title(value: &Value) -> Option<String> {
    let title = value.as_str()?.trim();
    (!title.is_empty()
        && !title.chars().any(|ch| {
            ch.is_control() || matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        }))
    .then(|| title.chars().take(120).collect())
}

#[derive(Default)]
pub(super) struct Replay {
    pub(super) turns: Vec<NativeTurn>,
    pub(super) title: Option<String>,
    boundary: AcpTextBoundary,
    after_user: bool,
}

impl Replay {
    pub(super) fn update(&mut self, update: &Value) {
        let kind = update["sessionUpdate"].as_str().unwrap_or_default();
        if kind == "session_info_update" {
            if let Some(title) = plain_title(&update["title"]) {
                self.title = Some(title);
            }
            return;
        }
        if kind == "user_message_chunk" {
            let Some(text) = update["content"]["text"]
                .as_str()
                .filter(|_| update["content"]["type"] == "text")
            else {
                return;
            };
            let id = super::catalog::acp_message_id(update).map(str::to_owned);
            if !self.after_user
                || self
                    .turns
                    .last()
                    .is_none_or(|turn| id.is_some() && turn.id != id)
            {
                self.turns.push(NativeTurn {
                    id,
                    ..Default::default()
                });
                self.boundary = AcpTextBoundary::default();
            }
            self.after_user = true;
            if let Some(turn) = self.turns.last_mut() {
                turn.prompt.push_str(text);
            }
            return;
        }
        let Some(turn) = self.turns.last_mut() else {
            return;
        };
        match kind {
            "agent_message_chunk" => {
                if let Some(text) = update["content"]["text"].as_str() {
                    self.after_user = false;
                    turn.reply
                        .push_str(self.boundary.separator(update, &turn.reply, text));
                    turn.reply.push_str(text);
                }
            }
            "agent_thought_chunk" => {
                if let Some(text) = update["content"]["text"].as_str() {
                    self.after_user = false;
                    if let Some(previous) = turn
                        .activities
                        .last_mut()
                        .filter(|activity| activity["kind"] == "reasoning")
                    {
                        let mut content = previous["text"].as_str().unwrap_or_default().to_owned();
                        content.push_str(text);
                        previous["text"] = json!(content);
                    } else {
                        turn.activities.push(json!({"kind":"reasoning", "id":uuid::Uuid::new_v4().to_string(), "text":text}));
                    }
                }
            }
            "tool_call" | "tool_call_update" => {
                self.after_user = false;
                if kind == "tool_call" {
                    self.boundary.tool_started();
                }
                let Some(id) = update["toolCallId"].as_str() else {
                    return;
                };
                let status = match update["status"].as_str() {
                    Some("completed") => "completed",
                    Some("failed") => "failed",
                    _ => "interrupted",
                };
                if let Some(activity) = turn
                    .activities
                    .iter_mut()
                    .find(|activity| activity["kind"] == "tool" && activity["id"] == id)
                {
                    if update.get("status").is_some() {
                        activity["status"] = json!(status);
                    }
                } else if kind == "tool_call" {
                    let title = plain_title(&update["title"])
                        .unwrap_or_else(|| "外部 Agent 工具调用".into());
                    turn.activities.push(
                        json!({"kind":"tool", "id":id, "name":title, "label":title, "status":status,
                        "input":{}, "durationMs":null, "resultCount":null, "failure":null}),
                    );
                }
            }
            _ => {}
        }
    }

    pub(super) fn finish(mut self) -> Vec<NativeTurn> {
        for turn in &mut self.turns {
            turn.prompt = normalized_prompt(&turn.prompt).to_owned();
        }
        self.turns
    }
}

pub(super) fn codex_turns(thread: &Value) -> Option<Vec<NativeTurn>> {
    let turns = thread["turns"].as_array()?;
    Some(turns.iter().filter_map(|turn| {
        let mut result = NativeTurn { id: turn["id"].as_str().map(str::to_owned), ..Default::default() };
        for item in turn["items"].as_array()? {
            match item["type"].as_str() {
                Some("userMessage") => {
                    for block in item["content"].as_array().into_iter().flatten() {
                        if block["type"] == "text" { result.prompt.push_str(block["text"].as_str().unwrap_or_default()); }
                    }
                }
                Some("agentMessage") => if let Some(text) = item["text"].as_str() {
                    if !result.reply.is_empty() { result.reply.push_str("\n\n"); }
                    result.reply.push_str(text);
                },
                Some("reasoning") => {
                    let text = item["summary"].as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join("\n\n");
                    if !text.is_empty() { result.activities.push(json!({"kind":"reasoning", "id":uuid::Uuid::new_v4().to_string(), "text":text})); }
                }
                Some("mcpToolCall" | "commandExecution" | "fileChange" | "webSearch") => {
                    let label = item["tool"].as_str().unwrap_or_else(|| item["type"].as_str().unwrap_or("工具调用"));
                    let status = match item["status"].as_str() { Some("failed" | "declined") => "failed", Some("inProgress") => "interrupted", _ => "completed" };
                    result.activities.push(json!({"kind":"tool", "id":uuid::Uuid::new_v4().to_string(), "label":label, "name":label,
                        "status":status,"input":{},"durationMs":null,"resultCount":null,"failure":null}));
                }
                _ => {}
            }
        }
        if result.prompt.is_empty() { return None; }
        result.prompt = normalized_prompt(&result.prompt).to_owned();
        Some(result)
    }).collect())
}
