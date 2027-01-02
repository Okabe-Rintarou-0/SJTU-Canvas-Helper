//! User-visible summaries of native operations. Keep unredacted command
//! output in memory only while streaming, with hard per-item limits.
use super::progress::TurnProgress;
use crate::canvas_agent::activity::{ToolActivity, ToolStatus};
use serde_json::Value;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

const LIMIT: usize = 12 * 1024;
const MAX_DETAIL: usize = 256 * 1024;

#[derive(Default)]
pub(super) struct Execution {
    streams: HashMap<String, Output>,
    total: usize,
    completed_paths: Vec<String>,
}
#[derive(Default)]
struct Output {
    command: String,
    paths: Vec<String>,
    body: String,
    last: Option<Instant>,
}

fn clipped(text: &str, limit: usize) -> &str {
    let mut end = text.len().min(limit);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn append(buf: &mut String, text: &str) {
    buf.push_str(clipped(text, LIMIT.saturating_sub(buf.len())));
}

impl Execution {
    pub(super) fn drain_paths(&mut self, project: &std::path::Path, files: &mut Vec<String>) {
        let root = project.join("files");
        for raw in self.completed_paths.drain(..) {
            let path = std::path::Path::new(&raw);
            let Ok(relative) = path.strip_prefix(&root).or_else(|_| path.strip_prefix("files")) else { continue };
            if relative.components().any(|c| !matches!(c, std::path::Component::Normal(_))) { continue; }
            let name = relative.to_string_lossy().replace('\\', "/");
            if !name.is_empty() && !files.contains(&name) && files.len() < 512 {
                files.push(name);
            }
        }
    }

    pub(super) fn codex(
        &mut self,
        method: &str,
        params: &Value,
        progress: &mut TurnProgress<'_>,
        sanitize: impl Fn(&str) -> String,
    ) {
        let item = &params["item"];
        let delta = method == "item/commandExecution/outputDelta";
        let Some(call) = (if delta {
            params["itemId"].as_str()
        } else {
            item["id"].as_str()
        }) else {
            return;
        };
        let id = format!("codex-exec-{call}");
        if delta {
            let Some(out) = self.streams.get_mut(&id) else {
                return;
            };
            let Some(chunk) = params["delta"].as_str() else {
                return;
            };
            if out.body.len() >= LIMIT || self.total >= MAX_DETAIL {
                return;
            }
            append(&mut out.body, chunk);
            if !chunk.contains('\n')
                || out
                    .last
                    .is_some_and(|last| last.elapsed() < Duration::from_millis(150))
            {
                return;
            }
            out.last = Some(Instant::now());
            let Some(mut tool) = progress.lookup(&id) else {
                return;
            };
            let complete = out.body.rsplit_once('\n').map_or("", |v| v.0);
            tool.detail = Some(sanitize(&format!("{}\n{}", out.command, complete)));
            progress.record_tool(tool);
            return;
        }
        if !matches!(method, "item/started" | "item/completed") {
            return;
        }
        let kind = match item["type"].as_str() {
            Some("commandExecution") => "native_command",
            Some("fileChange") => "native_edit",
            Some("webSearch") => "native_web_search",
            _ => return,
        };
        let mut tool = progress
            .lookup(&id)
            .unwrap_or_else(|| ToolActivity::start(kind, None));
        tool.id = id.clone();
        let mut out = self.streams.remove(&id).unwrap_or_default();
        if kind == "native_edit" {
            for change in item["changes"].as_array().into_iter().flatten().take(512) {
                for path in [change["path"].as_str(), change.pointer("/kind/move_path").and_then(Value::as_str),
                    change.pointer("/kind/movePath").and_then(Value::as_str)].into_iter().flatten() {
                    if path.len() <= 4096 { out.paths.push(path.to_owned()); }
                }
            }
        }
        if self.total < MAX_DETAIL {
            if let Some(command) = item["command"].as_str().or_else(|| item["query"].as_str()) {
                out.command = clipped(command, 4096).to_owned();
            }
            if let Some(output) = item["aggregatedOutput"].as_str().filter(|s| !s.is_empty()) {
                out.body = clipped(output, LIMIT).to_owned();
            }
            if let Some(changes) = item["changes"].as_array().filter(|v| !v.is_empty()) {
                out.body.clear();
                for change in changes.iter().take(32) {
                    let path = change["path"].as_str().unwrap_or_default();
                    append(&mut out.body, clipped(path, 1024));
                    append(&mut out.body, "\n");
                    append(&mut out.body, change["diff"].as_str().unwrap_or_default());
                    append(&mut out.body, "\n");
                }
            }
            if let Some(code) = item["exitCode"].as_i64() {
                append(&mut out.body, &format!("\n退出码 {code}"));
            }
        }
        self.publish(
            out,
            tool,
            progress,
            if method == "item/completed" {
                Some(!matches!(
                    item["status"].as_str(),
                    Some("failed" | "declined" | "cancelled" | "interrupted")
                ))
            } else {
                None
            },
            sanitize,
        );
    }

    pub(super) fn acp(
        &mut self,
        update: &Value,
        progress: &mut TurnProgress<'_>,
        sanitize: impl Fn(&str) -> String,
    ) {
        let Some(call) = update["toolCallId"].as_str() else {
            return;
        };
        let id = format!("acp-file-{call}");
        let input = &update["rawInput"];
        let name = update["name"]
            .as_str()
            .or_else(|| update["title"].as_str())
            .unwrap_or("");
        let mut tool = if let Some(old) = progress.lookup(&id) {
            old
        } else {
            let mode = match (update["kind"].as_str(), name.split_whitespace().next()) {
                (Some("execute"), _)
                | (_, Some("Bash" | "bash" | "pwsh" | "shell" | "PowerShell")) => "native_command",
                (Some("search"), _) | (_, Some("Glob" | "glob" | "Grep" | "grep")) => {
                    "native_search"
                }
                (Some("read"), _) | (_, Some("Read" | "read")) => "native_read",
                (Some("edit" | "delete" | "move"), _)
                | (_, Some("Write" | "write" | "Edit" | "edit" | "apply_patch")) => "native_edit",
                _ => return,
            };
            // MCP operations are reported by the server itself.
            if name.contains("sjtu_canvas") || name.starts_with("mcp__") {
                return;
            }
            ToolActivity::start(mode, None)
        };
        if tool.status != ToolStatus::Running {
            return;
        }
        tool.id = id.clone();
        let mut out = self.streams.remove(&id).unwrap_or_default();
        if tool.name == "native_edit" {
            let diffs = update["content"].as_array().into_iter().flatten()
                .filter(|entry| entry["type"] == "diff").filter_map(|entry| entry["path"].as_str());
            let locations = update["locations"].as_array().into_iter().flatten().filter_map(|entry| entry["path"].as_str());
            for path in diffs.chain(locations).chain(["file_path", "path", "filePath"].into_iter().filter_map(|k| input[k].as_str())) {
                if out.paths.len() < 512 && path.len() <= 4096 { out.paths.push(path.to_owned()); }
            }
        }
        if self.total < MAX_DETAIL {
            if let Some(value) = ["command", "file_path", "path", "filePath", "pattern"]
                .into_iter()
                .find_map(|k| input[k].as_str())
            {
                out.command = clipped(value, 4096).to_owned();
            }
            let mut changed = false;
            for content in update["content"].as_array().into_iter().flatten().take(32) {
                if content["type"] == "diff" {
                    if !changed {
                        out.body.clear();
                        changed = true;
                    }
                    append(&mut out.body, content["path"].as_str().unwrap_or_default());
                    append(&mut out.body, "\n");
                    for (key, mark) in [("oldText", "- "), ("newText", "+ ")] {
                        for line in content[key].as_str().unwrap_or_default().lines() {
                            append(&mut out.body, mark);
                            append(&mut out.body, line);
                            append(&mut out.body, "\n");
                            if out.body.len() >= LIMIT {
                                break;
                            }
                        }
                    }
                } else if tool.name == "native_command" && content["type"] == "content" {
                    if let Some(text) = content["content"]["text"].as_str() {
                        if !changed {
                            out.body.clear();
                            changed = true;
                        }
                        append(&mut out.body, text);
                    }
                }
            }
            if !changed && tool.name == "native_command" {
                let raw = &update["rawOutput"];
                if let Some(text) = raw
                    .as_str()
                    .or_else(|| raw["output"].as_str())
                    .or_else(|| raw["stdout"].as_str())
                {
                    out.body = clipped(text, LIMIT).to_owned();
                }
            }
        }
        let done = match update["status"].as_str() {
            Some("completed") => Some(true),
            Some("failed" | "cancelled") => Some(false),
            _ => None,
        };
        if done.is_none()
            && out
                .last
                .is_some_and(|last| last.elapsed() < Duration::from_millis(150))
        {
            self.streams.insert(id, out);
            return;
        }
        self.publish(out, tool, progress, done, sanitize);
    }

    fn publish(
        &mut self,
        mut out: Output,
        mut tool: ToolActivity,
        progress: &mut TurnProgress<'_>,
        done: Option<bool>,
        sanitize: impl Fn(&str) -> String,
    ) {
        if self.total < MAX_DETAIL && !(out.command.is_empty() && out.body.is_empty()) {
            let mut detail = sanitize(format!("{}\n{}", out.command, out.body).trim());
            if out.body.len() >= LIMIT || out.command.len() >= 4096 {
                detail.push_str("\n… 已截断");
            }
            tool.detail = Some(detail);
        }
        if let Some(ok) = done {
            if ok { self.completed_paths.extend(out.paths); }
            self.total += tool.detail.as_ref().map_or(0, String::len);
            tool = tool.finish(None, (!ok).then_some("原生操作失败或被拒绝"));
        } else if self.streams.len() < 64 && self.total < MAX_DETAIL {
            out.last = Some(Instant::now());
            self.streams.insert(tool.id.clone(), out);
        }
        progress.record_tool(tool);
    }
}
