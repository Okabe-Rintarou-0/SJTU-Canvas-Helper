//! Translate only provider-issued RPC requests into permission cards. Never
//! interpret assistant text, tool result text or an ask_user form as approval.
use std::collections::HashMap;

use futures::{future::BoxFuture, stream::FuturesUnordered, FutureExt, StreamExt};
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tokio_util::sync::CancellationToken;

use super::Event;
use crate::canvas_agent::interaction::Interactions;

struct Request {
    message: String,
    once: Option<Value>,
    session: Option<Value>,
    decline: Value,
    cancel: Value,
}

impl Request {
    fn acp(params: &Value) -> Self {
        let cancelled = json!({"outcome":{"outcome":"cancelled"}});
        let mut req = Self {
            message: String::new(),
            once: None,
            session: None,
            decline: cancelled.clone(),
            cancel: cancelled,
        };
        let call = &params["toolCall"];
        let Some(tool) = call["title"].as_str().filter(|t| !t.trim().is_empty()) else {
            return req;
        };
        // Some agents use a human-readable title, others send only a tool
        // name. Do not authorize opaque calls or accept duplicate option IDs.
        let input = &call["rawInput"];
        if call["toolCallId"].as_str().is_none_or(|s| s.is_empty())
            || (call["kind"] == "execute"
                && input["command"]
                    .as_str()
                    .is_none_or(|s| s.trim().is_empty()))
            || (!input.as_object().is_some_and(|obj| !obj.is_empty())
                && !call["content"].as_array().is_some_and(|c| !c.is_empty())
                && !call["locations"].as_array().is_some_and(|c| !c.is_empty()))
        {
            return req;
        }
        let Some(options) = params["options"].as_array() else {
            return req;
        };
        req.message = format!("请求执行 · {tool}");
        for field in ["rawInput", "locations", "content"] {
            if !call[field].is_null() {
                req.message.push_str(&format!("\n{:#}", call[field]));
            }
        }
        for option in options {
            let Some(id) = option["optionId"].as_str().filter(|s| !s.is_empty()) else {
                continue;
            };
            if options.iter().filter(|x| x["optionId"] == id).count() != 1 {
                continue;
            }
            let selected = json!({"outcome":{"outcome":"selected","optionId":id}});
            match option["kind"].as_str() {
                Some("allow_once") => req.once = Some(selected),
                Some("allow_always") => {
                    // ACP allows persistent decisions. Never label these session-only.
                    if let Some(name) = option["name"].as_str() {
                        req.message.push_str(&format!("\n记住选择的范围 · {name}"));
                    }
                    req.session = Some(selected)
                }
                Some("reject_once") => req.decline = selected,
                _ => (),
            }
        }
        req
    }

