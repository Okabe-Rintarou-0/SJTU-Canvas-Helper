use super::{AgentDetails, Connection, Provider};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::time;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeImage {
    mime_type: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct Command {
    name: String,
    description: String,
    #[serde(skip)]
    path: Option<String>,
}

#[derive(Clone, Serialize)]
struct Usage {
    used: u64,
    size: u64,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Features {
    supports_images: bool,
    supports_audio: bool,
    can_compact: bool,
    commands: Vec<Command>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<Usage>,
}

impl Features {
    pub(super) fn detect(provider: Provider, initialization: &Value) -> Self {
        Self {
            supports_audio: provider.is_acp() && initialization.pointer("/agentCapabilities/promptCapabilities/audio") == Some(&Value::Bool(true)),
            supports_images: initialization
                .pointer("/agentCapabilities/promptCapabilities/image")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            can_compact: provider == Provider::Codex,
            ..Self::default()
        }
    }

    pub(super) fn current(&self, model_images: Option<bool>) -> Self {
        let mut value = self.clone();
        if let Some(supported) = model_images {
            value.supports_images = supported;
        }
        value
    }

    fn command(&self, text: &str) -> Option<&Command> {
        let token = text.split_whitespace().next()?;
        let name = token
            .strip_prefix('/')
            .or_else(|| token.starts_with('$').then_some(token))?;
        self.commands.iter().find(|c| c.name == name)
    }

    fn set_commands<'v>(&mut self, items: impl Iterator<Item = &'v Value>, skills: bool) {
        let mut seen = std::collections::HashSet::new();
        self.commands = items
            .filter_map(|entry| {
                let name = entry["name"].as_str()?.trim().trim_start_matches('/');
                if name.is_empty()
                    || name.len() > 128
                    || name.chars().any(|c| c.is_control() || c.is_whitespace())
                {
                    return None;
                }
                let path = if skills {
                    if entry["enabled"] == false {
                        return None;
                    }
                    Some(entry["path"].as_str()?.to_owned())
                } else {
                    None
                };
                if !seen.insert(name) {
                    return None;
                }
                let description = entry["description"]
                    .as_str()
                    .or_else(|| entry.pointer("/input/hint").and_then(Value::as_str))
                    .unwrap_or_default();
                Some(Command {
                    name: if skills {
                        format!("${name}")
                    } else {
                        name.into()
                    },
                    description: description.chars().take(240).collect(),
                    path,
                })
            })
            .take(512)
            .collect();
    }
}

impl Connection {
    pub(super) fn native_command(&self, text: &str) -> bool {
        self.features.command(text).is_some()
    }

    pub(super) fn turn_blocks(
        &self,
        text: String,
        images: Vec<NativeImage>,
        audio: Option<String>,
    ) -> Result<Vec<Value>, String> {
        let acp = self.provider.is_acp();
        let supports_images = self
            .catalog
            .model_images()
            .unwrap_or(self.features.supports_images);
        if !images.is_empty() && !supports_images {
            return Err("当前 Agent 或模型未声明支持图片输入。".into());
        }
        if images.len() > 6 {
            return Err("每次最多发送 6 张图片。".into());
        }
        let mut blocks = vec![if acp {
            json!({"type":"text","text":text})
        } else {
            json!({"type":"text","text":text,"text_elements":[]})
        }];
        if let Some(skill) = self.features.command(&text).filter(|c| c.path.is_some()) {
            blocks.push(
                json!({"type":"skill","name":skill.name.trim_start_matches('$'),"path":skill.path}),
            );
        }
        if let Some(data) = audio {
            if !acp || !self.features.supports_audio {
                return Err("当前 Agent 未声明支持音频，请改用校内转写。".into());
            }
            crate::app::class_audio::decode_clip(&data)?;
            blocks.push(json!({"type":"audio","mimeType":"audio/wav","data":data}));
        }
        let mut bytes = 0;
        for image in images {
            if image.data.len() > 8 * 1024 * 1024 {
                return Err("单张图片不能超过 6 MB。".into());
            }
            let data = STANDARD.decode(&image.data).map_err(|_| "图片编码无效。")?;
            bytes += data.len();
            if bytes > 12 * 1024 * 1024 {
                return Err("图片总大小不能超过 12 MB。".into());
            }
            let mime = match image::guess_format(&data) {
                Ok(image::ImageFormat::Jpeg) => "image/jpeg",
                Ok(image::ImageFormat::Png) => "image/png",
                Ok(image::ImageFormat::WebP) => "image/webp",
                _ => return Err("仅支持 PNG、JPEG 或 WebP 图片。".into()),
            };
            if image.mime_type != mime {
                return Err("图片内容与类型不符。".into());
            }
            blocks.push(if acp {
                json!({"type":"image","data":image.data,"mimeType":mime})
            } else {
                json!({"type":"image","url":format!("data:{mime};base64,{}",image.data)})
            });
        }
        Ok(blocks)
    }

    pub(super) async fn discover(&mut self, cwd: &std::path::Path) {
        if self.provider == Provider::Codex {
            // Optional even with an otherwise compatible app-server. A late
            // response has its own request ID and cannot satisfy a later RPC.
            if let Ok(Ok(reply)) = time::timeout(
                Duration::from_secs(2),
                self.request("skills/list", json!({"cwds":[cwd]})),
            )
            .await
            {
                self.features.set_commands(
                    reply["data"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .flat_map(|entry| entry["skills"].as_array().into_iter().flatten()),
                    true,
                );
            }
            return;
        }
        for params in std::mem::take(&mut self.early_updates) {
            if params["sessionId"] == self.conversation {
                self.acp_metadata(&params["update"]);
            }
        }
        if !self.features.commands.is_empty() {
            return;
        }
        // Many ACP agents publish their commands immediately after session/new.
        // Only time-limit the cancellation-safe line read, never a reply write.
        let until = time::Instant::now() + Duration::from_millis(180);
        while let Ok(Ok(frame)) = time::timeout_at(until, Self::read(&mut self.agent.output)).await
        {
            if self.handle_client_request(&frame, None).await.is_err() {
                break;
            }
            self.update_metadata(&frame);
            if !self.features.commands.is_empty() {
                break;
            }
        }
    }

    fn acp_metadata(&mut self, update: &Value) -> bool {
        match update["sessionUpdate"].as_str() {
            Some("config_option_update") => self.catalog.read_acp(update),
            Some("current_mode_update") => {
                if let Some(mode) = update["currentModeId"].as_str() {
                    self.catalog.mode_selected(mode);
                }
            }
            Some("available_commands_update") => self.features.set_commands(
                update["availableCommands"].as_array().into_iter().flatten(),
                false,
            ),
            Some("usage_update") => {
                if let (Some(used), Some(size @ 1..)) =
                    (update["used"].as_u64(), update["size"].as_u64())
                {
                    self.features.usage = Some(Usage { used, size });
                }
            }
            _ => return false,
        }
        true
    }

    pub(super) fn update_metadata(&mut self, frame: &Value) -> bool {
        let params = &frame["params"];
        match frame["method"].as_str() {
            Some("session/update") if self.provider.is_acp() => {
                if self.conversation.is_empty() {
                    if self.early_updates.len() < 32
                        && matches!(
                            params["update"]["sessionUpdate"].as_str(),
                            Some(
                                "config_option_update"
                                    | "current_mode_update"
                                    | "available_commands_update"
                                    | "usage_update"
                            )
                        )
                    {
                        self.early_updates.push(params.clone());
                    }
                } else if params["sessionId"] == self.conversation {
                    return self.acp_metadata(&params["update"]);
                }
            }
            Some("thread/tokenUsage/updated")
                if self.provider == Provider::Codex && params["threadId"] == self.conversation =>
            {
                let usage = &params["tokenUsage"];
                if let (Some(used), Some(size @ 1..)) = (
                    usage["last"]["totalTokens"].as_u64(),
                    usage["modelContextWindow"].as_u64(),
                ) {
                    self.features.usage = Some(Usage { used, size });
                    return true;
                }
            }
            _ => {}
        }
        false
    }

    pub(super) async fn configure_extra(
        &mut self,
        id: String,
        value: String,
    ) -> Result<AgentDetails, String> {
        let (legacy, wire) = self
            .catalog
            .config_options
            .iter()
            .find(|option| option.id == id)
            .and_then(|option| option.selection(&value))
            .ok_or("当前 Agent 不支持该选项。")?;
        if legacy {
            self.request(
                "session/set_mode",
                json!({"sessionId":self.conversation,"modeId":value}),
            )
            .await?;
            self.catalog.mode_selected(&value);
        } else {
            let answer = self
                .request(
                    "session/set_config_option",
                    json!({"sessionId":self.conversation,"configId":id,"value":wire}),
                )
                .await?;
            self.catalog.read_acp(&answer);
        }
        Ok(self.details())
    }

    pub(super) async fn compact(&mut self) -> Result<(), String> {
        if !self.features.can_compact {
            return Err("该 Agent 未声明支持手动压缩。".into());
        }
        let id = self
            .send_request(
                "thread/compact/start",
                json!({"threadId":self.conversation}),
            )
            .await?;
        let mut started = None;
        loop {
            let frame = Self::read(&mut self.agent.output).await?;
            if self.handle_client_request(&frame, None).await? {
                continue;
            }
            if frame["id"] == id {
                self.result(frame)?;
                continue;
            }
            self.update_metadata(&frame);
            let params = &frame["params"];
            if params["threadId"] != self.conversation {
                continue;
            }
            let turn = &params["turn"];
            match frame["method"].as_str() {
                Some("turn/started") => started = turn["id"].as_str().map(str::to_owned),
                Some("turn/completed")
                    if started.as_ref().is_none_or(|v| turn["id"] == v.as_str()) =>
                {
                    return if turn["status"] == "completed" {
                        Ok(())
                    } else {
                        Err(self.sanitize(
                            turn["error"]["message"]
                                .as_str()
                                .unwrap_or("上下文压缩未完成。"),
                        ))
                    };
                }
                Some("error") if params["willRetry"] == false => {
                    return Err(self.sanitize(
                        params["error"]["message"]
                            .as_str()
                            .unwrap_or("上下文压缩失败。"),
                    ))
                }
                _ => {}
            }
        }
    }
}
