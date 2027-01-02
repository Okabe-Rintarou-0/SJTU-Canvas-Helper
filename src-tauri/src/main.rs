// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::{Arc, LazyLock};

use error::{AppError, Result};
use model::{
    Account, AccountInfo, AnnualReport, AppConfig, Assignment, CalendarEvent, CanvasVideo, Colors,
    Course, DiscussionTopic, File, Folder, FullDiscussion, LLMChatMessage, LogLevel, ModuleItem,
    NetworkRequestLog, QRCodeScanResult, QRCodeScanReport, RelationshipTopo, Submission, User, UserSubmissions,
    VideoAggregateParams, VideoCourse, VideoInfo, VideoPlayInfo, VideoSource, CanvasLiveList, CanvasLiveInfo,
};
use serde::{Deserialize, Serialize};

use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, Runtime, Webview, Window};

use crate::app::App;
use app::video_sync::{cancel_video_sync_operation, export_fingerprint, AssetKind, SyncedAsset, VideoAsset, VideoSyncCache, VideoSyncItemResult, VideoSyncPlan, VideoSyncProgress, VideoSyncRequest, VideoSyncResult, VideoSyncSettings};
use app::file_sync::{CloudSyncRecord, DownloadDestination, GlobalSyncPlan, GlobalSyncPlanRequest, LocalStatus, OutputFormat, RemovedFile, ScopedFile, SyncPlan, SyncPlanRequest, SyncTargetSettings, SyncTargets};

mod app;
mod canvas_agent;
mod client;
mod diagnostics;
#[cfg(windows)]
mod system_drag;
mod error;
mod external_agent;
mod agent_reference;
mod mcp;
mod model;
mod preview;
mod conversation_files;
mod utils;

// On Windows tao 0.34 limits a maximized frameless client to the work area
// even in fullscreen. Keep the maximized placement (no restore animation),
// but let WebView2 cover the entire window while tao removes the frame.
#[cfg(windows)]
fn install_fullscreen_fix(handle: *mut std::ffi::c_void) {
    use windows::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                GetWindowLongW, GWL_STYLE, WM_NCCALCSIZE, WM_NCDESTROY, WS_MAXIMIZE,
                WS_OVERLAPPEDWINDOW,
            },
        },
    };

    unsafe extern "system" fn frame(
        hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, id: usize, _: usize,
    ) -> LRESULT {
        if msg == WM_NCCALCSIZE && wp.0 != 0 {
            let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            // A normal maximized window keeps WS_SYSMENU and the resize frame.
            if style & WS_MAXIMIZE.0 != 0 && style & WS_OVERLAPPEDWINDOW.0 == 0 {
                return LRESULT(0);
            }
        }
        if msg == WM_NCDESTROY {
            let _ = RemoveWindowSubclass(hwnd, Some(frame), id);
        }
        DefSubclassProc(hwnd, msg, wp, lp)
    }

    // Tauri's setup hook runs on the owning UI thread. No borrowed callback data.
    if !unsafe { SetWindowSubclass(HWND(handle), Some(frame), 1, 0) }.as_bool() {
        tracing::warn!("Could not install fullscreen client area fix");
    }
}

#[macro_use]
extern crate lazy_static;

lazy_static! {
    static ref APP: App = App::new();
}

#[tauri::command]
async fn app_data(account: String, request: app::data::DataRequest) -> std::result::Result<serde_json::Value, String> {
    if matches!(&request, app::data::DataRequest::Put { collection, .. } if collection == app::video_sync::MANIFEST) {
        return Err("视频同步清单由后端维护".into());
    }
    APP.application_data(account, request).await
}

#[tauri::command]
async fn generate_annual_report(year: i32) -> Result<AnnualReport> {
    APP.generate_annual_report(year).await
}

#[tauri::command(async)]
fn read_log_content() -> Result<String> {
    App::read_log_content()
}

#[tauri::command(async)]
fn read_diagnostic_report() -> String {
    diagnostics::report()
}

#[tauri::command]
async fn save_diagnostic_report(path: String) -> Result<()> {
    let output = APP.download_output().await;
    diagnostics::save_report(std::path::Path::new(&path))?;
    // Diagnostics must remain exportable when the data store itself is broken.
    if let Ok(output) = output {
        if let Err(error) = output.register(std::path::Path::new(&path)).await {
            tracing::warn!("诊断信息已导出，下载索引更新失败：{error}");
        }
    }
    Ok(())
}

#[tauri::command]
async fn open_log_directory() -> Result<()> {
    let directory = diagnostics::directory()?;
    APP.open_local_path(&directory.to_string_lossy())
}

