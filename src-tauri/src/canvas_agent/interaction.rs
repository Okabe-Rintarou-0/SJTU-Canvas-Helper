use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
};

use rig::{
    completion::ToolDefinition,
    tool::{ToolDyn, ToolError},
    wasm_compat::WasmBoxedFuture,
};
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tokio::sync::{oneshot, Semaphore};
use tokio_util::sync::CancellationToken;

use crate::external_agent::Event;

type Pending = (Value, oneshot::Sender<Value>);
static PENDING: LazyLock<Mutex<HashMap<String, Pending>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone)]
pub(crate) struct Interactions {
    events: Channel<Event>,
    cancelled: CancellationToken,
    slots: Arc<Semaphore>,
    pub(crate) live: Option<Arc<crate::mcp::live::Snapshot>>,
}

pub(crate) const TOOL_NAME: &str = "ask_user";
pub(crate) fn definition() -> rmcp::model::Tool {
    let schema = json!({"type":"object", "properties":{"message":{"type":"string"}, "requestedSchema":{"type":"object"}}, "required":["message","requestedSchema"]});
    rmcp::model::Tool::new(TOOL_NAME, "Ask the user a structured follow-up question and wait for their response. Use only for non-sensitive task preferences, never for credentials or authorization. For missing captions call transcribe_course_video directly; its own approval dialog is required. Prefer native elicitation if supported. If a question times out, do not reissue the same clarification as an interactive question in the current turn. Supports flat JSON Schema forms with strings, booleans, numbers, integers and single- or multi-select string enums.", schema.as_object().unwrap().clone())
}

struct RequestGuard {
    id: String,
    events: Channel<Event>,
    response: Value,
}
impl Drop for RequestGuard {
    fn drop(&mut self) {
        if let Ok(mut pending) = PENDING.lock() {
            pending.remove(&self.id);
        }
        let _ = self.events.send(Event::InteractionClosed {
            id: self.id.clone(),
            response: std::mem::take(&mut self.response),
        });
    }
}

fn supported_schema(schema: &Value) -> bool {
    let Some(properties) = schema["properties"].as_object() else {
        return false;
    };
    schema["type"] == "object"
        && properties.len() <= 12
        && schema.as_object().is_some_and(|schema| {
            schema.keys().all(|key| {
                matches!(
                    key.as_str(),
                    "type"
                        | "properties"
                        | "required"
                        | "additionalProperties"
                        | "$schema"
                        | "title"
                        | "description"
                )
            })
        })
        && schema.get("required").is_none_or(|required| {
            required.as_array().is_some_and(|keys| {
                keys.iter()
                    .all(|key| key.as_str().is_some_and(|key| properties.contains_key(key)))
            })
        })
        && properties.iter().all(|(key, field)| {
            key.len() <= 120
                && field.as_object().is_some_and(|properties| {
                    properties.keys().all(|key| match key.as_str() {
                        "type" | "title" | "description" | "default" => true,
                        "enum" | "oneOf" | "minLength" | "maxLength" | "format" => {
                            field["type"] == "string"
                        }
                        "items" | "minItems" | "maxItems" => field["type"] == "array",
                        "minimum" | "maximum" => {
                            matches!(field["type"].as_str(), Some("number" | "integer"))
                        }
                        _ => false,
                    })
                })
                && field.get("title").is_none_or(Value::is_string)
                && field.get("description").is_none_or(Value::is_string)
                && ["minLength", "maxLength", "minItems", "maxItems"]
                    .iter()
                    .all(|key| field.get(key).is_none_or(|value| value.as_u64().is_some()))
                && ["minimum", "maximum"]
                    .iter()
                    .all(|key| field.get(key).is_none_or(Value::is_number))
                && match field["type"].as_str() {
                    Some("string") => {
                        (field.get("enum").is_none() && field.get("oneOf").is_none()
                            || choices(field, "oneOf").is_some())
                            && field.get("format").is_none_or(|format| {
                                matches!(
                                    format.as_str(),
                                    Some("email" | "uri" | "date" | "date-time")
                                )
                            })
                    }
                    Some("array") => {
                        field["items"].as_object().is_some_and(|items| {
                            items
                                .keys()
                                .all(|key| matches!(key.as_str(), "type" | "enum" | "anyOf"))
                        }) && (field["items"]["type"].is_null()
                            || field["items"]["type"] == "string")
                            && choices(&field["items"], "anyOf").is_some()
                    }
                    Some("boolean" | "number" | "integer") => field.get("enum").is_none(),
                    _ => false,
                }
                && field
                    .get("default")
                    .is_none_or(|value| valid_field(field, value))
        })
}

