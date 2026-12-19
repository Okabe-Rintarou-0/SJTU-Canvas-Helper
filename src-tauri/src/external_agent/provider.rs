use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};
use tokio::process::Command;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Provider {
    #[serde(rename = "opencode")]
    OpenCode,
    Codex,
    GrokBuild,
    ClaudeCode,
    Dsh,
}

impl Provider {
    pub(super) const ALL: [Self; 5] = [
        Self::OpenCode,
        Self::Codex,
        Self::GrokBuild,
        Self::ClaudeCode,
        Self::Dsh,
    ];

    pub(crate) fn deserialize_config_list<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Vec<Self>, D::Error> {
        Ok(Vec::<serde_json::Value>::deserialize(deserializer)?
            .into_iter()
            .filter_map(|entry| Self::deserialize(entry).ok())
            .collect())
    }

    pub(super) fn is_acp(self) -> bool {
        self != Self::Codex
    }

    pub(super) fn requires_opt_in(self) -> bool {
        !matches!(self, Self::OpenCode | Self::Codex)
    }

    pub(super) async fn ensure_enabled(self) -> Result<(), String> {
        let config = crate::APP.get_config().await;
        if config.disabled_external_agents.contains(&self)
            || (self.requires_opt_in()
                && !config.enabled_additional_external_agents.contains(&self))
        {
            return Err(format!("请先在设置中启用 {}。", self.label()));
        }
        Ok(())
    }

    pub(super) fn label(self) -> &'static str {
        match self {
            Self::OpenCode => "OpenCode",
            Self::Codex => "Codex CLI",
            Self::GrokBuild => "Grok Build",
            Self::ClaudeCode => "Claude Code CLI",
            Self::Dsh => "DeepSeek Harness",
        }
    }

    fn executables(self) -> &'static [&'static str] {
        match self {
            Self::OpenCode => &["opencode"],
            Self::Codex => &["codex"],
            Self::GrokBuild => &["grok"],
            Self::ClaudeCode => &["claude-agent-acp"],
            Self::Dsh => &["dsh"],
        }
    }

    pub(super) fn executable(self) -> Option<PathBuf> {
        let path = std::env::var_os("PATH").unwrap_or_default();
        let mut directories: Vec<_> = std::env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .collect();
        if let Some(home) = dirs::home_dir() {
            directories.extend([home.join(".local/bin"), home.join(".opencode/bin")]);
        }
        #[cfg(windows)]
        if let Some(data) = dirs::data_dir() {
            directories.push(data.join("npm"));
        }
        #[cfg(target_os = "macos")]
        directories.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));

        #[cfg(windows)]
        let extensions = [".exe", ".cmd", ".bat"];
        #[cfg(not(windows))]
        let extensions = [""];
        for directory in directories {
            for executable in self.executables() {
                for extension in extensions {
                    let candidate = directory.join(format!("{executable}{extension}"));
                    if is_executable(&candidate) {
                        #[cfg(windows)]
                        if self == Self::OpenCode && extension == ".cmd" {
                            if let Some(native) = [
                                "node_modules/@opencode/cli/bin/opencode.exe",
                                "node_modules/opencode-ai/bin/opencode.exe",
                            ]
                            .into_iter()
                            .map(|path| directory.join(path))
                            .find(|path| is_executable(path))
                            {
                                return Some(native);
                            }
                        }
                        return Some(candidate);
                    }
                }
            }
        }
        None
    }

    pub(super) fn install_hint(self) -> String {
        let executables = self.executables().join(" / ");
        let executable_kind = if self == Self::ClaudeCode {
            "ACP 适配器"
        } else {
            "CLI"
        };
        format!(
            "未找到 {} 的{executable_kind}（{executables}）。请确认已安装且所在目录已加入应用启动环境的 PATH，然后重新打开应用。",
            self.label(),
        )
    }

    pub(super) fn command(self, executable: &Path) -> Command {
        let mut command = Command::new(executable);
        match self {
            Self::OpenCode => {
                // The --log-level values have different casing in OpenCode 1 and 2.
                command.args(["--print-logs", "acp"]);
            }
            Self::ClaudeCode => {
                command.arg("--hide-claude-auth");
            }
            Self::GrokBuild => {
                command.args(["--no-auto-update", "agent", "stdio"]);
            }
            Self::Dsh => {
                command.arg("acp");
            }
            Self::Codex => {
                command.args([
                    "app-server",
                    "--disable",
                    "plugins",
                    "--disable",
                    "hooks",
                    "--disable",
                    "apps",
                    "-c",
                    "web_search=\"disabled\"",
                ]);
            }
        }
        command
    }
}

pub(super) fn configure_claude(command: &mut Command, config_dir: &Path) -> Result<(), String> {
    let env = |name| std::env::var(name).unwrap_or_default();
    apply_claude_environment(command, config_dir, &env("ANTHROPIC_BASE_URL"),
        &env("ANTHROPIC_API_KEY"), &env("ANTHROPIC_AUTH_TOKEN"))
}

pub(super) fn apply_claude_environment(
    command: &mut Command,
    config_dir: &Path,
    base_url: &str,
    api_key: &str,
    auth_token: &str,
) -> Result<(), String> {
    const BASE_URL: &str = "ANTHROPIC_BASE_URL";
    const API_KEY: &str = "ANTHROPIC_API_KEY";
    const AUTH_TOKEN: &str = "ANTHROPIC_AUTH_TOKEN";
    const CONSOLE_URL: &str = "https://api.anthropic.com";

    let base_url = base_url.trim().trim_end_matches('/');
    let (base_url, credential_name, credential) = if base_url.is_empty() || base_url == CONSOLE_URL {
        (CONSOLE_URL, API_KEY, api_key.trim())
    } else {
        (base_url, AUTH_TOKEN, auth_token.trim())
    };
    let valid = if credential_name == API_KEY {
        credential.starts_with("sk-ant-api")
    } else {
        !credential.is_empty()
            && !credential.starts_with("sk-ant-")
            && reqwest::Url::parse(base_url).is_ok_and(|url| {
                url.scheme() == "https"
                    && url.host_str().is_some_and(|host| {
                        let host = host.trim_end_matches('.');
                        ["anthropic.com", "claude.ai", "claude.com"]
                            .into_iter()
                            .all(|domain| host != domain && !host.ends_with(&format!(".{domain}")))
                    })
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none()
            })
    };
    if !valid {
        return Err("请为 Claude Code CLI 设置 Claude Console 的 ANTHROPIC_API_KEY，或同时设置兼容服务的 HTTPS ANTHROPIC_BASE_URL 与 ANTHROPIC_AUTH_TOKEN。".to_owned());
    }

    crate::diagnostics::protect_secret(credential);
    for name in [
        API_KEY,
        AUTH_TOKEN,
        "ANTHROPIC_CUSTOM_HEADERS",
        "ANTHROPIC_PROFILE",
        "CLAUDE_AGENT_ACP_PROTOCOL",
        "CLAUDE_AGENT_LOGS",
        "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
        // The bundled CLI receives MCP credentials over stdin rather than in argv.
        "CLAUDE_CODE_EXECUTABLE",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_FOUNDRY",
        "CLAUDE_CODE_USE_VERTEX",
    ] {
        command.env_remove(name);
    }
    command
        .env(credential_name, credential)
        .env(BASE_URL, base_url)
        .env("CLAUDE_CONFIG_DIR", config_dir)
        .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
        .env("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB", "1")
        .env("ENABLE_TOOL_SEARCH", "false");
    Ok(())
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    metadata.is_file()
}