#[tauri::command]
async fn is_ffmpeg_installed() -> bool {
    tokio::task::spawn_blocking(App::is_ffmpeg_installed).await.unwrap_or_default()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserBalance {
    pub available_balance: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voucher_balance: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cash_balance: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct DeepSeekBalanceInfo {
    #[serde(default)]
    total_balance: String,
}

#[derive(Debug, Deserialize)]
struct DeepSeekBalanceResponse {
    #[serde(default)]
    balance_infos: Vec<DeepSeekBalanceInfo>,
    #[serde(default, rename = "is_available")]
    _is_available: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
struct MoonshotBalanceData {
    available_balance: f64,
    #[serde(default)]
    voucher_balance: Option<f64>,
    #[serde(default)]
    cash_balance: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct MoonshotBalanceResponse {
    data: MoonshotBalanceData,
}

#[derive(Debug, Deserialize)]
struct ZhipuBalanceData {
    #[serde(alias = "availableBalance")]
    available_balance: f64,
    #[serde(alias = "voucherBalance", default)]
    voucher_balance: Option<f64>,
    #[serde(alias = "cashBalance", default)]
    cash_balance: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct ZhipuBalanceResponse {
data: ZhipuBalanceData,
}

#[derive(Debug, Default, Deserialize)]
struct MiniMaxBalanceData {
    #[serde(default)]
    #[serde(alias = "remain_count", alias = "remaining", alias = "available_balance")]
    available_balance: f64,
}

#[derive(Debug, Deserialize)]
struct MiniMaxBalanceResponse {
    #[serde(default)]
    data: Option<MiniMaxBalanceData>,
}

async fn check_deepseek_balance(cli: &reqwest::Client, base: &str, auth: &str) -> Result<UserBalance> {
    let resp = cli
        .get(format!("{}/user/balance", base))
        .header("Authorization", auth)
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(AppError::LLMError("DeepSeek 余额查询失败，请检查 API Key。".into()));
    }
    let body: DeepSeekBalanceResponse = serde_json::from_str(&resp.text().await?)?;
    let available: f64 = body.balance_infos
        .iter()
        .filter_map(|i| i.total_balance.parse::<f64>().ok())
        .sum();
    Ok(UserBalance {
        available_balance: available,
        voucher_balance: None,
        cash_balance: None,
    })
}

async fn check_moonshot_balance(cli: &reqwest::Client, base: &str, auth: &str) -> Result<UserBalance> {
    let resp = cli
        .get(format!("{}/users/me/balance", base))
        .header("Authorization", auth)
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(AppError::LLMError("Kimi 余额查询失败，请检查 API Key。".into()));
    }
    let body: MoonshotBalanceResponse = serde_json::from_str(&resp.text().await?)?;
    Ok(UserBalance {
        available_balance: body.data.available_balance,
        voucher_balance: body.data.voucher_balance,
        cash_balance: body.data.cash_balance,
    })
}

async fn check_zhipu_balance(cli: &reqwest::Client, api_key: &str) -> Result<UserBalance> {
    let resp = cli
        .get("https://www.bigmodel.cn/api/biz/account/query-customer-account-report")
        .header("Authorization", api_key)
        .header("Content-Type", "application/json")
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(AppError::LLMError("智谱余额查询失败，请检查 API Key。".into()));
    }
    let text = resp.text().await?;
    tracing::info!("Zhipu balance request completed");
    let body: ZhipuBalanceResponse = serde_json::from_str(&text)?;
    Ok(UserBalance {
        available_balance: body.data.available_balance,
        voucher_balance: body.data.voucher_balance,
        cash_balance: body.data.cash_balance,
    })
}

async fn check_minimax_balance(cli: &reqwest::Client, auth: &str) -> Result<UserBalance> {
    let resp = cli
        .get("https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains")
        .header("Authorization", auth)
        .header("Content-Type", "application/json")
        .send()
        .await?;
            if !resp.status().is_success() {
                return Err(AppError::LLMError("MiniMax 余额查询失败，请检查 API Key。".into()));
            }
            let text = resp.text().await?;
            tracing::info!("MiniMax balance request completed");
            let body: MiniMaxBalanceResponse = serde_json::from_str(&text)?;
            let d = body.data.unwrap_or_default();
            Ok(UserBalance {
                available_balance: d.available_balance,
                voucher_balance: None,
                cash_balance: None,
            })
        }

#[tauri::command]
async fn run_video_aggregate<R: Runtime>(
    window: Window<R>,
    params: VideoAggregateParams,
    on_progress: tauri::ipc::Channel<(u64, u64)>,
) -> Result<i32> {
    let output = APP.download_output().await?;
    let code = App::run_video_aggregate(window, &params, &|time, total| { let _ = on_progress.send((time, total)); }).await?;
    if code == 0 { output.register(&std::path::Path::new(&params.output_dir).join(&params.output_name)).await?; }
    Ok(code)
}

#[tauri::command]
async fn collect_relationship() -> Result<RelationshipTopo> {
    APP.collect_relationship().await
}

#[tauri::command(async)]
fn create_account(account: Account) -> Result<()> {
    App::create_account(&account)
}

#[tauri::command(async)]
fn read_account_info() -> Result<AccountInfo> {
    App::read_account_info()
}

#[tauri::command]
async fn switch_account(account: Account) -> Result<()> {
    APP.switch_account(&account).await
}

#[tauri::command]
async fn delete_account(account: Account) -> Result<()> {
    APP.delete_account(&account).await
}

#[tauri::command(async)]
fn list_accounts() -> Result<Vec<Account>> {
    App::list_accounts()
}

#[tauri::command]
async fn list_courses() -> Result<Vec<Course>> {
    APP.list_courses().await
}

#[tauri::command]
async fn list_user_submissions(
    course_id: i64,
    student_ids: Vec<i64>,
) -> Result<Vec<UserSubmissions>> {
    APP.list_user_submissions(course_id, &student_ids).await
}

#[tauri::command]
async fn list_course_assignment_submissions(
    course_id: i64,
    assignment_id: i64,
) -> Result<Vec<Submission>> {
    APP.list_course_assignment_submissions(course_id, assignment_id)
        .await
}

#[tauri::command]
async fn get_single_course_assignment_submission(
    course_id: i64,
    assignment_id: i64,
    student_id: i64,
) -> Result<Submission> {
    APP.get_single_course_assignment_submission(course_id, assignment_id, student_id)
        .await
}

#[tauri::command]
async fn list_discussion_topics(course_id: i64) -> Result<Vec<DiscussionTopic>> {
    APP.list_discussion_topics(course_id).await
}

#[tauri::command]
async fn get_full_discussion(course_id: i64, topic_id: i64) -> Result<FullDiscussion> {
    APP.get_full_discussion(course_id, topic_id).await
}

#[tauri::command]
async fn sync_course_files(course: Course) -> Result<Vec<File>> {
    APP.sync_course_files(&course).await
}

#[tauri::command]
async fn list_course_files(course_id: i64) -> Result<Vec<File>> {
    APP.list_course_files(course_id).await
}

#[derive(Deserialize)]
struct PreviewBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

fn file_preview_label(preview_id: uuid::Uuid) -> String {
    format!("file-preview-{preview_id}")
}

const PREVIEW_SESSION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(6);
const PREVIEW_PAGE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);
const PREVIEW_LINK_SCRIPT: &str = include_str!("canvas_preview_links.js");
const PREVIEW_FULLSCREEN_SCRIPT: &str = include_str!("canvas_preview_fullscreen.js");
const PREVIEW_EXPAND_URL: &str = "about:blank#canvas-preview-expand";

fn allow_preview_navigation(url: &tauri::Url, app_url: &tauri::Url) -> bool {
    matches!(url.scheme(), "https" | "http") && url.origin() != app_url.origin()
}

fn open_preview_url<R: Runtime>(
    app: &tauri::AppHandle<R>,
    url: &str,
) -> std::result::Result<(), tauri_plugin_shell::Error> {
    use tauri_plugin_shell::ShellExt;

    #[allow(deprecated)]
    app.shell().open(url, None)
}

fn handle_preview_popup<R: Runtime>(
    app: &tauri::AppHandle<R>,
    url: &tauri::Url,
    app_url: &tauri::Url,
    inline: Option<(&tauri::EventTarget, uuid::Uuid)>,
    open_url: impl FnOnce(&str) -> std::result::Result<(), tauri_plugin_shell::Error>,
) -> tauri::webview::NewWindowResponse<R> {
    if let Some((owner, preview_id)) = inline.filter(|_| url.as_str() == PREVIEW_EXPAND_URL) {
        if let Err(error) = app.emit_to(owner.clone(), "canvas-preview-expand", preview_id) {
            tracing::warn!("Could not expand Canvas preview: {error}");
        }
    } else if allow_preview_navigation(url, app_url) {
        if let Err(error) = open_url(url.as_str()) {
            tracing::warn!("Could not open Canvas preview link: {error}");
        }
    }
    tauri::webview::NewWindowResponse::Deny
}

fn is_loaded_preview_page(event: tauri::webview::PageLoadEvent, url: &tauri::Url) -> bool {
    matches!(event, tauri::webview::PageLoadEvent::Finished)
        && matches!(url.scheme(), "https" | "http")
        && !url.path().starts_with("/login")
}

#[tauri::command]
async fn open_file_preview_window(
    webview: Webview,
    file_id: i64,
    title: String,
) -> Result<()> {
    let session_url = APP.get_file_preview_session_url(file_id).await?;
    create_file_preview_window(&webview, &session_url, title).map(|_| ())
}

fn create_file_preview_window<R: Runtime>(
    webview: &Webview<R>,
    session_url: &str,
    title: String,
) -> Result<tauri::WebviewWindow<R>> {
    let url = session_url
        .parse()
        .map_err(|error| AppError::FilePreview(format!("Invalid preview URL: {error}")))?;
    let label = format!("file-preview-{}", uuid::Uuid::new_v4());
    let app_url = webview
        .url()
        .map_err(|error| AppError::FilePreview(error.to_string()))?;
    let app = webview.app_handle();
    let browser = app.clone();

    tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::External(url))
        .title(title)
        .inner_size(1280.0, 820.0)
        .min_inner_size(720.0, 480.0)
        .center()
        .initialization_script_for_all_frames(format!("({PREVIEW_LINK_SCRIPT})();"))
        .on_new_window(move |url, _| {
            handle_preview_popup(&browser, &url, &app_url, None, |url| {
                open_preview_url(&browser, url)
            })
        })
        .build()
        .map_err(|error| AppError::FilePreview(error.to_string()))
}

#[tauri::command]
async fn open_embedded_file_preview(
    webview: Webview,
    file_id: i64,
    preview_id: uuid::Uuid,
    bounds: PreviewBounds,
) -> Result<()> {
    let session_url = tokio::time::timeout(
        PREVIEW_SESSION_TIMEOUT,
        APP.get_file_preview_session_url(file_id),
    )
    .await
    .map_err(|_| AppError::FilePreview("Canvas preview request timed out".to_owned()))??;
    mount_embedded_file_preview(&webview, session_url, preview_id, bounds, PREVIEW_PAGE_TIMEOUT)
        .await
}

