use serde_json::Value;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::ChildStderr,
    sync::mpsc,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Problem {
    FreeQuota,
    Quota,
    Authentication,
    RateLimit,
    Network,
    Unavailable,
    Context,
    Unknown,
}

impl Problem {
    fn from_http_status(status: u64) -> Option<Self> {
        match status {
            401 | 403 => Some(Self::Authentication),
            408 => Some(Self::Network),
            429 => Some(Self::RateLimit),
            500..=599 => Some(Self::Unavailable),
            _ => None,
        }
    }

    fn from_provider_text(text: &str) -> Option<Self> {
        let text = text.to_ascii_lowercase();
        let includes = |terms: &[&str]| terms.iter().any(|term| text.contains(term));
        if includes(&["free usage limit reached", "freeusagelimiterror"]) {
            Some(Self::FreeQuota)
        } else if includes(&["insufficient_quota", "gousagelimiterror", "quota exceeded"]) {
            Some(Self::Quota)
        } else if includes(&[
            "invalid_api_key",
            "invalid api key",
            "unauthorized",
            "authentication failed",
        ]) {
            Some(Self::Authentication)
        } else if includes(&["rate limit", "rate_limit", "too many requests"]) {
            Some(Self::RateLimit)
        } else if includes(&[
            "context_length_exceeded",
            "context window exceeded",
            "context overflow",
        ]) {
            Some(Self::Context)
        } else if includes(&[
            "econnreset",
            "econnrefused",
            "enotfound",
            "etimedout",
            "fetch failed",
            "timed out",
            "socket connection was closed",
        ]) {
            Some(Self::Network)
        } else if includes(&[
            "service unavailable",
            "internal server error",
            "server is overloaded",
            "bad gateway",
        ]) {
            Some(Self::Unavailable)
        } else {
            None
        }
    }

    pub(super) fn opencode(error: &Value) -> Option<Self> {
        match error["type"].as_str().or_else(|| error["name"].as_str()) {
            Some("provider.free-limit" | "FreeUsageLimitError") => Some(Self::FreeQuota),
            Some("GoUsageLimitError") => Some(Self::Quota),
            Some("ContextOverflowError") => Some(Self::Context),
            _ if error["code"] == -32000 => Some(Self::Authentication),
            _ => error["message"]
                .as_str()
                .and_then(Self::from_provider_text)
                .or_else(|| error["status"].as_u64().and_then(Self::from_http_status))
                .or_else(|| (error["type"] == "provider.rate-limit").then_some(Self::RateLimit)),
        }
    }

    pub(super) fn codex(error: &Value) -> Option<Self> {
        let info = &error["codexErrorInfo"];
        match info.as_str() {
            Some("unauthorized") => Some(Self::Authentication),
            Some(
                "usageLimitExceeded"
                | "apiKeySpendLimitExceeded"
                | "projectSpendLimitExceeded"
                | "organizationSpendLimitExceeded",
            ) => Some(Self::Quota),
            Some("contextWindowExceeded") => Some(Self::Context),
            Some("rateLimitExceeded") => Some(Self::RateLimit),
            Some("serverOverloaded" | "flexUnavailable" | "internalServerError") => {
                Some(Self::Unavailable)
            }
            _ => [
                "httpConnectionFailed",
                "responseStreamConnectionFailed",
                "responseStreamDisconnected",
                "responseTooManyFailedAttempts",
            ]
            .into_iter()
            .find_map(|kind| info.get(kind))
            .map(|connection| {
                connection["httpStatusCode"]
                    .as_u64()
                    .and_then(Self::from_http_status)
                    .unwrap_or(Self::Network)
            }),
        }
    }

    pub(super) fn needs_user_action(self) -> bool {
        matches!(self, Self::FreeQuota | Self::Quota | Self::Authentication)
    }