fn choices<'a>(field: &'a Value, titled: &str) -> Option<Vec<&'a str>> {
    let choices = match (field.get("enum"), field.get(titled)) {
        (Some(plain), None) => plain
            .as_array()?
            .iter()
            .map(Value::as_str)
            .collect::<Option<Vec<_>>>()?,
        (None, Some(labeled)) => labeled
            .as_array()?
            .iter()
            .map(|item| {
                let item = item.as_object()?;
                if item.len() != 2 || !item.get("title").is_some_and(Value::is_string) {
                    return None;
                }
                item.get("const")?.as_str()
            })
            .collect::<Option<Vec<_>>>()?,
        _ => return None,
    };
    (!choices.is_empty()
        && choices.len() <= 30
        && choices.iter().all(|value| value.len() <= 600)
        && choices
            .iter()
            .enumerate()
            .all(|(index, choice)| !choices[..index].contains(choice)))
    .then_some(choices)
}

fn valid_field(field: &Value, value: &Value) -> bool {
    match field["type"].as_str() {
        Some("string") => value.as_str().is_some_and(|text| {
            let length = text.chars().count();
            length <= 4000
                && field["minLength"]
                    .as_u64()
                    .is_none_or(|min| length as u64 >= min)
                && field["maxLength"]
                    .as_u64()
                    .is_none_or(|max| length as u64 <= max)
                && choices(field, "oneOf").is_none_or(|options| options.contains(&text))
                && match field["format"].as_str() {
                    Some("email") => text.split_once('@').is_some_and(|(name, domain)| {
                        !name.is_empty()
                            && !domain.is_empty()
                            && !domain.contains('@')
                            && !text.chars().any(char::is_whitespace)
                    }),
                    Some("uri") => reqwest::Url::parse(text).is_ok(),
                    Some("date") => chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d").is_ok(),
                    Some("date-time") => chrono::DateTime::parse_from_rfc3339(text).is_ok(),
                    _ => true,
                }
        }),
        Some("boolean") => value.is_boolean(),
        Some("number" | "integer") => value.as_f64().is_some_and(|number| {
            (field["type"] != "integer" || number.fract() == 0.0)
                && field["minimum"].as_f64().is_none_or(|min| number >= min)
                && field["maximum"].as_f64().is_none_or(|max| number <= max)
        }),
        Some("array") => value.as_array().is_some_and(|values| {
            let Some(options) = choices(&field["items"], "anyOf") else {
                return false;
            };
            let length = values.len() as u64;
            field["minItems"].as_u64().is_none_or(|min| length >= min)
                && field["maxItems"].as_u64().is_none_or(|max| length <= max)
                && values.iter().enumerate().all(|(index, item)| {
                    item.as_str().is_some_and(|item| options.contains(&item))
                        && !values[..index].contains(item)
                })
        }),
        _ => false,
    }
}

fn valid_response(schema: &Value, content: &Value) -> bool {
    if schema.is_null() {
        return content.is_null();
    }
    let Some(fields) = schema["properties"].as_object() else {
        return false;
    };
    let Some(values) = content.as_object() else {
        return false;
    };
    if schema["required"].as_array().is_some_and(|required| {
        required
            .iter()
            .any(|key| !key.as_str().is_some_and(|key| values.contains_key(key)))
    }) {
        return false;
    }
    values.iter().all(|(key, value)| {
        fields
            .get(key)
            .is_some_and(|field| valid_field(field, value))
    })
}

#[tauri::command]
pub(crate) fn resolve_agent_interaction(
    id: String,
    action: String,
    content: Option<Value>,
) -> Result<(), String> {
    let mut pending = PENDING.lock().map_err(|_| "无法访问待处理交互")?;
    let (schema, _) = pending.get(&id).ok_or("此请求已经结束")?;
    let content = content.unwrap_or(Value::Null);
    if !matches!(action.as_str(), "accept" | "decline" | "cancel")
        || (action == "accept" && !valid_response(schema, &content))
    {
        return Err("交互响应无效".into());
    }
    if let Some((_, tx)) = pending.remove(&id) {
        let mut response = json!({"action": action});
        if action == "accept" && !content.is_null() {
            response["content"] = content;
        }
        let _ = tx.send(response);
    }
    Ok(())
}