async fn mount_embedded_file_preview<R: Runtime>(
    webview: &Webview<R>,
    session_url: String,
    preview_id: uuid::Uuid,
    bounds: PreviewBounds,
    page_timeout: std::time::Duration,
) -> Result<()> {
    let url: tauri::Url = session_url
        .parse()
        .map_err(|error| AppError::FilePreview(format!("Invalid preview URL: {error}")))?;
    let app_url = webview
        .url()
        .map_err(|error| AppError::FilePreview(error.to_string()))?;
    let navigation_app_url = app_url.clone();
    let browser = webview.app_handle().clone();
    let owner = tauri::EventTarget::labeled(webview.label());
    let (page_loaded, finished) = tokio::sync::oneshot::channel();
    let page_loaded = std::sync::Mutex::new(Some(page_loaded));
    let builder = tauri::webview::WebviewBuilder::new(
        file_preview_label(preview_id),
        tauri::WebviewUrl::External(url),
    )
    .focused(false)
    .initialization_script_for_all_frames(format!("({PREVIEW_LINK_SCRIPT})();"))
    .initialization_script_for_all_frames(format!(
        "({PREVIEW_FULLSCREEN_SCRIPT})({PREVIEW_EXPAND_URL:?});"
    ))
    .on_navigation(move |url| allow_preview_navigation(url, &navigation_app_url))
    .on_new_window(move |url, _| {
        handle_preview_popup(
            &browser,
            &url,
            &app_url,
            Some((&owner, preview_id)),
            |url| open_preview_url(&browser, url),
        )
    })
    .on_page_load(move |_, payload| {
        if is_loaded_preview_page(payload.event(), payload.url()) {
            if let Some(sender) = page_loaded.lock().ok().and_then(|mut sender| sender.take()) {
                let _ = sender.send(());
            }
        }
    });
    let preview = webview
        .window()
        .add_child(
            builder,
            PhysicalPosition::new(bounds.x, bounds.y),
            PhysicalSize::new(bounds.width, bounds.height),
        )
        .map_err(|error| AppError::FilePreview(error.to_string()))?;
    if let Err(error) = preview.hide() {
        let _ = preview.close();
        return Err(AppError::FilePreview(error.to_string()));
    }
    if !matches!(
        tokio::time::timeout(page_timeout, finished).await,
        Ok(Ok(()))
    ) {
        let _ = preview.close();
        return Err(AppError::FilePreview("Canvas preview did not load".to_owned()));
    }
    Ok(())
}

fn embedded_file_preview<R: Runtime>(owner: &Webview<R>, preview_id: uuid::Uuid) -> Option<Webview<R>> {
    owner
        .app_handle()
        .get_webview(&file_preview_label(preview_id))
        .filter(|preview| preview.window().label() == owner.window().label())
}

#[tauri::command(async)]
fn resize_embedded_file_preview<R: Runtime>(
    webview: Webview<R>,
    preview_id: uuid::Uuid,
    bounds: PreviewBounds,
) -> Result<()> {
    if let Some(preview) = embedded_file_preview(&webview, preview_id) {
        preview
            .set_bounds(Rect {
                position: PhysicalPosition::new(bounds.x, bounds.y).into(),
                size: PhysicalSize::new(bounds.width, bounds.height).into(),
            })
            .and_then(|_| preview.show())
            .map_err(|error| AppError::FilePreview(error.to_string()))?;
    }
    Ok(())
}

#[tauri::command(async)]
fn close_embedded_file_preview<R: Runtime>(webview: Webview<R>, preview_id: uuid::Uuid) -> Result<()> {
    if let Some(preview) = embedded_file_preview(&webview, preview_id) {
        preview
            .close()
            .map_err(|error| AppError::FilePreview(error.to_string()))?;
    }
    Ok(())
}

#[cfg(test)]
mod embedded_preview_tests {
    use super::*;
    use tauri::{
        Listener, WebviewUrl, WebviewWindowBuilder,
        test,
        webview::{NewWindowResponse, PageLoadEvent},
    };

    #[test]
    fn standalone_preview_uses_the_canvas_session_in_a_separate_window() {
        let app = test::mock_builder()
            .build(test::mock_context(test::noop_assets()))
            .unwrap();
        let owner = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .build()
            .unwrap();
        let session = "https://canvas.example.test/login/session_token";
        let preview =
            create_file_preview_window(owner.as_ref(), session, "Slides".to_owned()).unwrap();

        assert!(preview.label().starts_with("file-preview-"));
        assert_ne!(preview.label(), owner.label());
        assert_eq!(preview.url().unwrap().as_str(), session);
        assert!(matches!(
            create_file_preview_window(owner.as_ref(), "invalid URL", "Slides".to_owned()),
            Err(AppError::FilePreview(message)) if message.starts_with("Invalid preview URL")
        ));
    }

    #[test]
    fn preview_popups_open_only_external_http_links_and_deny_webview_windows() {
        let app = test::mock_app();
        let app_url = "https://tauri.localhost/files".parse().unwrap();

        for address in ["https://example.test/slides", "http://example.test/slides"] {
            let url = address.parse().unwrap();
            let mut opened = None;
            let response = handle_preview_popup(app.handle(), &url, &app_url, None, |url| {
                opened = Some(url.to_owned());
                Ok(())
            });
            assert!(matches!(response, NewWindowResponse::Deny));
            assert_eq!(opened.as_deref(), Some(address));
        }

        for address in [
            "https://tauri.localhost/settings",
            "mailto:example@example.test",
            PREVIEW_EXPAND_URL,
        ] {
            let url = address.parse().unwrap();
            let response = handle_preview_popup(app.handle(), &url, &app_url, None, |_| {
                panic!("unexpected browser request for {address}")
            });
            assert!(matches!(response, NewWindowResponse::Deny));
        }

        let external = "https://example.test/slides".parse().unwrap();
        let response = handle_preview_popup(app.handle(), &external, &app_url, None, |_| {
            Err(std::io::Error::other("browser unavailable").into())
        });
        assert!(matches!(response, NewWindowResponse::Deny));
    }

    #[test]
    fn inline_fullscreen_popup_targets_only_the_owner_with_the_preview_id() {
        let app = test::mock_app();
        let owner = WebviewWindowBuilder::new(&app, "owner", WebviewUrl::default())
            .build()
            .unwrap();
        let other = WebviewWindowBuilder::new(&app, "other", WebviewUrl::default())
            .build()
            .unwrap();
        let (events, received) = std::sync::mpsc::channel();
        let other_events = events.clone();
        owner.listen("canvas-preview-expand", move |event| {
            events.send(event.payload().to_owned()).unwrap();
        });
        other.listen("canvas-preview-expand", move |event| {
            other_events.send(event.payload().to_owned()).unwrap();
        });

        let owner_target = tauri::EventTarget::labeled(owner.label());
        let preview_id = uuid::Uuid::new_v4();
        let app_url = owner.url().unwrap();
        let expand_url = PREVIEW_EXPAND_URL.parse().unwrap();
        let response = handle_preview_popup(
            app.handle(),
            &expand_url,
            &app_url,
            Some((&owner_target, preview_id)),
            |_| panic!("fullscreen must not open a browser"),
        );

        assert!(matches!(response, NewWindowResponse::Deny));
        let payload = received.try_recv().unwrap();
        assert_eq!(
            serde_json::from_str::<uuid::Uuid>(&payload).unwrap(),
            preview_id
        );
        assert!(matches!(
            received.try_recv(),
            Err(std::sync::mpsc::TryRecvError::Empty)
        ));
    }

    #[test]
    fn only_external_http_navigation_can_continue_and_only_loaded_documents_are_ready() {
        let app_url = "https://tauri.localhost/files".parse().unwrap();
        let document = "https://canvas.example.test/courses/5/files/1/file_preview".parse().unwrap();
        let login = "https://canvas.example.test/login/session_token".parse().unwrap();
        let internal = "https://tauri.localhost/settings".parse().unwrap();
        let blank = "about:blank".parse().unwrap();

        assert!(allow_preview_navigation(&document, &app_url));
        assert!(allow_preview_navigation(&login, &app_url));
        assert!(!allow_preview_navigation(&internal, &app_url));
        assert!(!allow_preview_navigation(&blank, &app_url));

        assert!(is_loaded_preview_page(PageLoadEvent::Finished, &document));
        assert!(!is_loaded_preview_page(PageLoadEvent::Started, &document));
        assert!(!is_loaded_preview_page(PageLoadEvent::Finished, &login));
        assert!(!is_loaded_preview_page(PageLoadEvent::Finished, &blank));
    }

    #[tokio::test]
    async fn embedded_preview_times_out_without_a_document_and_rejects_invalid_session_urls() {
        let app = test::mock_builder()
            .build(test::mock_context(test::noop_assets()))
            .unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .build()
            .unwrap();
        let owner = window.as_ref();
        let preview_id = uuid::Uuid::new_v4();
        let bounds = || PreviewBounds { x: 0, y: 0, width: 320, height: 240 };

        let invalid = mount_embedded_file_preview(
            owner, "invalid URL".to_owned(), preview_id, bounds(), std::time::Duration::ZERO,
        )
        .await;
        assert!(matches!(invalid, Err(AppError::FilePreview(message)) if message.starts_with("Invalid preview URL")));
        assert!(embedded_file_preview(owner, preview_id).is_none());

        let unloaded = mount_embedded_file_preview(
            owner, "https://canvas.example.test/login/session_token".to_owned(),
            preview_id, bounds(), std::time::Duration::ZERO,
        )
        .await;
        assert!(matches!(unloaded, Err(AppError::FilePreview(message)) if message == "Canvas preview did not load"));
    }

