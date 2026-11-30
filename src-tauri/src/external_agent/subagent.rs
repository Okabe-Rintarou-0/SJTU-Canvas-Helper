use serde::Serialize;
use serde_json::Value;

use super::progress::Activity;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubagentActivity {
    id: String,
    label: String,
    agent: Option<String>,
    session_id: Option<String>,
    parent_id: Option<String>,
    pub(super) status: &'static str,
    output: String,
    reasoning: String,
    tools: Vec<String>,
}

const MAX_OUTPUT: usize = 12_000;

pub(super) const OPENCODE_AGENTS: &[(&str, &str)] = &[
    ("general", "Investigate a multi-step Canvas question or synthesize evidence across courses, assignments, and deadlines."),
    ("explore", "Find specific Canvas sources, such as course materials, syllabi, recordings, or discussions."),
];

fn task_target(tool: &Value) -> Option<(&str, &str)> {
    let agent = tool["rawInput"]["subagent_type"].as_str()?;
    let id = tool["toolCallId"].as_str()?;
    OPENCODE_AGENTS
        .iter()
        .any(|(name, _)| *name == agent)
        .then_some((id, agent))
}

pub(super) fn permission_call<'a>(
    frame: &'a Value,
    conversation: &str,
) -> Option<(&'a str, &'a str)> {
    let params = &frame["params"];
    let tool = &params["toolCall"];
    (frame["method"] == "session/request_permission"
        && params["sessionId"] == conversation
        && tool["title"] == "task")
        .then(|| task_target(tool))
        .flatten()
}

// OpenCode treats @ mentions inside a native task prompt as attachments, before tool permissions.
// Approve only witnessed foreground calls with plain text and no existing child session.
pub(super) fn plain_task_call(update: &Value) -> Option<(&str, &str)> {
    let input = &update["rawInput"];
    let plain = input["prompt"]
        .as_str()
        .is_some_and(|text| !text.trim().is_empty() && !text.contains('@'));
    (update["sessionUpdate"] == "tool_call_update"
        && update["status"] == "in_progress"
        && update["kind"] == "think"
        && input["task_id"].is_null()
        && input["background"] != true
        && input["command"].is_null()
        && plain)
        .then(|| task_target(update))
        .flatten()
}

impl SubagentActivity {
    fn new(id: String) -> Self {
        Self {
            id,
            label: "子 Agent".into(),
            agent: None,
            session_id: None,
            parent_id: None,
            status: "running",
            output: String::new(),
            reasoning: String::new(),
            tools: Vec::new(),
        }
    }

    pub(super) fn apply(
        activities: &mut Vec<Activity>,
        update: &Value,
        sanitize: impl Fn(&str) -> String,
    ) -> Option<(Self, Option<String>)> {
        if let Some(child) = update.pointer("/_meta/opencode~1child-session") {
            let session_id = child["id"].as_str()?;
            let id = format!("subagent-session-{session_id}");
            let index = index_for(activities, |item| {
                item.session_id.as_deref() == Some(session_id)
            })
            .unwrap_or_else(|| add(activities, Self::new(id)));
            let item = at(activities, index);
            item.session_id = Some(session_id.to_owned());
            item.parent_id = child["parentID"].as_str().map(str::to_owned);
            if item.agent.is_none() {
                if let Some(title) = child["title"].as_str() {
                    item.label = short(&sanitize(title));
                }
            }
            match update["sessionUpdate"].as_str() {
                Some("agent_message_chunk" | "agent_thought_chunk")
                    if update["content"]["type"] == "text" =>
                {
                    if let Some(text) = update["content"]["text"].as_str() {
                        let target = if update["sessionUpdate"] == "agent_message_chunk" {
                            &mut item.output
                        } else {
                            &mut item.reasoning
                        };
                        append(target, &sanitize(text));
                    }
                }
                Some("tool_call" | "tool_call_update") if item.tools.len() < 30 => {
                    if let Some(title) = update["title"].as_str() {
                        let title = short(&sanitize(title));
                        if !item.tools.contains(&title) {
                            item.tools.push(title);
                        }
                    }
                }
                _ => {}
            }
            return Some((item.clone(), None));
        }

        if !matches!(
            update["sessionUpdate"].as_str(),
            Some("tool_call" | "tool_call_update")
        ) {
            return None;
        }
        let call = update["toolCallId"].as_str()?;
        let id = format!("subagent-call-{call}");
        let input = &update["rawInput"];
        let agent = input["subagent_type"]
            .as_str()
            .or_else(|| input["agent"].as_str());
        let prior = index_for(activities, |item| item.id == id);
        if prior.is_none()
            && agent.is_none()
            && !matches!(update["title"].as_str(), Some("task" | "subagent"))
        {
            return None;
        }
        let result = &update["rawOutput"];
        let metadata = &result["metadata"];
        let session_id = metadata["sessionId"]
            .as_str()
            .or_else(|| result["sessionID"].as_str())
            .or_else(|| input["task_id"].as_str());
        let child = session_id.and_then(|session| {
            index_for(activities, |item| {
                item.id != id && item.session_id.as_deref() == Some(session)
            })
        });

        let mut replaces = None;
        if let Some(child) = child {
            let removed = activities.remove(child);
            if let Activity::Subagent(child) = removed {
                replaces = Some(child.id.clone());
                let index = index_for(activities, |item| item.id == id)
                    .unwrap_or_else(|| add(activities, Self::new(id.clone())));
                let item = at(activities, index);
                item.parent_id = child.parent_id;
                item.output = child.output;
                item.reasoning = child.reasoning;
                item.tools = child.tools;
            }
        }
        let index = index_for(activities, |item| item.id == id)
            .unwrap_or_else(|| add(activities, Self::new(id)));
        let item = at(activities, index);
        if let Some(agent) = agent {
            item.agent = Some(short(&sanitize(agent)));
        }
        if let Some(label) = input["description"].as_str().or_else(|| {
            update["title"]
                .as_str()
                .filter(|title| !matches!(*title, "task" | "subagent"))
        }) {
            item.label = short(&sanitize(label));
        }
        if let Some(session_id) = session_id {
            item.session_id = Some(session_id.to_owned());
        }
        item.status = match update["status"].as_str() {
            Some("completed") if metadata["background"] == true => "delegated",
            Some("completed") => "completed",
            Some("failed") => "failed",
            _ => "running",
        };
        let output = result["output"]
            .as_str()
            .or_else(|| result["error"].as_str())
            .or_else(|| {
                update["content"]
                    .as_array()?
                    .iter()
                    .find_map(|content| content.pointer("/content/text")?.as_str())
            });
        if let Some(output) = output {
            let output = output
                .split_once("<task_result>\n")
                .and_then(|(_, rest)| rest.split_once("\n</task_result>"))
                .map_or(output, |(result, _)| result);
            item.output = String::new();
            append(&mut item.output, &sanitize(output));
        }
        Some((item.clone(), replaces))
    }
}

