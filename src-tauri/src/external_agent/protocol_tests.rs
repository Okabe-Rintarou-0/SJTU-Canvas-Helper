use super::*;
use std::{
    io::{BufRead, Write},
    sync::Mutex as StdMutex,
};

const FIXTURE: &str = "SJTU_CANVAS_AGENT_TEST_PEER";
const CONVERSATION: &str = "example-conversation";

// Run the same test executable as a scripted CLI so CI covers the real stdio
// transport without installing any CLI or loading a user's credentials.
#[test]
fn rpc_peer() {
    let Ok(scenario) = std::env::var(FIXTURE) else {
        return;
    };
    let mut peer = Peer {
        input: std::io::stdin().lock(),
        output: std::io::stdout().lock(),
    };
    match scenario.as_str() {
        "acp-new" => peer.acp_turns(),
        "acp-resume" => peer.acp_resume(),
        "acp-mcp" => peer.acp_mcp(),
        "claude-new" => peer.claude(),
        "dsh-resume" => peer.dsh_resume(),
        "codex-new" => peer.codex(false),
        "codex-resume" => peer.codex(true),
        "codex-wrong-directory" => peer.codex(true),
        _ => panic!("Unknown protocol fixture"),
    }
}

struct Peer<R, W> {
    input: R,
    output: W,
}

impl<R: BufRead, W: Write> Peer<R, W> {
    fn receive(&mut self) -> Value {
        let mut line = String::new();
        assert_ne!(
            self.input.read_line(&mut line).unwrap(),
            0,
            "Application closed stdin"
        );
        serde_json::from_str(&line).expect("A JSON message on stdin")
    }

    fn expect(&mut self, method: &str) -> Value {
        let message = self.receive();
        assert_eq!(message["method"], method, "{message}");
        message
    }

    fn send(&mut self, message: Value) {
        writeln!(self.output, "\n{message}").unwrap();
        self.output.flush().unwrap();
    }

    fn result(&mut self, request: &Value, result: Value) {
        self.send(json!({"jsonrpc": "2.0", "id": request["id"], "result": result}));
    }

    fn error(&mut self, request: &Value, message: &str) {
        self.send(json!({"id": request["id"], "error": {"code": -32601, "message": message}}));
    }

    fn acp_initialization(&mut self) {
        let request = self.expect("initialize");
        assert_eq!(request["jsonrpc"], "2.0");
        assert_eq!(request["params"]["protocolVersion"], 1);
        self.send(json!({"id": "unrelated", "result": null}));
        self.send(json!({"id": "unsupported", "method": "client/unrecognized"}));
        let response = self.receive();
        assert_eq!(response["id"], "unsupported");
        assert_eq!(response["error"]["code"], -32601);
        self.result(
            &request,
            json!({
                "protocolVersion": 1, "agentInfo": {"version": "2.0.0"},
                "agentCapabilities": {"mcpCapabilities": {"http": true}}
            }),
        );
    }

    fn acp_update(&mut self, update: Value) {
        self.send(json!({"method": "session/update", "params": {"sessionId": CONVERSATION, "update": update}}));
    }

    fn acp_text(&mut self, kind: &str, text: &str) {
        self.acp_update(json!({"sessionUpdate": kind, "content": {"type": "text", "text": text}}));
    }

