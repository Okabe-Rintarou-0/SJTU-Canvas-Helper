//! Resume only from known locations below the authenticated account root.
//! A course label on a 3.x conversation was a grouping, never a CLI project.
use super::{Provider, Session};
use std::path::{Path, PathBuf};

pub(super) const WRONG_DIR: &str =
    "原生会话的工作目录不匹配。本地对话已保留，可从已有回复创建分支。";
pub(super) const NOT_FOUND: &str =
    "OpenCode 未找到原生会话。本地对话已保留，可从已有回复创建分支。";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Home {
    Project,
    Classic,
    ClassicOpenCode,
}

impl Home {
    pub(super) fn from_record(
        provider: Provider,
        record: &serde_json::Value,
    ) -> Result<Option<Self>, String> {
        if record["workspaceCourseId"].is_u64() {
            return Ok(Some(Self::Project));
        }
        match &record["nativeWorkspace"] {
            serde_json::Value::Null => Ok(None),
            value if value == "project" => Ok(Some(Self::Project)),
            value if value == "classic" => Ok(Some(Self::Classic)),
            value if value == "classicOpenCode" && provider == Provider::OpenCode => {
                Ok(Some(Self::ClassicOpenCode))
            }
            _ => Err("无法识别该会话的工作区版本，请更新应用。".into()),
        }
    }

    pub(super) fn writable_extensions(self) -> &'static [&'static str] {
        if self == Self::Project {
            super::NATIVE_EXTENSIONS
        } else {
            &[]
        }
    }

    pub(super) fn instructions(self) -> &'static str {
        match self {
            Self::Project => super::NATIVE_FILES,
            _ => "This is a resumed session in the original shared CLI working directory. Use workspace_files for all user files. The project files live outside the CLI directory. Never write directly in the CLI directory. Report saved paths as inline code relative to the workspace.",
        }
    }
}

fn classic_dir(account: &Path, provider: Provider) -> PathBuf {
    let base = account.join("workspace");
    match provider {
        Provider::ClaudeCode => base.join("Claude Code"),
        Provider::Dsh => base.join("DeepSeek Harness"),
        Provider::GrokBuild => base.join("Grok Build"),
        Provider::OpenCode | Provider::Codex => base,
    }
}

impl Session {
    pub(super) fn directory(&self, home: Home) -> PathBuf {
        match home {
            Home::Project => self.cwd.clone(),
            _ => classic_dir(&self.workspace, self.provider),
        }
    }

    pub(super) fn first_home(&self) -> Home {
        if self.native_session_id.is_none() {
            return Home::Project;
        }
        self.home.unwrap_or_else(|| {
            // Early Next builds did not write a marker either. A failed attempt
            // to reopen a classic conversation may already have created cwd.
            if !self.directory(Home::Classic).is_dir() && self.cwd.is_dir() {
                Home::Project
            } else {
                Home::Classic
            }
        })
    }

    pub(super) fn has_legacy_database(&self) -> bool {
        self.provider == Provider::OpenCode && self.workspace.join("opencode/opencode.db").is_file()
    }

    pub(super) fn retry_home(&self, current: Home, error: &str) -> Option<Home> {
        if self.native_session_id.is_none() || current != Home::Classic {
            return None;
        }
        if error == NOT_FOUND && self.has_legacy_database() {
            return Some(Home::ClassicOpenCode);
        }
        if error == WRONG_DIR && self.home.is_none() && self.cwd.is_dir() {
            return Some(Home::Project);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn course_labels_and_native_projects_are_distinct() {
        let account = Path::new("account");
        let legacy = json!({"courseId": 42, "nativeSessionId": "original"});
        assert_eq!(
            Home::from_record(Provider::OpenCode, &legacy).unwrap(),
            None
        );
        for (provider, location) in [
            (Provider::OpenCode, "workspace"),
            (Provider::Codex, "workspace"),
            (Provider::Dsh, "workspace/DeepSeek Harness"),
            (Provider::ClaudeCode, "workspace/Claude Code"),
            (Provider::GrokBuild, "workspace/Grok Build"),
        ] {
            assert_eq!(classic_dir(account, provider), account.join(location));
            for record in [
                json!({"workspaceCourseId": 42}),
                json!({"nativeWorkspace": "project"}),
            ] {
                assert_eq!(
                    Home::from_record(provider, &record).unwrap(),
                    Some(Home::Project)
                );
            }
        }
        assert!(
            Home::from_record(Provider::Codex, &json!({"nativeWorkspace":"../other"})).is_err()
        );
    }
}
