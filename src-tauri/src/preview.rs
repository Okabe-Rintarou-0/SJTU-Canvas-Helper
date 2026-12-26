//! A built-in preview opens a local app webview. Keep signed URLs and temporary
//! file bytes out of window URLs, history, local storage and broadcast events.
use crate::error::{AppError, Result};
use crate::{model::File, APP};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Manager, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent};

struct PendingPreview {
    source: Value,
    bytes: Option<Vec<u8>>,
}

static PENDING: LazyLock<Mutex<HashMap<String, PendingPreview>>> = LazyLock::new(Default::default);

fn invalid() -> AppError {
    AppError::FilePreview("预览数据无效或已过期，请重新打开文件。".into())
}

fn header(request: &Request<'_>, name: &str) -> Result<String> {
    let value = request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(invalid)?;
    urlencoding::decode(value)
        .map(|v| v.into_owned())
        .map_err(|_| invalid())
}

fn remove(label: &str) {
    if let Ok(mut pending) = PENDING.lock() {
        pending.remove(label);
    }
}

#[tauri::command]
pub(crate) async fn open_local_preview_window(
    webview: Webview,
    request: Request<'_>,
) -> Result<()> {
    if webview.label() != "main" && !webview.label().starts_with("local-preview-") {
        return Err(invalid());
    }
    let (source, bytes) = match request.body() {
        InvokeBody::Json(metadata) => (metadata.clone(), None),
        InvokeBody::Raw(data) => {
            let name = header(&request, "x-preview-name")?;
            let position: Value = serde_json::from_str(&header(&request, "x-preview-position")?)
                .map_err(|_| invalid())?;
            (
                json!({ "name": name, "position": position, "page": position["page"], "binary": true }),
                Some(data.clone()),
            )
        }
    };
    let title = source["name"].as_str().ok_or_else(invalid)?.to_owned();
    let label = format!("local-preview-{}", uuid::Uuid::new_v4());
    let app = webview.app_handle();
    let app_url = webview.url().map_err(|_| invalid())?;
    let navigation_url = app_url.clone();
    let browser = app.clone();
    PENDING
        .lock()
        .map_err(|_| invalid())?
        .insert(label.clone(), PendingPreview { source, bytes });
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::default())
        .title(title)
        .inner_size(1160.0, 820.0)
        .min_inner_size(420.0, 360.0)
        .center()
        // The tauri:// scheme on macOS and Linux has an opaque URL origin.
        .on_navigation(move |url| {
            url.scheme() == navigation_url.scheme()
                && url.host_str() == navigation_url.host_str()
                && url.port_or_known_default() == navigation_url.port_or_known_default()
        })
        .on_new_window(move |url, _| {
            crate::handle_preview_popup(&browser, &url, &app_url, None, |url| {
                crate::open_preview_url(&browser, url)
            })
        })
        .build()
        .map_err(|error| {
            remove(&label);
            AppError::FilePreview(error.to_string())
        })?;
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            remove(&label);
        }
    });
    Ok(())
}

// A window can only claim its own data. Consume the handoff as soon as the
// child has its copy, including when its parent closes the original dialog.
#[tauri::command]
pub(crate) fn local_preview_source(webview: Webview) -> Result<Value> {
    let mut pending = PENDING.lock().map_err(|_| invalid())?;
    let item = pending.get(webview.label()).ok_or_else(invalid)?;
    if item.bytes.is_some() {
        return Ok(item.source.clone());
    }
    Ok(pending.remove(webview.label()).ok_or_else(invalid)?.source)
}

#[tauri::command]
pub(crate) fn local_preview_bytes(webview: Webview) -> Result<Response> {
    let bytes = PENDING
        .lock()
        .map_err(|_| invalid())?
        .remove(webview.label())
        .and_then(|item| item.bytes)
        .ok_or_else(invalid)?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub(crate) async fn save_preview_bytes(request: Request<'_>) -> Result<()> {
    let path = header(&request, "x-preview-path")?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid());
    };
    let output = APP.download_output().await?;
    tokio::fs::write(&path, bytes).await?;
    output.register(Path::new(&path)).await
}

#[tauri::command]
pub(crate) async fn download_preview_original(file: File, path: String) -> Result<()> {
    APP.download_preview_original(&file, Path::new(&path)).await
}

#[tauri::command]
pub(crate) async fn convert_preview_office(request: Request<'_>) -> Result<Response> {
    let name = header(&request, "x-preview-name")?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid());
    };
    if bytes.len() > crate::client::basic::PREVIEW_FILE_LIMIT {
        return Err(AppError::PreviewFileTooLarge(
            crate::client::basic::PREVIEW_FILE_LIMIT_MB,
        ));
    }
    crate::app::App::convert_preview_bytes(&name, bytes.clone())
        .await
        .map(Response::new)
}

fn tiff_as_png(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut reader =
        image::io::Reader::with_format(std::io::Cursor::new(bytes), image::ImageFormat::Tiff);
    let mut limits = image::io::Limits::default();
    limits.max_image_width = Some(12_000);
    limits.max_image_height = Some(12_000);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let image = reader
        .decode()
        .map_err(|_| AppError::FilePreview("TIFF 图片过大或无法解析。".into()))?;
    let mut output = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut output, image::ImageOutputFormat::Png)
        .map_err(|_| invalid())?;
    Ok(output.into_inner())
}

#[tauri::command]
pub(crate) async fn convert_preview_tiff(request: Request<'_>) -> Result<Response> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid());
    };
    if bytes.len() > crate::client::basic::PREVIEW_FILE_LIMIT {
        return Err(AppError::PreviewFileTooLarge(
            crate::client::basic::PREVIEW_FILE_LIMIT_MB,
        ));
    }
    let bytes = bytes.clone();
    tokio::task::spawn_blocking(move || tiff_as_png(&bytes))
        .await?
        .map(Response::new)
}
