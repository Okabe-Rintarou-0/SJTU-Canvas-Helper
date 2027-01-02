use llm::chat::LlmRuntime;
pub(crate) use llm::chat::{EffectiveLlmConfig, LlmSnapshot};
pub(crate) use llm::MARKDOWN_ANSWER_FORMAT;
use reqwest::cookie::Jar;
use std::sync::Arc;
use tokio::sync::RwLock;

pub mod ai;
pub mod annual;
pub mod basic;
pub mod campus_schedule;
mod common;
mod canvas_http;
mod canvas_session;
pub mod constants;
mod debug;
pub(crate) mod file_parser;
pub(crate) mod jbox;
mod llm;
pub mod video;
mod video_auth;
pub mod zhiyuan_import;
mod transcription;
pub mod subtitle_proofread;

pub struct Client {
    canvas_http: canvas_http::CanvasHttp,
    cli: reqwest::Client,
    jar: Arc<Jar>,
    qr_logins: std::sync::Mutex<std::collections::VecDeque<video::QrLogin>>,
    base_url: RwLock<String>,
    token: RwLock<String>,
    video_auth: video_auth::VideoAuth,
    #[cfg(test)]
    legacy_video_origin: Option<tauri::Url>,
    transcription: transcription::TranscriptionRuntime,
    subtitle_proofread: subtitle_proofread::ProofreadRuntime,
    llm_cli: LlmRuntime,
    file_parser: file_parser::GenericFileParser,
    debug_store: debug::NetworkDebugStore,
}
