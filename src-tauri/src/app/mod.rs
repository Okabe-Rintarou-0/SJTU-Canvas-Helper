use cache::Cache;
use std::sync::Arc;
use tokio::{sync::RwLock, task::JoinHandle};

use crate::{
    client::Client,
    model::{Account, AppConfig},
};
pub mod academic_calendar;
pub mod annual;
pub mod basic;
pub mod campus_schedule;
pub(crate) mod class_audio;
pub mod data;
pub mod downloads;
pub mod file_sync;
mod qrcode;
pub mod cache;
mod constants;
pub mod jbox;
pub mod video;
pub mod video_library;
pub mod video_sync;
pub mod video_media;
mod video_artifacts;
pub(crate) mod ppt;
#[cfg(test)]
mod ppt_audit;

pub struct App {
    client: Arc<Client>,
    current_account: RwLock<Account>,
    config: RwLock<AppConfig>,
    handle: RwLock<Option<JoinHandle<()>>>,
    mcp_handle: RwLock<Option<JoinHandle<()>>>,
    cache: Cache,
    agent_transcriptions: video_library::AgentTranscriptions,
}