    fn acp_turns(&mut self) {
        self.acp_initialization();
        let session = self.expect("session/new");
        let mcp = &session["params"]["mcpServers"][0];
        assert_eq!(mcp["name"], "sjtu_canvas");
        assert_eq!(mcp["type"], "http");
        assert!(mcp["url"]
            .as_str()
            .unwrap()
            .starts_with("http://127.0.0.1:"));
        let token = mcp["headers"][0]["value"]
            .as_str()
            .unwrap()
            .strip_prefix("Bearer ")
            .unwrap();
        self.result(
            &session,
            json!({"sessionId": CONVERSATION, "configOptions": acp_options("low")}),
        );
        let option = self.expect("session/set_config_option");
        assert_eq!(option["params"]["configId"], "thought_level");
        assert_eq!(option["params"]["value"], "high");
        self.result(&option, json!({"configOptions": acp_options("high")}));
        let prompt = self.expect("session/prompt");
        assert_eq!(prompt["params"]["sessionId"], CONVERSATION);
        assert!(prompt["params"]["prompt"][0]["text"]
            .as_str()
            .unwrap()
            .ends_with("Read the example"));
        self.acp_update(json!({"sessionUpdate": "plan", "entries": [{"content": "Read sources", "status": "in_progress"}]}));
        self.acp_text("agent_thought_chunk", "Compare");
        self.acp_text("agent_thought_chunk", " the examples");
        self.acp_update(
            json!({"_meta": {"opencode/retry": {"error": {"message": "temporary unavailable"}}}}),
        );
        self.acp_update(json!({"_meta": {"opencode/retry": null}}));
        self.acp_text("agent_message_chunk", "Let me look.");
        self.acp_update(
            json!({"sessionUpdate": "tool_call", "toolCallId": "sample-task", "title": "task"}),
        );
        self.send(json!({"method": "session/request_permission", "id": "allow-once", "params": {
            "sessionId": CONVERSATION, "toolCall": {"toolCallId": "sample-task", "title": "task",
                "rawInput": {"subagent_type": "reviewer"}}
        }}));
        self.acp_update(json!({"sessionUpdate": "tool_call_update", "kind": "think", "status": "in_progress",
            "toolCallId": "sample-task", "rawInput": {"subagent_type": "reviewer", "prompt": "Locate the sample handout"}}));
        let permission = self.receive();
        assert_eq!(permission["id"], "allow-once");
        assert_eq!(permission["result"]["outcome"]["optionId"], "once");
        self.send(
            json!({"method": "session/request_permission", "id": "deny", "params": {
                "sessionId": CONVERSATION, "toolCall": {"toolCallId": "shell", "title": "shell"}
            }}),
        );
        let denied = self.receive();
        assert_eq!(denied["id"], "deny");
        assert_eq!(denied["result"]["outcome"]["outcome"], "cancelled");
        self.acp_update(json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "## Findings"},
            "_meta": {"opencode/child-session": {"id": "example-child"}}}));
        self.acp_text("agent_message_chunk", "## Result");
        self.acp_update(json!({"sessionUpdate": "plan", "entries": [{"content": "Read sources", "status": "completed"}]}));
        self.acp_update(
            json!({"sessionUpdate": "config_option_update", "configOptions": acp_options("low")}),
        );
        self.result(&prompt, json!({"stopReason": "end_turn"}));
        let cancel = self.expect("session/prompt");
        self.result(&cancel, json!({"stopReason": "cancelled"}));
        let failure = self.expect("session/prompt");
        self.error(&failure, &format!("Fixture rejected {token}"));
    }

    fn acp_resume(&mut self) {
        self.acp_initialization();
        let first = self.expect("session/load");
        assert_eq!(first["params"]["sessionId"], CONVERSATION);
        self.send(json!({"id": first["id"], "error": {
            "code": -32602, "message": format!("Invalid params: session not found: {CONVERSATION}")
        }}));
        let resume = self.expect("session/load");
        assert_eq!(resume["params"]["sessionId"], CONVERSATION);
        self.acp_text("user_message_chunk", "Show the first example");
        self.acp_text("agent_message_chunk", "First");
        self.acp_text("agent_message_chunk", " example");
        self.acp_update(json!({"sessionUpdate": "session_info_update", "title": "Native example"}));
        self.result(
            &resume,
            json!({"models": {"currentModelId": "demo/first", "availableModels": [
                {"modelId": "demo/first", "name": "First"},
                {"modelId": "demo/second", "name": "Second"},
            ]}}),
        );
        let option = self.expect("session/set_model");
        assert_eq!(option["params"]["modelId"], "demo/second");
        self.result(&option, json!({}));
    }

    fn claude(&mut self) {
        self.acp_initialization();
        let session = self.expect("session/new");
        let options = &session["params"]["_meta"]["claudeCode"]["options"];
        let allowed = options["allowedTools"].as_array().unwrap();
        for rule in ["mcp__sjtu_canvas__*", "Agent(canvas-research)", "Write(./files/*.md)"] {
            assert!(allowed.contains(&json!(rule)));
        }
        assert!(options["tools"].as_array().unwrap().contains(&json!("Bash")));
        assert!(!allowed.contains(&json!("Bash")));
        assert!(options["agents"]["canvas-research"]["tools"].as_array().unwrap().iter().all(|tool|
            tool.as_str().unwrap().starts_with("mcp__sjtu_canvas__") && !tool.as_str().unwrap().ends_with("workspace_files")));
        assert_eq!(options["allowDangerouslySkipPermissions"], false);
        assert_eq!(options["settingSources"], json!([]));
        assert_eq!(session["params"]["configOptions"][0]["value"], "default");
        self.result(&session, json!({"sessionId": CONVERSATION}));
    }

    fn dsh_resume(&mut self) {
        let initialize = self.expect("initialize");
        self.result(&initialize, json!({
            "protocolVersion": 1,
            "agentCapabilities": {"mcpCapabilities": {"http": true}, "sessionCapabilities": {"resume": {}}}
        }));
        let resume = self.expect("session/resume");
        let cwd = std::env::current_dir().unwrap();
        assert!(cwd.ends_with("workspace/DeepSeek Harness"));
        assert_eq!(resume["params"]["cwd"], json!(cwd));
        assert_eq!(resume["params"]["sessionId"], CONVERSATION);
        assert_eq!(resume["params"]["mcpServers"][0]["name"], MCP_NAME);
        self.result(&resume, json!({"configOptions": acp_options("low")}));
    }

    fn acp_mcp(&mut self) {
        self.acp_initialization();
        let session = self.expect("session/new");
        let server = &session["params"]["mcpServers"][0];
        let url = server["url"].as_str().unwrap();
        let token = server["headers"][0]["value"].as_str().unwrap();
        self.result(&session, json!({"sessionId": CONVERSATION}));
        let prompt = self.expect("session/prompt");
        let tools_checked = std::panic::catch_unwind(|| {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(exercise_mcp(url, token));
        });
        if let Err(failure) = tools_checked {
            let message = failure
                .downcast_ref::<String>()
                .map(String::as_str)
                .or_else(|| failure.downcast_ref::<&str>().copied())
                .unwrap_or("MCP fixture failed");
            self.error(&prompt, message);
            return;
        }
        self.acp_text("agent_message_chunk", "Sources checked.");
        self.result(&prompt, json!({"stopReason": "end_turn"}));
    }

    fn codex(&mut self, resume: bool) {
        let initialize = self.expect("initialize");
        assert!(initialize.get("jsonrpc").is_none());
        assert_eq!(
            initialize["params"]["capabilities"]["experimentalApi"],
            true
        );
        self.result(&initialize, json!({"userAgent": "fixture/1"}));
        self.expect("initialized");
        let config = self.expect("config/read");
        let cwd = config["params"]["cwd"].as_str().unwrap();
        self.result(
            &config,
            json!({"config": {"mcp_servers": {"sjtu_canvas": {}, "local": {}}}}),
        );
        let scenario = std::env::var(FIXTURE).unwrap();
        if resume {
            let read = self.expect("thread/read");
            assert_eq!(read["params"]["threadId"], CONVERSATION);
            let stored = if scenario == "codex-wrong-directory" {
                Path::new(cwd).parent().unwrap().to_str().unwrap()
            } else {
                cwd
            };
            self.result(&read, json!({"thread": {"cwd": stored}}));
            if scenario == "codex-wrong-directory" {
                return;
            }
        }
        let session = self.expect(if resume {
            "thread/resume"
        } else {
            "thread/start"
        });
        let params = &session["params"];
        if resume {
            assert_eq!(params["threadId"], CONVERSATION);
            assert_eq!(params["excludeTurns"], true);
        }
        assert_eq!(params["approvalPolicy"], "on-request");
        assert_eq!(params["sandbox"], "workspace-write");
        let servers = params["config"]["mcp_servers"].as_object().unwrap();
        assert_eq!(servers["sjtu_canvas"]["enabled"], false);
        assert_eq!(servers["local"]["enabled"], false);
        assert!(servers
            .iter()
            .any(|(key, val)| key.starts_with("sjtu_canvas_") && val["required"] == true
                && val["tools"]["workspace_files"]["approval_mode"] == "approve"
                && val["tools"]["apply_subtitle_edits"]["approval_mode"] == "approve"));
        self.result(&session, json!({
            "thread": {"id": CONVERSATION}, "model": "demo", "reasoningEffort": "low", "modelProvider": "fixture"
        }));
        let models = self.expect("model/list");
        assert_eq!(models["params"]["modelProvider"], "fixture");
        self.result(
            &models,
            json!({"data": [codex_model("demo")], "nextCursor": "more"}),
        );
        let models = self.expect("model/list");
        assert_eq!(models["params"]["cursor"], "more");
        self.result(&models, json!({"data": [codex_model("other")]}));
        let skills = self.expect("skills/list");
        self.result(&skills, json!({"data":[]}));
        if resume {
            return;
        }
        self.codex_turn();
    }

    fn codex_update(&mut self, method: &str, mut params: Value) {
        params["threadId"] = json!(CONVERSATION);
        self.send(json!({"method": method, "params": params}));
    }

    fn codex_turn(&mut self) {
        let request = self.expect("turn/start");
        assert_eq!(request["params"]["model"], "other");
        assert_eq!(request["params"]["effort"], "high");
        self.result(&request, json!({"turn": {"id": "answer"}}));
        self.codex_update(
            "turn/plan/updated",
            json!({"plan": [{"step": "Review example", "status": "completed"}]}),
        );
        self.codex_update(
            "item/started",
            json!({"item": {"id": "r", "type": "reasoning"}}),
        );
        self.codex_update("item/reasoning/summaryPartAdded", json!({"itemId": "r"}));
        self.codex_update(
            "item/reasoning/summaryTextDelta",
            json!({"itemId": "r", "delta": "First "}),
        );
        self.codex_update(
            "item/reasoning/summaryTextDelta",
            json!({"itemId": "r", "delta": "part"}),
        );
        self.codex_update("item/completed", json!({"item": {"id": "r", "type": "reasoning", "summary": ["First part", "Other part"]}}));
        self.codex_update(
            "error",
            json!({"turnId": "answer", "willRetry": true, "error": {"message": "temporary error"}}),
        );
        self.codex_update(
            "item/agentMessage/delta",
            json!({"itemId": "first", "delta": "First chunk."}),
        );
        self.codex_update(
            "item/completed",
            json!({"item": {"id": "first", "type": "agentMessage", "text": "First chunk."}}),
        );
        self.codex_update(
            "item/completed",
            json!({"item": {"id": "second", "type": "agentMessage", "text": "Second chunk."}}),
        );
        self.codex_update(
            "turn/completed",
            json!({"turn": {"id": "answer", "status": "completed"}}),
        );
        let request = self.expect("turn/start");
        self.result(&request, json!({"turn": {"id": "interruptible"}}));
        self.codex_update(
            "item/agentMessage/delta",
            json!({"itemId": "partial", "delta": "Partial."}),
        );
        let interrupt = self.expect("turn/interrupt");
        assert_eq!(interrupt["params"]["turnId"], "interruptible");
        self.result(&interrupt, json!({}));
        self.codex_update(
            "turn/completed",
            json!({"turn": {"id": "interruptible", "status": "interrupted"}}),
        );
    }
}