    fn codex(method: &str, params: &Value, changes: Option<&Value>) -> Option<Self> {
        let mut request = Self {
            message: String::new(),
            once: Some(json!({"decision":"accept"})),
            session: None,
            decline: json!({"decision":"decline"}),
            cancel: json!({"decision":"cancel"}),
        };
        match method {
            "item/commandExecution/requestApproval" => {
                request.message = match params["command"].as_str().filter(|s| !s.trim().is_empty())
                {
                    Some(cmd) => format!("运行命令\n{cmd}"),
                    None if params["networkApprovalContext"].is_object() => "请求联网".into(),
                    None => {
                        request.once = None;
                        return Some(request);
                    }
                };
                // Do not offer persistent execution/network policy amendments.
                if let Some(decisions) = params["availableDecisions"].as_array() {
                    let offered = |key: &str| decisions.iter().any(|value| value == key);
                    if !offered("accept") {
                        request.once = None;
                    }
                    if offered("acceptForSession") {
                        request.session = Some(json!({"decision":"acceptForSession"}));
                    }
                    if !offered("decline") {
                        request.decline = request.cancel.clone();
                    }
                }
                for (key, label) in [
                    ("networkApprovalContext", "网络访问"),
                    ("additionalPermissions", "附加权限"),
                ] {
                    if !params[key].is_null() {
                        request
                            .message
                            .push_str(&format!("\n{label}\n{:#}", params[key]));
                    }
                }
            }
            "item/fileChange/requestApproval" => {
                request.message = "修改文件".into();
                if let Some(root) = params["grantRoot"].as_str() {
                    request.message.push_str(&format!("\n授权目录 · {root}"));
                }
                if let Some(changes) =
                    changes.filter(|c| c.as_array().is_some_and(|a| !a.is_empty()))
                {
                    request.message.push_str(&format!("\n{changes:#}"));
                } else if !params["grantRoot"].is_string() {
                    request.once = None;
                    return Some(request);
                }
                request.session = Some(json!({"decision":"acceptForSession"}));
            }
            "item/permissions/requestApproval" => {
                let profile = &params["permissions"];
                request.message = format!("申请附加权限\n{profile:#}");
                request.decline = json!({"permissions":{},"scope":"turn"});
                request.cancel = request.decline.clone();
                request.once = profile
                    .is_object()
                    .then(|| json!({"permissions":profile,"scope":"turn"}));
                request.session = profile
                    .is_object()
                    .then(|| json!({"permissions":profile,"scope":"session"}));
            }
            _ => return None,
        }
        for (key, label) in [("cwd", "工作目录"), ("reason", "原因")] {
            if let Some(text) = params[key].as_str() {
                request.message.push_str(&format!("\n{label} · {text}"));
            }
        }
        Some(request)
    }

    async fn ask(self, interactions: Interactions) -> Value {
        let mut choices = Vec::new();
        if let Some(value) = self.session.as_ref() {
            choices.push(
                json!({"const":"session","title": if value.get("outcome").is_some() {
                "允许并记住"
            } else { "本会话允许" }}),
            );
        }
        if let Some(value) = self.once.as_ref() {
            choices.push(json!({"const":"once","title": if value["scope"] == "turn" {
                "本轮允许"
            } else { "允许本次" }}));
        }
        if choices.is_empty() {
            return self.cancel;
        }
        let Ok(response) = interactions
            .approve_native(&self.message, json!(choices))
            .await
        else {
            return self.cancel;
        };
        match response["action"].as_str() {
            Some("accept") if !interactions.is_cancelled() => {
                match response["content"]["decision"].as_str() {
                    Some("once") => self.once.unwrap_or(self.cancel),
                    Some("session") => self.session.unwrap_or(self.cancel),
                    _ => self.cancel,
                }
            }
            Some("decline") => self.decline,
            _ => self.cancel,
        }
    }
}

/// An approval may remain open while a sibling tool or child agent is
/// streaming. Dropping the turn also drops all its pending UI requests.
#[derive(Default)]
pub(super) struct Pending {
    cwd: String,
    tasks: FuturesUnordered<BoxFuture<'static, Option<Value>>>,
    active: HashMap<String, CancellationToken>,
    changes: HashMap<String, Value>,
}

impl Pending {
    pub(super) fn new(path: &std::path::Path) -> Self {
        Self {
            cwd: path.display().to_string(),
            ..Default::default()
        }
    }

    pub(super) fn waiting(&self) -> bool {
        !self.tasks.is_empty()
    }

    pub(super) async fn next(&mut self) -> Option<Value> {
        let reply = self.tasks.next().await.flatten()?;
        self.active.remove(&reply["id"].to_string());
        Some(reply)
    }

