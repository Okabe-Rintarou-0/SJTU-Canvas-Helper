use std::{collections::HashMap, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::Provider;

#[derive(Clone, Serialize)]
pub(super) struct Choice {
    value: String,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    group: Option<ChoiceGroup>,
}

#[derive(Clone, Serialize)]
struct ChoiceGroup {
    id: String,
    label: String,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum OptionKind {
    Model,
    Effort,
}

#[derive(Clone, Default, Serialize)]
pub(super) struct Catalog {
    models: Vec<Choice>,
    efforts: Vec<Choice>,
    pub(super) model: Option<String>,
    pub(super) effort: Option<String>,
    #[serde(skip)]
    acp_model_id: Option<String>,
    #[serde(skip)]
    acp_effort_id: Option<String>,
    #[serde(skip)]
    codex_efforts: HashMap<String, (Vec<Choice>, Option<String>)>,
}

impl Catalog {
    pub(super) fn read_acp(&mut self, response: &Value) {
        let Some(options) = response["configOptions"].as_array() else {
            if self.acp_model_id.is_none() {
                self.read_acp_models(&response["models"]);
            }
            return;
        };
        let selection = |kind: OptionKind| {
            options.iter().find(|option| {
                let keys: &[_] = match kind {
                    OptionKind::Model => &["model"],
                    OptionKind::Effort => &["thought_level", "effort", "reasoning_effort"],
                };
                option["type"] == "select"
                    && option["id"].is_string()
                    && ["category", "id"].into_iter().any(|field| {
                        option[field]
                            .as_str()
                            .is_some_and(|value| keys.contains(&value))
                    })
            })
        };
        let read = |kind| {
            let option = selection(kind);
            let choices = option
                .map(|option| acp_choices(&option["options"], kind, None))
                .unwrap_or_default();
            let current = option
                .and_then(|option| option["currentValue"].as_str())
                .map(str::to_owned);
            let id = option
                .and_then(|option| option["id"].as_str())
                .map(str::to_owned);
            (choices, current, id)
        };
        let model = read(OptionKind::Model);
        if model.2.is_some() || self.acp_model_id.is_some() {
            (self.models, self.model, self.acp_model_id) = model;
        }
        (self.efforts, self.effort, self.acp_effort_id) = read(OptionKind::Effort);
        if self.acp_model_id.is_none() {
            self.read_acp_models(&response["models"]);
        }
    }

    fn read_acp_models(&mut self, models: &Value) {
        if let Some(available) = models["availableModels"].as_array() {
            self.models = available
                .iter()
                .filter_map(|model| {
                    let id = model["modelId"].as_str()?;
                    Some(Choice {
                        value: id.to_owned(),
                        label: model["name"].as_str().unwrap_or(id).to_owned(),
                        group: None,
                    })
                })
                .collect();
            self.model = models["currentModelId"].as_str().map(str::to_owned);
        }
    }

    pub(super) fn acp_config_id(&self, kind: OptionKind) -> Option<String> {
        match kind {
            OptionKind::Model => self.acp_model_id.clone(),
            OptionKind::Effort => self.acp_effort_id.clone(),
        }
    }

    pub(super) fn add_codex_models(&mut self, response: &Value) {
        for item in response["data"].as_array().into_iter().flatten() {
            let Some(model) = item["model"].as_str().or_else(|| item["id"].as_str()) else {
                continue;
            };
            if self.codex_efforts.contains_key(model) {
                continue;
            }
            self.models.push(Choice {
                value: model.to_owned(),
                label: item["displayName"].as_str().unwrap_or(model).to_owned(),
                group: None,
            });
            let efforts = item["supportedReasoningEfforts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|effort| effort["reasoningEffort"].as_str())
                .map(|value| Choice {
                    value: value.to_owned(),
                    label: value.to_owned(),
                    group: None,
                })
                .collect();
            self.codex_efforts.insert(
                model.to_owned(),
                (
                    efforts,
                    item["defaultReasoningEffort"].as_str().map(str::to_owned),
                ),
            );
            if self.model.is_none() && item["isDefault"] == true {
                self.model = Some(model.to_owned());
            }
        }
    }

    pub(super) fn configure_codex(&mut self, model: Option<&str>, effort: Option<&str>) {
        if let Some(model) = model {
            self.model = Some(model.to_owned());
        }
        let info = self
            .model
            .as_ref()
            .and_then(|model| self.codex_efforts.get(model));
        self.efforts = info.map(|(choices, _)| choices.clone()).unwrap_or_default();
        self.effort = effort
            .filter(|value| self.contains(OptionKind::Effort, value))
            .map(str::to_owned)
            .or_else(|| info.and_then(|(_, default)| default.clone()));
    }

    pub(super) fn contains(&self, kind: OptionKind, value: &str) -> bool {
        let choices = match kind {
            OptionKind::Model => &self.models,
            OptionKind::Effort => &self.efforts,
        };
        choices.iter().any(|choice| choice.value == value)
    }
}

fn acp_choices(options: &Value, kind: OptionKind, group: Option<&ChoiceGroup>) -> Vec<Choice> {
    options
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|option| {
            if let Some(value) = option["value"].as_str() {
                let mut label = option["name"].as_str().unwrap_or(value);
                let group = if matches!(kind, OptionKind::Model) {
                    group.cloned().or_else(|| {
                        let (provider_id, _) = value.split_once('/')?;
                        // OpenCode's flat catalog uses "Provider/Model" for both the name and ID.
                        let (provider_name, model_name) =
                            label.split_once('/').unwrap_or((provider_id, label));
                        label = model_name;
                        Some(ChoiceGroup {
                            id: provider_id.to_owned(),
                            label: provider_name.to_owned(),
                        })
                    })
                } else {
                    None
                };
                return vec![Choice {
                    value: value.to_owned(),
                    label: label.to_owned(),
                    group,
                }];
            }
            let nested_group = option["group"].as_str().map(|id| ChoiceGroup {
                id: id.to_owned(),
                label: option["name"].as_str().unwrap_or(id).to_owned(),
            });
            acp_choices(&option["options"], kind, nested_group.as_ref().or(group))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preserves_model_ids_and_provider_groups_from_both_acp_catalog_formats() {
        let flat = acp_choices(
            &json!([
                {"value": "opencode-go/vendor/model", "name": "OpenCode Go/Model"},
            ]),
            OptionKind::Model,
            None,
        );
        assert_eq!(flat[0].value, "opencode-go/vendor/model");
        assert_eq!(flat[0].label, "Model");
        let provider = flat[0].group.as_ref().unwrap();
        assert_eq!(provider.id, "opencode-go");
        assert_eq!(provider.label, "OpenCode Go");

        let grouped = acp_choices(
            &json!([
                {"group": "openrouter", "name": "OpenRouter", "options": [
                    {"value": "openrouter/vendor/model", "name": "Vendor/Model"},
                ]},
            ]),
            OptionKind::Model,
            None,
        );
        assert_eq!(grouped[0].label, "Vendor/Model");
        let provider = grouped[0].group.as_ref().unwrap();
        assert_eq!(provider.id, "openrouter");
        assert_eq!(provider.label, "OpenRouter");
    }

    #[test]
    fn reads_acp_categories_and_keeps_the_agents_own_configuration_ids() {
        let mut catalog = Catalog::default();
        catalog.read_acp(&json!({"configOptions": [
            {"id": "activeModel", "category": "model", "type": "select", "currentValue": "default",
             "options": [{"value": "default", "name": "Default"}]},
            {"id": "thinking", "category": "thought_level", "type": "select", "currentValue": "low",
             "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]},
        ]}));
        assert_eq!(
            catalog.acp_config_id(OptionKind::Model).as_deref(),
            Some("activeModel")
        );
        assert_eq!(
            catalog.acp_config_id(OptionKind::Effort).as_deref(),
            Some("thinking")
        );
        assert!(catalog.contains(OptionKind::Effort, "high"));
    }

    #[test]
    fn preserves_acp_text_blocks_after_tools_and_between_messages_on_replay() {
        let update = |kind, id, text| json!({
            "sessionUpdate": kind,
            "messageId": id,
            "content": {"type": "text", "text": text},
        });
        let mut messages = Vec::new();
        let mut boundary = AcpTextBoundary::default();
        for frame in [
            update("user_message_chunk", "question", "Explain"),
            update("agent_message_chunk", "one", "I'll "),
            update("agent_message_chunk", "one", "look that up."),
            json!({"sessionUpdate": "tool_call"}),
            update("agent_message_chunk", "one", "## Overview\n"),
            update("agent_message_chunk", "two", "\nDetails"),
            update("user_message_chunk", "next", "Follow-up"),
            update("agent_message_chunk", "three", "A new reply."),
        ] {
            ReplayMessage::push_acp(&mut messages, &mut boundary, &frame);
        }
        assert_eq!(
            messages[1].content,
            "I'll look that up.\n\n## Overview\n\nDetails"
        );
        assert_eq!(messages[3].content, "A new reply.");
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentDetails {
    pub(super) native_session_id: String,
    pub(super) terminal_command: String,
    pub(super) replay: Option<Vec<ReplayMessage>>,
    #[serde(flatten)]
    pub(super) catalog: Catalog,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReplayMessage {
    #[serde(skip)]
    native_id: Option<String>,
    pub(super) role: &'static str,
    pub(super) content: String,
}

fn acp_message_id(update: &Value) -> Option<&str> {
    update
        .pointer("/_meta/opencode/message-id")
        .or_else(|| update.get("messageId"))
        .and_then(Value::as_str)
}

#[derive(Default)]
pub(super) struct AcpTextBoundary {
    message_id: Option<String>,
    after_tool: bool,
}

impl AcpTextBoundary {
    pub(super) fn tool_started(&mut self) {
        self.after_tool = true;
    }

    pub(super) fn separator(&mut self, update: &Value, previous: &str, text: &str) -> &'static str {
        let mut new_block = std::mem::take(&mut self.after_tool);
        if let Some(id) = acp_message_id(update) {
            if self.message_id.as_deref() != Some(id) {
                new_block |= self.message_id.is_some();
                self.message_id = Some(id.to_owned());
            }
        }
        if previous.is_empty() || !new_block {
            return "";
        }
        let line_breaks = previous
            .bytes()
            .rev()
            .take(2)
            .take_while(|&ch| ch == b'\n')
            .count()
            + text.bytes().take(2).take_while(|&ch| ch == b'\n').count();
        match line_breaks {
            0 => "\n\n",
            1 => "\n",
            _ => "",
        }
    }
}

impl ReplayMessage {
    pub(super) fn strip_canvas_prompt(messages: &mut [Self]) {
        for message in messages.iter_mut().filter(|message| message.role == "user") {
            if let Some((_, original)) = message
                .content
                .strip_prefix(super::CANVAS_INSTRUCTIONS)
                .and_then(|rest| rest.split_once(super::USER_MESSAGE_SEPARATOR))
            {
                message.content = original.to_owned();
            }
        }
    }

    pub(super) fn push_acp(messages: &mut Vec<Self>, boundary: &mut AcpTextBoundary, update: &Value) {
        if update.pointer("/_meta/opencode~1child-session").is_some() {
            return;
        }
        let role = match update["sessionUpdate"].as_str() {
            Some("user_message_chunk") => "user",
            Some("agent_message_chunk") => "assistant",
            Some("tool_call") => {
                boundary.tool_started();
                return;
            }
            _ => return,
        };
        if update["content"]["type"] != "text" {
            return;
        }
        let Some(content) = update["content"]["text"]
            .as_str()
            .filter(|text| !text.is_empty())
        else {
            return;
        };
        let native_id = acp_message_id(update);
        if role == "user" {
            *boundary = AcpTextBoundary::default();
        }
        if let Some(previous) = messages.last_mut().filter(|previous| {
            previous.role == role
                && (role == "assistant" || previous.native_id.as_deref() == native_id)
        }) {
            if role == "assistant" {
                let separator = boundary.separator(update, &previous.content, content);
                previous.content.push_str(separator);
            }
            previous.content.push_str(content);
        } else {
            if role == "assistant" {
                boundary.separator(update, "", content);
            }
            messages.push(Self {
                native_id: native_id.map(str::to_owned),
                role,
                content: content.to_owned(),
            });
        }
    }

    pub(super) fn codex_turns(turns: &Value) -> impl Iterator<Item = Self> + '_ {
        turns
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|turn| turn["items"].as_array().into_iter().flatten())
            .filter_map(|item| {
                let (role, content) = match item["type"].as_str()? {
                    "userMessage" => (
                        "user",
                        item["content"]
                            .as_array()?
                            .iter()
                            .filter(|entry| entry["type"] == "text")
                            .filter_map(|entry| entry["text"].as_str())
                            .collect::<Vec<_>>()
                            .join("\n"),
                    ),
                    "agentMessage" => ("assistant", item["text"].as_str()?.to_owned()),
                    _ => return None,
                };
                (!content.is_empty()).then_some(Self {
                    native_id: None,
                    role,
                    content,
                })
            })
    }
}

fn shell_quote(value: &str) -> String {
    #[cfg(windows)]
    let escaped = value.replace('\'', "''");
    #[cfg(not(windows))]
    let escaped = value.replace('\'', "'\\''");
    format!("'{escaped}'")
}

pub(super) fn terminal_command(provider: Provider, cwd: &Path, native_id: &str) -> String {
    let cwd = shell_quote(&cwd.to_string_lossy());
    let id = shell_quote(native_id);
    match provider {
        Provider::Codex => format!("codex resume --cd {cwd} {id}"),
        Provider::OpenCode => format!("opencode {cwd} --session {id}"),
        _ => String::new(),
    }
}