async fn exercise_mcp(url: &str, authorization: &str) {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let post = |request: Value| {
        client
            .post(url)
            .header("Accept", "application/json, text/event-stream")
            .json(&request)
    };
    let initialization = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "fixture", "version": "1"}
    }});
    assert_eq!(
        post(initialization.clone()).send().await.unwrap().status(),
        401
    );
    let initialized = post(initialization)
        .header("Authorization", authorization)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let session = initialized.headers().get("mcp-session-id").unwrap().clone();
    let protocol = mcp_json(initialized).await["result"]["protocolVersion"]
        .as_str()
        .unwrap()
        .to_owned();
    let authenticated = |request| {
        post(request)
            .header("Authorization", authorization)
            .header("Mcp-Session-Id", &session)
            .header("MCP-Protocol-Version", &protocol)
    };
    authenticated(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let tools = mcp_json(
        authenticated(json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap(),
    )
    .await;
    let tools = tools["result"]["tools"].as_array().unwrap();
    assert!(tools
        .iter()
        .any(|tool| tool["name"] == "get_course_video_timeline"));
    assert!(tools
        .iter()
        .any(|tool| tool["name"] == presentation::METADATA_TOOL));
    for (id, name, arguments, success) in [
        (
            3,
            presentation::METADATA_TOOL,
            json!({"title": "  Example comparison  "}),
            true,
        ),
        (
            4,
            presentation::METADATA_TOOL,
            json!({"title": "\n"}),
            false,
        ),
        (
            5,
            crate::canvas_agent::conversation_history::NAME,
            json!({"ref_id": "unattached"}),
            false,
        ),
        (
            6,
            presentation::RECORDING_TOPICS_TOOL,
            json!({"topics": [{"recordingKey": "not-attached", "topic": "Fake"}]}),
            false,
        ),
        (7, "fixture_unknown_tool", json!({}), false),
    ] {
        let response = mcp_json(
            authenticated(
                json!({"jsonrpc": "2.0", "id": id, "method": "tools/call", "params": {
                    "name": name, "arguments": arguments
                }}),
            )
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap(),
        )
        .await;
        assert_eq!(response["id"], id);
        assert_eq!(
            response["error"].is_null() && response["result"]["isError"] != true,
            success,
            "{name}: {response}"
        );
    }
}

async fn mcp_json(response: reqwest::Response) -> Value {
    let body = response.text().await.unwrap();
    body.lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .filter_map(|data| serde_json::from_str::<Value>(data).ok())
        .find(|message| message.get("id").is_some())
        .or_else(|| serde_json::from_str(&body).ok())
        .expect("MCP server returned a JSON response")
}

fn acp_options(effort: &str) -> Value {
    json!([{"id": "thought_level", "category": "thought_level", "type": "select",
        "currentValue": effort, "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]}])
}

fn codex_model(name: &str) -> Value {
    json!({"model": name, "displayName": name, "defaultReasoningEffort": "low",
        "supportedReasoningEfforts": [{"reasoningEffort": "low"}, {"reasoningEffort": "high"}]})
}

struct Workspace(PathBuf);

impl Workspace {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("sjtu-agent-test-{}", Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn connection(
    provider: Provider,
    scenario: &str,
    resumable: bool,
) -> (Workspace, Arc<Session>, Result<Connection, String>) {
    connection_in(provider, scenario, resumable, Some(Home::Project)).await
}

async fn connection_in(
    provider: Provider,
    scenario: &str,
    resumable: bool,
    home: Option<Home>,
) -> (Workspace, Arc<Session>, Result<Connection, String>) {
    let workspace = Workspace::new();
    let executable = std::env::current_exe().unwrap();
    let session = Arc::new(Session {
        provider,
        executable: executable.clone(),
        workspace: workspace.0.clone(),
        trusted: false,
        home,
        cwd: project_dir(&workspace.0, CONVERSATION, home.map(|_| 42)),
        native_session_id: resumable.then(|| CONVERSATION.to_owned()),
        closed: CancellationToken::new(),
        connection: Mutex::new(None),
        turn: Mutex::new(()),
        stop: Mutex::new(None),
    });
    if home.is_none() {
        // A previous failed reopen may have created an empty project directory.
        std::fs::create_dir_all(session.cwd.join("files")).unwrap();
        std::fs::create_dir_all(session.directory(Home::Classic)).unwrap();
    }
    let resolved = session.first_home();
    let cwd = session.directory(resolved);
    tokio::fs::create_dir_all(&cwd).await.unwrap();
    let mut command = Command::new(executable);
    command
        .args([
            "--exact",
            "external_agent::protocol_tests::rpc_peer",
            "--nocapture",
            "--quiet",
        ])
        .env(FIXTURE, scenario)
        // Isolate helper subprocess coverage output so killing rpc_peer on drop
        // cannot corrupt the parent test runner's shared llvm-cov .profraw file.
        .env("LLVM_PROFILE_FILE", workspace.0.join("rpc-peer-%p.profraw"));
    let mcp = mcp::start_agent_mcp(session.closed.child_token())
        .await
        .unwrap();
    let peer = SpawnedAgent::spawn(command, provider, &cwd).unwrap();
    let connection = time::timeout(
        Duration::from_secs(10),
        Connection::initialize(&session, peer, mcp, resolved),
    )
    .await
    .expect("CLI handshake timed out");
    (workspace, session, connection)
}

async fn register(session: &Arc<Session>, connection: Connection) -> String {
    *session.connection.lock().await = Some(connection);
    let id = Uuid::new_v4().to_string();
    SESSIONS
        .lock()
        .await
        .insert(id.clone(), Arc::clone(session));
    id
}

fn events() -> (Channel<Event>, Arc<StdMutex<Vec<Value>>>) {
    let log = Arc::new(StdMutex::new(Vec::new()));
    let received = log.clone();
    (
        Channel::new(move |body| {
            received.lock().unwrap().push(body.deserialize().unwrap());
            Ok(())
        }),
        log,
    )
}

async fn prompt(session: &Session, events: Channel<Event>) -> Result<TurnResult, String> {
    time::timeout(
        Duration::from_secs(10),
        prompt_session(
            None,
            Vec::new(),
            None,
            None,
            session,
            "Read the example".to_owned(),
            None,
            None,
            None,
            None,
            events,
        ),
    )
    .await
    .expect("CLI turn timed out")
}

#[tokio::test]
async fn acp_turns_keep_stream_sections_and_reject_unsolicited_permissions() {
    let (_directory, session, connection) = connection(Provider::OpenCode, "acp-new", false).await;
    let id = register(&session, connection.unwrap()).await;
    let agent = prepare_session(&session).await.unwrap();
    assert_eq!(agent.native_session_id, CONVERSATION);
    assert!(agent.terminal_command.contains("--session"));
    assert!(
        set_session_option(&session, OptionKind::Model, "unsupported".into())
            .await
            .is_err()
    );
    let agent = set_session_option(&session, OptionKind::Effort, "high".into())
        .await
        .unwrap();
    assert_eq!(agent.catalog.effort.as_deref(), Some("high"));

    let (channel, timeline) = events();
    let result = prompt(&session, channel).await.unwrap();
    assert_eq!(result.text, "Let me look.\n\n## Result");
    let activity = serde_json::to_value(result.activities).unwrap();
    assert!(activity
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["kind"] == "reasoning" && item["text"] == "Compare the examples"));
    assert!(activity
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["kind"] == "plan" && item["steps"][0]["status"] == "completed"));
    assert!(timeline
        .lock()
        .unwrap()
        .iter()
        .any(|event| event["type"] == "subagent"));
    assert_eq!(
        prepare_session(&session)
            .await
            .unwrap()
            .catalog
            .effort
            .as_deref(),
        Some("low")
    );

    let stopped = serde_json::to_value(prompt(&session, events().0).await.unwrap()).unwrap();
    assert_eq!(stopped["stopSource"], "agent");
    assert_eq!(stopped["sessionEnded"], false);
    let error = prompt(&session, events().0).await.err().unwrap();
    assert_eq!(error, "Fixture rejected [redacted]");
    assert!(prepare_session(&session).await.is_err());
    close_external_agent(id).await;
}

#[tokio::test]
async fn opencode_resume_retries_migration_and_loads_models() {
    let (_directory, session, connection) =
        connection_in(Provider::OpenCode, "acp-resume", true, None).await;
    assert_eq!(session.first_home(), Home::Classic);
    assert_eq!(session.retry_home(Home::Classic, compat::WRONG_DIR), Some(Home::Project));
    assert_eq!(session.retry_home(Home::Classic, compat::NOT_FOUND), None);
    let profile = session.workspace.join("opencode");
    std::fs::create_dir(&profile).unwrap();
    std::fs::write(profile.join("opencode.db"), []).unwrap();
    assert_eq!(session.retry_home(Home::Classic, compat::NOT_FOUND), Some(Home::ClassicOpenCode));
    assert_eq!(session.retry_home(Home::Project, compat::NOT_FOUND), None);
    assert_eq!(session.retry_home(Home::Classic, "Invalid params"), None);
    let id = register(&session, connection.unwrap()).await;
    let opened = prepare_session(&session).await.unwrap();
    assert_eq!(opened.native_session_id, CONVERSATION);
    assert_eq!(opened.catalog.model.as_deref(), Some("demo/first"));
    assert_eq!(opened.native_title.as_deref(), Some("Native example"));
    let history = opened.history.unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].prompt, "Show the first example");
    assert_eq!(history[0].reply, "First example");
    assert!(prepare_session(&session).await.unwrap().history.is_none());
    let selected = set_session_option(&session, OptionKind::Model, "demo/second".into())
        .await
        .unwrap();
    assert_eq!(selected.catalog.model.as_deref(), Some("demo/second"));
    close_external_agent(id).await;
}

#[tokio::test]
async fn acp_resumes_when_only_resume_is_advertised() {
    let (_directory, _session, resumed) =
        connection_in(Provider::Dsh, "dsh-resume", true, None).await;
    let opened = resumed.unwrap().details();
    assert_eq!(opened.native_workspace, Home::Classic);
    assert_eq!(opened.native_session_id, CONVERSATION);
    assert_eq!(opened.catalog.effort.as_deref(), Some("low"));
}

#[tokio::test]
async fn codex_turns_keep_reasoning_summaries_and_interrupt_the_active_turn() {
    let (_directory, session, connection) = connection(Provider::Codex, "codex-new", false).await;
    let id = register(&session, connection.unwrap()).await;
    let model = set_session_option(&session, OptionKind::Model, "other".into())
        .await
        .unwrap();
    assert_eq!(model.catalog.model.as_deref(), Some("other"));
    set_session_option(&session, OptionKind::Effort, "high".into())
        .await
        .unwrap();
    let answer = prompt(&session, events().0).await.unwrap();
    assert_eq!(answer.text, "First chunk.\n\nSecond chunk.");
    let reasoning: Vec<_> = answer
        .activities
        .iter()
        .filter_map(|item| match item {
            Activity::Reasoning { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(reasoning, ["First part", "Other part"]);

    let first_output = CancellationToken::new();
    let signal = first_output.clone();
    let channel = Channel::new(move |body| {
        let event: Value = body.deserialize().unwrap();
        if event["type"] == "text" {
            signal.cancel();
        }
        Ok(())
    });
    let (stopped, ()) = tokio::join!(prompt(&session, channel), async {
        time::timeout(Duration::from_secs(10), first_output.cancelled())
            .await
            .unwrap();
        stop_external_agent(id.clone()).await.unwrap();
    });
    let stopped = serde_json::to_value(stopped.unwrap()).unwrap();
    assert_eq!(stopped["text"], "Partial.");
    assert_eq!(stopped["stopSource"], "app");
    assert_eq!(stopped["sessionEnded"], true);
    assert!(prepare_session(&session).await.is_err());
    close_external_agent(id).await;
}

#[tokio::test]
async fn codex_resumes_only_in_the_original_workspace() {
    let (_directory, _session, resumed) = connection(Provider::Codex, "codex-resume", true).await;
    assert_eq!(resumed.unwrap().conversation, CONVERSATION);
    let (_directory, _session, connection) =
        connection(Provider::Codex, "codex-wrong-directory", true).await;
    assert!(connection.err().unwrap().contains("工作目录"));
}

#[tokio::test]
async fn opencode_profile_blocks_other_tools_and_uses_a_separate_config_directory() {
    let workspace = Workspace::new();
    let mut command = Provider::OpenCode.command(Path::new("fixture"));
    configure_opencode(&mut command, &workspace.0, false, Home::Project)
        .await
        .unwrap();
    configure_opencode(&mut command, &workspace.0, false, Home::Project)
        .await
        .unwrap();
    let env = |name: &str| {
        command
            .as_std()
            .get_envs()
            .find_map(|(key, value)| (key == name).then_some(value))
            .flatten()
    };
    assert_eq!(
        env("XDG_CONFIG_HOME").map(Path::new),
        Some(workspace.0.join("config").as_path())
    );
    assert!(env("XDG_DATA_HOME").is_some_and(|path| Path::new(path).is_absolute()));
    let config: Value =
        serde_json::from_str(env("OPENCODE_CONFIG_CONTENT").unwrap().to_str().unwrap()).unwrap();
    assert_eq!(config["permission"]["*"], "deny");
    assert_eq!(config["permission"]["sjtu_canvas_*"], "allow");
    for action in ["sjtu_canvas_transcribe_course_video", "sjtu_canvas_workspace_files", "task"] {
        assert_eq!(config["permission"][action], "deny");
    }
    assert_eq!(config["agent"]["build"]["permission"]["task"], "ask");
    let instruction_path = Path::new(config["instructions"][0].as_str().unwrap());
    assert!(instruction_path.starts_with(&workspace.0));
    assert!(tokio::fs::read_to_string(instruction_path)
        .await
        .unwrap()
        .contains("Canvas MCP tools"));
}

#[tokio::test]
async fn claude_gateway_uses_only_api_credentials_and_canvas_permissions() {
    let (_directory, _session, connection) =
        connection(Provider::ClaudeCode, "claude-new", false).await;
    assert_eq!(connection.unwrap().conversation, CONVERSATION);
    let mut command = Provider::ClaudeCode.command(Path::new("fixture"));
    let config_dir = Path::new("fixture-config");
    for (url, token) in [
        ("http://example.test", "fixture-token"),
        ("https://anthropic.com.", "fixture-token"),
        ("https://example.test?extra=1", "fixture-token"),
        ("https://example.test", "sk-ant-oat-fixture"),
    ] {
        assert!(
            provider::apply_claude_environment(&mut command, config_dir, url, "", token).is_err()
        );
    }
    assert!(provider::apply_claude_environment(
        &mut command,
        config_dir,
        "",
        "sk-ant-oat-fixture",
        ""
    )
    .is_err());
    provider::apply_claude_environment(&mut command, config_dir, "", "sk-ant-api-fixture", "")
        .unwrap();
    provider::apply_claude_environment(
        &mut command,
        config_dir,
        "https://api.example.test/anthropic/",
        "",
        "fixture-token",
    )
    .unwrap();
    let env: HashMap<_, _> = command.as_std().get_envs().collect();
    let value = |name: &str| {
        env.get(std::ffi::OsStr::new(name))
            .copied()
            .flatten()
            .and_then(|value| value.to_str())
    };
    assert_eq!(
        value("ANTHROPIC_BASE_URL"),
        Some("https://api.example.test/anthropic")
    );
    assert_eq!(value("ANTHROPIC_AUTH_TOKEN"), Some("fixture-token"));
    assert_eq!(value("CLAUDE_CODE_OAUTH_TOKEN"), None);
    assert_eq!(value("ANTHROPIC_API_KEY"), None);
}

#[tokio::test]
async fn external_turn_reports_mcp_activity_and_applies_only_authorized_artifacts() {
    let (_directory, session, connection) = connection(Provider::OpenCode, "acp-mcp", false).await;
    let id = register(&session, connection.unwrap()).await;
    let (channel, timeline) = events();
    let reply = prompt(&session, channel).await.unwrap();
    assert_eq!(reply.text, "Sources checked.");
    let reply = serde_json::to_value(reply).unwrap();
    assert_eq!(reply["artifacts"]["update"]["title"], "Example comparison");
    assert!(reply["artifacts"].get("recordingTopics").is_none());
    {
        let timeline = timeline.lock().unwrap();
        assert!(timeline
            .iter()
            .any(|event| event["type"] == "tool" && event["tool"]["status"] == "running"));
        assert!(timeline
            .iter()
            .any(|event| event["type"] == "tool" && event["tool"]["status"] == "completed"));
        assert!(timeline
            .iter()
            .any(|event| event["type"] == "tool" && event["tool"]["status"] == "failed"));
    }
    close_external_agent(id).await;
}