    #[expect(clippy::too_many_arguments, reason = "Keep the permission frame scoped to the active turn and its cancellation token")]
    pub(super) fn handle(
        &mut self,
        frame: &Value,
        conversation: &str,
        acp: bool,
        turn: Option<&str>,
        events: &Channel<Event>,
        stop: &CancellationToken,
        token: &str,
    ) -> bool {
        let params = &frame["params"];
        let Some(method) = frame["method"].as_str() else {
            return false;
        };
        let Some(id) = frame.get("id") else {
            if !acp && params["threadId"] == conversation {
                if method == "serverRequest/resolved" {
                    if let Some(cancel) = self.active.remove(&params["requestId"].to_string()) {
                        cancel.cancel();
                    }
                } else if let Some(key) = params["item"]["id"].as_str() {
                    if method == "item/started" && params["item"]["type"] == "fileChange" {
                        self.changes
                            .insert(key.to_owned(), params["item"]["changes"].clone());
                    } else if method == "item/completed" {
                        self.changes.remove(key);
                    }
                }
            }
            return false;
        };
        let (mut request, valid) = if acp && method == "session/request_permission" {
            (Request::acp(params), params["sessionId"] == conversation)
        } else if !acp {
            let Some(request) = Request::codex(
                method,
                params,
                params["itemId"]
                    .as_str()
                    .and_then(|key| self.changes.get(key)),
            ) else {
                return false;
            };
            (
                request,
                params["threadId"] == conversation
                    && turn.is_some()
                    && params["turnId"].as_str() == turn
                    && params["itemId"].is_string(),
            )
        } else {
            return false;
        };
        if !params["cwd"].is_string() && !self.cwd.is_empty() {
            request
                .message
                .push_str(&format!("\n项目目录 · {}", self.cwd));
        }
        let key = id.to_string();
        if self.active.contains_key(&key) {
            return true;
        }
        let resolved = CancellationToken::new();
        let allowed = valid
            && !request.message.contains(token)
            && self.active.len() < 4
            && !stop.is_cancelled();
        self.active.insert(key, resolved.clone());
        let interactions = Interactions::new(events.clone(), stop.clone());
        let id = id.clone();
        self.tasks.push(
            async move {
                let result = if allowed {
                    tokio::select! {
                        biased;
                        _ = resolved.cancelled() => return None,
                        result = request.ask(interactions) => result,
                    }
                } else {
                    request.cancel
                };
                Some(json!({"id":id, "result":result}))
            }
            .boxed(),
        );
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn native_permission_requires_explicit_offered_decision_and_matching_session() {
        let frame = json!({"id":"r","method":"session/request_permission","params":{
            "sessionId":"active","toolCall":{"toolCallId":"1","title":"Run","kind":"execute","rawInput":{"command":"echo hello"}},
            "options":[{"kind":"allow_once","optionId":"one-shot"},{"kind":"reject_once","optionId":"no"}]
        }});
        let events = Channel::new(move |body| {
            let event: Value = body.deserialize().unwrap();
            if event["approval"] == true {
                let id = event["id"].as_str().unwrap();
                let answer = |s: &str| {
                    crate::canvas_agent::interaction::resolve_agent_interaction(
                        id.into(),
                        "accept".into(),
                        Some(json!({"decision":s})),
                    )
                };
                assert!(answer("session").is_err());
                answer("once").unwrap();
            }
            Ok(())
        });
        let stop = CancellationToken::new();
        let mut pending = Pending::default();
        for (scope, secret, result) in [
            (
                "active",
                "private",
                json!({"outcome":"selected","optionId":"one-shot"}),
            ),
            ("other", "private", json!({"outcome":"cancelled"})),
            ("active", "hello", json!({"outcome":"cancelled"})),
        ] {
            assert!(pending.handle(&frame, scope, true, None, &events, &stop, secret));
            assert_eq!(pending.next().await.unwrap()["result"]["outcome"], result);
        }
        let profile = json!({"permissions":{"network":{"enabled":true}}});
        let req = Request::codex("item/permissions/requestApproval", &profile, None).unwrap();
        assert_eq!(req.once.unwrap()["scope"], "turn");
        assert_eq!(req.cancel, json!({"permissions":{},"scope":"turn"}));
    }
}