    #[test]
    fn other_windows_cannot_control_the_embedded_preview() {
        let app = test::mock_builder()
            .build(test::mock_context(test::noop_assets()))
            .unwrap();
        let owner = WebviewWindowBuilder::new(&app, "owner", WebviewUrl::default())
            .build()
            .unwrap();
        let other = WebviewWindowBuilder::new(&app, "unrelated", WebviewUrl::default())
            .build()
            .unwrap();
        let preview_id = uuid::Uuid::new_v4();
        let preview = owner.as_ref().window().add_child(
            tauri::webview::WebviewBuilder::new(file_preview_label(preview_id), WebviewUrl::default()),
            PhysicalPosition::new(0, 0),
            PhysicalSize::new(320, 240),
        ).unwrap();

        assert!(embedded_file_preview(other.as_ref(), preview_id).is_none());
        assert_eq!(embedded_file_preview(owner.as_ref(), preview_id).unwrap().label(), preview.label());
        resize_embedded_file_preview(
            owner.as_ref().clone(), preview_id, PreviewBounds { x: 12, y: 8, width: 360, height: 280 },
        ).unwrap();
        close_embedded_file_preview(owner.as_ref().clone(), preview_id).unwrap();
    }
}

#[tauri::command]
async fn list_course_images(course_id: i64) -> Result<Vec<File>> {
    APP.list_course_images(course_id).await
}

#[tauri::command]
async fn list_course_members(course_id: i64) -> Result<Vec<crate::model::CourseMember>> {
    APP.list_course_members(course_id).await
}

#[tauri::command]
async fn list_course_users(course_id: i64) -> Result<Vec<User>> {
    APP.list_course_users(course_id).await
}

#[tauri::command]
async fn list_course_students(course_id: i64) -> Result<Vec<User>> {
    APP.list_course_students(course_id).await
}

#[tauri::command]
async fn get_course_syllabus(course_id: i64) -> Result<Course> {
    APP.get_course_syllabus(course_id).await
}

#[tauri::command]
async fn list_course_assignments(course_id: i64) -> Result<Vec<Assignment>> {
    APP.list_course_assignments(course_id).await
}

#[tauri::command]
async fn filter_course_qrcode_images(course_id: i64) -> Result<Vec<QRCodeScanResult>> {
    APP.filter_course_qrcode_images(course_id).await
}

#[tauri::command]
async fn scan_course_qrcodes(course_id: i64) -> Result<QRCodeScanReport> {
    APP.scan_course_qrcodes(course_id).await
}

#[tauri::command]
async fn list_folder_files(folder_id: i64) -> Result<Vec<File>> {
    APP.list_folder_files(folder_id).await
}

#[tauri::command]
async fn list_course_folders(course_id: i64) -> Result<Vec<Folder>> {
    APP.list_course_folders(course_id).await
}

#[tauri::command]
async fn list_my_folders() -> Result<Vec<Folder>> {
    APP.list_my_folders().await
}

#[tauri::command]
async fn list_folder_folders(folder_id: i64) -> Result<Vec<Folder>> {
    APP.list_folder_folders(folder_id).await
}

#[tauri::command]
async fn test_token(token: String, account_type: Option<model::AccountType>) -> Result<User> {
    diagnostics::protect_secret(&token);
    match account_type {
        Some(account_type) => APP.test_token_for_account(&token, &account_type).await,
        None => APP.test_token(&token).await,
    }
}

#[tauri::command]
async fn get_me() -> Result<User> {
    APP.get_me().await
}

#[tauri::command]
async fn get_config() -> AppConfig {
    APP.get_config().await
}

#[tauri::command]
async fn list_network_logs() -> Vec<NetworkRequestLog> {
    APP.list_network_logs().await
}

#[tauri::command]
async fn clear_network_logs() {
    APP.clear_network_logs().await
}

#[tauri::command]
async fn get_raw_config() -> Result<String> {
    APP.get_raw_config().await
}

#[tauri::command(async)]
fn check_path(path: String) -> bool {
    App::check_path(&path)
}

#[tauri::command]
async fn chat(prompt: String) -> Result<String> {
    APP.chat(prompt).await
}

#[tauri::command]
#[expect(clippy::too_many_arguments, reason = "Keep the named Tauri chat arguments compatible with existing clients")]
async fn canvas_agent_chat(
    workspace: Option<conversation_files::Scope>,
    request_id: String,
    messages: Vec<LLMChatMessage>,
    model_profile: Option<String>,
    history_access: Option<canvas_agent::conversation_history::HistoryAccess>,
    recording_topic_keys: Option<Vec<String>>,
    live: Option<crate::mcp::live::Snapshot>,
    proofread_target: Option<app::video_library::revision::Target>,
    on_event: tauri::ipc::Channel<external_agent::Event>,
) -> Result<canvas_agent::ChatReply> {
    canvas_agent::chat(workspace.map(|s| s.resolve()).transpose().map_err(crate::error::AppError::AgentReference)?, &request_id, &messages, live, model_profile.as_deref(), history_access, recording_topic_keys, proofread_target, on_event).await
}

#[tauri::command]
async fn check_balance(base_url: String, api_key: String, provider: String) -> Result<UserBalance> {
    static BALANCE_CLIENT: LazyLock<reqwest::Result<reqwest::Client>> = LazyLock::new(|| {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(15))
            .build()
    });
    let cli = BALANCE_CLIENT.as_ref().map_err(|error| AppError::LLMError(error.to_string()))?;
    let base = base_url.trim_end_matches('/');
    let auth = format!("Bearer {}", api_key);

    match provider.as_str() {
        "deepseek" => check_deepseek_balance(cli, base, &auth).await,
        "moonshot" => check_moonshot_balance(cli, base, &auth).await,
        "zhipu" => check_zhipu_balance(cli, &api_key).await,
        "minimax" => check_minimax_balance(cli, &auth).await,
        _ => Err(AppError::LLMError(format!(
            "Provider '{}' does not support balance query yet.",
            provider
        ))),
    }
}

#[tauri::command]
async fn export_users(users: Vec<User>, path: String) -> Result<()> {
    APP.export_users(&users, &path).await
}

#[tauri::command]
async fn open_file(name: String, kind: Option<String>, course: Option<utils::download::DownloadCourse>) -> Result<()> {
    APP.open_file(&name, kind.as_deref().unwrap_or("attachment"), course.as_ref()).await
}


#[tauri::command]
async fn get_file_sync_targets(course: Option<Course>) -> Result<SyncTargets> {
    APP.get_file_sync_targets(course.as_ref()).await
}

#[tauri::command]
async fn set_file_sync_targets(course: Option<Course>, account: Option<String>, settings: SyncTargetSettings) -> Result<SyncTargets> {
    APP.set_file_sync_targets(course.as_ref(), account.as_deref(), settings).await
}

#[tauri::command]
async fn list_scope_files(course_id: Option<i64>, folder_prefix: Option<String>) -> Result<Vec<ScopedFile>> {
    APP.list_scope_files(course_id, folder_prefix.as_deref()).await
}

#[tauri::command]
async fn plan_files_sync(request: SyncPlanRequest) -> Result<SyncPlan> {
    APP.plan_files_sync(request).await
}

#[tauri::command]
async fn plan_global_files_sync(request: GlobalSyncPlanRequest) -> Result<GlobalSyncPlan> {
    APP.plan_global_files_sync(request).await
}

#[tauri::command]
async fn inspect_files_local_status(course: Option<Course>, files: Vec<ScopedFile>, target_dir: Option<String>) -> Result<Vec<LocalStatus>> {
    APP.inspect_files_local_status(course.as_ref(), files, target_dir.as_deref()).await
}

#[tauri::command]
async fn delete_sync_local_files(course: Option<Course>, account: Option<String>, files: Vec<RemovedFile>) -> Result<()> {
    APP.delete_sync_local_files(course.as_ref(), account.as_deref(), files).await
}

#[tauri::command]
async fn prepare_sync_target_dir(course: Option<Course>, folder_path: Option<String>, target_dir: Option<String>) -> Result<String> {
    APP.prepare_sync_target_dir(course.as_ref(), folder_path.as_deref().unwrap_or_default(), target_dir.as_deref()).await
}