impl Interactions {
    pub(crate) fn new(events: Channel<Event>, cancelled: CancellationToken) -> Self {
        Self {
            events,
            cancelled,
            slots: Arc::new(Semaphore::new(4)),
            live: None,
        }
    }
    pub(crate) fn with_live(mut self, live: Option<crate::mcp::live::Snapshot>) -> Self {
        self.live = live.map(Arc::new);
        self
    }
    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancelled.is_cancelled()
    }

    pub(crate) async fn ask(&self, message: &str, schema: Value) -> Result<Value, String> {
        if message.trim().is_empty()
            || message.len() > 12000
            || schema.to_string().len() > 32_000
            || !supported_schema(&schema)
        {
            return Err("Unsupported question schema".into());
        }
        // An answer to a model-written form is never permission to send audio.
        // Redirect redundant consent questions to the scoped approval flow.
        let question = message.to_lowercase();
        let transcription = ["转写", "转录", "transcrib", "transcription"]
            .iter()
            .any(|word| question.contains(word));
        let permission = [
            "是否授权", "是否允许", "是否同意", "请求授权", "授权转写", "授权转录",
            "permission to", "authorize", "consent to", "may i upload",
        ]
        .iter()
        .any(|word| question.contains(word));
        if transcription && permission {
            return Err("No permission was requested or granted. Call transcribe_course_video once with additional_recording_keys for other recordings in the same course. The app asks for consent before upload. Do not ask again via ask_user.".into());
        }
        self.request(message, schema, false).await
    }

    pub(crate) async fn approve(&self, message: &str) -> Result<Value, String> {
        let result = self.request(message, Value::Null, true).await?;
        if self.cancelled.is_cancelled() {
            return Err("Authorization request interrupted".into());
        }
        Ok(result)
    }

    // Permission prompts originate at a provider's RPC boundary, never
    // from model-supplied ask_user schemas. Validate the selected option again.
    pub(crate) async fn approve_native(&self, message: &str, choices: Value) -> Result<Value, String> {
        let schema = json!({"type":"object","properties":{
            "decision":{"type":"string","title":"授权范围","oneOf":choices}
        },"required":["decision"],"additionalProperties":false});
        if !supported_schema(&schema) || !crate::diagnostics::safe_approval(message) {
            return Err("无法安全展示权限请求".into());
        }
        self.request(message, schema, true).await
    }

    async fn request(&self, message: &str, schema: Value, approval: bool) -> Result<Value, String> {
        if self.cancelled.is_cancelled() {
            return Ok(json!({"action":"cancel"}));
        }
        let _slot = self
            .slots
            .try_acquire()
            .map_err(|_| "Too many pending interactions")?;
        let id = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = oneshot::channel();
        PENDING
            .lock()
            .map_err(|_| "Unable to register interaction")?
            .insert(id.clone(), (schema.clone(), sender));
        let mut guard = RequestGuard {
            id: id.clone(),
            events: self.events.clone(),
            response: json!({"action":"cancel","reason":"request_ended"}),
        };
        self.events
            .send(Event::Interaction {
                id,
                message: message.to_owned(),
                schema,
                approval,
            })
            .map_err(|_| "Interaction view unavailable")?;
        let (response, interrupted) = tokio::select! {
            biased;
            _ = self.cancelled.cancelled() => (json!({"action":"cancel"}), true),
            response = receiver => match response {
                Ok(response) => (response, false),
                Err(_) => (json!({"action":"cancel"}), true),
            },
        };
        guard.response = response.clone();
        if interrupted {
            guard.response["reason"] = json!("request_ended");
        }
        Ok(response)
    }
}

