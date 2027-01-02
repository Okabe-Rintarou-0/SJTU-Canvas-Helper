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

#[derive(Clone, Serialize)]
pub(super) struct ConfigOption {
    pub(super) id: String,
    label: String,
    value: String,
    choices: Vec<Choice>,
    #[serde(skip)]
    boolean: bool,
    #[serde(skip)]
    mode: bool,
    #[serde(skip)]
    legacy: bool,
}

impl ConfigOption {
    pub(super) fn selection(&self, value: &str) -> Option<(bool, Value)> {
        self.choices
            .iter()
            .any(|choice| choice.value == value)
            .then(|| {
                (
                    self.legacy,
                    if self.boolean {
                        Value::Bool(value == "true")
                    } else {
                        Value::String(value.to_owned())
                    },
                )
            })
    }

    fn acp(option: &Value) -> Option<Self> {
        let id = option["id"].as_str()?;
        let category = option["category"].as_str().unwrap_or(id);
        let label = option["name"].as_str().unwrap_or(id);
        let boolean = option["type"] == "boolean";
        let mode = matches!(category, "mode" | "agent" | "session_mode");
        // Unknown options can change a CLI's trust or execution policy. Limit
        // discovery to model tuning and known interactive working modes.
        if !mode && category != "model_config" {
            return None;
        }
        if [
            "permission",
            "sandbox",
            "approval",
            "bypass",
            "unsafe",
            "trust",
            "yolo",
            "network",
            "权限",
            "沙箱",
        ]
        .iter()
        .any(|key| format!("{id} {label}").to_lowercase().contains(key))
        {
            return None;
        }
        let (value, choices) = if boolean && !mode {
            (
                option["currentValue"].as_bool()?.to_string(),
                vec![
                    Choice {
                        value: "false".into(),
                        label: "关闭".into(),
                        group: None,
                    },
                    Choice {
                        value: "true".into(),
                        label: "开启".into(),
                        group: None,
                    },
                ],
            )
        } else if option["type"] == "select" {
            (
                option["currentValue"].as_str()?.to_owned(),
                acp_choices(&option["options"], OptionKind::Effort, None),
            )
        } else {
            return None;
        };
        Self {
            id: id.into(),
            label: label.into(),
            value,
            choices,
            boolean,
            mode,
            legacy: false,
        }
        .checked()
    }

    fn checked(mut self) -> Option<Self> {
        self.choices.retain(|choice| {
            if self.mode {
                return matches!(
                    choice.value.to_ascii_lowercase().as_str(),
                    "default"
                        | "normal"
                        | "plan"
                        | "build"
                        | "ask"
                        | "agent"
                        | "chat"
                        | "code"
                        | "architect"
                        | "read-only"
                        | "readonly"
                );
            }
            let v = format!("{} {}", choice.value, choice.label).to_lowercase();
            ![
                "danger",
                "bypass",
                "yolo",
                "skippermissions",
                "unrestricted",
                "full-access",
                "allowall",
                "无限制",
                "绕过",
            ]
            .iter()
            .any(|k| v.contains(k))
        });
        (self.choices.len() > 1 && self.choices.iter().any(|choice| choice.value == self.value))
            .then_some(self)
    }

    fn legacy(modes: &Value) -> Option<Self> {
        let choices = modes["availableModes"]
            .as_array()?
            .iter()
            .filter_map(|entry| {
                let id = entry["id"].as_str()?;
                Some(Choice {
                    value: id.into(),
                    label: entry["name"].as_str().unwrap_or(id).into(),
                    group: None,
                })
            })
            .collect();
        Self {
            id: "mode".into(),
            label: "模式".into(),
            value: modes["currentModeId"].as_str()?.into(),
            choices,
            boolean: false,
            mode: true,
            legacy: true,
        }
        .checked()
    }
}

#[derive(Clone, Default, Serialize)]
pub(super) struct Catalog {
    #[serde(rename = "configOptions")]
    pub(super) config_options: Vec<ConfigOption>,
    #[serde(skip)]
    codex_images: HashMap<String, bool>,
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
    pub(super) fn model_images(&self) -> Option<bool> {
        self.codex_images.get(self.model.as_ref()?).copied()
    }