fn index_for(
    activities: &[Activity],
    matches: impl Fn(&SubagentActivity) -> bool,
) -> Option<usize> {
    activities
        .iter()
        .position(|item| matches!(item, Activity::Subagent(item) if matches(item)))
}

fn add(activities: &mut Vec<Activity>, item: SubagentActivity) -> usize {
    let index = activities.len();
    activities.push(Activity::Subagent(item));
    index
}

fn at(activities: &mut [Activity], index: usize) -> &mut SubagentActivity {
    match &mut activities[index] {
        Activity::Subagent(item) => item,
        _ => unreachable!("subagent activity index"),
    }
}

fn short(text: &str) -> String {
    text.trim().chars().take(160).collect()
}

fn append(target: &mut String, text: &str) {
    if target.len() >= MAX_OUTPUT {
        return;
    }
    let length = text.len().min(MAX_OUTPUT - target.len());
    target.push_str(&text[..text.floor_char_boundary(length)]);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_a_plain_task_with_its_child_updates_and_completed_result() {
        let mut activities = Vec::new();
        let mut running = json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "call", "status": "in_progress", "kind": "think",
            "rawInput": {"description": "核对课程", "prompt": "查看这门课的作业", "subagent_type": "general"}
        });
        assert_eq!(plain_task_call(&running), Some(("call", "general")));
        running["rawInput"]["subagent_type"] = json!("explore");
        assert_eq!(plain_task_call(&running), Some(("call", "explore")));
        running["rawInput"]["subagent_type"] = json!("canvas-research");
        assert_eq!(plain_task_call(&running), None);
        running["rawInput"]["subagent_type"] = json!("general");
        running["rawInput"]["prompt"] = json!("含 @ 引用");
        assert_eq!(plain_task_call(&running), None);

        SubagentActivity::apply(&mut activities, &running, str::to_owned).unwrap();
        let child = json!({
            "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "子回复"},
            "_meta": {"opencode/child-session": {"id": "ses_child", "parentID": "ses_parent", "depth": 1}}
        });
        SubagentActivity::apply(&mut activities, &child, str::to_owned).unwrap();
        let done = json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "call", "status": "completed",
            "rawOutput": {"metadata": {"sessionId": "ses_child"}, "output": "<task_result>\n核对完毕\n</task_result>"}
        });
        let (result, replaced) =
            SubagentActivity::apply(&mut activities, &done, str::to_owned).unwrap();
        assert_eq!(activities.len(), 1);
        assert_eq!(replaced.as_deref(), Some("subagent-session-ses_child"));
        assert_eq!(result.parent_id.as_deref(), Some("ses_parent"));
        assert_eq!(result.status, "completed");
        assert_eq!(result.output, "核对完毕");
    }
}