#[tauri::command]
async fn open_sync_target_dir(course: Option<Course>, folder_path: Option<String>, target_dir: Option<String>) -> Result<()> {
    APP.open_sync_target_dir(course.as_ref(), folder_path.as_deref().unwrap_or_default(), target_dir.as_deref()).await
}

#[tauri::command]
async fn open_course_file(name: String, course: Course, folder_path: String, target_dir: Option<String>, reveal: Option<bool>) -> Result<()> {
    APP.open_scoped_file(Some(&course), &folder_path, &name, target_dir.as_deref(), reveal.unwrap_or(false)).await
}

#[tauri::command]
async fn open_my_file(name: String, folder_path: String, target_dir: Option<String>, reveal: Option<bool>) -> Result<()> {
    APP.open_scoped_file(None, &folder_path, &name, target_dir.as_deref(), reveal.unwrap_or(false)).await
}

#[tauri::command]
async fn open_local_path(path: String) -> Result<()> {
    APP.open_local_path(&path)
}

#[tauri::command]
async fn reveal_local_path(path: String) -> Result<()> {
    APP.reveal_local_path(&path).await
}

#[tauri::command]
async fn read_synced_file_preview(course: Option<Course>, file: File, format: OutputFormat, convert: bool) -> Result<tauri::ipc::Response> {
    let bytes = APP.read_synced_file_preview(course.as_ref(), &file, format, convert).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn open_save_dir() -> Result<()> {
    APP.open_save_dir().await
}

#[tauri::command]
async fn open_config_dir() -> Result<()> {
    APP.open_config_dir().await
}

#[tauri::command]
async fn delete_file(file: File, course: Option<utils::download::DownloadCourse>) -> Result<()> {
    APP.delete_file(&file, course.as_ref()).await
}

#[tauri::command]
async fn delete_course_file(file: File, course: Course, folder_path: String) -> Result<()> {
    APP.delete_course_file(&file, &course, &folder_path).await
}

#[tauri::command]
async fn delete_my_file(file: File, folder_path: String) -> Result<()> {
    APP.delete_my_file(&file, &folder_path).await
}

#[tauri::command]
async fn delete_file_with_name(name: String, course: Option<utils::download::DownloadCourse>) -> Result<()> {
    APP.delete_file_with_name(&name, course.as_ref()).await
}

#[tauri::command]
async fn delete_path_file(path: String) -> Result<()> {
    tokio::fs::remove_file(path).await?;
    Ok(())
}

#[tauri::command]
async fn save_path_file(path: String, content: Vec<u8>, recording: Option<app::video_library::RecordingRequest>) -> Result<()> {
    let account = APP.video_data_account().await?;
    let output = APP.download_output().await?;
    tokio::fs::write(&path, content).await?;
    let path = std::path::Path::new(&path);
    output.register(path).await?;
    if let Some(recording) = recording {
        if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("srt")) {
            APP.record_local_video(&account, &recording.key, &export_fingerprint(&recording), VideoAsset { kind: AssetKind::Subtitle, track: 0 }, path, false).await?;
        }
    }
    Ok(())
}

#[tauri::command]
async fn download_directory(kind: String, course: Option<utils::download::DownloadCourse>, root: Option<String>) -> Result<String> {
    APP.download_directory(&kind, course.as_ref(), root.as_deref()).await
}

#[tauri::command]
async fn downloaded_files(account: String, request: app::downloads::DownloadRequest) -> std::result::Result<serde_json::Value, String> {
    APP.downloaded_files(account, request).await
}

#[tauri::command]
async fn export_excel(
    data: Vec<Vec<String>>,
    file_name: String,
    folder_path: String,
) -> Result<()> {
    APP.export_excel(&data, &file_name, &folder_path).await
}

