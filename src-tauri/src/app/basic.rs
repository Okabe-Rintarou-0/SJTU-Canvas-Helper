#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::process;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
static OFFICE_CONVERSION_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

use axum::{
    body::Body,
    extract::{OriginalUri, Path as RoutePath, State},
    http::{HeaderMap, Response, StatusCode},
    routing::get,
    Router,
};
use dirs::config_dir;
use error::{AppError, Result};
use futures::StreamExt;
use rust_xlsxwriter::Workbook;
use std::{
    ffi::{OsStr, OsString},
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, LazyLock},
    time::Duration,
};
use tauri::{Emitter, Runtime, Window};
use tokio::{io::AsyncBufReadExt, process::Command as TokioCommand};
use tokio::sync::RwLock;
use uuid::Uuid;
use crate::utils::download as outputs;

use crate::{
    client::{
        constants::{BASE_URL, JI_BASE_URL},
        Client,
    },
    error,
    model::*,
    utils,
};

use super::{
    constants::{COURSES_CACHE_KEY, ME_CACHE_KEY, RELATIONSHIP_CACHE_KEY},
    video_library::SubtitleEmbedMode,
    App,
};

fn find_ffmpeg_binary(path: Option<&OsStr>, fallbacks: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    let name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    path.into_iter()
        .flat_map(std::env::split_paths)
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| dir.join(name))
        .chain(fallbacks)
        .find_map(|candidate| {
            let metadata = candidate.metadata().ok()?;
            if !metadata.is_file() {
                return None;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if metadata.permissions().mode() & 0o111 == 0 {
                    return None;
                }
            }
            std::path::absolute(candidate).ok()
        })
}

#[cfg(target_os = "macos")]
fn ffmpeg_fallbacks() -> Vec<PathBuf> {
    let mut paths = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/local/bin/ffmpeg"]
        .map(PathBuf::from).to_vec();
    if let Some(home) = dirs::home_dir() {
        paths.extend([home.join(".local/bin/ffmpeg"), home.join("bin/ffmpeg")]);
    }
    paths.push(PathBuf::from("/nix/var/nix/profiles/default/bin/ffmpeg"));
    paths
}

#[cfg(target_os = "linux")]
fn ffmpeg_fallbacks() -> Vec<PathBuf> {
    let mut paths = ["/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg", "/snap/bin/ffmpeg"]
        .map(PathBuf::from).to_vec();
    paths.extend(dirs::home_dir().map(|home| home.join(".local/bin/ffmpeg")));
    paths
}

#[cfg(windows)]
fn ffmpeg_fallbacks() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for (variable, relative) in [
        ("SCOOP", "shims/ffmpeg.exe"),
        ("SCOOP_GLOBAL", "shims/ffmpeg.exe"),
        ("ChocolateyInstall", "bin/ffmpeg.exe"),
        ("ProgramData", "chocolatey/bin/ffmpeg.exe"),
        ("ProgramData", "scoop/shims/ffmpeg.exe"),
        ("ProgramFiles", "ffmpeg/bin/ffmpeg.exe"),
        ("ProgramFiles(x86)", "ffmpeg/bin/ffmpeg.exe"),
    ] {
        paths.extend(std::env::var_os(variable).map(|root| PathBuf::from(root).join(relative)));
    }
    paths.extend(dirs::home_dir().map(|home| home.join("scoop/shims/ffmpeg.exe")));
    if let Some(local) = dirs::data_local_dir() {
        let winget = local.join("Microsoft/WinGet");
        paths.push(winget.join("Links/ffmpeg.exe"));
        if let Ok(packages) = fs::read_dir(winget.join("Packages")) {
            for package in packages.flatten().filter(|entry| entry.file_name().to_string_lossy().contains(".FFmpeg")) {
                paths.push(package.path().join("bin/ffmpeg.exe"));
                if let Ok(versions) = fs::read_dir(package.path()) {
                    paths.extend(versions.flatten().map(|version| version.path().join("bin/ffmpeg.exe")));
                }
            }
        }
    }
    paths
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn ffmpeg_fallbacks() -> Vec<PathBuf> {
    Vec::new()
}

pub(crate) fn resolve_ffmpeg_binary() -> Option<PathBuf> {
    let path = std::env::var_os("PATH");
    find_ffmpeg_binary(path.as_deref(), std::iter::empty())
        .or_else(|| find_ffmpeg_binary(None, ffmpeg_fallbacks()))
}

pub(crate) fn ffmpeg_command() -> Option<TokioCommand> {
    let mut command = TokioCommand::new(resolve_ffmpeg_binary()?);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command.stdin(Stdio::null());
    Some(command)
}

fn build_video_aggregate_args(params: &VideoAggregateParams, subtitles: SubtitleEmbedMode) -> Vec<OsString> {
    use crate::model::VideoCorner::*;
    let layout = params.composition;
    let (base, inset) = if layout.screen_main { (1, 0) } else { (0, 1) };
    let position = match layout.corner {
        TopLeft => "0:0",
        TopRight => "W-w:0",
        BottomLeft => "0:H-h",
        BottomRight => "W-w:H-h",
    };
    let scale = f64::from(layout.size) / 100.0;
    let opacity = if layout.opacity < 100 {
        format!("format=rgba,colorchannelmixer=aa={},", f64::from(layout.opacity) / 100.0)
    } else {
        String::new()
    };
    // scale2ref supports older classroom installations of ffmpeg. Size is relative
    // to the canvas, independent of the inset camera's native resolution.
    let burn = if subtitles == SubtitleEmbedMode::Hard { ",subtitles=sub.srt" } else { "" };
    let filter = format!(
        "[{inset}:v:0]setpts=PTS-STARTPTS[small];[{base}:v:0]setpts=PTS-STARTPTS[large];\
         [small][large]scale2ref=w=trunc(iw*{scale}/2)*2:h=trunc(ow/mdar/2)*2[pip][base];\
         [pip]{opacity}setsar=1[overlay];[base][overlay]overlay={position}:eof_action=pass:format=auto,pad=ceil(iw/2)*2:ceil(ih/2)*2{burn}[out]"
    );
    let output = PathBuf::from(&params.output_dir).join(&params.output_name);
    let mut args = vec!["-nostdin", "-n", "-nostats", "-progress", "pipe:2",
        "-i", &params.main_video_path, "-i", &params.sub_video_path];
    if subtitles == SubtitleEmbedMode::Soft {
        args.extend(["-i", "sub.srt", "-map", "[out]", "-map", "0:a:0?", "-map", "2:0",
            "-c:s", "mov_text", "-metadata:s:s:0", "language=chi", "-disposition:s:0", "default"]);
    } else {
        args.extend(["-map", "[out]", "-map", "0:a:0?"]);
    }
    args.extend(["-filter_complex", &filter, "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
        "-c:a", "aac", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]);
    args.into_iter().map(OsString::from).chain([output.into_os_string()]).collect()
}

fn duration_us(line: &str) -> Option<u64> {
    let mut value = line.trim_start().strip_prefix("Duration: ")?.split(',').next()?.split(':');
    let hours = value.next()?.parse::<u64>().ok()?;
    let minutes = value.next()?.parse::<u64>().ok()?;
    let seconds = value.next()?.parse::<f64>().ok()?;
    let duration = (hours as f64 * 3600.0 + minutes as f64 * 60.0 + seconds) * 1e6;
    (duration.is_finite() && duration > 0.0).then_some(duration as u64)
}

// -progress emits encoded media time, independent of the encoder speed.
// Keep draining stderr even if the container does not declare a duration.
async fn ffmpeg_stderr_tail(
    stderr: impl tokio::io::AsyncRead + Unpin, primary: usize,
    progress: &(dyn Fn(u64, u64) + Sync), log: Option<&(dyn Fn(&str) + Sync)>,
) -> std::io::Result<Vec<u8>> {
    let mut reader = tokio::io::BufReader::new(stderr);
    let mut bytes = Vec::new();
    let mut tail = Vec::new();
    let mut selected = false;
    let mut total = 0;
    let input = format!("Input #{primary},");
    loop {
        bytes.clear();
        if reader.read_until(b'\n', &mut bytes).await? == 0 { break; }
        let line = String::from_utf8_lossy(&bytes);
        if line.starts_with("Input #") { selected = line.starts_with(&input); }
        if selected {
            if let Some(duration) = duration_us(&line) { total = duration; }
        }
        if let Some(us) = line.trim().strip_prefix("out_time_us=").and_then(|s| s.parse().ok()) {
            progress(us, total);
        }
        if let Some(log) = log { log(&line); }
        tail.extend_from_slice(&bytes);
        tail.drain(..tail.len().saturating_sub(8192));
    }
    Ok(tail)
}

const MY_CANVAS_FILES_FOLDER_NAME: &str = "我的Canvas文件";

fn normalized_open_path(path: &Path) -> String {
    let normalized =
        fs::canonicalize(path).unwrap_or_else(|_| path.components().collect::<PathBuf>());
    let display = outputs::display_path(&normalized);
    #[cfg(target_os = "windows")]
    let display = display.replace('/', "\\");
    display
}