    pub(super) fn label(self) -> &'static str {
        match self {
            Self::FreeQuota => "OpenCode Zen 免费模型已达到用量限制",
            Self::Quota => "模型账户已达到用量限制",
            Self::Authentication => "模型服务拒绝了鉴权",
            Self::RateLimit => "模型服务暂时限流",
            Self::Network => "模型连接中断或超时",
            Self::Unavailable => "模型服务暂时不可用",
            Self::Context => "会话内容超过模型的上下文限制",
            Self::Unknown => "模型请求出错",
        }
    }

    pub(super) fn message(self) -> String {
        let action = match self {
            Self::FreeQuota | Self::Quota => "请在当前会话更换模型后重试。",
            Self::Authentication => "请检查 CLI 登录、API 密钥或模型访问权限后重试。",
            Self::Network => "请检查网络连接后在原会话重试。",
            Self::Context => "可以换用支持更长上下文的模型，或新建会话。",
            _ => "可以在原会话重试。",
        };
        format!("{}。{action}", self.label())
    }
}

pub(super) struct OpenCodeDiagnostic {
    pub(super) session_id: String,
    pub(super) problem: Problem,
}

pub(super) fn opencode_session_missing(error: &Value) -> bool {
    error["code"] == -32602
        && error["message"]
            .as_str()
            .is_some_and(|message| message.starts_with("Invalid params: session not found:"))
}

fn stream_error(line: &str) -> Option<OpenCodeDiagnostic> {
    // Older OpenCode ACP versions don't emit retry notifications. Only consume the CLI's
    // own model stream diagnostics for the matching session, and never forward log text.
    let (fields, error) = line
        .split_once(" error.")
        .or_else(|| line.split_once(" error="))?;
    if !fields.contains(" message=\"stream error\" ") {
        return None;
    }
    let mut fields = fields.split_ascii_whitespace();
    if !fields.clone().any(|field| field == "level=ERROR") {
        return None;
    }
    let problem = Problem::from_provider_text(error).unwrap_or(Problem::Unknown);
    if problem == Problem::FreeQuota && !fields.clone().any(|field| field == "providerID=opencode")
    {
        return None;
    }
    let session_id = fields.find_map(|field| field.strip_prefix("session.id="))?;
    Some(OpenCodeDiagnostic {
        session_id: session_id.to_owned(),
        problem,
    })
}

pub(super) fn watch_opencode(stderr: Option<ChildStderr>) -> mpsc::Receiver<OpenCodeDiagnostic> {
    let (send, receive) = mpsc::channel(8);
    if let Some(stderr) = stderr {
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some(error) = stream_error(&line) {
                    let _ = send.try_send(error);
                }
            }
        });
    }
    receive
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_legacy_stream_errors_for_the_reported_session() {
        let line = "timestamp=2026-11-20T07:02:13.807Z level=ERROR run=example message=\"stream error\" providerID=opencode modelID=deepseek-v4.1-flash-free session.id=ses_example small=false agent=build mode=primary error.error=\"AI_APICallError: Free usage limit reached.\"";
        let error = stream_error(line).unwrap();
        assert_eq!(error.session_id, "ses_example");
        assert_eq!(error.problem, Problem::FreeQuota);
        assert!(error.problem.needs_user_action());
        assert!(stream_error(&line.replace("providerID=opencode", "providerID=other")).is_none());
        let error =
            stream_error(&line.replace("Free usage limit reached", "fetch failed: ECONNRESET"))
                .unwrap();
        assert_eq!(error.problem, Problem::Network);
        assert!(!error.problem.needs_user_action());
    }

    #[test]
    fn reads_structured_errors_from_both_protocols() {
        assert!(opencode_session_missing(&json!({"code": -32602, "message": "Invalid params: session not found: ses_legacy"})));
        assert!(!opencode_session_missing(&json!({"code": -32602, "message": "Invalid params: cwd does not match the session"})));
        assert_eq!(
            Problem::opencode(&json!({"code": -32000, "message": "Authentication required"})),
            Some(Problem::Authentication)
        );
        assert_eq!(
            Problem::opencode(&json!({"type": "provider.rate-limit", "status": 429})),
            Some(Problem::RateLimit)
        );
        assert_eq!(
            Problem::codex(
                &json!({"codexErrorInfo": {"httpConnectionFailed": {"httpStatusCode": 503}}})
            ),
            Some(Problem::Unavailable)
        );
        assert_eq!(
            Problem::codex(&json!({"codexErrorInfo": "contextWindowExceeded"})),
            Some(Problem::Context)
        );
    }
}