#[tauri::command]
async fn download_file<R: Runtime>(window: Window<R>, file: File, course: Option<utils::download::DownloadCourse>) -> Result<()> {
    APP.download_file(&file, course.as_ref(), &|progress| {
        let _ = window.emit("download://progress", progress);
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn download_course_file<R: Runtime>(
    window: Window<R>,
    file: File, course: Course, folder_path: String,
    target_dir: Option<String>, override_name: Option<String>, save_path: Option<String>,
    account: Option<String>, keep_both: Option<bool>,
) -> Result<String> {
    let destination = DownloadDestination { target_dir, override_name, save_path, account, keep_both: keep_both.unwrap_or(false) };
    APP.download_scoped_file(&file, Some(&course), &folder_path, OutputFormat::Original, destination, |progress| { let _ = window.emit("download://progress", progress); }).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn download_course_file_as_pdf(
    file: File, course: Course, folder_path: String,
    target_dir: Option<String>, override_name: Option<String>, save_path: Option<String>,
    account: Option<String>, keep_both: Option<bool>,
) -> Result<String> {
    let destination = DownloadDestination { target_dir, override_name, save_path, account, keep_both: keep_both.unwrap_or(false) };
    APP.download_scoped_file(&file, Some(&course), &folder_path, OutputFormat::Pdf, destination, |_| {}).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn download_my_file<R: Runtime>(
    window: Window<R>,
    file: File, folder_path: String,
    target_dir: Option<String>, override_name: Option<String>, save_path: Option<String>,
    account: Option<String>, keep_both: Option<bool>,
) -> Result<String> {
    let destination = DownloadDestination { target_dir, override_name, save_path, account, keep_both: keep_both.unwrap_or(false) };
    APP.download_scoped_file(&file, None, &folder_path, OutputFormat::Original, destination, |progress| { let _ = window.emit("download://progress", progress); }).await
}

#[tauri::command]
async fn download_my_file_as_pdf(
    file: File, folder_path: String,
    target_dir: Option<String>, override_name: Option<String>, save_path: Option<String>,
    account: Option<String>, keep_both: Option<bool>,
) -> Result<String> {
    let destination = DownloadDestination { target_dir, override_name, save_path, account, keep_both: keep_both.unwrap_or(false) };
    APP.download_scoped_file(&file, None, &folder_path, OutputFormat::Pdf, destination, |_| {}).await
}

#[tauri::command]
async fn save_file_content(content: Vec<u8>, file_name: String, course: Option<utils::download::DownloadCourse>) -> Result<()> {
    APP.save_file_content(&content, &file_name, course.as_ref()).await
}

#[tauri::command]
async fn read_canvas_preview_file(file_id: i64, sample_only: Option<bool>) -> Result<tauri::ipc::Response> {
    let bytes = APP.read_canvas_preview_file(file_id, sample_only.unwrap_or(false)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn convert_pptx_to_pdf(mut file: File) -> Result<Vec<u8>> {
    let content = APP.convert_pptx_to_pdf(&mut file).await?;
    Ok(content)
}

#[tauri::command]
async fn convert_docx_to_pdf(mut file: File) -> Result<Vec<u8>> {
    let content = APP.convert_docx_to_pdf(&mut file).await?;
    Ok(content)
}

#[tauri::command]
async fn list_calendar_events(
    context_codes: Vec<String>,
    start_date: String,
    end_date: String,
    include_submission: Option<bool>,
    student_course_ids: Option<Vec<i64>>,
) -> Result<Vec<CalendarEvent>> {
    APP.list_calendar_events(
        &context_codes,
        &start_date,
        &end_date,
        include_submission.unwrap_or_default(),
        &student_course_ids.unwrap_or_default(),
    )
    .await
}

#[tauri::command]
async fn get_campus_schedule(start_date: String, end_date: String) -> app::campus_schedule::CampusSchedule {
    APP.get_campus_schedule(&start_date, &end_date).await
}

#[tauri::command]
async fn list_calendar_assignments_with_only_lock_dates(
    context_codes: Vec<String>,
    student_course_ids: Vec<i64>,
) -> model::CalendarLockDates {
    APP.list_calendar_assignments_with_only_lock_dates(&context_codes, student_course_ids).await
}

#[tauri::command]
async fn get_folder_by_id(folder_id: i64) -> Result<Folder> {
    APP.get_folder_by_id(folder_id).await
}

#[tauri::command]
async fn get_colors() -> Result<Colors> {
    APP.get_colors().await
}

#[tauri::command]
async fn save_config(config: AppConfig) -> Result<()> {
    diagnostics::protect_config(&config);
    tracing::info!("Saving application configuration");
    APP.save_config(config).await
}

#[tauri::command]
async fn upload_submission_file(
    course_id: i64,
    assignment_id: i64,
    file_path: String,
    file_name: String,
) -> Result<File> {
    APP.upload_submission_file(course_id, assignment_id, &file_path, &file_name)
        .await
}

#[tauri::command]
async fn submit_assignment(
    course_id: i64,
    assignment_id: i64,
    mut file_paths: Vec<String>,
    comment: Option<String>,
    project_files: Option<conversation_files::SubmissionFiles>,
    account: Account,
    account_type: model::AccountType,
) -> std::result::Result<(), String> {
    let _account = external_agent::ACCOUNT_CHANGE.read().await;
    if !APP.matches_submission_account(&account, &account_type).await {
        return Err("账号或站点已切换，请重新打开作业。".into());
    }
    let target = APP.submission_target(course_id, assignment_id).await;
    let _snapshot = if let Some(project) = project_files {
        let (temp, staged) = tauri::async_runtime::spawn_blocking(move || {
            let temp = project.stage(course_id, &mut file_paths)?;
            Ok::<_, String>((temp, file_paths))
        }).await.map_err(|_| "读取课程工作区失败")??;
        file_paths = staged;
        Some(temp)
    } else {
        None
    };
    drop(_account);
    APP.submit_assignment(target, &file_paths, comment.as_deref())
        .await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn get_my_single_submission(course_id: i64, assignment_id: i64) -> Result<Submission> {
    APP.get_my_single_submission(course_id, assignment_id).await
}

#[tauri::command]
async fn update_grade(
    course_id: i64,
    assignment_id: i64,
    student_id: i64,
    grade: Option<String>,
    comment: Option<String>,
) -> Result<()> {
    APP.update_grade(
        course_id,
        assignment_id,
        student_id,
        grade.as_deref(),
        comment.as_deref(),
    )
    .await
}

#[tauri::command]
async fn delete_submission_comment(
    course_id: i64,
    assignment_id: i64,
    student_id: i64,
    comment_id: i64,
) -> Result<()> {
    APP.delete_submission_comment(
        course_id,
        assignment_id,
        &student_id.to_string(),
        comment_id,
    )
    .await
}

#[tauri::command]
async fn delete_my_submission_comment(
    course_id: i64,
    assignment_id: i64,
    comment_id: i64,
) -> Result<()> {
    APP.delete_submission_comment(course_id, assignment_id, "self", comment_id)
        .await
}

#[tauri::command]
async fn modify_assignment_ddl(
    course_id: i64,
    assignment_id: i64,
    due_at: Option<String>,
    lock_at: Option<String>,
) -> Result<()> {
    APP.modify_assignment_ddl(
        course_id,
        assignment_id,
        due_at.as_deref(),
        lock_at.as_deref(),
    )
    .await
}

#[tauri::command]
async fn modify_assignment_ddl_override(
    course_id: i64,
    assignment_id: i64,
    override_id: i64,
    due_at: Option<String>,
    lock_at: Option<String>,
) -> Result<()> {
    APP.modify_assignment_ddl_override(
        course_id,
        assignment_id,
        override_id,
        due_at.as_deref(),
        lock_at.as_deref(),
    )
    .await
}

#[tauri::command]
async fn delete_assignment_ddl_override(
    course_id: i64,
    assignment_id: i64,
    override_id: i64,
) -> Result<()> {
    APP.delete_assignment_ddl_override(course_id, assignment_id, override_id)
        .await
}

#[tauri::command]
async fn add_assignment_ddl_override(
    course_id: i64,
    assignment_id: i64,
    student_id: i64,
    title: String,
    due_at: Option<String>,
    lock_at: Option<String>,
) -> Result<()> {
    APP.add_assignment_ddl_override(
        course_id,
        assignment_id,
        student_id,
        &title,
        due_at.as_deref(),
        lock_at.as_deref(),
    )
    .await
}

// Apis for course video
#[tauri::command]
async fn get_uuid() -> Result<Option<String>> {
    APP.get_uuid().await
}

#[tauri::command]
async fn express_login(uuid: String) -> Result<Option<String>> {
    APP.express_login(&uuid).await
}

#[tauri::command]
async fn login_video_website() -> Result<()> {
    APP.login_video_website().await
}

#[tauri::command]
async fn get_canvas_videos(course_id: i64) -> Result<Vec<CanvasVideo>> {
    APP.get_canvas_videos(course_id).await
}

#[tauri::command]
async fn get_academic_calendar(start_year: i32) -> Result<Option<app::academic_calendar::AcademicCalendar>> {
    Ok(app::academic_calendar::get(start_year).await)
}

#[tauri::command]
async fn get_video_live_sessions(canvas_course_id: Option<i64>, teaching_class_id: Option<i64>) -> Result<CanvasLiveList> {
    APP.get_video_live_sessions(canvas_course_id, teaching_class_id).await
}

#[tauri::command]
async fn get_video_live_info(course_id: String, canvas_course_id: Option<i64>, teaching_class_id: Option<i64>) -> Result<CanvasLiveInfo> {
    APP.get_video_live_info(&course_id, canvas_course_id, teaching_class_id).await
}

#[tauri::command]
async fn list_video_space_courses() -> Result<Vec<Course>> {
    APP.list_video_space_courses().await
}

#[tauri::command]
async fn get_video_space_videos(teaching_class_id: i64) -> Result<Vec<CanvasVideo>> {
    APP.get_video_space_videos(teaching_class_id).await
}

#[tauri::command]
async fn get_legacy_videos(
    course_id: i64,
    course_name: String,
    term_name: String,
    teacher_names: Vec<String>,
) -> Result<Vec<CanvasVideo>> {
    APP.get_legacy_videos(course_id, &course_name, &term_name, &teacher_names)
        .await
}

#[tauri::command]
async fn login_canvas_website() -> Result<()> {
    APP.login_canvas_website().await
}

#[tauri::command]
async fn read_zhiyuan_api_key() -> client::zhiyuan_import::ZhiyuanKeyResult {
    let config = APP.get_config().await;
    client::zhiyuan_import::read_zhiyuan_key(&config.ja_auth_cookie).await
}

#[tauri::command]
async fn check_extra_login_status() -> Result<bool> {
    APP.check_extra_login_status().await
}

#[tauri::command]
async fn get_video_course(subject_id: i64, tecl_id: i64) -> Result<Option<VideoCourse>> {
    APP.get_video_course(subject_id, tecl_id).await
}

#[tauri::command]
async fn get_video_info(video_id: i64) -> Result<VideoInfo> {
    APP.get_video_info(video_id).await
}

#[tauri::command]
async fn get_canvas_video_info(video_id: String) -> Result<VideoInfo> {
    APP.get_canvas_video_info(&video_id).await
}

#[tauri::command]
async fn get_video_play_info(source: VideoSource, video_id: String) -> Result<VideoInfo> {
    APP.get_video_play_info(source, &video_id).await
}

#[tauri::command]
async fn prepare_proxy() -> Result<bool> {
    APP.prepare_proxy().await
}

#[tauri::command]
async fn stop_proxy() {
    APP.stop_proxy().await
}

#[tauri::command]
async fn download_video<R: Runtime>(
    window: Window<R>,
    video: VideoPlayInfo,
    save_name: String,
    course: Option<utils::download::DownloadCourse>,
    recording: Option<app::video_library::RecordingRequest>,
    track_number: Option<usize>,
) -> Result<()> {
    let account = APP.video_data_account().await?;
    let window = Arc::new(window);
    let path = APP.download_video(&video, &save_name, course.as_ref(), move |progress| {
        let _ = window.clone().emit("video_download://progress", progress);
    }).await?;
    if let (Some(recording), Some(number @ 1..=100)) = (recording, track_number) {
        APP.record_local_video(&account, &recording.key, &export_fingerprint(&recording), VideoAsset::video(number), &path, number > 1 && app::video_sync::requires_audio(&video)).await?;
    }
    Ok(())
}

#[tauri::command]
async fn download_subtitle(canvas_course_id: i64, save_path: String) -> Result<()> {
    APP.download_subtitle(canvas_course_id, &save_path).await
}

#[tauri::command]
async fn get_video_subtitle_versions(request: app::video_library::RecordingRequest) -> Result<app::video_library::VideoSubtitleVersions> {
    APP.get_video_subtitle_versions(request).await
}

#[tauri::command]
async fn get_video_subtitle_srt(request: app::video_library::RecordingRequest) -> Result<String> {
    APP.get_video_subtitle_srt(request).await
}

#[tauri::command]
async fn reset_video_subtitle_proofread(request: app::video_library::RecordingRequest) -> Result<app::video_library::VideoMaterial> {
    APP.reset_video_subtitle_proofread(request).await
}

#[tauri::command]
async fn proofread_video_subtitles(
    request: app::video_library::RecordingRequest,
    request_id: String,
    canvas_course_id: Option<i64>,
    refresh: bool,
    instructions: Option<String>,
    on_event: tauri::ipc::Channel<external_agent::Event>,
) -> Result<app::video_library::ProofreadVideoResult> {
    canvas_agent::run_temporary(&request_id, APP.proofread_video_subtitles(
        request, canvas_course_id.filter(|id| *id > 0), refresh, instructions.as_deref().unwrap_or_default().trim(),
        on_event,
    )).await?.ok_or_else(|| crate::error::AppError::LLMError("精校已取消".into()))
}

#[tauri::command]
#[allow(clippy::too_many_arguments, reason = "Keep the existing export IPC fields compatible")]
async fn export_video_materials(
    requests: Vec<app::video_library::RecordingRequest>,
    kind: String,
    directory: String,
    name: String,
    all_tracks: bool,
    track_numbers: Option<Vec<usize>>,
    composition: Option<model::VideoComposition>,
    dub_silent_tracks: Option<bool>,
    subtitle_embed: Option<app::video_library::SubtitleEmbedMode>,
    on_progress: tauri::ipc::Channel<app::video_library::ExportProgress>,
) -> Result<app::video_library::ExportResult> {
    let tracks = app::video_library::VideoExportTracks {
        composition,
        numbers: track_numbers.or_else(|| (!all_tracks).then(|| vec![1])),
        dub_silent_tracks: dub_silent_tracks.unwrap_or_default(),
        subtitle_embed: subtitle_embed.unwrap_or_default(),
    };
    APP.export_video_materials(requests, kind, directory, name, tracks, Arc::new(move |progress| { let _ = on_progress.send(progress); }))
        .await
}

#[tauri::command]
async fn get_video_chapters(request: app::video_library::RecordingRequest) -> Result<Vec<client::video::VideoChapterSegment>> {
    Ok(APP.get_video_chapters(request).await)
}

#[tauri::command]
async fn get_video_sync_settings(account: String, course: utils::download::DownloadCourse) -> Result<VideoSyncSettings> {
    APP.video_sync_settings(&account, &course).await
}

#[tauri::command]
async fn get_video_sync_status(account: String, keys: Vec<String>) -> Result<std::collections::BTreeMap<String, Vec<SyncedAsset>>> {
    APP.video_sync_status(&account, &keys).await
}

#[tauri::command]
async fn plan_video_sync(request: VideoSyncRequest, operation_id: uuid::Uuid, on_progress: tauri::ipc::Channel<VideoSyncProgress>) -> Result<VideoSyncPlan> {
    APP.plan_video_sync(&request, operation_id, &move |progress| { let _ = on_progress.send(progress); }).await
}

#[tauri::command]
async fn run_video_sync(request: VideoSyncRequest, operation_id: uuid::Uuid, on_progress: tauri::ipc::Channel<VideoSyncProgress>) -> Result<VideoSyncResult> {
    APP.run_video_sync(request, operation_id, Arc::new(move |progress| { let _ = on_progress.send(progress); })).await
}

#[tauri::command]
async fn save_video_sync_settings(request: VideoSyncRequest) -> Result<()> {
    APP.save_video_sync_settings(&request).await
}

#[tauri::command]
fn create_video_sync_cache(webview: Webview, account: String, key: String) -> tauri::ResourceId {
    webview
        .resources_table()
        .add(VideoSyncCache::new(account, key))
}

#[tauri::command]
async fn run_video_sync_item(
    webview: Webview,
    request: VideoSyncRequest,
    operation_id: uuid::Uuid,
    cache_id: Option<tauri::ResourceId>,
    on_progress: tauri::ipc::Channel<VideoSyncProgress>,
) -> Result<VideoSyncItemResult> {
    let cache = cache_id
        .map(|id| webview.resources_table().get::<VideoSyncCache>(id))
        .transpose()
        .map_err(|_| AppError::VideoMetadataError("同步机位缓存已关闭".into()))?;
    APP.run_video_sync_item(
        request,
        operation_id,
        cache,
        Arc::new(move |progress| {
            let _ = on_progress.send(progress);
        }),
    )
    .await
}

#[tauri::command]
async fn cancel_video_sync(operation_id: uuid::Uuid) {
    cancel_video_sync_operation(operation_id).await;
}

#[tauri::command]
async fn get_video_media(account: String, keys: Vec<String>) -> Result<Vec<app::video_media::VideoMediaUrl>> {
    APP.video_media_urls(&account, &keys).await
}

#[tauri::command(async)]
fn create_video_export_directory(directory: String, course: String) -> Result<String> {
    app::video_library::create_export_directory(&directory, &course)
}

#[tauri::command]
async fn download_ppt<R: Runtime>(
    window: Window<R>,
    course_id: i64,
    save_path: String,
    recording: Option<app::video_library::RecordingRequest>,
) -> Result<Vec<String>> {
    let account = APP.video_data_account().await?;
    let window = Arc::new(window);
    let notes = APP.download_ppt(course_id, &save_path, move |progress| {
        let _ = window.clone().emit("ppt_download://progress", progress);
    }).await?;
    if let Some(recording) = recording {
        APP.record_local_video(&account, &recording.key, &export_fingerprint(&recording), VideoAsset { kind: AssetKind::Ppt, track: 0 }, std::path::Path::new(&save_path), false).await?;
    }
    Ok(notes)
}

// Apis for jbox
#[tauri::command]
async fn login_jbox() -> Result<()> {
    APP.login_jbox().await
}


#[tauri::command]
async fn list_jbox_directory(path: String) -> Result<Vec<model::JBoxEntry>> {
    APP.list_jbox_directory(&path).await
}

#[tauri::command]
async fn browse_jbox_directory(
    path: String,
    fallback_to_ancestor: bool,
) -> Result<app::jbox::JBoxDirectoryBrowse> {
    APP.browse_jbox_directory(&path, fallback_to_ancestor).await
}

#[tauri::command]
async fn get_jbox_file_open_url(path: String) -> Result<String> {
    APP.get_jbox_file_open_url(&path).await
}

#[tauri::command]
async fn get_jbox_folder_open_url(path: String, fallback_to_ancestor: bool) -> Result<String> {
    APP.get_jbox_folder_open_url(&path, fallback_to_ancestor).await
}

#[tauri::command]
async fn create_jbox_directory(path: String) -> Result<()> {
    APP.create_jbox_directory(&path).await
}

#[tauri::command]
async fn upload_file<R: Runtime>(
    window: Window<R>, file: File, save_dir: String,
    conflict_strategy: Option<model::JBoxConflictStrategy>, sync_record: Option<CloudSyncRecord>, override_name: Option<String>,
) -> Result<model::ConfirmChunkUploadResult> {
    APP.upload_scoped_file(&file, &save_dir, OutputFormat::Original, conflict_strategy.unwrap_or(model::JBoxConflictStrategy::Rename),
        sync_record, override_name.as_deref(), |progress| {
            let _ = window.emit("file_upload://progress", progress);
        }).await
}

#[tauri::command]
async fn upload_file_as_pdf<R: Runtime>(
    window: Window<R>, file: File, save_dir: String,
    conflict_strategy: Option<model::JBoxConflictStrategy>, sync_record: Option<CloudSyncRecord>, override_name: Option<String>,
) -> Result<model::ConfirmChunkUploadResult> {
    APP.upload_scoped_file(&file, &save_dir, OutputFormat::Pdf, conflict_strategy.unwrap_or(model::JBoxConflictStrategy::Rename),
        sync_record, override_name.as_deref(), |progress| {
            let _ = window.emit("file_upload://progress", progress);
        }).await
}

#[tauri::command]
fn console_log(log_level: i32, message: String, context: String) {
    match log_level.into() {
        LogLevel::Debug => {
            tracing::debug!(
                target: "frontend_console",
                context = context,
                message = message
            )
        }
        LogLevel::Info => {
            tracing::info!(
                target: "frontend_console",
                context = context,
                message = message
            )
        }
        LogLevel::Warn => {
            tracing::warn!(
                target: "frontend_console",
                context = context,
                message = message
            )
        }
        LogLevel::Error => {
            tracing::error!(
                target: "frontend_console",
                context = context,
                message = message
            )
        }
    };
}

#[tauri::command]
async fn list_external_module_items(course_id: i64) -> Result<Vec<ModuleItem>> {
    APP.list_external_module_items(course_id).await
}

#[tauri::command]
async fn mcp_running() -> bool {
    APP.mcp_running().await
}

#[tauri::command]
async fn start_mcp_server() -> Result<bool> {
    APP.start_mcp().await
}

#[tauri::command]
async fn stop_mcp_server() {
    APP.stop_mcp().await
}

#[tauri::command]
fn native_unread_badge(count: u32) -> bool {
    #[cfg(windows)]
    {
        use windows::UI::Notifications::{BadgeNotification, BadgeUpdateManager};
        use windows::Data::Xml::Dom::XmlDocument;
        // Windows can decline native badges for an unpackaged desktop app.
        let update = || -> windows::core::Result<()> {
            let updater = BadgeUpdateManager::CreateBadgeUpdaterForApplication()?;
            if count == 0 {
                return updater.Clear();
            }
            let doc = XmlDocument::new()?;
            doc.LoadXml(&windows::core::HSTRING::from(format!(r#"<badge value="{}"/>"#, count.min(99))))?;
            updater.Update(&BadgeNotification::CreateBadgeNotification(&doc)?)
        };
        update().is_ok()
    }
    #[cfg(not(windows))]
    {
        let _ = count;
        false
    }
}

#[tauri::command]
fn notify_live_attendance(app: tauri::AppHandle) -> std::result::Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title("课堂签到")
        .body("直播中出现了签到二维码，请回到课堂扫码。")
        .show()
        .map_err(|e| e.to_string())
}

#[tokio::main]
async fn main() -> Result<()> {
    let log_directory = App::config_dir().map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir().join("SJTU-Canvas-Helper"));
    diagnostics::init(log_directory);
    if let Err(error) = APP.init().await {
        tracing::error!(error = %error, "Application initialization failed");
        return Err(error);
    }
    tokio::spawn(async {
        if let Err(error) = APP.refresh_video_oauth_key().await {
            tracing::debug!(%error, "Could not refresh the saved video login");
        }
    });
    if APP.get_config().await.mcp_enabled {
        if let Err(error) = APP.start_mcp().await {
            // The workspace offers a direct link to repair the port.
            tracing::error!(error = %error, "MCP initialization failed");
        }
    }
    let mut context = tauri::generate_context!();
    // Choose the frame before the HWND is created, including during onboarding.
    if cfg!(windows) {
        if let Some(main) = context.config_mut().app.windows.iter_mut().find(|w| w.label == "main") {
            main.decorations = false;
        }
    }
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(windows)]
            if let Some(main) = app.get_window("main") {
                install_fullscreen_fix(main.hwnd()?.0);
            }
            Ok(())
        })
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            system_drag::start_canvas_drag,
            app_data,
            conversation_files::conversation_files,
            conversation_files::conversation_file_bytes,
            read_log_content,
            read_diagnostic_report,
            save_diagnostic_report,
            open_log_directory,
            console_log,
            is_ffmpeg_installed,
            run_video_aggregate,
            collect_relationship,
            switch_account,
            create_account,
            delete_account,
            read_account_info,
            list_accounts,
            list_courses,
            get_course_syllabus,
            list_user_submissions,
            get_full_discussion,
            list_discussion_topics,
            sync_course_files,
            list_course_files,
            open_embedded_file_preview,
            resize_embedded_file_preview,
            close_embedded_file_preview,
            open_file_preview_window,
            preview::open_local_preview_window,
            preview::local_preview_source,
            preview::local_preview_bytes,
            preview::save_preview_bytes,
            preview::download_preview_original,
            preview::convert_preview_office,
            preview::convert_preview_tiff,
            list_course_images,
            list_course_members,
            list_course_users,
            list_course_students,
            list_course_assignments,
            list_course_assignment_submissions,
            filter_course_qrcode_images,
            scan_course_qrcodes,
            get_single_course_assignment_submission,
            export_excel,
            list_folder_files,
            list_course_folders,
            list_my_folders,
            list_folder_folders,
            list_calendar_events,
            list_calendar_assignments_with_only_lock_dates,
            get_campus_schedule,
            test_token,
            upload_submission_file,
            submit_assignment,
            get_me,
            get_folder_by_id,
            get_colors,
            get_config,
            list_network_logs,
            clear_network_logs,
            get_raw_config,
            save_config,
            save_file_content,
            get_file_sync_targets,
            set_file_sync_targets,
            list_scope_files,
            plan_files_sync,
            plan_global_files_sync,
            inspect_files_local_status,
            delete_sync_local_files,
            prepare_sync_target_dir,
            open_sync_target_dir,
            open_course_file,
            open_my_file,
            open_file,
            open_save_dir,
            open_local_path,
            reveal_local_path,
            read_synced_file_preview,
            open_config_dir,
            delete_file,
            delete_file_with_name,
            delete_path_file,
            save_path_file,
            download_directory,
            downloaded_files,
            delete_course_file,
            delete_my_file,
            download_file,
            download_course_file,
            download_my_file,
            download_course_file_as_pdf,
            download_my_file_as_pdf,
            check_path,
            export_users,
            update_grade,
            delete_submission_comment,
            delete_my_submission_comment,
            modify_assignment_ddl,
            modify_assignment_ddl_override,
            add_assignment_ddl_override,
            delete_assignment_ddl_override,
            get_my_single_submission,
            // Utils
            read_canvas_preview_file,
            convert_pptx_to_pdf,
            convert_docx_to_pdf,
            // Apis for course video
            get_uuid,
            express_login,
            get_canvas_videos,
            get_academic_calendar,
            get_video_live_sessions,
            get_video_live_info,
            app::class_audio::read_class_audio,
            notify_live_attendance,
            native_unread_badge,
            list_video_space_courses,
            get_video_space_videos,
            get_legacy_videos,
            login_canvas_website,
            check_extra_login_status,
            read_zhiyuan_api_key,
            get_video_course,
            get_video_info,
            get_canvas_video_info,
            get_video_play_info,
            download_video,
            login_video_website,
            prepare_proxy,
            stop_proxy,
            download_subtitle,
            get_video_subtitle_srt,
            get_video_subtitle_versions,
            proofread_video_subtitles,
            reset_video_subtitle_proofread,
            export_video_materials,
            get_video_chapters,
            get_video_sync_settings,
            get_video_sync_status,
            plan_video_sync,
            run_video_sync,
            save_video_sync_settings,
            create_video_sync_cache,
            run_video_sync_item,
            cancel_video_sync,
            get_video_media,
            create_video_export_directory,
            download_ppt,
            list_external_module_items,
            // Apis for jbox
            login_jbox,
            upload_file,
            upload_file_as_pdf,
            list_jbox_directory,
            browse_jbox_directory,
            get_jbox_file_open_url,
            get_jbox_folder_open_url,
            create_jbox_directory,
            // Annual Report
            generate_annual_report,
            // LLM
            chat,
            canvas_agent_chat,
            canvas_agent::interaction::resolve_agent_interaction,
            canvas_agent::stop_canvas_agent,
            agent_reference::list_agent_references,
            agent_reference::get_agent_reference_file,
            agent_reference::get_agent_reference_video,
            external_agent::list_external_agents,
            external_agent::probe_external_agent,
            external_agent::start_external_agent,
            external_agent::prepare_external_agent,
            external_agent::set_external_agent_option,
            external_agent::configure_external_agent,
            external_agent::compact_external_agent,
            external_agent::set_external_agent_title,
            external_agent::mark_codex_turn_read,
            external_agent::prompt_external_agent,
            external_agent::stop_external_agent,
            external_agent::close_external_agent,
            check_balance,
            // MCP server
            mcp_running,
            start_mcp_server,
            stop_mcp_server
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                tracing::info!("App exiting, cleaning up MCP server");
                let handle = std::thread::spawn(|| {
                    let rt = tokio::runtime::Runtime::new().unwrap();
                    rt.block_on(async {
                        external_agent::close_all().await;
                        APP.stop_mcp().await;
                        APP.stop_proxy().await;
                    });
                });
                let _ = handle.join();
            }
        });
    Ok(())
}