#[cfg(all(test, target_os = "windows"))]
#[test]
fn normalizes_windows_paths_for_the_shell() {
    for (path, expected) in [
        ("D:/Canvas/课程, 作业 (1)/", r"D:\Canvas\课程, 作业 (1)"),
        (r"D:\Canvas\课件\", r"D:\Canvas\课件"),
        (r"D:\", r"D:\"),
        (r"\\?\D:\Canvas\课件\", r"D:\Canvas\课件"),
    ] {
        assert_eq!(normalized_open_path(Path::new(path)), expected);
    }
}

#[cfg(target_os = "windows")]
fn shell_reveal_path(path: &Path) -> String {
    outputs::display_path(path).replace('/', "\\")
}

#[cfg(target_os = "windows")]
fn select_in_file_manager(path: &Path) -> bool {
    use std::ptr::null;
    use windows_sys::Win32::{
        System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::Shell::{ILCreateFromPathW, SHOpenFolderAndSelectItems},
    };
    let path: Vec<_> = shell_reveal_path(path).encode_utf16().chain([0]).collect();
    // This runs on a blocking thread. Balance COM initialization and release
    // the shell item ID list after Explorer has received the request.
    unsafe {
        if CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32) < 0 {
            return false;
        }
        let item = ILCreateFromPathW(path.as_ptr());
        let selected = !item.is_null() && SHOpenFolderAndSelectItems(item, 0, null(), 0) >= 0;
        if !item.is_null() {
            CoTaskMemFree(item.cast());
        }
        CoUninitialize();
        selected
    }
}

#[cfg(target_os = "macos")]
fn select_in_file_manager(path: &Path) -> bool {
    Command::new("open").arg("-R").arg(path).status().is_ok_and(|status| status.success())
}

#[cfg(target_os = "linux")]
fn select_in_file_manager(path: &Path) -> bool {
    let Ok(url) = tauri::Url::from_file_path(path) else { return false };
    Command::new("gdbus")
        .args(["call", "--session", "--timeout", "3", "--dest", "org.freedesktop.FileManager1",
            "--object-path", "/org/freedesktop/FileManager1", "--method", "org.freedesktop.FileManager1.ShowItems"])
        .arg(format!("['{}']", url.as_str().replace('\\', "\\\\").replace('\'', "\\'")))
        .arg("''")
        .output().is_ok_and(|output| output.status.success())
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn select_in_file_manager(_path: &Path) -> bool {
    false
}

fn reveal_parent(path: &Path) -> &Path {
    path.parent().unwrap_or(path)
}

#[cfg(test)]
#[test]
fn reveal_falls_back_to_the_containing_directory() {
    #[cfg(target_os = "windows")]
    assert_eq!(shell_reveal_path(Path::new(r"\\?\UNC\server\课程\讲义.pdf")), r"\\server\课程\讲义.pdf");
    let parent = std::env::temp_dir();
    let missing = parent.join("不存在的讲义.pdf");
    assert_eq!(reveal_parent(&missing), parent);
}

fn canvas_stream_host(host: &str) -> bool {
    host == "live.sjtu.edu.cn" || host.strip_prefix("mss")
        .and_then(|rest| rest.strip_suffix(".sjtu.edu.cn"))
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
}

static PLAYLIST_URI_ATTRIBUTE: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r#"URI="([^"]+)""#).unwrap());

fn rewrite_live_playlist(playlist: &str, upstream: &str, proxy_origin: &str) -> String {
    let Ok(base) = tauri::Url::parse(upstream) else { return playlist.to_string(); };
    let rewrite = |uri: &str| -> String {
        let Ok(url) = base.join(uri) else { return uri.to_string(); };
        let Some(host) = url.host_str().filter(|host| canvas_stream_host(host)) else { return uri.to_string(); };
        if url.scheme() != "https" || url.port_or_known_default() != Some(443) { return uri.to_string(); }
        format!("{proxy_origin}/canvas-stream/{host}{}{}", url.path(),
            url.query().map(|query| format!("?{query}")).unwrap_or_default())
    };
    playlist.lines().map(|line| {
        if line.starts_with('#') {
            PLAYLIST_URI_ATTRIBUTE.replace_all(line, |captures: &regex::Captures| format!("URI=\"{}\"", rewrite(&captures[1]))).into_owned()
        } else if line.trim().is_empty() { line.to_string() }
        else { rewrite(line.trim()) }
    }).collect::<Vec<_>>().join("\n") + "\n"
}

#[derive(Clone)]
struct VideoProxy {
    client: reqwest::Client,
    origin: String,
}

#[derive(Clone, Copy)]
struct VideoUpstream<'a> {
    base: &'a str,
    referer: &'static str,
    origin: &'static str,
}

async fn proxy_video_request(
    client: &reqwest::Client,
    upstream: VideoUpstream<'_>,
    path: &str,
    query: Option<&str>,
    headers: HeaderMap,
    playlist_proxy_origin: Option<&str>,
) -> Response<Body> {
    let mut url = format!("{}/{}", upstream.base, path);
    if let Some(query) = query {
        url.push('?');
        url.push_str(query);
    }

    let mut request = client
        .get(&url)
        .header("Referer", upstream.referer)
        .header("Origin", upstream.origin)
        .header("Accept-Encoding", "identity");
    for name in ["Range", "If-Range", "Accept", "User-Agent"] {
        if let Some(value) = headers.get(name) {
            request = request.header(name, value.as_bytes());
        }
    }

    match request.send().await {
        Ok(response) => {
            let status = response.status();
            if let Some(proxy_origin) = playlist_proxy_origin.filter(|_| {
                status.is_success() && path.ends_with(".m3u8")
            }) {
                return match response.text().await {
                    Ok(playlist) => Response::builder()
                        .status(status.as_u16())
                        .header("Content-Type", "application/vnd.apple.mpegurl")
                        .header("Cache-Control", "no-store")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(Body::from(rewrite_live_playlist(&playlist, &url, proxy_origin)))
                        .unwrap(),
                    Err(_) => proxy_error(StatusCode::BAD_GATEWAY, "Failed to read live playlist"),
                };
            }
            let mut builder = Response::builder().status(status.as_u16());
            for (key, value) in response.headers() {
                if !matches!(
                    key.as_str(),
                    "te"
                        | "connection"
                        | "keep-alive"
                        | "proxy-authenticate"
                        | "proxy-authorization"
                        | "trailer"
                        | "transfer-encoding"
                        | "upgrade"
                        | "access-control-allow-origin"
                        | "access-control-expose-headers"
                ) {
                    builder = builder.header(key.as_str(), value.as_bytes());
                }
            }
            builder
                .header("Access-Control-Allow-Origin", "*")
                .header(
                    "Access-Control-Expose-Headers",
                    "Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag, Last-Modified",
                )
                .body(Body::from_stream(response.bytes_stream()))
                .unwrap()
        }
        Err(error) => {
            let message = if playlist_proxy_origin.is_some() {
                "Error connecting to live media".to_string()
            } else {
                format!("Error downloading video: {error}")
            };
            proxy_error(StatusCode::INTERNAL_SERVER_ERROR, message)
        }
    }
}

fn proxy_error(status: StatusCode, message: impl Into<Body>) -> Response<Body> {
    Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        .body(message.into())
        .unwrap()
}

fn video_proxy_routes(state: VideoProxy) -> Router {
    const COURSES: &str = "https://courses.sjtu.edu.cn";
    const VIDEO: &str = "https://v.sjtu.edu.cn";
    const VIDEO_REFERER: &str = "https://v.sjtu.edu.cn/";
    let upstreams = [
        ("/vod", VideoUpstream { base: "https://live.sjtu.edu.cn/vod", referer: COURSES, origin: COURSES }),
        ("/canvas-vod", VideoUpstream { base: "https://videos.sjtu.edu.cn/vod", referer: VIDEO_REFERER, origin: VIDEO }),
        ("/legacy-vod", VideoUpstream { base: "https://videos.sjtu.edu.cn/vod", referer: "https://courses.sjtu.edu.cn/", origin: COURSES }),
        ("/canvas-live", VideoUpstream { base: "https://live.sjtu.edu.cn", referer: VIDEO_REFERER, origin: VIDEO }),
    ];

    let mut routes = Router::new().route("/ready", get(|| async { StatusCode::OK }));
    for (prefix, upstream) in upstreams {
        let proxy = get(move |State(state): State<VideoProxy>, OriginalUri(uri): OriginalUri, headers: HeaderMap| async move {
            // Preserve the upstream URL's encoded path and query as sent by the player.
            let suffix = uri.path().strip_prefix(prefix).unwrap_or_default();
            let path = suffix.strip_prefix('/').unwrap_or(suffix);
            proxy_video_request(&state.client, upstream, path, uri.query(), headers, None).await
        });
        routes = routes
            .route(prefix, proxy.clone())
            .route(&format!("{prefix}/"), proxy.clone())
            .route(&format!("{prefix}/{{*path}}"), proxy);
    }

    #[derive(serde::Deserialize)]
    struct StreamHost {
        host: String,
    }

    let stream = get(|State(state): State<VideoProxy>, RoutePath(StreamHost { host }): RoutePath<StreamHost>, OriginalUri(uri): OriginalUri, headers: HeaderMap| async move {
        if !canvas_stream_host(&host) {
            return proxy_error(StatusCode::BAD_REQUEST, "Unsupported live media host");
        }
        let path = uri.path().splitn(4, '/').nth(3).unwrap_or_default();
        let base = format!("https://{host}");
        let upstream = VideoUpstream { base: &base, referer: VIDEO_REFERER, origin: VIDEO };
        proxy_video_request(&state.client, upstream, path, uri.query(), headers, Some(&state.origin)).await
    });
    routes
        .route("/canvas-stream/{host}", stream.clone())
        .route("/canvas-stream/{host}/", stream.clone())
        .route("/canvas-stream/{host}/{*path}", stream)
        .with_state(state)
}

impl App {
    fn ensure_directory(dir: &str) {
        let metadata = fs::metadata(dir);
        if metadata.is_err() {
            _ = fs::create_dir_all(dir);
        }
    }

    pub(crate) fn portable() -> bool {
        let exe_dir = std::env::current_exe()
            .map(|path| path.parent().unwrap().to_owned())
            .ok();

        if let Some(dir) = exe_dir {
            let portable_file = dir.join(".config/PORTABLE");
            portable_file.exists()
        } else {
            false
        }
    }

    pub fn config_dir() -> Result<String> {
        let directory = if App::portable() {
            std::env::current_exe()?.parent()
                .ok_or_else(|| std::io::Error::other("Application directory unavailable"))?
                .join(".config")
        } else {
            config_dir().ok_or_else(|| std::io::Error::other("Configuration directory unavailable"))?
                .join("SJTU-Canvas-Helper")
        };
        Ok(directory.to_str().ok_or_else(|| std::io::Error::other("Configuration path is not valid UTF-8"))?.to_owned())
    }

    fn save_account_info(account: &AccountInfo) -> Result<()> {
        let config_dir = App::config_dir()?;
        let account_path = format!("{}/{}", config_dir, "account.json");
        let content = serde_json::to_vec(account)?;
        fs::write(account_path, content)?;
        Ok(())
    }

    pub fn read_account_info() -> Result<AccountInfo> {
        let config_dir = App::config_dir()?;
        let account_path = format!("{}/{}", config_dir, "account.json");
        fs::metadata(&account_path)?;
        let content = fs::read(&account_path)?;
        utils::json::parse_json(&content)
    }

    pub fn account_exists(account: &Account) -> Result<bool> {
        let config_path = App::get_config_path(account);
        let exists = fs::metadata(config_path).is_ok();
        Ok(exists)
    }

    pub fn create_account(account: &Account) -> Result<()> {
        if *account == Account::Default {
            return Err(AppError::NotAllowedToCreateDefaultAccount);
        }
        if App::account_exists(account)? {
            return Err(AppError::AccountAlreadyExists);
        }
        let config = AppConfig::default();
        let config_path = App::get_config_path(account);
        let content = serde_json::to_vec(&config)?;
        fs::write(config_path, content)?;

        let mut account_info = App::read_account_info()?;
        account_info.all_accounts.push(account.clone());
        App::save_account_info(&account_info)?;
        Ok(())
    }

    pub fn list_accounts() -> Result<Vec<Account>> {
        let account_info = App::read_account_info()?;
        Ok(account_info.all_accounts)
    }

    pub async fn delete_account(&self, account: &Account) -> Result<()> {
        if *account == Account::Default {
            return Err(AppError::NotAllowedToDeleteDefaultAccount);
        }
        if !App::account_exists(account)? {
            return Err(AppError::AccountNotExists);
        }

        let config_path = App::get_config_path(account);
        fs::remove_file(&config_path)?;

        let current_account = self.current_account.read().await.clone();
        // if delete current account, then switch to default
        if *account == current_account {
            self.switch_account(&Default::default()).await?;
        }
        let mut account_info = App::read_account_info()?;
        for i in 0..account_info.all_accounts.len() {
            if account_info.all_accounts[i] == *account {
                account_info.all_accounts.remove(i);
                break;
            }
        }
        App::save_account_info(&account_info)?;
        Ok(())
    }

    fn invalidate_cache(&self) -> Result<()> {
        self.cache.clear()?;
        Ok(())
    }

    pub async fn switch_account(&self, account: &Account) -> Result<()> {
        if !App::account_exists(account)? {
            return Err(AppError::AccountNotExists);
        }
        let config_path = App::get_config_path(account);
        let config = App::read_config_from_file(&config_path)?;
        let _agent_account = crate::external_agent::ACCOUNT_CHANGE.write().await;
        self.agent_transcriptions.cancel_all().await;
        crate::canvas_agent::stop_all();
        crate::external_agent::close_all().await;
        crate::diagnostics::protect_config(&config);
        let base_url = Self::get_base_url(&config.account_type);
        self.client.configure_video_auth(&config.token, &config.ja_auth_cookie, true).await;
        Self::apply_llm_config(&config, &self.client).await?;
        self.client.set_debug_mode(config.debug_mode);
        {
            let mut current = self.config.write().await;
            self.client.set_base_url(base_url).await;
            self.invalidate_cache()?;
            *current = config;
        }

        let mut account_info = App::read_account_info()?;
        account_info.current_account = account.clone();
        App::save_account_info(&account_info)?;
        *self.current_account.write().await = account.clone();
        super::video_media::clear_media_grants().await;
        self.stop_mcp().await;
        if self.config.read().await.mcp_enabled {
            if let Err(error) = self.start_mcp().await {
                tracing::error!(%error, "MCP unavailable after account switch");
            }
        }
        Ok(())
    }

    fn get_base_url(tp: &AccountType) -> &'static str {
        if *tp == AccountType::JI {
            JI_BASE_URL
        } else {
            BASE_URL
        }
    }

    pub fn new() -> Self {
        let config_dir = App::config_dir().unwrap();
        App::ensure_directory(&config_dir);
        let account_info = match App::read_account_info() {
            Ok(account) => account,
            Err(_) => {
                let account = Default::default();
                App::save_account_info(&account).unwrap();
                account
            }
        };
        tracing::info!("Loaded current account configuration");
        let config_path = App::get_config_path(&account_info.current_account);
        let config = App::read_config_from_file(&config_path).unwrap_or_else(|error| {
            tracing::warn!(error = %error, "Could not read configuration; using defaults");
            AppConfig::default()
        });
        crate::diagnostics::protect_config(&config);

        let canvas_base_url = Self::get_base_url(&config.account_type);
        let llm_config = crate::client::EffectiveLlmConfig::from_app_config(&config);
        let client = Client::new_with_llm_config(canvas_base_url, llm_config);
        client.set_debug_mode(config.debug_mode);

        Self {
            client: Arc::new(client),
            current_account: RwLock::new(account_info.current_account),
            config: RwLock::new(config),
            handle: Default::default(),
            mcp_handle: Default::default(),
            cache: Default::default(),
            agent_transcriptions: Default::default(),
        }
    }

    pub async fn init(&self) -> Result<()> {
        let config = self.get_config().await;
        self.client.configure_video_auth(&config.token, &config.ja_auth_cookie, false).await;
        let cookies = &config.video_cookies;
        if !cookies.is_empty() {
            tracing::info!("Restoring saved video login");
            self.client.init_cookie(cookies);
        }
        Ok(())
    }

    pub async fn refresh_video_oauth_key(&self) -> Result<()> {
        let (account, initial) = {
            let _account_change = crate::external_agent::ACCOUNT_CHANGE.read().await;
            (self.current_account.read().await.clone(), self.get_config().await)
        };
        if initial.video_cookies.is_empty() {
            return Ok(());
        }
        let Some(key) = self.client.get_oauth_consumer_key().await? else {
            return Ok(());
        };

        // Serialize the write with settings changes and merge only the refreshed key.
        let _account_change = crate::external_agent::ACCOUNT_CHANGE.write().await;
        if *self.current_account.read().await != account {
            return Ok(());
        }
        let mut config = self.config.write().await;
        if config.account_type != initial.account_type
            || config.video_cookies != initial.video_cookies
            || config.ja_auth_cookie != initial.ja_auth_cookie
            || config.oauth_consumer_key != initial.oauth_consumer_key
            || config.oauth_consumer_key == key
        {
            return Ok(());
        }
        let mut refreshed = config.clone();
        refreshed.oauth_consumer_key = key;
        tokio::fs::write(App::get_config_path(&account), serde_json::to_vec(&refreshed)?).await?;
        *config = refreshed;
        Ok(())
    }

    async fn wait_proxy_ready(&self, proxy_port: u16) -> Result<bool> {
        let url = format!("http://localhost:{proxy_port}/ready");
        let client = reqwest::Client::builder().no_proxy().build()?;
        let timeout_cnt = 10;
        let mut cnt = 0;
        loop {
            if client.get(&url).send().await.is_ok_and(|response| response.status() == 200) {
                tracing::info!("Proxy ready check success");
                break Ok(true);
            }
            cnt += 1;
            if cnt >= timeout_cnt {
                tracing::info!("Proxy ready check timeout");
                break Ok(false);
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }

    pub async fn prepare_proxy(&self) -> Result<bool> {
        // Serialize startup so live and recording requests cannot bind the same port twice.
        let mut proxy_handle = self.handle.write().await;
        if proxy_handle.as_ref().is_some_and(|handle| !handle.is_finished()) {
            return Ok(true);
        }
        let proxy_port = self.config.read().await.proxy_port;

        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, proxy_port)).await
            .map_err(|error| {
                tracing::warn!(proxy_port, error = ?error, "Could not bind playback proxy");
                AppError::VideoDownloadError(format!(
                    "播放代理无法绑定 127.0.0.1:{proxy_port}：{error}。端口可能被其他程序绑定（包括未监听的连接），或被系统限制；请前往「设置 → 高级与实验 → 播放代理端口」更换端口，保存后返回重试"
                ))
            })?;
        let routes = video_proxy_routes(VideoProxy {
            client: reqwest::Client::builder().build()?,
            origin: format!("http://localhost:{proxy_port}"),
        }).merge(super::video_media::routes());
        *proxy_handle = Some(tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, routes).await {
                tracing::warn!(%error, "Playback proxy stopped");
            }
        }));
        let ready = self.wait_proxy_ready(proxy_port).await;
        if !matches!(ready, Ok(true)) {
            if let Some(handle) = proxy_handle.take() { handle.abort(); }
        }
        ready
    }

    pub async fn stop_proxy(&self) {
        let mut handle = self.handle.write().await;
        if let Some(handle) = handle.as_ref() {
            tracing::info!("stop proxy");
            handle.abort();
        }
        *handle = None;
    }

    async fn bind_local_port(service: &str, port: u16) -> Result<tokio::net::TcpListener> {
        if port == 0 {
            return Err(AppError::PortUnavailable(format!("{service}端口必须为 1–65535 之间的整数")));
        }
        tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await.map_err(|error| {
            tracing::warn!(service, port, %error, "Local port unavailable");
            let reason = match error.kind() {
                std::io::ErrorKind::AddrInUse => "已被占用",
                std::io::ErrorKind::PermissionDenied => "被系统限制或已被其他程序占用",
                _ => "无法使用",
            };
            AppError::PortUnavailable(format!("{service}端口 {port} {reason}，请更换端口后重试。"))
        })
    }

    pub async fn mcp_running(&self) -> bool {
        self.mcp_handle.read().await.as_ref().is_some_and(|task| !task.is_finished())
    }

    pub async fn start_mcp(&self) -> Result<bool> {
        let mut handle = self.mcp_handle.write().await;
        if handle.as_ref().is_some_and(|task| !task.is_finished()) {
            return Ok(true);
        }
        let port = self.config.read().await.mcp_port;
        let listener = Self::bind_local_port("MCP ", port).await?;
        *handle = Some(crate::mcp::start_mcp_server(listener));
        Ok(true)
    }

    pub async fn stop_mcp(&self) {
        let mut handle = self.mcp_handle.write().await;
        if let Some(task) = handle.take() {
            task.abort();
            let _ = task.await;
        }
    }

    fn read_config_from_file(config_path: &str) -> Result<AppConfig> {
        let content = fs::read(config_path)?;
        let config = utils::json::parse_json(&content)?;
        Ok(config)
    }

    pub(super) fn get_config_path(account: &Account) -> String {
        let config_dir = App::config_dir().unwrap();
        let mut config_file_name = "sjtu_canvas_helper_config".to_owned();
        if let Account::Custom(name) = account {
            config_file_name += &format!("_{name}");
        }
        let config_path = format!("{config_dir}/{config_file_name}.json");
        config_path
    }

    pub async fn get_config(&self) -> AppConfig {
        self.config.read().await.clone()
    }

    async fn update_runtime_config(&self, config: AppConfig) -> Result<AppConfig> {
        // Use the same lock order as startup so it cannot reuse a listener on the old port.
        let mut proxy_handle = self.handle.write().await;
        let mut current = self.config.write().await;
        let port_changed = current.proxy_port != config.proxy_port;
        if current.account_type != config.account_type {
            // Readers must never see the old token paired with a new site.
            self.client.set_base_url(Self::get_base_url(&config.account_type)).await;
        }
        if current.token != config.token || current.account_type != config.account_type
            || current.ja_auth_cookie != config.ja_auth_cookie
            || current.experimental_campus_schedule != config.experimental_campus_schedule
        {
            self.invalidate_cache()?;
        }
        let previous = std::mem::replace(&mut *current, config);
        drop(current);
        if port_changed {
            if let Some(handle) = proxy_handle.take() {
                handle.abort();
                // Release the socket before a player retries on the new port.
                let _ = handle.await;
            }
        }
        Ok(previous)
    }

    pub async fn get_raw_config(&self) -> Result<String> {
        let account = self.current_account.read().await.clone();
        let config_path = App::get_config_path(&account);
        let content = fs::read_to_string(config_path)?;
        Ok(content)
    }

    pub async fn list_courses(&self) -> Result<Vec<Course>> {
        let config = self.config.read().await;
        if let Some(cached_courses) = self.cache.get_recent(COURSES_CACHE_KEY, 300)? {
            return Ok(cached_courses);
        }
        let courses = self.client.list_courses(&config.token).await?;
        self.cache.set_recent(COURSES_CACHE_KEY, &courses)?;
        Ok(courses)
    }

    pub async fn list_user_submissions(
        &self,
        course_id: i64,
        student_ids: &[i64],
    ) -> Result<Vec<UserSubmissions>> {
        let config = self.config.read().await;
        self.client.list_user_submissions(course_id, student_ids, &config.token).await
    }

    pub async fn get_single_course_assignment_submission(
        &self,
        course_id: i64,
        assignment_id: i64,
        student_id: i64,
    ) -> Result<Submission> {
        self.client
            .get_single_course_assignment_submission(
                course_id,
                assignment_id,
                student_id,
                &self.config.read().await.token,
            )
            .await
    }

    pub async fn list_course_assignment_submissions(
        &self,
        course_id: i64,
        assignment_id: i64,
    ) -> Result<Vec<Submission>> {
        self.client
            .list_course_assignment_submissions(
                course_id,
                assignment_id,
                &self.config.read().await.token,
            )
            .await
    }

    pub async fn list_external_module_items(&self, course_id: i64) -> Result<Vec<ModuleItem>> {
        let token = self.config.read().await.token.clone();
        let modules = self.client.list_modules(course_id, &token).await?;
        let token = &token;
        let mut requests = futures::stream::iter(modules.into_iter().enumerate().map(|(index, module)| async move {
            self.client.list_module_items(course_id, module.id, token).await.map(|items| (index, items))
        })).buffer_unordered(6);
        let mut results = Vec::new();
        while let Some(result) = requests.next().await {
            results.push(result?);
        }
        results.sort_unstable_by_key(|(index, _)| *index);
        Ok(results.into_iter().flat_map(|(_, items)| items)
            .filter(|item| item.type_ == ModuleItemType::ExternalUrl)
            .collect())
    }

    pub async fn update_grade(
        &self,
        course_id: i64,
        assignment_id: i64,
        student_id: i64,
        grade: Option<&str>,
        comment: Option<&str>,
    ) -> Result<()> {
        self.client
            .update_grade(
                course_id,
                assignment_id,
                student_id,
                grade,
                comment,
                &self.config.read().await.token,
            )
            .await
    }

    pub async fn delete_submission_comment(
        &self,
        course_id: i64,
        assignment_id: i64,
        student_id: &str,
        comment_id: i64,
    ) -> Result<()> {
        self.client
            .delete_submission_comment(
                course_id,
                assignment_id,
                student_id,
                comment_id,
                &self.config.read().await.token,
            )
            .await
    }

    pub async fn modify_assignment_ddl(
        &self,
        course_id: i64,
        assignment_id: i64,
        due_at: Option<&str>,
        lock_at: Option<&str>,
    ) -> Result<()> {
        self.client
            .modify_assignment_ddl(
                course_id,
                assignment_id,
                due_at,
                lock_at,
                &self.config.read().await.token,
            )
            .await
    }

    pub async fn modify_assignment_ddl_override(
        &self,
        course_id: i64,
        assignment_id: i64,
        override_id: i64,
        due_at: Option<&str>,
        lock_at: Option<&str>,
    ) -> Result<()> {
        self.client
            .modify_assignment_ddl_override(
                course_id,
                assignment_id,
                override_id,
                due_at,
                lock_at,
                &self.config.read().await.token,
            )
            .await
    }

    pub async fn delete_assignment_ddl_override(
        &self,
        course_id: i64,
        assignment_id: i64,
        override_id: i64,
    ) -> Result<()> {
        self.client
            .delete_assignment_ddl_override(
                course_id,
                assignment_id,
                override_id,
                &self.config.read().await.token,
            )
            .await
    }

    pub async fn add_assignment_ddl_override(
        &self,
        course_id: i64,
        assignment_id: i64,
        student_id: i64,
        title: &str,
        due_at: Option<&str>,
        lock_at: Option<&str>,
    ) -> Result<()> {
        self.client
            .add_assignment_ddl_override(
                course_id,
                assignment_id,
                student_id,
                title,
                due_at,
                lock_at,
                &self.config.read().await.token,
            )
            .await
    }

    pub async fn test_token(&self, token: &str) -> Result<User> {
        self.client.test_credential(token).await
    }

    pub async fn test_token_for_account(&self, token: &str, account_type: &AccountType) -> Result<User> {
        self.client.test_credential_at(token, Self::get_base_url(account_type)).await
    }

    pub async fn get_me(&self) -> Result<User> {
        let config = self.config.read().await;
        if let Some(user) = self.cache.get(ME_CACHE_KEY)? {
            return Ok(user);
        }
        let user = self.client.get_me(&config.token).await?;
        self.cache.set(ME_CACHE_KEY, &user)?;
        Ok(user)
    }

    pub async fn list_discussion_topics(&self, course_id: i64) -> Result<Vec<DiscussionTopic>> {
        let token = self.config.read().await.token.clone();
        self.client.list_discussion_topics(course_id, &token).await
    }

    pub async fn get_full_discussion(
        &self,
        course_id: i64,
        topic_id: i64,
    ) -> Result<FullDiscussion> {
        let token = self.config.read().await.token.clone();
        self.client
            .get_full_discussion(course_id, topic_id, &token)
            .await
    }

    pub async fn list_course_files(&self, course_id: i64) -> Result<Vec<File>> {
        let token = self.config.read().await.token.clone();
        self.client.list_course_files(course_id, &token).await
    }

    pub(crate) async fn get_reference_file(&self, file_id: i64, course_id: Option<i64>) -> Result<File> {
        let token = self.config.read().await.token.clone();
        self.client.get_reference_file(file_id, course_id, &token).await
    }

    pub(crate) async fn get_reference_module_file(&self, item_id: i64, course_id: Option<i64>) -> Result<File> {
        let invalid = || AppError::AgentReference("当前课程中没有可读取的外部 PDF、DOCX 或 PPTX 文件".to_owned());
        let course_id = course_id.ok_or_else(invalid)?;
        let item = self.list_external_module_items(course_id).await?.into_iter()
            .find(|item| item.id == item_id).ok_or_else(invalid)?;
        let url = item.external_url.ok_or_else(invalid)?;
        let parsed = reqwest::Url::parse(&url).map_err(|_| invalid())?;
        let name = parsed.path_segments().and_then(|mut segments| segments.next_back()).ok_or_else(invalid)?;
        let name = urlencoding::decode(name).map_err(|_| invalid())?.into_owned();
        let extension = name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase());
        if !matches!(parsed.scheme(), "https" | "http") || !matches!(extension.as_deref(), Some("pdf" | "docx" | "pptx")) {
            return Err(invalid());
        }
        Ok(File { id: item.id, display_name: name.clone(), filename: name, url, ..Default::default() })
    }

    pub async fn get_file_preview_session_url(&self, file_id: i64) -> Result<String> {
        let token = self.config.read().await.token.clone();
        self.client
            .get_file_preview_session_url(file_id, &token)
            .await
    }

    pub async fn list_course_images(&self, course_id: i64) -> Result<Vec<File>> {
        let token = self.config.read().await.token.clone();
        self.client.list_course_images(course_id, &token).await
    }

    pub async fn list_course_members(&self, course_id: i64) -> Result<Vec<crate::model::CourseMember>> {
        self.client
            .list_course_members(course_id, &self.config.read().await.token)
            .await
    }

    pub async fn list_course_users(&self, course_id: i64) -> Result<Vec<User>> {
        self.client
            .list_course_users(course_id, &self.config.read().await.token)
            .await
    }

    pub async fn list_course_students(&self, course_id: i64) -> Result<Vec<User>> {
        self.client
            .list_course_students(course_id, &self.config.read().await.token)
            .await
    }

    pub async fn get_course_syllabus(&self, course_id: i64) -> Result<Course> {
        self.client
            .get_course_syllabus(course_id, &self.config.read().await.token)
            .await
    }

    pub async fn list_course_assignments(&self, course_id: i64) -> Result<Vec<Assignment>> {
        self.client
            .list_course_assignments(course_id, &self.config.read().await.token)
            .await
    }

    pub async fn get_my_single_submission(
        &self,
        course_id: i64,
        assignment_id: i64,
    ) -> Result<Submission> {
        self.client
            .get_my_single_submission(course_id, assignment_id, &self.config.read().await.token)
            .await
    }

    pub async fn list_folder_files(&self, folder_id: i64) -> Result<Vec<File>> {
        self.client
            .list_folder_files(folder_id, &self.config.read().await.token)
            .await
    }

    pub async fn list_course_folders(&self, course_id: i64) -> Result<Vec<Folder>> {
        self.client
            .list_course_folders(course_id, &self.config.read().await.token)
            .await
    }

    pub async fn list_my_folders(&self) -> Result<Vec<Folder>> {
        self.client
            .list_my_folders(&self.config.read().await.token)
            .await
    }

    pub async fn list_folder_folders(&self, folder_id: i64) -> Result<Vec<Folder>> {
        self.client
            .list_folder_folders(folder_id, &self.config.read().await.token)
            .await
    }

    pub async fn save_file_content(&self, content: &[u8], file_name: &str, course: Option<&outputs::DownloadCourse>) -> Result<()> {
        let output = self.download_output().await?;
        let save_dir = self.config.read().await.save_path.clone();
        let path = outputs::directory(Path::new(&save_dir), "attachment", course)?.join(outputs::safe_name(file_name));
        // create file if path not exists, else open it in append mode
        let mut file = match fs::metadata(&path) {
            Ok(_) => fs::OpenOptions::new().append(true).open(&path)?,
            Err(_) => fs::File::create(&path)?,
        };
        file.write_all(content)?;
        drop(file);
        output.register(&path).await?;
        Ok(())
    }

    #[cfg(windows)]
    pub(crate) async fn export_drag_file(&self, id: i64, course: Option<i64>, module: bool, path: &Path) -> Result<()> {
        // Resolve the attachment with this account. Never accept a download URL or local path from the webview.
        let token = self.config.read().await.token.clone();
        let file = if module {
            self.get_reference_module_file(id, course).await?
        } else {
            self.client.get_reference_file(id, course, &token).await?
        };
        self.client.download_file_to_path(&file, &token, path, |_| {}).await
    }

    pub async fn download_file<F: Fn(ProgressPayload) + Send>(
        &self,
        file: &File,
        course: Option<&outputs::DownloadCourse>,
        progress_handler: F,
    ) -> Result<()> {
        let output = self.download_output().await?;
        let guard = self.config.read().await;
        let token = &guard.token.clone();
        let save_path = outputs::directory(Path::new(&guard.save_path), "attachment", course)?;
        self.client
            .download_file(file, token, &outputs::display_path(&save_path), progress_handler)
            .await?;
        output.register(&save_path.join(outputs::safe_name(&file.display_name))).await?;
        Ok(())
    }

    pub async fn open_file(&self, name: &str, kind: &str, course: Option<&outputs::DownloadCourse>) -> Result<()> {
        let save_path = &self.config.read().await.save_path;
        let path = outputs::existing_file(Path::new(save_path), name, kind, course);
        self.open_path(path.to_str().unwrap_or_default())
    }

    pub fn open_local_path(&self, path: &str) -> Result<()> {
        let local = Path::new(path);
        if !local.is_absolute() {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "请选择本地文件或目录的绝对路径").into());
        }
        // Check existence before handing the path to the system file opener.
        std::fs::metadata(local)?;
        self.open_path(path)
    }

    pub async fn reveal_local_path(&self, path: &str) -> Result<()> {
        let local = PathBuf::from(path);
        if !local.is_absolute() {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "请选择本地文件或目录的绝对路径").into());
        }
        let (selected, local) = tokio::task::spawn_blocking(move || {
            (local.exists() && select_in_file_manager(&local), local)
        }).await?;
        if selected {
            return Ok(());
        }
        self.open_local_path(&outputs::display_path(reveal_parent(&local)))
    }

    fn open_path(&self, path: &str) -> Result<()> {
        let path = normalized_open_path(Path::new(path));
        #[cfg(target_os = "macos")]
        let mut child = TokioCommand::new("open").arg(&path).spawn()?;

        #[cfg(target_os = "linux")]
        let mut child = TokioCommand::new("xdg-open").arg(&path).spawn()?;

        #[cfg(target_os = "windows")]
        {
            use std::ptr::{null, null_mut};
            use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

            let operation: Vec<_> = "open".encode_utf16().chain([0]).collect();
            let path: Vec<_> = path.encode_utf16().chain([0]).collect();
            // The operation and path are NUL-terminated UTF-16 buffers valid for the call.
            let result = unsafe {
                ShellExecuteW(
                    null_mut(),
                    operation.as_ptr(),
                    path.as_ptr(),
                    null(),
                    null(),
                    SW_SHOWNORMAL,
                )
            } as isize;
            if result <= 32 {
                return Err(std::io::Error::other(format!(
                    "无法打开本地文件或目录（ShellExecuteW 返回 {result}）"
                ))
                .into());
            }
        }

        #[cfg(not(target_os = "windows"))]
        tokio::spawn(async move { let _ = child.wait().await; });
        Ok(())
    }

    pub async fn open_save_dir(&self) -> Result<()> {
        let save_path = &self.config.read().await.save_path;
        self.open_path(save_path)
    }

    pub async fn open_config_dir(&self) -> Result<()> {
        let config_dir = App::config_dir()?;
        self.open_path(&config_dir)
    }

    pub async fn delete_file(&self, file: &File, course: Option<&outputs::DownloadCourse>) -> Result<()> {
        let save_path = &self.config.read().await.save_path;
        let path = outputs::existing_file(Path::new(save_path), &file.display_name, "attachment", course);
        fs::remove_file(path)?;
        Ok(())
    }

    pub async fn delete_course_file(
        &self,
        file: &File,
        course: &Course,
        folder_path: &str,
    ) -> Result<()> {
        let save_path = &self.config.read().await.save_path;
        let path = outputs::course_file_path(Path::new(save_path), course, folder_path, &file.display_name)?;
        fs::remove_file(path)?;
        Ok(())
    }

    pub async fn delete_my_file(&self, file: &File, folder_path: &str) -> Result<()> {
        let save_path = &self.config.read().await.save_path;
        let path = Path::new(save_path)
            .join(MY_CANVAS_FILES_FOLDER_NAME)
            .join(outputs::relative_path(folder_path)?)
            .join(outputs::safe_name(&file.display_name));
        fs::remove_file(path)?;
        Ok(())
    }

    pub async fn delete_file_with_name(&self, name: &str, course: Option<&outputs::DownloadCourse>) -> Result<()> {
        let save_path = &self.config.read().await.save_path;
        let path = outputs::existing_file(Path::new(save_path), name, "attachment", course);
        fs::remove_file(path)?;
        Ok(())
    }

    pub async fn get_folder_by_id(&self, folder_id: i64) -> Result<Folder> {
        self.client
            .get_folder_by_id(folder_id, &self.config.read().await.token)
            .await
    }

    pub async fn get_colors(&self) -> Result<Colors> {
        let config = self.config.read().await;
        const KEY: &str = "course_colors";
        if let Some(colors) = self.cache.get_recent(KEY, 300)? {
            return Ok(colors);
        }
        let colors = self.client.get_colors(&config.token).await?;
        self.cache.set_recent(KEY, &colors)?;
        Ok(colors)
    }

    pub async fn list_calendar_events(
        &self,
        context_codes: &[String],
        start_date: &str,
        end_date: &str,
        include_submission: bool,
        student_course_ids: &[i64],
    ) -> Result<Vec<CalendarEvent>> {
        let config = self.config.read().await;
        let generation = self.cache.generation();
        let mut codes = context_codes.to_vec();
        codes.sort_unstable();
        codes.dedup();
        let mut student_courses = student_course_ids.to_vec();
        student_courses.sort_unstable();
        student_courses.dedup();
        let key = format!(
            "calendar_events:{start_date}:{end_date}:{}:{student_courses:?}",
            codes.join(",")
        );
        if include_submission {
            if let Some(events) = self.cache.get_recent(&key, 60)? {
                return Ok(events);
            }
        }
        let mut events = self
            .client
            .list_calendar_events(&config.token, context_codes, start_date, end_date)
            .await?;
        if include_submission
            && self
                .client
                .refresh_calendar_submissions(&config.token, &mut events, &student_courses)
                .await
        {
            self.cache.set_recent_if_current(generation, &key, &events)?;
        }
        Ok(events)
    }

    pub async fn list_calendar_assignments_with_only_lock_dates(
        &self,
        context_codes: &[String],
        student_course_ids: Vec<i64>,
    ) -> CalendarLockDates {
        let config = self.config.read().await;
        let generation = self.cache.generation();
        let token = &config.token;
        let calendar_events = async {
            let mut result = CalendarLockDates::default();
            let mut missing = Vec::new();
            for code in context_codes {
                let key = format!("calendar_lock_other:{code}");
                match self.cache.get_recent::<Vec<CalendarEvent>>(&key, 120) {
                    Ok(Some(events)) => result.events.extend(events),
                    _ => missing.push(code.clone()),
                }
            }
            if !missing.is_empty() {
                match self.client.list_calendar_assignments_with_only_lock_dates(token, &missing).await {
                    Ok(events) => {
                        for code in &missing {
                            let matching: Vec<_> = events.iter().filter(|event| &event.context_code == code).cloned().collect();
                            let _ = self.cache.set_recent_if_current(generation, &format!("calendar_lock_other:{code}"), &matching);
                        }
                        result.events.extend(events);
                    }
                    Err(_) => result.incomplete = true,
                }
            }
            result
        };
        let student_events = futures::stream::iter(student_course_ids)
            .map(|id| async move {
                let key = format!("calendar_lock_student:{id}");
                if let Ok(Some(events)) = self.cache.get_recent::<Vec<CalendarEvent>>(&key, 120) {
                    return Ok((id, events, true));
                }
                let assignments = self.client.list_student_calendar_lock_dates(token, id).await?;
                let events = assignments.into_iter().map(|assignment| CalendarEvent {
                    title: assignment.name.clone(),
                    context_code: format!("course_{id}"),
                    assignment,
                    ..Default::default()
                }).collect();
                Ok::<_, AppError>((id, events, false))
            })
            .buffer_unordered(6)
            .collect::<Vec<_>>();
        let (mut result, student_results) = tokio::join!(calendar_events, student_events);
        let mut uncached_courses = Vec::new();
        let mut uncached_events = Vec::new();
        for student_result in student_results {
            match student_result {
                Ok((_, events, true)) => result.events.extend(events),
                Ok((id, events, false)) => {
                    uncached_courses.push(id);
                    uncached_events.extend(events);
                }
                Err(_) => result.incomplete = true,
            }
        }
        result.incomplete |= !self.client.refresh_calendar_submissions(token, &mut uncached_events, &uncached_courses).await;
        for id in uncached_courses {
            let code = format!("course_{id}");
            let events: Vec<_> = uncached_events.iter().filter(|event| event.context_code == code).cloned().collect();
            if events.iter().all(|event| event.assignment.submission.is_some()) {
                let _ = self.cache.set_recent_if_current(generation, &format!("calendar_lock_student:{id}"), &events);
            }
        }
        result.events.extend(uncached_events);
        result
    }

    async fn apply_llm_config(config: &AppConfig, client: &Client) -> Result<()> {
        client
            .reconfigure_llm(crate::client::EffectiveLlmConfig::from_app_config(config))
            .await
    }

    pub async fn save_config(&self, config: AppConfig) -> Result<()> {
        if config.proxy_port == 0 {
            return Err(AppError::VideoDownloadError("播放代理端口必须为 1–65535 之间的整数，请前往「设置 → 高级与实验 → 播放代理端口」修改".into()));
        }
        let _agent_account = crate::external_agent::ACCOUNT_CHANGE.write().await;
        let previous = self.get_config().await;
        let agent_account_changed = previous.account_type != config.account_type || previous.token != config.token;
        if config.mcp_enabled && config.mcp_port == config.proxy_port {
            return Err(AppError::PortUnavailable("MCP 端口不能与播放代理端口相同。".into()));
        }
        // Validate changed ports before writing preferences or disturbing a working server.
        if config.proxy_port != previous.proxy_port {
            drop(Self::bind_local_port("播放代理", config.proxy_port).await?);
        }
        let mut mcp = self.mcp_handle.write().await;
        let replace = config.mcp_enabled && (previous.mcp_port != config.mcp_port
            || !mcp.as_ref().is_some_and(|task| !task.is_finished()));
        let listener = if replace {
            Some(Self::bind_local_port("MCP ", config.mcp_port).await?)
        } else {
            None
        };
        if agent_account_changed || self.config.read().await.ja_auth_cookie != config.ja_auth_cookie {
            self.agent_transcriptions.cancel_all().await;
        }
        if agent_account_changed {
            crate::canvas_agent::stop_all();
            crate::external_agent::close_all().await;
        }
        crate::diagnostics::protect_config(&config);
        let account = self.current_account.read().await.clone();
        let config_path = App::get_config_path(&account);
        fs::write(&config_path, serde_json::to_vec(&config).unwrap())?;
        let base_changed = previous.account_type != config.account_type;
        Self::apply_llm_config(&config, &self.client).await?;
        self.client.set_debug_mode(config.debug_mode);
        self.client.configure_video_auth(&config.token, &config.ja_auth_cookie, base_changed).await;
        let enabled = config.mcp_enabled;
        self.update_runtime_config(config).await?;
        if !enabled || replace || agent_account_changed {
            if let Some(task) = mcp.take() {
                task.abort();
                let _ = task.await;
            }
            if let Some(listener) = listener {
                *mcp = Some(crate::mcp::start_mcp_server(listener));
            } else if enabled {
                drop(mcp);
                if let Err(error) = self.start_mcp().await {
                    tracing::error!(%error, "MCP unavailable after credential change");
                }
            }
        }
        Ok(())
    }

    pub async fn list_network_logs(&self) -> Vec<NetworkRequestLog> {
        self.client.list_network_logs().await
    }

    pub async fn clear_network_logs(&self) {
        self.client.clear_network_logs().await;
    }

    pub async fn chat<S: Into<String>>(&self, prompt: S) -> Result<String> {
        self.client.chat(prompt).await
    }

    pub(crate) async fn llm_snapshot(&self) -> Result<crate::client::LlmSnapshot> {
        self.client.llm_snapshot().await
    }

    pub(crate) async fn read_reference_file(
        &self,
        file_id: i64,
        course_id: Option<i64>,
        module_item: bool,
    ) -> Result<(File, std::sync::Arc<crate::client::file_parser::ExtractedFile>)> {
        let file = if module_item { self.get_reference_module_file(file_id, course_id).await? }
            else { self.get_reference_file(file_id, course_id).await? };
        let text = self.read_file_text(&file, course_id, module_item).await?;
        Ok((file, text))
    }

    pub(crate) async fn read_file_text(&self, file: &File, course_id: Option<i64>, module_item: bool)
        -> Result<std::sync::Arc<crate::client::file_parser::ExtractedFile>> {
        let version = file.modified_at.as_ref().or(file.updated_at.as_ref());
        let key = serde_json::to_string(&(course_id, module_item, file.id, &file.uuid, version, file.size,
            &file.display_name, if version.is_none() { Some(&file.url) } else { None }))?;
        let ttl = std::time::Duration::from_secs(if version.is_some() { 1800 } else { 120 });
        self.cache.file_text(key, ttl, self.client.read_file_content(file)).await
    }

    pub fn check_path(path: &str) -> bool {
        let path = Path::new(path);
        if path.exists() {
            if let Ok(metadata) = fs::metadata(path) {
                return metadata.is_dir();
            }
        }
        false
    }

    pub(crate) async fn matches_submission_account(&self, account: &Account, site: &AccountType) -> bool {
        *self.current_account.read().await == *account && self.config.read().await.account_type == *site
    }

    // Caller holds ACCOUNT_CHANGE while capturing the target and any workspace files.
    pub(crate) async fn submission_target(&self, course_id: i64, assignment_id: i64) -> crate::client::basic::SubmissionTarget {
        let config = self.config.read().await;
        self.client.submission_target(course_id, assignment_id, config.token.clone()).await
    }

    pub async fn submit_assignment(
        &self,
        target: crate::client::basic::SubmissionTarget,
        file_paths: &[String],
        comment: Option<&str>,
    ) -> Result<()> {
        let result = self.client.submit_assignment(&target, file_paths, comment).await;
        // A lost receipt does not prove that Canvas discarded the submission.
        let lock_key = format!("calendar_lock_student:{}", target.course_id);
        let _ = self.cache.remove_matching(|key| {
            key.starts_with("calendar_events:") || key == lock_key
        });
        result
    }

    pub async fn upload_submission_file(
        &self,
        course_id: i64,
        assignment_id: i64,
        file_path: &str,
        file_name: &str,
    ) -> Result<File> {
        let target = {
            let _account = crate::external_agent::ACCOUNT_CHANGE.read().await;
            self.submission_target(course_id, assignment_id).await
        };
        self.client.upload_submission_file(&target, file_path, file_name).await
    }

    pub async fn collect_relationship(&self) -> Result<RelationshipTopo> {
        let topo = self.cache.get(RELATIONSHIP_CACHE_KEY)?;
        if let Some(topo) = topo {
            return Ok(topo);
        }
        let token = self.config.read().await.token.clone();
        let topo = self.client.clone().collect_relationship(&token).await?;
        self.cache.set(RELATIONSHIP_CACHE_KEY, topo.clone())?;
        Ok(topo)
    }

    pub async fn export_excel(
        &self,
        data: &[Vec<String>],
        file_name: &str,
        folder_path: &str,
    ) -> Result<()> {
        let output = self.download_output().await?;
        let path = Path::new(folder_path).join(outputs::safe_name(file_name));
        let mut workbook = Workbook::new();
        let sheet = workbook.add_worksheet();
        for (row, row_data) in data.iter().enumerate() {
            for (col, col_data) in row_data.iter().enumerate() {
                sheet.write_string(row as u32, col as u16, col_data)?;
            }
        }
        workbook.save(&path)?;
        output.register(&path).await?;
        Ok(())
    }

    pub async fn export_users(&self, users: &[User], path: &str) -> Result<()> {
        let path = Path::new(path);
        if !path.is_absolute() || !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("xlsx")) {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "请选择 Excel 工作簿 (.xlsx) 保存位置").into());
        }
        let output = self.download_output().await?;

        let mut workbook = Workbook::new();
        let sheet = workbook.add_worksheet();

        // setup headers
        sheet.write_string(0, 0, "id")?;
        sheet.write_string(0, 1, "name")?;
        sheet.write_string(0, 2, "email")?;
        sheet.write_string(0, 3, "created_at")?;
        sheet.write_string(0, 4, "sortable_name")?;
        sheet.write_string(0, 5, "short_name")?;
        sheet.write_string(0, 6, "login_id")?;

        for (row, user) in users.iter().enumerate() {
            let row = row as u32 + 1;
            sheet.write_string(row, 0, user.id.to_string())?;
            sheet.write_string(row, 1, &user.name)?;
            sheet.write_string(row, 2, user.email.clone().unwrap_or_default())?;
            sheet.write_string(row, 3, &user.created_at)?;
            sheet.write_string(row, 4, &user.sortable_name)?;
            sheet.write_string(row, 5, &user.short_name)?;
            sheet.write_string(row, 6, &user.login_id)?;
        }
        workbook.save(path)?;
        output.register(path).await?;
        Ok(())
    }

    fn try_convert_with_libreoffice(
        input_path: &Path,
        pdf_path: &Path,
    ) -> std::result::Result<(), String> {
        #[cfg(target_os = "windows")]
        let candidates = [
            "soffice.exe",
            r"C:\Program Files\LibreOffice\program\soffice.exe",
            r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        ];
        #[cfg(target_os = "macos")]
        let candidates = [
            "/Applications/LibreOffice.app/Contents/MacOS/soffice",
            "soffice",
        ];
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        let candidates = ["libreoffice", "soffice"];

        let output_dir = pdf_path
            .parent()
            .ok_or_else(|| "无法确定 PDF 输出目录".to_owned())?;
        let generated_pdf_path = output_dir
            .join(
                input_path
                    .file_stem()
                    .ok_or_else(|| "无法确定源文件名".to_owned())?,
            )
            .with_extension("pdf");
        let mut errors = Vec::new();

        for candidate in candidates {
            let mut command = Command::new(candidate);
            #[cfg(target_os = "windows")]
            command.creation_flags(CREATE_NO_WINDOW);
            match command
                .args(["--headless", "--convert-to", "pdf", "--outdir"])
                .arg(output_dir)
                .arg(input_path)
                .output()
            {
                Ok(output) if output.status.success() && generated_pdf_path.exists() => {
                    if generated_pdf_path != pdf_path {
                        fs::rename(&generated_pdf_path, pdf_path)
                            .map_err(|error| error.to_string())?;
                    }
                    return Ok(());
                }
                Ok(output) => errors.push(format!(
                    "{candidate}: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                )),
                Err(error) => errors.push(format!("{candidate}: {error}")),
            }
        }

        Err(errors.join("; "))
    }

    #[cfg(target_os = "macos")]
    fn convert_pptx_to_pdf_inner(pptx_path: &Path, pdf_path: &Path) -> Result<()> {
        if Self::try_convert_with_libreoffice(pptx_path, pdf_path)
            .is_ok()
        {
            return Ok(());
        }

        let output = process::Command::new("osascript")
            .arg("-e")
            .arg(
                r#"on run {input, output}
                    tell application "Microsoft PowerPoint"
                        launch
                        set pptx to input as POSIX file
                        set pdfPath to output as POSIX file as string
                        open pptx
                        save active presentation in pdfPath as save as PDF
                        close active presentation saving no
                    end tell
                end run"#,
            )
            .arg(pptx_path)
            .arg(pdf_path)
            .output()?;
        if !output.status.success() || !pdf_path.exists() {
            return Err(AppError::DocumentConversion(format!(
                "PowerPoint/LibreOffice 均无法完成转换：{}",
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn convert_docx_to_pdf_inner(docx_path: &Path, pdf_path: &Path) -> Result<()> {
        if Self::try_convert_with_libreoffice(docx_path, pdf_path)
            .is_ok()
        {
            return Ok(());
        }

        let output = process::Command::new("osascript")
            .arg("-e")
            .arg(
                r#"on run {input, output}
                    tell application "Microsoft Word"
                        launch
                        set docx to input as POSIX file
                        set pdfPath to output as POSIX file as string
                        open docx
                        set activeDoc to active document
                        save as activeDoc file name pdfPath file format format PDF
                        close activeDoc saving no
                    end tell
                end run"#,
            )
            .arg(docx_path)
            .arg(pdf_path)
            .output()?;
        if !output.status.success() || !pdf_path.exists() {
            return Err(AppError::DocumentConversion(format!(
                "Word/LibreOffice 均无法完成转换：{}",
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
        Ok(())
    }

    #[cfg(target_os = "windows")]
    fn run_office_powershell(script: &str) -> std::io::Result<process::Output> {
        let command = format!(
            r#"[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
try {{
    & {{
{script}
    }}
}} catch {{
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}}"#
        );
        process::Command::new("powershell.exe")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["-NoProfile", "-NonInteractive", "-Command"])
            .arg(command)
            .output()
    }

    #[cfg(target_os = "windows")]
    fn convert_docx_to_pdf_inner(docx_path: &Path, pdf_path: &Path) -> Result<()> {
        if Self::try_convert_with_libreoffice(docx_path, pdf_path)
            .is_ok()
        {
            return Ok(());
        }

        let input = docx_path.to_string_lossy().replace('\'', "''");
        let output_path = pdf_path.to_string_lossy().replace('\'', "''");
        let script = format!(
            r#"$wordApp = $null
$document = $null
try {{
    $wordApp = New-Object -ComObject Word.Application
    $wordApp.Visible = $false
    $document = $wordApp.Documents.Open('{input}', $false, $true)
    $document.ExportAsFixedFormat('{output_path}', 17)
}} finally {{
    if ($null -ne $document) {{ $document.Close($false) }}
    if ($null -ne $wordApp) {{ $wordApp.Quit() }}
}}"#
        );
        let output = Self::run_office_powershell(&script)?;
        if !output.status.success() || !pdf_path.exists() {
            return Err(AppError::DocumentConversion(format!(
                "Word/LibreOffice 均无法完成转换：{}",
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    fn convert_docx_to_pdf_inner(docx_path: &Path, pdf_path: &Path) -> Result<()> {
        Self::try_convert_with_libreoffice(docx_path, pdf_path)
            .map_err(|error| {
                AppError::DocumentConversion(format!(
                    "需要安装 LibreOffice 才能转换 Word 文件：{error}"
                ))
            })
    }

    #[cfg(target_os = "windows")]
    fn convert_pptx_to_pdf_inner(pptx_path: &Path, pdf_path: &Path) -> Result<()> {
        if Self::try_convert_with_libreoffice(pptx_path, pdf_path)
            .is_ok()
        {
            return Ok(());
        }

        let input = pptx_path.to_string_lossy().replace('\'', "''");
        let output_path = pdf_path.to_string_lossy().replace('\'', "''");
        let script = format!(
            r#"$powerPointWasRunning = [bool](Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)
$powerPointApp = $null
try {{
    $powerPointApp = New-Object -ComObject PowerPoint.Application
    $failures = @()
    foreach ($withWindow in @($false, $true)) {{
        $presentation = $null
        try {{
            Remove-Item -LiteralPath '{output_path}' -ErrorAction SilentlyContinue
            $presentation = $powerPointApp.Presentations.Open('{input}', $true, $false, $withWindow)
            if ($withWindow) {{
                # ppWindowMinimized
                try {{ $presentation.Windows.Item(1).WindowState = 2 }} catch {{}}
            }}
            try {{
                $presentation.ExportAsFixedFormat('{output_path}', 2, 1, 0, 1, 1, 0,
                    [System.Type]::Missing, 1, '', $true, $true, $true, $true)
                if (-not (Test-Path -LiteralPath '{output_path}' -PathType Leaf)) {{
                    throw 'ExportAsFixedFormat did not produce a PDF'
                }}
            }} catch {{
                $exportError = $_.Exception.Message
                try {{
                    Remove-Item -LiteralPath '{output_path}' -ErrorAction SilentlyContinue
                    $presentation.SaveAs('{output_path}', 32)
                    if (-not (Test-Path -LiteralPath '{output_path}' -PathType Leaf)) {{
                        throw 'SaveAs did not produce a PDF'
                    }}
                }} catch {{
                    throw ('ExportAsFixedFormat: ' + $exportError + ' / SaveAs: ' + $_.Exception.Message)
                }}
            }}
            return
        }} catch {{
            $failures += ('WithWindow=' + $withWindow + ': ' + $_.Exception.Message)
        }} finally {{
            if ($null -ne $presentation) {{ $presentation.Close() }}
        }}
    }}
    throw ($failures -join ' / ')
}} finally {{
    if ($null -ne $powerPointApp -and -not $powerPointWasRunning -and $powerPointApp.Presentations.Count -eq 0) {{
        $powerPointApp.Quit()
    }}
}}"#
        );
        let output = Self::run_office_powershell(&script)?;
        if !output.status.success() || !pdf_path.exists() {
            return Err(AppError::DocumentConversion(format!(
                "PowerPoint/LibreOffice 均无法完成转换：{}",
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    fn convert_pptx_to_pdf_inner(pptx_path: &Path, pdf_path: &Path) -> Result<()> {
        Self::try_convert_with_libreoffice(pptx_path, pdf_path)
            .map_err(|error| {
                AppError::DocumentConversion(format!(
                    "需要安装 LibreOffice 才能转换 PowerPoint 文件：{error}"
                ))
            })
    }

    fn pdf_file_name(file_name: &str) -> Result<String> {
        let path = Path::new(file_name);
        let stem = path
            .file_stem()
            .and_then(|value| value.to_str())
            .ok_or_else(|| AppError::DocumentConversion("无法识别源文件名".to_owned()))?;
        Ok(format!("{stem}.pdf"))
    }

    pub async fn convert_office_file_to_pdf(&self, file: &File) -> Result<(String, Vec<u8>)> {
        let token = self.config.read().await.token.clone();
        self.convert_office_file_to_pdf_with_token(file, &token).await
    }

    pub(super) async fn convert_office_file_to_pdf_with_token(&self, file: &File, token: &str) -> Result<(String, Vec<u8>)> {
        let extension = Path::new(&file.display_name)
            .extension()
            .and_then(|value| value.to_str())
            .map(str::to_lowercase)
            .ok_or_else(|| AppError::UnsupportedFileExtensionError("(missing)".to_owned()))?;
        if !matches!(extension.as_str(), "doc" | "docx" | "ppt" | "pptx") {
            return Err(AppError::UnsupportedFileExtensionError(extension));
        }

        let temp_dir = std::env::temp_dir()
            .join("sjtu-canvas-helper")
            .join(Uuid::new_v4().to_string());
        fs::create_dir_all(&temp_dir)?;
        let input_path = temp_dir.join(format!("source.{extension}"));
        let pdf_path = temp_dir.join("source.pdf");
        let pdf_name = Self::pdf_file_name(&file.display_name)?;
        let mut temp_file = file.clone();
        temp_file.display_name = format!("source.{extension}");

        let result = async {
            let temp_dir_string = temp_dir.to_string_lossy().into_owned();
            self.client
                .download_file(&temp_file, token, &temp_dir_string, |_| {})
                .await?;
            let contents = Self::convert_office_paths(input_path, pdf_path, extension, false).await?;
            Ok((pdf_name, contents))
        }
        .await;

        if let Err(error) = fs::remove_dir_all(&temp_dir) {
            tracing::warn!("Failed to remove conversion temp directory: {error}");
        }
        result
    }

    async fn convert_office_paths(input: PathBuf, output: PathBuf, extension: String, preview: bool) -> Result<Vec<u8>> {
        let conversion = OFFICE_CONVERSION_LOCK.lock().await;
        tokio::task::spawn_blocking(move || {
            let _conversion = conversion;
            if matches!(extension.as_str(), "doc" | "docx") {
                Self::convert_docx_to_pdf_inner(&input, &output)?;
            } else {
                Self::convert_pptx_to_pdf_inner(&input, &output)?;
            }
            use crate::client::basic::{PREVIEW_FILE_LIMIT, PREVIEW_FILE_LIMIT_MB};
            if preview && fs::metadata(&output)?.len() > PREVIEW_FILE_LIMIT as u64 {
                return Err(AppError::PreviewFileTooLarge(PREVIEW_FILE_LIMIT_MB));
            }
            Ok(fs::read(output)?)
        }).await?
    }

    pub(crate) async fn convert_preview_bytes(name: &str, bytes: Vec<u8>) -> Result<Vec<u8>> {
        let extension = Path::new(name).extension().and_then(|value| value.to_str())
            .unwrap_or_default().to_ascii_lowercase();
        if !matches!(extension.as_str(), "doc" | "ppt") {
            return Err(AppError::UnsupportedFileExtensionError(extension));
        }
        let temp_dir = std::env::temp_dir().join("sjtu-canvas-helper").join(Uuid::new_v4().to_string());
        tokio::fs::create_dir_all(&temp_dir).await?;
        let input = temp_dir.join(format!("source.{extension}"));
        let result = async {
            tokio::fs::write(&input, bytes).await?;
            Self::convert_office_paths(input, temp_dir.join("source.pdf"), extension, true).await
        }.await;
        let _ = tokio::fs::remove_dir_all(temp_dir).await;
        result
    }

    pub async fn read_canvas_preview_file(&self, file_id: i64, sample_only: bool) -> Result<Vec<u8>> {
        let token = self.config.read().await.token.clone();
        self.client.read_canvas_preview_file(file_id, &token, sample_only).await
    }

    pub(crate) async fn download_preview_original(&self, file: &File, path: &Path) -> Result<()> {
        let output = self.download_output().await?;
        let token = self.config.read().await.token.clone();
        self.client.download_file_to_path(file, &token, path, |_| {}).await?;
        output.register(path).await
    }

    pub async fn convert_pptx_to_pdf(&self, file: &mut File) -> Result<Vec<u8>> {
        let (_, content) = self.convert_office_file_to_pdf(file).await?;
        Ok(content)
    }

    pub async fn convert_docx_to_pdf(&self, file: &mut File) -> Result<Vec<u8>> {
        let (_, content) = self.convert_office_file_to_pdf(file).await?;
        Ok(content)
    }

    pub fn is_ffmpeg_installed() -> bool {
        let Some(binary) = resolve_ffmpeg_binary() else {
            return false;
        };
        let mut command = Command::new(binary);
        #[cfg(target_os = "windows")]
        command.creation_flags(CREATE_NO_WINDOW);
        let output = command.arg("-version").stdin(Stdio::null()).output();
        match output {
            Ok(output) => {
                let success = output.status.success();
                tracing::info!(
                    operation = "ffmpeg_probe",
                    success,
                    exit_code = ?output.status.code(),
                    "FFmpeg availability check completed"
                );
                success
            }
            Err(error) => {
                tracing::warn!(
                    operation = "ffmpeg_probe",
                    success = false,
                    error_kind = ?error.kind(),
                    raw_os_error = ?error.raw_os_error(),
                    "FFmpeg availability check failed"
                );
                false
            }
        }
    }

    pub(super) async fn process_video_with_ffmpeg(
        video: &Path,
        teacher: Option<&Path>,
        subtitle_srt: Option<&str>,
        subtitle_embed: SubtitleEmbedMode,
        report: &(dyn Fn(u64, u64) + Sync),
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<()> {
        use super::video_sync::StagingDirectory;

        if cancel.is_cancelled() {
            return Err(AppError::VideoSyncCancelled);
        }
        let subtitle = subtitle_srt.filter(|srt| subtitle_embed != SubtitleEmbedMode::None && !srt.trim().is_empty());
        if teacher.is_none() && subtitle.is_none() {
            return Ok(());
        }
        let video = std::path::absolute(video)?;
        let parent = video.parent().ok_or_else(|| AppError::VideoDownloadError("找不到视频输出目录".into()))?;
        let staging = StagingDirectory::new(parent)?;
        let output = staging.0.join("processed.mp4");
        let mut command = ffmpeg_command()
            .ok_or_else(|| AppError::VideoDownloadError("未检测到 ffmpeg，请安装后重试".into()))?;
        command.current_dir(&staging.0)
            .args(["-nostdin", "-y", "-nostats", "-progress", "pipe:2", "-i"]).arg(&video);
        if let Some(teacher) = teacher {
            command.arg("-i").arg(std::path::absolute(teacher)?);
        }
        if let Some(srt) = subtitle {
            tokio::fs::write(staging.0.join("sub.srt"), srt).await?;
        }
        let soft = subtitle.is_some() && subtitle_embed == SubtitleEmbedMode::Soft;
        let hard = subtitle.is_some() && subtitle_embed == SubtitleEmbedMode::Hard;
        if soft {
            command.args(["-i", "sub.srt"]);
        }
        let audio_map = match (teacher.is_some(), subtitle.is_some()) {
            (true, true) => "1:a:0?",
            (true, false) => "1:a:0",
            (false, _) => "0:a:0?",
        };
        command.args(["-map", "0:v:0", "-map", audio_map, "-c:a", "copy"]);
        if soft {
            let subtitle_map = if teacher.is_some() { "2:0" } else { "1:0" };
            command.args(["-map", subtitle_map, "-c:s", "mov_text", "-metadata:s:s:0", "language=chi", "-disposition:s:0", "default"]);
        }
        if hard {
            // The filter parses its own path syntax. Use a relative name independent of the staging path.
            command.args(["-vf", "subtitles=sub.srt", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "22"]);
        } else {
            command.args(["-c:v", "copy"]);
        }
        if teacher.is_some() {
            command.arg("-shortest");
        }
        let mut child = command.args(["-movflags", "+faststart"])
            .arg(&output)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| AppError::VideoDownloadError("无法启动 ffmpeg，请检查安装后重试".into()))?;
        let stderr = child.stderr.take().ok_or(AppError::OpenStderrError)?;
        let (status, stderr) = tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                return Err(AppError::VideoSyncCancelled);
            }
            result = async { tokio::try_join!(child.wait(), ffmpeg_stderr_tail(stderr, 0, report, None)) } => result?,
        };
        if !status.success() {
            let details = String::from_utf8_lossy(&stderr);
            let message = if hard && (details.contains("No such filter") || details.contains("Filter not found") || details.contains("libass")) {
                "当前 ffmpeg 版本不支持 subtitles/libass 硬字幕烧录，请改用软字幕模式。".into()
            } else if subtitle.is_none() {
                "ffmpeg 无法无损合并视频与机位 1 的音轨，请检查机位 1 是否含有可用于 MP4 的音轨".into()
            } else {
                "ffmpeg 无法内嵌字幕，请检查视频和 ffmpeg 版本后重试".into()
            };
            return Err(AppError::VideoDownloadError(message));
        }
        if cancel.is_cancelled() {
            return Err(AppError::VideoSyncCancelled);
        }
        tokio::fs::rename(output, video).await?;
        Ok(())
    }

    pub(super) async fn compose_recording(
        params: &VideoAggregateParams, mode: SubtitleEmbedMode,
        report: &(dyn Fn(u64, u64) + Sync), cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<()> {
        let mut command = ffmpeg_command()
            .ok_or_else(|| AppError::VideoDownloadError("未检测到 ffmpeg，请安装后重试".into()))?;
        let mut child = command.current_dir(&params.output_dir).args(build_video_aggregate_args(params, mode))
            .stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true).spawn()?;
        let stderr = child.stderr.take().ok_or(AppError::OpenStderrError)?;
        let primary = usize::from(params.composition.screen_main);
        let (status, details) = tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                return Err(AppError::VideoSyncCancelled);
            }
            result = async { tokio::try_join!(child.wait(), ffmpeg_stderr_tail(stderr, primary, report, None)) } => result?,
        };
        if !status.success() {
            let details = String::from_utf8_lossy(&details);
            if mode == SubtitleEmbedMode::Hard && (details.contains("No such filter") || details.contains("libass")) {
                return Err(AppError::VideoDownloadError("ffmpeg 缺少硬字幕支持，请使用软字幕或安装含 libass 的版本".into()));
            }
            return Err(AppError::VideoDownloadError("双机位合成失败，请检查视频和 ffmpeg 编码支持".into()));
        }
        Ok(())
    }

    pub async fn run_video_aggregate<R: Runtime>(
        window: Window<R>,
        params: &VideoAggregateParams,
        report: &(dyn Fn(u64, u64) + Sync),
    ) -> Result<i32> {
        let mut command = ffmpeg_command()
            .ok_or_else(|| AppError::VideoDownloadError("未检测到 ffmpeg，请安装后重试".into()))?;
        let name = Path::new(&params.output_name);
        let dir = Path::new(&params.output_dir);
        if !dir.is_absolute() || name.file_name() != Some(name.as_os_str())
            || !params.output_name.to_lowercase().ends_with(".mp4") || !params.composition.valid()
        {
            return Err(AppError::VideoDownloadError("请检查合成参数、输出目录与文件名".into()));
        }
        tokio::fs::create_dir_all(dir).await?;
        if dir.join(name).exists() {
            return Err(AppError::VideoDownloadError("同名文件已存在，请更换文件名".into()));
        }
        command.args(build_video_aggregate_args(params, SubtitleEmbedMode::None))
            .stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
        let mut child = command.spawn()?;
        let stderr = child.stderr.take().ok_or(AppError::OpenStderrError)?;
        let log = |line: &str| { let _ = window.emit("ffmpeg://output", line); };
        let (status, _) = tokio::try_join!(child.wait(),
            ffmpeg_stderr_tail(stderr, usize::from(params.composition.screen_main), report, Some(&log)))?;
        Ok(status.code().unwrap_or(1))
    }

    pub fn read_log_content() -> Result<String> {
        Ok(crate::diagnostics::read_log()?)
    }
}

#[cfg(test)]
mod ffmpeg_tests {
    use super::*;
    use crate::app::video_sync::StagingDirectory;

    #[test]
    fn ffmpeg_path_entries_take_priority_over_executable_fallbacks() {
        let directory = StagingDirectory::new(&std::env::temp_dir()).unwrap();
        let first = directory.0.join("first");
        let second = directory.0.join("second");
        let name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        fs::create_dir_all(first.join(name)).unwrap(); // A directory named ffmpeg cannot be run.
        fs::create_dir(&second).unwrap();
        let executable = second.join(name);
        let fallback = directory.0.join(name);
        for path in [&executable, &fallback] {
            fs::write(path, b"ffmpeg").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        let path = std::env::join_paths([&first, &second]).unwrap();
        assert_eq!(find_ffmpeg_binary(Some(&path), [fallback.clone()]), Some(executable));
        let missing = std::env::join_paths([first]).unwrap();
        assert_eq!(find_ffmpeg_binary(Some(&missing), [fallback.clone()]), Some(fallback));
        assert_eq!(find_ffmpeg_binary(Some(&missing), []), None);
    }

    #[test]
    fn video_aggregate_rounds_overlay_and_sets_opacity_without_numeric_alpha() {
        let params = VideoAggregateParams {
            main_video_path: "教师.mp4".into(), sub_video_path: "屏幕.mp4".into(),
            output_dir: "课程 01".into(), output_name: "课堂.mp4".into(),
            composition: crate::model::VideoComposition { opacity: 80, ..Default::default() },
        };
        let args = build_video_aggregate_args(&params, SubtitleEmbedMode::None);
        let args: Vec<_> = args.iter().map(|arg| arg.to_str().unwrap()).collect();
        let filter = args[args.iter().position(|arg| *arg == "-filter_complex").unwrap() + 1];
        assert!(filter.contains("scale2ref=w=trunc(iw*0.25/2)*2:h=trunc(ow/mdar/2)*2"));
        assert!(filter.contains("format=rgba,colorchannelmixer=aa=0.8"));
        assert!(!filter.contains("alpha="));
        assert_eq!(&args[..2], &["-nostdin", "-n"]);
        assert!(args.windows(2).any(|pair| pair == ["-pix_fmt", "yuv420p"]));
        assert!(args.windows(2).any(|pair| pair == ["-movflags", "+faststart"]));
        assert_eq!(Path::new(args.last().unwrap()), Path::new("课程 01").join("课堂.mp4"));
        let opaque = build_video_aggregate_args(&VideoAggregateParams { composition: Default::default(), ..params }, SubtitleEmbedMode::None);
        assert!(!opaque.iter().any(|arg| arg.to_string_lossy().contains("colorchannelmixer")));
    }
}

#[cfg(test)]
pub(super) mod live_proxy_tests {
    use super::*;
    use reqwest::StatusCode;

    fn proxy_app(port: u16) -> App {
        App {
            client: Arc::new(Client::new_without_proxy("http://127.0.0.1", "", "", "", None)),
            current_account: Default::default(),
            config: RwLock::new(AppConfig { proxy_port: port, ..Default::default() }),
            handle: Default::default(), mcp_handle: Default::default(), cache: Default::default(),
            agent_transcriptions: Default::default(),
        }
    }

    pub(in crate::app) fn app_with_base_url(base_url: &str, token: &str) -> App {
        App {
            client: Arc::new(Client::new_without_proxy(base_url, "", "", "", None)),
            current_account: Default::default(),
            config: RwLock::new(AppConfig {
                token: token.to_owned(),
                ..Default::default()
            }),
            handle: Default::default(),
            mcp_handle: Default::default(),
            cache: Default::default(),
            agent_transcriptions: Default::default(),
        }
    }

    #[tokio::test]
    async fn video_proxy_preserves_range_requests_and_streams_partial_responses() {
        use httpmock::prelude::*;

        let server = MockServer::start();
        let upstream_request = server.mock(|when, then| {
            when.method(GET)
                .path("/recording%20part.mp4")
                .query_param("signature", "a+b")
                .header("range", "bytes=0-2")
                .header("if-range", "video-etag")
                .header("referer", "https://v.sjtu.edu.cn/");
            then.status(206)
                .header("content-range", "bytes 0-2/10")
                .header("content-type", "video/mp4")
                .header("access-control-allow-origin", "https://v.sjtu.edu.cn")
                .body("abc");
        });
        let mut headers = HeaderMap::new();
        headers.insert("range", "bytes=0-2".parse().unwrap());
        headers.insert("if-range", "video-etag".parse().unwrap());
        let response = proxy_video_request(
            &reqwest::Client::builder().no_proxy().build().unwrap(),
            VideoUpstream {
                base: &server.base_url(),
                referer: "https://v.sjtu.edu.cn/",
                origin: "https://v.sjtu.edu.cn",
            },
            "recording%20part.mp4",
            Some("signature=a%2Bb"),
            headers,
            None,
        )
        .await;
        upstream_request.assert_hits(1);
        assert_eq!(response.status(), axum::http::StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.headers()["content-range"], "bytes 0-2/10");
        assert_eq!(response.headers()["access-control-allow-origin"], "*");
        assert_eq!(axum::body::to_bytes(response.into_body(), 10).await.unwrap(), "abc");
    }

    #[tokio::test]
    async fn video_proxy_rewrites_live_playlists_and_reports_upstream_errors() {
        use httpmock::prelude::*;

        let server = MockServer::start();
        let playlist_mock = server.mock(|when, then| {
            when.method(GET)
                .path("/live/a/index.m3u8")
                .query_param("auth_key", "abc");
            then.status(200)
                .body("#EXTM3U\nhttps://mss2.sjtu.edu.cn/live/segment.ts?sig=1\n");
        });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let response = proxy_video_request(
            &client,
            VideoUpstream {
                base: &server.base_url(),
                referer: "https://v.sjtu.edu.cn/",
                origin: "https://v.sjtu.edu.cn",
            },
            "live/a/index.m3u8",
            Some("auth_key=abc"),
            HeaderMap::new(),
            Some("http://localhost:3030"),
        )
        .await;
        playlist_mock.assert_hits(1);
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "application/vnd.apple.mpegurl");
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.headers()["access-control-allow-origin"], "*");
        let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
        assert!(std::str::from_utf8(&body)
            .unwrap()
            .contains("http://localhost:3030/canvas-stream/mss2.sjtu.edu.cn/live/segment.ts?sig=1"));

        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = closed.local_addr().unwrap().port();
        drop(closed);
        let dead_base = format!("http://127.0.0.1:{dead_port}");
        let dead_upstream = VideoUpstream {
            base: &dead_base,
            referer: "https://v.sjtu.edu.cn/",
            origin: "https://v.sjtu.edu.cn",
        };
        let live_err = proxy_video_request(
            &client,
            dead_upstream,
            "live/index.m3u8",
            None,
            HeaderMap::new(),
            Some("http://localhost:3030"),
        )
        .await;
        assert_eq!(live_err.status(), axum::http::StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            axum::body::to_bytes(live_err.into_body(), 256).await.unwrap(),
            "Error connecting to live media"
        );

        let vod_err = proxy_video_request(
            &client,
            dead_upstream,
            "video.mp4",
            None,
            HeaderMap::new(),
            None,
        )
        .await;
        assert_eq!(vod_err.status(), axum::http::StatusCode::INTERNAL_SERVER_ERROR);
        let vod_body = axum::body::to_bytes(vod_err.into_body(), 1024).await.unwrap();
        assert!(std::str::from_utf8(&vod_body)
            .unwrap()
            .starts_with("Error downloading video: "));
    }

    #[tokio::test]
    async fn list_external_module_items_preserves_module_order_and_filters_types() {
        use httpmock::prelude::*;
        use serde_json::json;

        let server = MockServer::start();
        let modules_mock = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/42/modules")
                .header("Authorization", "Bearer test-token");
            then.status(200)
                .header("Link", "</api/v1/courses/42/modules>; rel=\"last\"")
                .json_body(json!([
                    {
                        "id": 10,
                        "position": 1,
                        "name": "Module 1",
                        "unlock_at": null,
                        "require_sequential_progress": false,
                        "prerequisite_module_ids": [],
                        "items_count": 2,
                        "items_url": "",
                        "items": null,
                        "state": null,
                        "completed_at": null,
                        "publish_final_grade": null,
                        "published": true
                    },
                    {
                        "id": 20,
                        "position": 2,
                        "name": "Module 2",
                        "unlock_at": null,
                        "require_sequential_progress": false,
                        "prerequisite_module_ids": [],
                        "items_count": 1,
                        "items_url": "",
                        "items": null,
                        "state": null,
                        "completed_at": null,
                        "publish_final_grade": null,
                        "published": true
                    }
                ]));
        });
        let module1_items = server.mock(|when, then| {
            when.method(GET).path("/api/v1/courses/42/modules/10/items");
            then.status(200)
                .header("Link", "</api/v1/courses/42/modules/10/items>; rel=\"last\"")
                .json_body(json!([
                    {
                        "id": 101,
                        "module_id": 10,
                        "position": 1,
                        "title": "Internal File",
                        "indent": 0,
                        "type": "File",
                        "content_id": 1,
                        "html_url": "https://example.test/file",
                        "url": null,
                        "page_url": null,
                        "external_url": null,
                        "new_tab": false,
                        "completion_requirement": null,
                        "content_details": null,
                        "published": true
                    },
                    {
                        "id": 102,
                        "module_id": 10,
                        "position": 2,
                        "title": "External PDF 1",
                        "indent": 0,
                        "type": "ExternalUrl",
                        "content_id": null,
                        "html_url": "https://example.test/item/102",
                        "url": null,
                        "page_url": null,
                        "external_url": "https://example.test/a.pdf",
                        "new_tab": true,
                        "completion_requirement": null,
                        "content_details": null,
                        "published": true
                    }
                ]));
        });
        let module2_items = server.mock(|when, then| {
            when.method(GET).path("/api/v1/courses/42/modules/20/items");
            then.status(200)
                .header("Link", "</api/v1/courses/42/modules/20/items>; rel=\"last\"")
                .json_body(json!([
                    {
                        "id": 201,
                        "module_id": 20,
                        "position": 1,
                        "title": "External PDF 2",
                        "indent": 0,
                        "type": "ExternalUrl",
                        "content_id": null,
                        "html_url": "https://example.test/item/201",
                        "url": null,
                        "page_url": null,
                        "external_url": "https://example.test/b.pdf",
                        "new_tab": true,
                        "completion_requirement": null,
                        "content_details": null,
                        "published": true
                    }
                ]));
        });

        let app = app_with_base_url(&server.base_url(), "test-token");
        let items = app.list_external_module_items(42).await.unwrap();
        let ids: Vec<i64> = items.into_iter().map(|item| item.id).collect();
        assert_eq!(ids, vec![102, 201]);
        modules_mock.assert_hits(1);
        module1_items.assert_hits(1);
        module2_items.assert_hits(1);
    }

    #[tokio::test]
    async fn get_me_caches_user_and_invalidates_on_token_change() {
        use httpmock::prelude::*;

        let server = MockServer::start();
        let first_user = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/users/self")
                .header("Authorization", "Bearer token-1");
            then.status(200).json_body(
                serde_json::to_value(User {
                    id: 1,
                    name: "Alice".to_owned(),
                    ..Default::default()
                })
                .unwrap(),
            );
        });
        let second_user = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/users/self")
                .header("Authorization", "Bearer token-2");
            then.status(200).json_body(
                serde_json::to_value(User {
                    id: 2,
                    name: "Bob".to_owned(),
                    ..Default::default()
                })
                .unwrap(),
            );
        });

        let app = app_with_base_url(&server.base_url(), "token-1");
        assert_eq!(app.get_me().await.unwrap().id, 1);
        assert_eq!(app.get_me().await.unwrap().id, 1);
        first_user.assert_hits(1);

        let mut updated = app.get_config().await;
        updated.token = "token-2".to_owned();
        app.update_runtime_config(updated).await.unwrap();
        assert_eq!(app.get_me().await.unwrap().id, 2);
        second_user.assert_hits(1);
    }

    #[tokio::test]
    async fn calendar_cache_reuses_queries_and_invalidates_when_login_changes() {
        use httpmock::prelude::*;
        use serde_json::json;

        let server = MockServer::start();
        let courses = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses")
                .query_param("page", "1")
                .query_param("include[]", "term");
            then.status(200)
                .json_body(json!([{"id":1,"name":"课程 A"}]));
        });
        let course_end = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses")
                .query_param("page", "2");
            then.status(200).json_body(json!([]));
        });
        let colors = server.mock(|when, then| {
            when.method(GET).path("/api/v1/users/self/colors");
            then.status(200)
                .json_body(json!({"custom_colors":{"course_1":"#123456"}}));
        });
        let event = CalendarEvent {
            context_code: "course_1".into(),
            assignment: Assignment {
                id: 1,
                course_id: 1,
                published: true,
                user_submitted: Some(false),
                ..Default::default()
            },
            ..Default::default()
        };
        let first_batch = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/calendar_events")
                .query_param("page", "1")
                .query_param("context_codes[]", "course_1")
                .query_param("start_date", "2026-10-01")
                .query_param("end_date", "2026-11-07");
            then.status(200).json_body_obj(&[&event]);
        });
        let second_batch = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/calendar_events")
                .query_param("page", "1")
                .query_param("context_codes[]", "course_11")
                .query_param("start_date", "2026-10-01")
                .query_param("end_date", "2026-11-07");
            then.status(200).json_body(json!([]));
        });
        let event_end = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/calendar_events")
                .query_param("page", "2");
            then.status(200).json_body(json!([]));
        });

        let submission = Submission {
            assignment_id: 1,
            submitted_at: Some("2026-10-01T08:00:00Z".into()),
            workflow_state: WorkflowState::Submitted,
            ..Default::default()
        };
        let submissions = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/1/students/submissions")
                .query_param("assignment_ids[]", "1")
                .query_param("page", "1");
            then.status(200).json_body_obj(&[&submission]);
        });
        let submissions_end = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/1/students/submissions")
                .query_param("page", "2");
            then.status(200).json_body(json!([]));
        });

        let app = app_with_base_url(&server.base_url(), "synthetic-token");
        for _ in 0..2 {
            assert_eq!(app.list_courses().await.unwrap()[0].id, 1);
            assert_eq!(
                app.get_colors().await.unwrap().custom_colors["course_1"],
                "#123456"
            );
        }
        courses.assert_hits(1);
        course_end.assert_hits(1);
        colors.assert_hits(1);

        let mut codes: Vec<_> = (1..=11).map(|id| format!("course_{id}")).collect();
        let events = app
            .list_calendar_events(&codes, "2026-10-01", "2026-11-07", true, &[1])
            .await
            .unwrap();
        let mut expected = event;
        expected.assignment.user_submitted = None;
        expected.assignment.submission = Some(submission);
        assert_eq!(events, vec![expected]);
        codes.reverse();
        codes.push("course_1".into());
        assert_eq!(
            app.list_calendar_events(&codes, "2026-10-01", "2026-11-07", true, &[1])
                .await
                .unwrap(),
            events
        );
        first_batch.assert_hits(1);
        second_batch.assert_hits(1);
        event_end.assert_hits(1);
        submissions.assert_hits(1);
        submissions_end.assert_hits(1);

        app.list_calendar_events(&["course_11".into()], "2026-10-01", "2026-11-07", false, &[])
            .await
            .unwrap();
        second_batch.assert_hits(2);

        app.cache.set_recent("campus_courses:sample", 1).unwrap();
        let mut config = app.get_config().await;
        config.ja_auth_cookie = "synthetic-cookie".into();
        app.update_runtime_config(config).await.unwrap();
        assert!(app
            .cache
            .get_recent::<i32>("campus_courses:sample", 300)
            .unwrap()
            .is_none());
        app.list_courses().await.unwrap();
        app.get_colors().await.unwrap();
        courses.assert_hits(2);
        colors.assert_hits(2);
    }

    #[tokio::test]
    async fn lock_only_calendar_caches_each_course_and_retries_failed_courses() {
        use httpmock::prelude::*;
        use serde_json::json;

        let server = MockServer::start();
        let lock_at = Some("2026-10-05T10:00:00Z".to_owned());
        let teacher_event = CalendarEvent {
            context_code: "course_30".into(),
            assignment: Assignment {
                id: 30,
                lock_at: lock_at.clone(),
                ..Default::default()
            },
            ..Default::default()
        };
        let student_assignment = Assignment {
            id: 20,
            course_id: 20,
            published: true,
            lock_at,
            name: "示例作业".into(),
            submission: Some(Submission {
                assignment_id: 20,
                workflow_state: WorkflowState::Unsubmitted,
                ..Default::default()
            }),
            ..Default::default()
        };
        let teacher = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/calendar_events")
                .query_param("page", "1")
                .query_param("undated", "true")
                .query_param("context_codes[]", "course_30");
            then.status(200).json_body_obj(&[&teacher_event]);
        });
        let teacher_end = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/calendar_events")
                .query_param("page", "2");
            then.status(200).json_body(json!([]));
        });
        let student = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/20/assignments")
                .query_param("page", "1")
                .query_param("bucket", "undated");
            then.status(200).json_body_obj(&[&student_assignment]);
        });
        let student_end = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/20/assignments")
                .query_param("page", "2");
            then.status(200).json_body(json!([]));
        });
        let actual_submission = Submission {
            assignment_id: 20,
            submitted_at: Some("2026-10-01T10:00:00Z".into()),
            workflow_state: WorkflowState::Submitted,
            ..Default::default()
        };
        let mut batch_failed = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/20/students/submissions");
            then.status(403);
        });
        let mut individual_failed = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/20/assignments/20/submissions/self");
            then.status(403);
        });
        let mut failed = server.mock(|when, then| {
            when.method(GET).path("/api/v1/courses/21/assignments");
            then.status(403);
        });
        let app = app_with_base_url(&server.base_url(), "synthetic-token");
        let result = app
            .list_calendar_assignments_with_only_lock_dates(&["course_30".into()], vec![20, 21])
            .await;
        assert!(result.incomplete);
        assert_eq!(result.events.len(), 2);
        assert!(result.events.iter().any(|e| e == &teacher_event));
        assert!(result
            .events
            .iter()
            .any(|e| e.assignment.id == student_assignment.id
                && e.assignment.submission.is_none()
                && e.context_code == "course_20"));
        batch_failed.assert_hits(1);
        individual_failed.assert_hits(1);
        assert!(app
            .cache
            .get_recent::<Vec<CalendarEvent>>("calendar_lock_student:20", 120)
            .unwrap()
            .is_none());

        batch_failed.delete();
        individual_failed.delete();
        let batch = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/20/students/submissions")
                .query_param("assignment_ids[]", "20")
                .query_param("page", "1");
            then.status(200)
                .header("Link", "<https://example.test/>; rel=\"current\"")
                .json_body_obj(&[&actual_submission]);
        });
        failed.delete();
        let recovered = server.mock(|when, then| {
            when.method(GET)
                .path("/api/v1/courses/21/assignments")
                .query_param("page", "1");
            then.status(200).json_body(json!([]));
        });
        let result = app
            .list_calendar_assignments_with_only_lock_dates(&["course_30".into()], vec![20, 21])
            .await;
        assert!(!result.incomplete);
        assert_eq!(result.events.len(), 2);
        assert!(result.events.iter().any(|event| event.assignment.id == 20
            && event.assignment.submission.as_ref() == Some(&actual_submission)));
        let cached = app
            .list_calendar_assignments_with_only_lock_dates(&["course_30".into()], vec![20, 21])
            .await;
        assert!(!cached.incomplete);
        assert!(cached
            .events
            .iter()
            .any(|event| event.assignment.submission.as_ref() == Some(&actual_submission)));
        teacher.assert_hits(1);
        teacher_end.assert_hits(1);
        student.assert_hits(2);
        student_end.assert_hits(2);
        batch.assert_hits(1);
        recovered.assert_hits(1);

        let submit = server.mock(|when, then| {
            when.method(POST)
                .path("/api/v1/courses/20/assignments/20/submissions");
            then.status(201).json_body(json!({"assignment_id": 20, "workflow_state": "submitted"}));
        });
        app.cache.set_recent("calendar_events:sample", 1).unwrap();
        app.submit_assignment(app.submission_target(20, 20).await, &[], Some("sample"))
            .await
            .unwrap();
        submit.assert_hits(1);
        assert!(app
            .cache
            .get_recent::<i32>("calendar_events:sample", 60)
            .unwrap()
            .is_none());
        assert!(app
            .cache
            .get_recent::<Vec<CalendarEvent>>("calendar_lock_student:20", 120)
            .unwrap()
            .is_none());
        assert!(app
            .cache
            .get_recent::<Vec<CalendarEvent>>("calendar_lock_student:21", 120)
            .unwrap()
            .is_some());
        assert!(app
            .cache
            .get_recent::<Vec<CalendarEvent>>("calendar_lock_other:course_30", 120)
            .unwrap()
            .is_some());
    }

    #[tokio::test]
    async fn init_and_refresh_video_oauth_key_skip_network_when_video_cookies_empty() {
        let app = proxy_app(3030);
        app.init().await.unwrap();
        app.refresh_video_oauth_key().await.unwrap();
    }

    #[tokio::test]
    async fn changing_proxy_port_releases_old_listener_and_retries_a_conflict() {
        let app = proxy_app(0);
        // Port zero is only used here to ask the OS for an available test port.
        let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let old_port = probe.local_addr().unwrap().port();
        drop(probe);
        app.config.write().await.proxy_port = old_port;
        assert!(app.prepare_proxy().await.unwrap());
        let original_task = app.handle.read().await.as_ref().unwrap().id();
        app.update_runtime_config(app.get_config().await).await.unwrap();
        assert_eq!(app.handle.read().await.as_ref().unwrap().id(), original_task);

        let conflict = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let new_port = conflict.local_addr().unwrap().port();
        let mut config = app.get_config().await;
        config.proxy_port = new_port;
        app.update_runtime_config(config).await.unwrap();
        assert!(app.handle.read().await.is_none());
        let _released = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, old_port)).unwrap();
        let error = app.prepare_proxy().await.unwrap_err().to_string();
        assert!(error.contains(&format!("127.0.0.1:{new_port}")));
        assert!(error.contains("设置 → 高级与实验 → 播放代理端口"));
        assert!(app.handle.read().await.is_none());
        drop(conflict);
        assert!(app.prepare_proxy().await.unwrap());
        app.stop_proxy().await;
    }

    #[tokio::test]
    async fn mcp_conflict_keeps_existing_config_and_allows_retry() {
        let app = proxy_app(3030);
        let held = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = held.local_addr().unwrap().port();
        let config = AppConfig { mcp_enabled: true, mcp_port: port, ..app.get_config().await };
        assert!(matches!(app.save_config(config.clone()).await, Err(AppError::PortUnavailable(_))));
        assert!(!app.get_config().await.mcp_enabled);
        app.update_runtime_config(config).await.unwrap();
        assert!(app.start_mcp().await.is_err());
        assert!(!app.mcp_running().await);
        drop(held);
        assert!(app.start_mcp().await.unwrap());
        app.stop_mcp().await;
        assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_ok());
    }

    #[tokio::test]
    async fn saving_zero_proxy_port_is_rejected_before_writing_config() {
        let app = proxy_app(3030);
        let error = app.save_config(AppConfig { proxy_port: 0, ..Default::default() }).await.unwrap_err();
        assert!(error.to_string().contains("1–65535"));
        assert_eq!(app.get_config().await.proxy_port, 3030);
    }

    #[test]
    fn live_playlist_rewrites_segments_variants_keys_and_maps() {
        let playlist = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin?key=signed\"\n#EXT-X-MAP:URI=\"/live/init.mp4\"\n../camera/index.m3u8?auth_key=abc\nhttps://mss3.sjtu.edu.cn/live/segment.ts\nsegment.ts?signature=xyz\n";
        let rewritten = rewrite_live_playlist(playlist, "https://mss2.sjtu.edu.cn/live/a/index.m3u8?auth_key=abc", "http://localhost:3030");
        assert!(rewritten.contains("URI=\"http://localhost:3030/canvas-stream/mss2.sjtu.edu.cn/live/a/key.bin?key=signed\""));
        assert!(rewritten.contains("URI=\"http://localhost:3030/canvas-stream/mss2.sjtu.edu.cn/live/init.mp4\""));
        assert!(rewritten.contains("http://localhost:3030/canvas-stream/mss2.sjtu.edu.cn/live/camera/index.m3u8?auth_key=abc"));
        assert!(rewritten.contains("http://localhost:3030/canvas-stream/mss3.sjtu.edu.cn/live/segment.ts"));
        assert!(rewritten.contains("http://localhost:3030/canvas-stream/mss2.sjtu.edu.cn/live/a/segment.ts?signature=xyz"));
    }

    #[test]
    fn live_proxy_only_accepts_known_sjtu_media_hosts() {
        assert!(canvas_stream_host("mss2.sjtu.edu.cn"));
        assert!(canvas_stream_host("live.sjtu.edu.cn"));
        for host in ["localhost", "127.0.0.1", "mss2.sjtu.edu.cn.evil.test", "mss.sjtu.edu.cn", "example.test"] {
            assert!(!canvas_stream_host(host));
        }
        let unchanged = rewrite_live_playlist("#EXTM3U\nhttps://example.test/private.ts\n", "https://mss2.sjtu.edu.cn/live/a.m3u8", "http://localhost:3030");
        assert!(unchanged.contains("https://example.test/private.ts"));
    }

    #[tokio::test]
    async fn live_and_recording_share_one_ready_proxy() {
        let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = socket.local_addr().unwrap().port();
        drop(socket);
        let app = App {
            client: Arc::new(Client::new_without_proxy("http://127.0.0.1", "", "", "", None)),
            current_account: Default::default(), config: Default::default(),
            handle: Default::default(), mcp_handle: Default::default(), cache: Default::default(),
            agent_transcriptions: Default::default(),
        };
        app.config.write().await.proxy_port = port;
        let (live, recording) = tokio::join!(app.prepare_proxy(), app.prepare_proxy());
        let denied = reqwest::Client::builder().no_proxy().build().unwrap()
            .get(format!("http://localhost:{port}/canvas-stream/localhost/private"))
            .send().await.unwrap();
        app.stop_proxy().await;
        assert!(live.unwrap()); assert!(recording.unwrap());
        assert_eq!(denied.status(), StatusCode::BAD_REQUEST);
    }
}
