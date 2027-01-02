use serde::Serialize;
use serde_json::{json, Value};

use super::{catalog::AcpTextBoundary, progress::{self, Activity}, subagent::SubagentActivity, CANVAS_INSTRUCTIONS, USER_MESSAGE_SEPARATOR};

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
        let mut children = Vec::new();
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
                Some("collabAgentToolCall" | "subAgentActivity") => {
                    for child in SubagentActivity::codex(&mut children, item, crate::diagnostics::sanitize_text) {
                        let entry = json!(Activity::Subagent(child));
                        if let Some(old) = result.activities.iter_mut().find(|a| a["id"] == entry["id"]) {
                            *old = entry;
                        } else {
                            result.activities.push(entry);
                        }
                    }
                }
                Some("mcpToolCall" | "commandExecution" | "fileChange" | "webSearch") => {
                    if let Some(tool) = progress::codex_refusal(item) {
                        result.activities.push(json!(Activity::Tool(tool)));
                        continue;
                    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acp_replay_preserves_turns_reasoning_and_tool_results() {
        let mut replay = Replay::default();
        let chunk = |kind: &str, id: &str, text: &str| {
            json!({"sessionUpdate": kind, "messageId": id,
                "content": {"type": "text", "text": text}})
        };
        let wrapped = format!("{CANVAS_INSTRUCTIONS}\ncontext{USER_MESSAGE_SEPARATOR}Review ");
        for update in [
            chunk("agent_message_chunk", "orphan", "Unattached response"),
            json!({"sessionUpdate":"session_info_update", "title":" Study notes "}),
            json!({"sessionUpdate":"session_info_update", "title":"unsafe\u{202e}title"}),
            chunk("user_message_chunk", "user-1", &wrapped),
            chunk("user_message_chunk", "user-1", "the example"),
            chunk("agent_thought_chunk", "thought-1", "Check "),
            chunk("agent_thought_chunk", "thought-1", "sources"),
            chunk("agent_message_chunk", "answer-1", "I will read the notes."),
            json!({"sessionUpdate":"tool_call", "toolCallId":"read", "title":"Read notes", "status":"in_progress"}),
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"read", "status":"completed"}),
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"unknown", "status":"completed"}),
            json!({"sessionUpdate":"tool_call", "toolCallId":"missing", "status":"failed"}),
            chunk("agent_message_chunk", "answer-2", "## Notes"),
            chunk("user_message_chunk", "user-2", "Follow up"),
            chunk("agent_message_chunk", "answer-3", "Second answer"),
        ] {
            replay.update(&update);
        }
        assert_eq!(replay.title.as_deref(), Some("Study notes"));
        let turns = replay.finish();
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0].id.as_deref(), Some("user-1"));
        assert_eq!(turns[0].prompt, "Review the example");
        assert_eq!(turns[0].reply, "I will read the notes.\n\n## Notes");
        let activities = &turns[0].activities;
        assert_eq!(activities.len(), 3);
        assert_eq!(activities[0]["kind"], "reasoning");
        assert_eq!(activities[0]["text"], "Check sources");
        assert_eq!(activities[1]["id"], "read");
        assert_eq!(activities[1]["label"], "Read notes");
        assert_eq!(activities[1]["status"], "completed");
        assert_eq!(activities[2]["id"], "missing");
        assert_eq!(activities[2]["status"], "failed");
        assert_eq!(turns[1].prompt, "Follow up");
        assert_eq!(turns[1].reply, "Second answer");
        assert!(turns[1].activities.is_empty());
    }

    #[test]
    fn codex_v2_correlates_children_by_thread_and_retains_preflight_failures() {
        let thread = json!({"turns":[{"items":[
            {"type":"userMessage","content":[{"type":"text","text":"check"}]},
            {"type":"subAgentActivity","id":"spawn","kind":"started","agentThreadId":"child","agentPath":"/root/verify"},
            {"type":"mcpToolCall","id":"denied","status":"failed","tool":"list_courses",
                "error":{"message":"MCP tool call requires approval, but approval policy is never"}},
            {"type":"subAgentActivity","id":"finish","kind":"completed","agentThreadId":"child","agentPath":"/root/verify"}
        ]}]});
        let turns = codex_turns(&thread).unwrap();
        let entries = &turns[0].activities;
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["kind"], "subagent");
        assert_eq!(entries[0]["status"], "completed");
        assert_eq!(entries[0]["sessionId"], "child");
        assert_eq!(entries[1]["id"], "codex-refusal-denied");
        assert_eq!(entries[1]["status"], "failed");
    }

    #[test]
    fn codex_history_keeps_user_text_assistant_blocks_and_tool_states() {
        let wrapped = format!("{CANVAS_INSTRUCTIONS}{USER_MESSAGE_SEPARATOR}Explain ");
        let thread = json!({"turns":[
            {"id":"internal", "items":[{"type":"reasoning", "summary":["No user message"]}]},
            {"id":"turn-1", "items":[
                {"type":"userMessage", "content":[{"type":"text","text":wrapped}, {"type":"image","url":"example"}, {"type":"text","text":"the example"}]},
                {"type":"agentMessage", "text":"First paragraph"},
                {"type":"reasoning", "summary":["Read the source", "Check the answer"]},
                {"type":"mcpToolCall", "tool":"Read file", "status":"completed"},
                {"type":"commandExecution", "status":"declined"},
                {"type":"webSearch", "status":"inProgress"},
                {"type":"agentMessage", "text":"Second paragraph"}
            ]},
            {"id":"turn-2", "items":[{"type":"userMessage", "content":[{"type":"text","text":"Another question"}]}]}
        ]});
        let turns = codex_turns(&thread).unwrap();
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0].id.as_deref(), Some("turn-1"));
        assert_eq!(turns[0].prompt, "Explain the example");
        assert_eq!(turns[0].reply, "First paragraph\n\nSecond paragraph");
        let activities = &turns[0].activities;
        assert_eq!(activities.len(), 4);
        assert_eq!(activities[0]["text"], "Read the source\n\nCheck the answer");
        assert_eq!(activities[1]["name"], "Read file");
        assert_eq!(activities[1]["status"], "completed");
        assert_eq!(activities[2]["status"], "failed");
        assert_eq!(activities[3]["status"], "interrupted");
        assert_eq!(turns[1].prompt, "Another question");
        assert!(turns[1].reply.is_empty());
        assert!(codex_turns(&json!({})).is_none());
    }
}