impl ToolDyn for Interactions {
    fn name(&self) -> String {
        TOOL_NAME.into()
    }
    fn definition(&self, _: String) -> WasmBoxedFuture<'_, ToolDefinition> {
        Box::pin(async {
            let tool = definition();
            ToolDefinition {
                name: self.name(),
                description: tool.description.as_deref().unwrap_or_default().to_owned(),
                parameters: Value::Object((*tool.input_schema).clone()),
            }
        })
    }
    fn call(&self, args: String) -> WasmBoxedFuture<'_, Result<String, ToolError>> {
        Box::pin(async move {
            let args: Value = serde_json::from_str(&args)?;
            self.ask(
                args["message"].as_str().unwrap_or_default(),
                args["requestedSchema"].clone(),
            )
            .await
            .map(|value| value.to_string())
            .map_err(|error| ToolError::ToolCallError(Box::new(std::io::Error::other(error))))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn built_in_tool_validates_structured_answers_and_distinguishes_interrupted_approval() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
        let events = Channel::new(move |body| {
            tx.send(body.deserialize().unwrap()).unwrap();
            Ok(())
        });
        let cancelled = CancellationToken::new();
        let tool = Interactions::new(events, cancelled.clone());
        assert_eq!(tool.name(), TOOL_NAME);
        let advertised = tool.definition(String::new()).await;
        assert_eq!(advertised.parameters["required"], json!(["message", "requestedSchema"]));
        assert!(tool.call(json!({"message":"Unsupported", "requestedSchema":{"type":"object", "properties":{"nested":{"type":"object"}}}}).to_string()).await.is_err());
        let arguments = json!({"message":"Choose a study date", "requestedSchema":{"type":"object", "properties":{
            "date":{"type":"string","format":"date"}, "include_examples":{"type":"boolean"}
        }, "required":["date","include_examples"]}});
        let (result, ()) = tokio::join!(tool.call(arguments.to_string()), async {
            let request = rx.recv().await.unwrap();
            let id = request["id"].as_str().unwrap().to_owned();
            assert!(resolve_agent_interaction(id.clone(), "accept".into(), Some(json!({"date":"invalid","include_examples":true}))).is_err());
            resolve_agent_interaction(id, "accept".into(), Some(json!({"date":"2026-01-01","include_examples":true}))).unwrap();
        });
        let answer: Value = serde_json::from_str(&result.unwrap()).unwrap();
        assert_eq!(answer["content"], json!({"date":"2026-01-01","include_examples":true}));
        assert_eq!(rx.recv().await.unwrap()["response"], answer);

        let (declined, ()) = tokio::join!(tool.approve("Authorize transcription"), async {
            let request = rx.recv().await.unwrap();
            assert_eq!(request["approval"], true);
            resolve_agent_interaction(request["id"].as_str().unwrap().into(), "decline".into(), None).unwrap();
        });
        assert_eq!(declined.unwrap(), json!({"action":"decline"}));
        assert_eq!(rx.recv().await.unwrap()["response"], json!({"action":"decline"}));
        let (interrupted, ()) = tokio::join!(tool.approve("Authorize again"), async {
            rx.recv().await.unwrap();
            cancelled.cancel();
        });
        assert!(interrupted.is_err());
        assert_eq!(rx.recv().await.unwrap()["response"], json!({"action":"cancel","reason":"request_ended"}));
    }

    #[tokio::test]
    async fn validates_user_answers_and_clears_cancelled_requests() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
        let events = Channel::new(move |body| {
            tx.send(body.deserialize().unwrap()).unwrap();
            Ok(())
        });
        let cancelled = CancellationToken::new();
        let interactions = Interactions::new(events, cancelled.clone());
        let schema = json!({"type":"object","properties":{
            "choice":{"type":"string","oneOf":[{"const":"a","title":"A"},{"const":"b","title":"B"}]},
            "topics":{"type":"array","items":{"type":"string","enum":["x","y"]},"minItems":1}
        },"required":["choice","topics"]});
        let (answer, _) = tokio::join!(interactions.ask("Choose", schema.clone()), async {
            let request = rx.recv().await.unwrap();
            let id = request["id"].as_str().unwrap().to_owned();
            assert!(resolve_agent_interaction(
                id.clone(),
                "accept".into(),
                Some(json!({"choice":"c","topics":["x"]}))
            )
            .is_err());
            assert!(resolve_agent_interaction(id.clone(), "accept".into(), Some(json!({"choice":"b","topics":["x","x"]}))).is_err());
            resolve_agent_interaction(id, "accept".into(), Some(json!({"choice":"b","topics":["x"]}))).unwrap();
        });
        assert_eq!(answer.unwrap()["content"]["choice"], "b");
        let closed = rx.recv().await.unwrap();
        assert_eq!(closed["type"], "interaction_closed");
        assert_eq!(closed["response"], json!({"action":"accept","content":{"choice":"b","topics":["x"]}}));
        let (answer, _) = tokio::join!(interactions.ask("Choose again", schema), async {
            let request = rx.recv().await.unwrap();
            let id = request["id"].as_str().unwrap().to_owned();
            cancelled.cancel();
            let closed = rx.recv().await.unwrap();
            assert_eq!(closed["type"], "interaction_closed");
            assert_eq!(closed["response"], json!({"action":"cancel","reason":"request_ended"}));
            assert!(
                resolve_agent_interaction(id, "accept".into(), Some(json!({"choice":"a"})))
                    .is_err()
            );
        });
        assert_eq!(answer.unwrap()["action"], "cancel");

        let fresh = Interactions::new(interactions.events.clone(), CancellationToken::new());
        let pending = tokio::spawn(async move { fresh.approve("Authorize").await });
        let request = rx.recv().await.unwrap();
        pending.abort();
        assert!(pending.await.unwrap_err().is_cancelled());
        let closed = rx.recv().await.unwrap();
        assert_eq!(closed["id"], request["id"]);
        assert_eq!(closed["response"], json!({"action":"cancel","reason":"request_ended"}));
    }
}