    pub(super) fn mode_selected(&mut self, mode: &str) {
        for option in self.config_options.iter_mut().filter(|option| option.mode) {
            if option.selection(mode).is_some() {
                option.value = mode.to_owned();
            }
        }
    }

    pub(super) fn read_acp(&mut self, response: &Value) {
        if let Some(legacy) = ConfigOption::legacy(&response["modes"]) {
            self.config_options.retain(|option| !option.legacy);
            self.config_options.push(legacy);
        }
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
        let has_mode = options
            .iter()
            .any(|option| option["category"] == "mode" || option["id"] == "mode");
        self.config_options
            .retain(|option| option.legacy && !has_mode);
        self.config_options.extend(
            options
                .iter()
                .filter_map(ConfigOption::acp)
                .filter(|option| {
                    self.acp_model_id.as_ref() != Some(&option.id)
                        && self.acp_effort_id.as_ref() != Some(&option.id)
                }),
        );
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

    pub(super) fn add_codex_models(&mut self, response: &Value, current: Option<&str>) {
        for item in response["data"].as_array().into_iter().flatten() {
            let Some(model) = item["model"].as_str().or_else(|| item["id"].as_str()) else {
                continue;
            };
            if model.trim().is_empty()
                || (item["hidden"] == true && current != Some(model))
                || self.codex_efforts.contains_key(model)
            {
                continue;
            }
            if let Some(modalities) = item["inputModalities"].as_array() {
                self.codex_images
                    .insert(model.into(), modalities.iter().any(|v| v == "image"));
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
            // A custom provider may omit the active thread model from every page.
            // Keep this server-confirmed ID selectable after the user switches away.
            if !self.contains(OptionKind::Model, model) {
                self.models.insert(
                    0,
                    Choice {
                        value: model.to_owned(),
                        label: model.to_owned(),
                        group: None,
                    },
                );
                let choices = effort
                    .into_iter()
                    .map(|value| Choice {
                        value: value.to_owned(),
                        label: value.to_owned(),
                        group: None,
                    })
                    .collect();
                self.codex_efforts
                    .insert(model.to_owned(), (choices, effort.map(str::to_owned)));
            }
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
    fn native_config_never_accepts_hidden_permission_overrides() {
        let mut catalog = Catalog::default();
        catalog.read_acp(&json!({"configOptions":[
            {"category":"mode","id":"mode","type":"select","currentValue":"default",
                "options":[{"value":"default"},{"value":"plan"},{"value":"bypassPermissions"}]},
            {"category":"model_config","id":"disable_sandbox","type":"boolean","currentValue":false},
            {"category":"model_config","id":"thinking","type":"boolean","currentValue":true}
        ]}));
        assert_eq!(catalog.config_options.len(), 2);
        assert!(catalog.config_options[0]
            .selection("bypassPermissions")
            .is_none());
        assert_eq!(
            catalog.config_options[0].selection("plan"),
            Some((false, json!("plan")))
        );
        assert_eq!(
            catalog.config_options[1].selection("false"),
            Some((false, json!(false)))
        );
    }

    #[test]
    fn codex_keeps_the_active_model_when_catalogs_are_partial() {
        let mut catalog = Catalog::default();
        let page = json!({"data":[{"model":"other"},{"model":"private","hidden":true},
            {"model":"old","hidden":true}]});
        catalog.add_codex_models(&page, Some("old"));
        catalog.add_codex_models(&page, Some("old"));
        assert_eq!(catalog.models.len(), 2);
        assert!(!catalog.contains(OptionKind::Model, "private"));
        catalog.configure_codex(Some("custom"), Some("high"));
        catalog.configure_codex(Some("other"), None);
        assert!(catalog.contains(OptionKind::Model, "custom"));
        catalog.configure_codex(Some("custom"), None);
        assert_eq!(catalog.effort.as_deref(), Some("high"));
    }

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
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentDetails {
    pub(super) native_workspace: super::Home,
    #[serde(flatten)]
    pub(super) features: super::native::Features,
    pub(super) native_session_id: String,
    pub(super) terminal_command: String,
    #[serde(flatten)]
    pub(super) catalog: Catalog,
    pub(super) native_title: Option<String>,
    pub(super) can_set_title: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) history: Option<Vec<super::history::NativeTurn>>,
}

pub(super) fn acp_message_id(update: &Value) -> Option<&str> {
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
