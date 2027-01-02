use std::{
    collections::HashMap,
    fs::File,
    future::Future,
    io::Write,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex as StdMutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use super::{
    debug::RequestLogId,
    constants::{
        AUTH_URL, CANVAS_LOGIN_URL, EXPRESS_LOGIN_URL, MY_SJTU_ACCOUNT_URL, MY_SJTU_URL,
        VIDEO_APP_PATH, VIDEO_LOGIN_PATH, VIDEO_OAUTH_KEY_PATH, VIDEO_ORIGIN,
    },
    video_auth::{is_legacy_login_error, video_auth_rejected, video_token_rejected},
    Client,
};
use crate::{
    client::constants::{
        OAUTH_PATH, OAUTH_RANDOM, OAUTH_RANDOM_P1, OAUTH_RANDOM_P1_VAL, OAUTH_RANDOM_P2,
        OAUTH_RANDOM_P2_VAL, VIDEO_CHUNK_SIZE, VIDEO_INFO_PATH,
    },
    error::{unless_cancelled, AppError, Result},
    model::{
        CanvasVideo, CanvasVideoPPT, CanvasVideoPPTOcr, CanvasVideoSubTitle, CanvasVideoSubTitleResponseBody, Course,
        ItemPage, ProgressPayload, Teacher, Term, VideoCourse, VideoInfo, VideoPlayInfo,
        VideoSource, CanvasLiveSession, CanvasLiveList, CanvasLiveInfo, CanvasLiveTrack,
    },
    utils::{self, file::get_file_name, time::format_time},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{Local, TimeZone};
use futures::{stream, TryStreamExt};
use md5::{Digest, Md5};
use printpdf::*;
use regex::Regex;
use reqwest::{
    cookie::{CookieStore, Jar},
    header::{
        HeaderMap, ACCEPT, ACCEPT_ENCODING, ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE,
        RANGE, REFERER,
    },
    redirect::Policy,
    RequestBuilder, Response, StatusCode,
};
use select::{document::Document, node::Node, predicate::Name};
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize};
use serde_json::Value;
use tauri::Url;
use tokio::{io::{AsyncSeekExt, AsyncWriteExt}, sync::Mutex};
use tokio_util::sync::CancellationToken;

const RESOURCE_MANAGE_BASE_URL: &str = "https://v.sjtu.edu.cn/jy-application-resourcemanage";
const RESOURCE_MANAGE_UI_URL: &str = "https://v.sjtu.edu.cn/jy-application-resourcemanage-ui/";
const VIDEO_JWT_REJECTED_STATUS: i64 = 10013;
const VIDEO_SPACE_LAUNCH_URL: &str =
    "https://oc.sjtu.edu.cn/accounts/1/external_tools/3136?launch_type=global_navigation";
const CANVAS_VIDEO_TOOL_ID: i64 = 8329;
const LEGACY_VIDEO_LIST_PATH: &str = "/lti/vodVideo/findVodVideoList";
const LEGACY_VIDEO_INFO_PATH: &str = "/lti/vodVideo/getVodVideoInfos";

fn ppt_content_type(headers: &HeaderMap) -> &'static str {
    let Some(value) = headers.get(CONTENT_TYPE) else {
        return "missing";
    };
    let Ok(value) = value.to_str() else {
        return "other";
    };
    let mime = value
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp" | "image/tiff" => {
            "image"
        }
        "text/html" | "application/xhtml+xml" => "html",
        "application/json" => "json",
        "text/plain" => "text",
        "application/octet-stream" => "binary",
        _ => "other",
    }
}

fn log_ppt_failure(
    operation: &'static str,
    step: &'static str,
    image_index: Option<usize>,
    status: Option<u16>,
    content_type: &'static str,
    bytes: Option<usize>,
) {
    tracing::warn!(
        operation,
        step,
        ?image_index,
        ?status,
        content_type,
        ?bytes,
        "PPT processing failed"
    );
}

fn deserialize_null_default<'de, D, T>(deserializer: D) -> std::result::Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de> + Default,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyCanvasVideoResponse {
    body: Option<LegacyCanvasVideoResponseBody>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyCanvasVideoResponseBody {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    list: Vec<LegacyCanvasVideo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyVideoInfoResponse {
    code: i64,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    desc: String,
    body: Option<VideoInfo>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyCanvasVideo {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    video_id: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    user_name: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    video_name: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    classroom_name: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    course_begin_time: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    course_end_time: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LegacySubject {
    #[serde(default, deserialize_with = "deserialize_null_default")]
    subject_id: i64,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    subject_name: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    tecl_id: i64,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    user_name: String,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    begin_year: i64,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    end_year: i64,
    #[serde(default, deserialize_with = "deserialize_null_default")]
    term_time: i64,
}

impl From<LegacyCanvasVideo> for CanvasVideo {
    fn from(video: LegacyCanvasVideo) -> Self {
        Self {
            source: VideoSource::Legacy,
            video_id: video.video_id,
            user_name: video.user_name,
            video_name: video.video_name,
            classroom_name: video.classroom_name,
            course_begin_time: video.course_begin_time,
            course_end_time: video.course_end_time,
            playable: true,
            ai_available: Some(false),
            ppt_available: Some(false),
            subtitle_available: Some(false),
            ..Default::default()
        }
    }
}

fn parse_legacy_item_page_value<T: Serialize + DeserializeOwned>(
    value: &Value,
) -> Result<ItemPage<T>> {
    if value.get("success").and_then(Value::as_bool) == Some(false) {
        let error = first_string(value, &["error", "code"]);
        let description = first_string(value, &["error_description", "message", "msg", "desc"]);
        let lower_error = error.to_ascii_lowercase();
        let lower_desc = description.to_ascii_lowercase();
        if matches!(
            lower_error.as_str(),
            "invalid_request" | "unauthorized" | "access_denied" | "invalid_token"
        ) || lower_desc.contains("higher privileges")
            || lower_desc.contains("unauthorized")
            || description.contains("登录")
            || description.contains("权限")
        {
            return Err(AppError::LoginError);
        }
        let message = if !description.is_empty() {
            description
        } else if !error.is_empty() {
            error
        } else {
            "旧版课堂视频服务返回异常".to_string()
        };
        return Err(AppError::VideoDownloadError(message));
    }
    if value.get("list").is_some() || value.get("page").is_some() {
        let page = match value.get("page") {
            Some(page) if !page.is_null() => serde_json::from_value(page.clone())?,
            _ => Default::default(),
        };
        let list = match value.get("list") {
            Some(list) if !list.is_null() => serde_json::from_value(list.clone())?,
            _ => Vec::new(),
        };
        return Ok(ItemPage { page, list });
    }
    Ok(serde_json::from_value(value.clone())?)
}

fn normalize_legacy_match(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect()
}

fn raw_query_parameter(url: &Url, name: &str) -> Option<String> {
    url.query()?.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        (key == name).then(|| value.to_string())
    })
}

fn external_tool_urls_from_tabs(value: &Value, base_url: &Url) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter(|tab| {
            tab.get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| id.starts_with("context_external_tool_"))
        })
        .filter_map(|tab| tab.get("html_url").and_then(Value::as_str))
        .filter_map(|url| base_url.join(url).ok())
        .map(|url| url.to_string())
        .collect()
}

fn legacy_subject_matches_term(subject: &LegacySubject, term_name: &str) -> bool {
    let normalized = normalize_legacy_match(term_name);
    let years_match = normalized.contains(&subject.begin_year.to_string())
        && normalized.contains(&subject.end_year.to_string());
    if !years_match {
        return false;
    }
    let semester = match subject.term_time {
        1 => ["-1", "第一学期", "秋", "fall"].as_slice(),
        2 => ["-2", "第二学期", "春", "spring"].as_slice(),
        3 => ["-3", "第三学期", "夏", "summer"].as_slice(),
        _ => return true,
    };
    semester.iter().any(|marker| normalized.contains(marker))
}

fn legacy_video_time(timestamp: i64) -> String {
    let datetime = if timestamp.abs() >= 10_000_000_000 {
        Local.timestamp_millis_opt(timestamp).single()
    } else {
        Local.timestamp_opt(timestamp, 0).single()
    };
    datetime
        .map(|value| value.format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_default()
}

fn legacy_videos_from_course(course: VideoCourse) -> Vec<CanvasVideo> {
    let course_name = course.subj_name;
    course
        .response_vo_list
        .into_iter()
        .filter(|video| video.id > 0)
        .map(|video| CanvasVideo {
            source: VideoSource::Legacy,
            video_id: video.id.to_string(),
            user_name: video.user_name,
            video_name: if video.vide_name.is_empty() {
                course_name.clone()
            } else {
                video.vide_name
            },
            course_begin_time: legacy_video_time(video.cour_begin_time),
            course_end_time: legacy_video_time(video.cour_end_time),
            playable: true,
            availability: "ready".to_string(),
            availability_label: "可播放".to_string(),
            ai_available: Some(false),
            ppt_available: Some(false),
            subtitle_available: Some(false),
            ..Default::default()
        })
        .collect()
}

// These IDs belong to the video service, not Canvas. Keep this list separate.
fn video_space_courses_from_response(value: &Value) -> Result<Vec<Course>> {
    let records = api_data(value)?
        .get("records")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            AppError::VideoDownloadError("Video course list is missing records".into())
        })?;
    records
        .iter()
        .map(|record| {
            let id = value_as_i64(record.get("teclId"))
                .filter(|id| *id > 0)
                .ok_or_else(|| {
                    AppError::VideoDownloadError("Video course is missing teaching class id".into())
                })?;
            Ok(Course {
                id,
                name: first_string(record, &["subjName", "teclName"]),
                course_code: first_string(record, &["courseNo", "teclCode"]),
                teachers: record
                    .get("teacNames")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(|name| Teacher {
                        display_name: name.into(),
                        ..Default::default()
                    })
                    .collect(),
                term: Term {
                    id: value_as_i64(record.get("acteId")).unwrap_or_default(),
                    name: format!(
                        "{}-{} 第{}学期",
                        first_string(record, &["acyeBeginYear"]),
                        first_string(record, &["acyeEndYear"]),
                        first_string(record, &["acteName"])
                    ),
                    ..Default::default()
                },
                ..Default::default()
            })
        })
        .collect()
}

fn value_as_i64(value: Option<&Value>) -> Option<i64> {
    value.and_then(|value| {
        value
            .as_i64()
            .or_else(|| value.as_u64().and_then(|value| i64::try_from(value).ok()))
            .or_else(|| value.as_str().and_then(|value| value.parse().ok()))
    })
}

fn value_as_string(value: Option<&Value>) -> Option<String> {
    value.and_then(|value| match value {
        Value::String(value) => Some(value.clone()),
        Value::Number(value) => Some(value.to_string()),
        _ => None,
    })
}

fn first_string(value: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| value_as_string(value.get(*key)))
        .unwrap_or_default()
}

fn weekday_name(day: i64) -> String {
    match day {
        1 => "周一".to_string(),
        2 => "周二".to_string(),
        3 => "周三".to_string(),
        4 => "周四".to_string(),
        5 => "周五".to_string(),
        6 => "周六".to_string(),
        7 => "周日".to_string(),
        _ => format!("星期{day}"),
    }
}

fn canvas_video_availability(record: &Value) -> (bool, String, String) {
    match value_as_i64(record.get("vodStatus")) {
        Some(5) => (true, "ready".to_string(), "可播放".to_string()),
        Some(4) => (false, "repairing".to_string(), "修复中".to_string()),
        Some(6) => (false, "unavailable".to_string(), "暂无回放".to_string()),
        _ => (false, "unavailable".to_string(), "暂不可用".to_string()),
    }
}

fn canvas_video_subtitle_available(record: &Value) -> Option<bool> {
    let flag = record.get("courTransferFlag");
    flag.and_then(Value::as_bool)
        .or_else(|| value_as_i64(flag).map(|flag| flag != 0))
}

fn canvas_video_ppt_available(record: &Value) -> Option<bool> {
    let status = record.get("coursePptSliceStatus");
    match status {
        Some(Value::Null) => Some(false),
        _ => value_as_i64(status).map(|status| status == 5),
    }
}

fn canvas_video_ai_available(record: &Value) -> Option<bool> {
    // Summaries consume raw transcripts or PPT OCR, independently of video
    // playback and optimized transcripts. Use existing list hints without probing text.
    let transferred = canvas_video_subtitle_available(record);
    let ppt_status = value_as_i64(record.get("coursePptSliceStatus"));
    if transferred == Some(true) || ppt_status == Some(5) {
        return Some(true);
    }
    // Only declare materials unavailable when both source statuses are known.
    match (transferred, ppt_status) {
        (Some(false), Some(_)) => Some(false),
        _ => None,
    }
}

fn daily_lesson_numbers(records: &[Value]) -> HashMap<usize, i64> {
    let mut daily_records: HashMap<String, Vec<(usize, String)>> = HashMap::new();
    for (index, record) in records.iter().enumerate() {
        let begin_time = first_string(record, &["courBeginTime", "beginTime"]);
        let date = begin_time.split_whitespace().next().unwrap_or_default();
        let subject_id = first_string(record, &["subjId", "teclId"]);
        let key = if date.is_empty() {
            format!("record-{index}")
        } else {
            format!("{subject_id}-{date}")
        };
        daily_records
            .entry(key)
            .or_default()
            .push((index, begin_time));
    }

    let mut lesson_numbers = HashMap::new();
    for records in daily_records.values_mut() {
        records.sort_by(|left, right| left.1.cmp(&right.1));
        for (lesson_index, (record_index, _)) in records.iter().enumerate() {
            lesson_numbers.insert(*record_index, lesson_index as i64 + 1);
        }
    }
    lesson_numbers
}

fn optional_api_data(value: &Value) -> Result<Option<&Value>> {
    let status = if value_as_i64(value.get("code")) == Some(VIDEO_JWT_REJECTED_STATUS) {
        VIDEO_JWT_REJECTED_STATUS
    } else {
        value_as_i64(value.get("status")).unwrap_or(200)
    };
    if status != 200 {
        let message = first_string(value, &["message", "msg", "code"]);
        let message = if message.is_empty() {
            format!("Video service returned status {status}")
        } else {
            message
        };
        return Err(match status {
            401 | 403 | VIDEO_JWT_REJECTED_STATUS => AppError::VideoAuthorizationError(message),
            _ => AppError::VideoDownloadError(message),
        });
    }

    Ok(value
        .get("data")
        .filter(|value| !value.is_null())
        .or_else(|| value.get("result"))
        .filter(|value| !value.is_null()))
}

fn api_data(value: &Value) -> Result<&Value> {
    optional_api_data(value)?
        .ok_or_else(|| AppError::VideoDownloadError("Video service returned no data".to_string()))
}

fn live_server_time(value: &Value) -> i64 {
    value_as_i64(value.get("timestamp"))
        .filter(|time| *time > 0)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis())
}

fn live_metadata_error(error: AppError) -> AppError {
    match error {
        AppError::VideoDownloadError(message) | AppError::VideoAuthorizationError(message) => AppError::VideoMetadataError(message),
        other => other,
    }
}

fn live_sessions_from_response(value: &Value) -> Result<CanvasLiveList> {
    let records = api_data(value)?.get("records").and_then(Value::as_array)
        .ok_or_else(|| AppError::VideoDownloadError("直播列表缺少课节数据".into()))?;
    let sessions = records.iter().filter_map(|record| {
        let id = value_as_i64(record.get("id")).filter(|id| *id > 0)?;
        let start_time = value_as_i64(record.get("liveStartTime"))?;
        let finish_time = value_as_i64(record.get("liveEndTime"))?;
        if start_time <= 0 || finish_time <= start_time { return None; }
        let teacher_name = record.get("teacNames").and_then(Value::as_array)
            .map(|names| names.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("、"))
            .unwrap_or_else(|| first_string(record, &["tecName"]));
        Some(CanvasLiveSession {
            id: id.to_string(),
            teaching_class_id: value_as_i64(record.get("teclId")).unwrap_or_default(),
            title: first_string(record, &["subjName", "courName"]),
            teacher_name,
            classroom_name: first_string(record, &["clroName", "classRoomName"]),
            begin_time: first_string(record, &["courBeginTime"]),
            end_time: first_string(record, &["courEndTime"]),
            start_time, finish_time,
            // courLiveOpen can be zero before the scheduled start; liveEnable is the viewing permission.
            enabled: value_as_i64(record.get("liveEnable")) == Some(1),
        })
    }).collect();
    Ok(CanvasLiveList { sessions, server_time: live_server_time(value) })
}

fn live_info_from_response(value: &Value) -> Result<CanvasLiveInfo> {
    let data = api_data(value)?;
    let error = first_string(data, &["errorMsg"]);
    if !error.is_empty() { return Err(AppError::VideoDownloadError(error)); }
    if value_as_i64(data.get("lvcrLiveStatus")) != Some(1) {
        return Err(AppError::VideoDownloadError("暂无权限观看本节直播".into()));
    }
    let start_time = value_as_i64(data.get("liveStartTime")).unwrap_or_default();
    let finish_time = value_as_i64(data.get("liveEndTime")).unwrap_or_default();
    let server_time = live_server_time(value);
    if start_time <= 0 || finish_time <= start_time {
        return Err(AppError::VideoDownloadError("直播时间信息缺失".into()));
    }
    if server_time < start_time { return Err(AppError::VideoDownloadError("直播未开始".into())); }
    if server_time >= finish_time { return Err(AppError::VideoDownloadError("直播已结束，请刷新录像列表查看回放".into())); }
    let tracks: Vec<CanvasLiveTrack> = data.get("courseDeviceViewDtoList").and_then(Value::as_array)
        .into_iter().flatten().filter_map(|record| {
            if value_as_i64(record.get("deviceStatus")) == Some(0) { return None; }
            let mut url = Url::parse(&first_string(record, &["chanNameMainPlayUrl"])).ok()?;
            if url.scheme() != "https" || !url.path().ends_with(".m3u8") { return None; }
            let token = first_string(record, &["mainTokenStr"]);
            if !token.is_empty() { url.query_pairs_mut().append_pair("account_token", &token); }
            let name = first_string(record, &["chanNameMain"]);
            Some(CanvasLiveTrack { name: if name.is_empty() { "直播机位".into() } else { name }, url: url.to_string() })
        }).collect();
    if tracks.is_empty() { return Err(AppError::VideoDownloadError("当前教室暂无可用的 HLS 直播机位".into())); }
    Ok(CanvasLiveInfo { start_time, finish_time, server_time, tracks })
}

fn canvas_videos_from_response(value: &Value, source: VideoSource) -> Result<Vec<CanvasVideo>> {
    let records = api_data(value)?
        .get("records")
        .and_then(Value::as_array)
        .ok_or_else(|| AppError::VideoDownloadError("Video list is missing records".to_string()))?;
    let daily_lesson_numbers = daily_lesson_numbers(records);

    Ok(records
        .iter()
        .enumerate()
        .filter_map(|(record_index, record)| {
            let video_id = first_string(record, &["id", "courseId", "courId"]);
            if video_id.is_empty() {
                return None;
            }
            let subject_name = first_string(record, &["subjName", "courName", "courseName"]);
            let week_number =
                value_as_i64(record.get("weekNumber").or_else(|| record.get("weekNo")))
                    .unwrap_or_default();
            let week_day = value_as_i64(record.get("week")).unwrap_or_default();
            let lesson_number = value_as_i64(record.get("letiNumber")).unwrap_or_default();
            let daily_lesson_number = daily_lesson_numbers
                .get(&record_index)
                .copied()
                .unwrap_or(1);
            let schedule_name = if week_number > 0 && week_day > 0 {
                format!(
                    "第{week_number}周 {} 第{daily_lesson_number}节",
                    weekday_name(week_day)
                )
            } else {
                first_string(record, &["courBeginTime", "beginTime"])
            };
            let video_name = match subject_name.as_str() {
                "" => schedule_name,
                name => format!("{name} {schedule_name}"),
            };
            let (playable, availability, availability_label) = canvas_video_availability(record);
            Some(CanvasVideo {
                source,
                video_id,
                user_name: first_string(record, &["tecName", "userName", "teacherName"]),
                video_name,
                classroom_name: first_string(
                    record,
                    &["classRoomName", "classroomName", "clroName"],
                ),
                course_begin_time: first_string(record, &["courBeginTime", "beginTime"]),
                course_end_time: first_string(record, &["courEndTime", "endTime"]),
                week_number,
                week_day,
                lesson_number,
                daily_lesson_number,
                playable,
                ai_available: canvas_video_ai_available(record),
                ppt_available: canvas_video_ppt_available(record),
                subtitle_available: canvas_video_subtitle_available(record),
                availability,
                availability_label,
            })
        })
        .collect())
}

fn video_info_from_response(value: &Value) -> Result<VideoInfo> {
    let data = api_data(value)?;
    let course_id = value_as_i64(
        data.get("id")
            .or_else(|| data.get("courseId"))
            .or_else(|| data.get("courId")),
    )
    .ok_or_else(|| AppError::VideoDownloadError("Video id is missing".to_string()))?;
    let views = data
        .get("courseVodViewList")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let video_play_response_vo_list = views
        .iter()
        .enumerate()
        .filter_map(|(index, view)| {
            let url = first_string(view, &["url", "playUrl", "rtmpUrlHdv"]);
            if url.is_empty() {
                return None;
            }
            let view_num = value_as_i64(view.get("viewNum")).unwrap_or(index as i64 + 1);
            Some(VideoPlayInfo {
                id: course_id.saturating_mul(100).saturating_add(view_num),
                rtmp_url_hdv: url,
                cdvi_view_num: view_num,
                ..Default::default()
            })
        })
        .collect::<Vec<_>>();
    if video_play_response_vo_list.is_empty() {
        return Err(AppError::VideoDownloadError(
            "No playable video source was returned".to_string(),
        ));
    }

    Ok(VideoInfo {
        id: course_id,
        cour_id: course_id,
        vide_name: first_string(data, &["courName", "subjName", "courseName"]),
        cour_name: first_string(data, &["courName", "subjName", "courseName"]),
        clro_name: first_string(data, &["classRoomName", "classroomName", "clroName"]),
        user_name: first_string(data, &["tecName", "userName", "teacherName"]),
        vide_begin_time: first_string(data, &["courBeginTime", "beginTime"]),
        vide_end_time: first_string(data, &["courEndTime", "endTime"]),
        rtmp_url_hdv: video_play_response_vo_list[0].rtmp_url_hdv.clone(),
        vide_record_channel_num: video_play_response_vo_list.len() as i64,
        video_play_response_vo_list,
        ..Default::default()
    })
}

fn subtitles_from_response(value: &Value) -> Result<CanvasVideoSubTitleResponseBody> {
    match optional_api_data(value)? {
        Some(data) => Ok(serde_json::from_value(data.clone())?),
        // An explicit null is the service's normal "not generated" result.
        None if value.get("data").is_some() || value.get("result").is_some() => Ok(Default::default()),
        None => Err(AppError::VideoDownloadError("Subtitle response has no data field".into())),
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoChapterSegment {
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    overview: Option<String>,
    start_sec: f64,
    end_sec: f64,
}

fn chapter_ranges(entry: &Value) -> impl Iterator<Item = (f64, f64)> + '_ {
    entry["timeRanges"].as_array().into_iter().flatten().filter_map(|range| {
        let start = range["start"].as_f64()?;
        let end = range["end"].as_f64()?;
        (start.is_finite() && end.is_finite() && start >= 0.0 && end > start).then_some((start, end))
    })
}

fn chapter_text(entry: &Value, key: &str) -> Option<String> {
    entry[key].as_str().map(str::trim).filter(|text| !text.is_empty()).map(str::to_owned)
}

fn chapters_from_response(value: &Value) -> Result<Vec<VideoChapterSegment>> {
    let Some(data) = optional_api_data(value)? else { return Ok(Vec::new()); };
    let skims: Vec<_> = data["summary"]["documentSkims"].as_array().into_iter().flatten()
        .flat_map(|entry| chapter_ranges(entry).map(move |range| (range, entry))).collect();
    let mut chapters = Vec::new();
    for node in data["mindmap"]["nodes"][0]["children"].as_array().into_iter().flatten() {
        let Some(title) = chapter_text(node, "label") else { continue; };
        for (start_sec, end_sec) in chapter_ranges(node) {
            let overview = skims.iter().filter(|(range, _)| *range == (start_sec, end_sec))
                .find_map(|(_, entry)| chapter_text(entry, "overview").or_else(|| chapter_text(entry, "content")));
            chapters.push(VideoChapterSegment { title: title.clone(), overview, start_sec, end_sec });
        }
    }
    if chapters.is_empty() {
        chapters.extend(skims.into_iter().filter_map(|((start_sec, end_sec), entry)| {
            let title = chapter_text(entry, "overview").or_else(|| chapter_text(entry, "content"))?;
            let overview = chapter_text(entry, "content").filter(|text| *text != title);
            Some(VideoChapterSegment { title, overview, start_sec, end_sec })
        }));
    }
    chapters.sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec).then(a.end_sec.total_cmp(&b.end_sec)));
    chapters.dedup_by(|a, b| a.start_sec == b.start_sec && a.end_sec == b.end_sec);
    Ok(chapters)
}

fn ppts_from_response(value: &Value) -> Result<Vec<CanvasVideoPPT>> {
    let Some(data) = optional_api_data(value)? else {
        if value.get("data").is_some() || value.get("result").is_some() { return Ok(Vec::new()); }
        return Err(AppError::VideoDownloadError("PPT response has no data field".into()));
    };
    if !data.is_object() { return Err(AppError::VideoDownloadError("Invalid PPT payload".into())); }
    let docs = match data.get("docList") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(docs)) => docs,
        _ => return Err(AppError::VideoDownloadError("Invalid PPT list".into())),
    };
    Ok(docs
        .iter()
        .filter_map(|doc| {
            let url = first_string(doc, &["imageUrl", "pptImgUrl", "url"]);
            let mut ocr = doc.get("textKeywordList").map(parse_ppt_ocr).unwrap_or_default();
            if ocr.is_empty() {
                ocr = doc.get("ocr").map(parse_ppt_ocr).unwrap_or_default();
            }
            let ocr_text = first_string(doc, &["ocrText"]);
            (!url.is_empty() || !ocr.is_empty() || !ocr_text.trim().is_empty()).then(|| CanvasVideoPPT {
                // imageSnapshotTime is a wall-clock placeholder, not the playback offset.
                create_sec: first_string(doc, &["imageSeekTime", "createSec", "createTime", "time"]),
                ocr,
                ocr_text,
                animation_start_sec: None,
                related_slide_secs: Vec::new(),
                ppt_img_url: (!url.is_empty()).then_some(url),
            })
        })
        .collect())
}

fn parse_ppt_ocr(value: &Value) -> Vec<CanvasVideoPPTOcr> {
    match value {
        Value::Array(items) => items.iter().flat_map(parse_ppt_ocr).collect(),
        Value::Object(_) => {
            let word = first_string(value, &["word", "text"]);
            if word.trim().is_empty() { Vec::new() } else { vec![CanvasVideoPPTOcr { word }] }
        }
        Value::String(word) if !word.trim().is_empty() => {
            // Some service versions JSON-encode the OCR list.
            if let Ok(parsed) = serde_json::from_str::<Value>(word) {
                if parsed.is_array() || parsed.is_object() { return parse_ppt_ocr(&parsed); }
            }
            vec![CanvasVideoPPTOcr { word: word.clone() }]
        }
        _ => Vec::new(),
    }
}

fn jwt_token_from_location(location: &str) -> Option<String> {
    let fragment = location.split('#').nth(1).unwrap_or(location);
    let query = fragment
        .split_once('?')
        .map(|(_, query)| query)
        .unwrap_or(fragment);
    query.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        (key == "jwt_token" && !value.is_empty())
            .then(|| {
                urlencoding::decode(value)
                    .ok()
                    .map(|value| value.into_owned())
            })
            .flatten()
    })
}

fn parse_download_probe(status: StatusCode, headers: &HeaderMap) -> (u64, bool) {
    let supports_range = status == StatusCode::PARTIAL_CONTENT
        || headers.get(CONTENT_RANGE).is_some()
        || headers
            .get(ACCEPT_RANGES)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.contains("bytes"))
            .unwrap_or(false);

    if let Some(range) = headers
        .get(CONTENT_RANGE)
        .and_then(|value| value.to_str().ok())
    {
        let parts: Vec<_> = range.split('/').collect();
        if parts.len() == 2 {
            let size = parts[1].parse().unwrap_or_default();
            if size > 0 {
                return (size, supports_range);
            }
        }
    }

    if let Some(length) = headers
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
    {
        let size = length.parse().unwrap_or_default();
        if size > 0 {
            return (size, supports_range);
        }
    }

    (0, supports_range)
}

const VIDEO_RANGE_MIN_SIZE: u64 = 8 << 20;
const VIDEO_RANGE_WORKERS: usize = 4;
const VIDEO_READ_TIMEOUT: Duration = Duration::from_secs(30);
const VIDEO_PROGRESS_INTERVAL: Duration = Duration::from_millis(150);

fn valid_video_response(response: &Response, status: StatusCode) -> bool {
    response.status() == status
        && !response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| {
                value.starts_with("text/") || value.starts_with("application/json")
            })
}

fn video_range_matches(response: &Response, start: u64, end: u64, size: u64) -> bool {
    response
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value == format!("bytes {start}-{end}/{size}"))
}

async fn video_read<T>(
    cancel: &CancellationToken,
    read: impl Future<Output = reqwest::Result<T>>,
) -> Result<T> {
    unless_cancelled(cancel, async {
        let result = tokio::time::timeout(VIDEO_READ_TIMEOUT, read)
            .await
            .map_err(|_| AppError::VideoDownloadError("读取录播超时".into()))?;
        Ok(result.map_err(reqwest::Error::without_url)?)
    })
    .await
}

struct VideoDownloadProgress<F> {
    id: String,
    downloaded: AtomicU64,
    report: StdMutex<(Instant, F)>,
}

impl<F: Fn(ProgressPayload)> VideoDownloadProgress<F> {
    fn new(id: String, report: F) -> Self {
        Self {
            id,
            downloaded: AtomicU64::new(0),
            report: StdMutex::new((Instant::now(), report)),
        }
    }

    fn bytes(&self) -> u64 {
        self.downloaded.load(Ordering::Relaxed)
    }

    fn emit(&self, total: u64) {
        let mut report = self.report.lock().unwrap();
        self.send(&mut report, total);
    }

    fn add(&self, bytes: u64, total: u64) {
        let processed = self.downloaded.fetch_add(bytes, Ordering::Relaxed) + bytes;
        if total > 0 && processed == total {
            return;
        }
        let mut report = self.report.lock().unwrap();
        if report.0.elapsed() >= VIDEO_PROGRESS_INTERVAL {
            self.send(&mut report, total);
        }
    }

    fn send(&self, report: &mut (Instant, F), total: u64) {
        (report.1)(ProgressPayload {
            uuid: self.id.clone(),
            processed: self.bytes(),
            total,
        });
        report.0 = Instant::now();
    }
}

struct VideoRangeDownload<'a, F> {
    request: RequestBuilder,
    output: &'a Mutex<tokio::fs::File>,
    progress: &'a VideoDownloadProgress<F>,
    cancel: &'a CancellationToken,
    size: u64,
}

impl<F: Fn(ProgressPayload)> VideoRangeDownload<'_, F> {
    async fn download(&self, mut start: u64) -> Result<()> {
        let end = start
            .saturating_add(VIDEO_CHUNK_SIZE - 1)
            .min(self.size - 1);
        for attempt in 0..3 {
            match self.read(&mut start, end).await {
                Ok(()) => return Ok(()),
                Err(error)
                    if attempt == 2
                        || !matches!(
                            error,
                            AppError::VideoDownloadError(_) | AppError::Network(_)
                        ) =>
                {
                    return Err(error)
                }
                Err(_) => {
                    unless_cancelled(self.cancel, async {
                        tokio::time::sleep(Duration::from_millis(250 << attempt)).await;
                        Ok(())
                    })
                    .await?
                }
            }
        }
        unreachable!("last range attempt returns its result")
    }

    async fn read(&self, start: &mut u64, end: u64) -> Result<()> {
        let request = self
            .request
            .try_clone()
            .expect("video GET is cloneable")
            .header(RANGE, format!("bytes={start}-{end}"));
        let mut response = video_read(self.cancel, request.send()).await?;
        if !valid_video_response(&response, StatusCode::PARTIAL_CONTENT)
            || !video_range_matches(&response, *start, end, self.size)
        {
            return Err(AppError::VideoDownloadError(format!(
                "录播服务器返回了错误的分段（HTTP {}）",
                response.status()
            )));
        }
        while *start <= end {
            let Some(chunk) = video_read(self.cancel, response.chunk()).await? else {
                return Err(AppError::VideoDownloadError("录播分段下载提前中断".into()));
            };
            if chunk.len() as u64 > end - *start + 1 {
                return Err(AppError::VideoDownloadError("录播分段超出请求范围".into()));
            }
            let mut output = self.output.lock().await;
            unless_cancelled(self.cancel, async { Ok(()) }).await?;
            output.seek(std::io::SeekFrom::Start(*start)).await?;
            output.write_all(&chunk).await?;
            *start += chunk.len() as u64;
            self.progress.add(chunk.len() as u64, self.size);
        }
        Ok(())
    }
}

fn get_cookie_value(cookies: &str, name: &str) -> Option<String> {
    cookies.split(';').find_map(|kv| {
        let (key, value) = kv.trim().split_once('=')?;
        if key == name {
            Some(value.to_owned())
        } else {
            None
        }
    })
}

pub(super) struct QrLogin {
    uuid: String,
    client: reqwest::Client,
    jar: Arc<Jar>,
}

// A login page must never inherit an authenticated SSO session. Only the
// matching exchange can read the credentials issued for this particular scan.
fn jaccount_session(cookie: Option<&str>) -> Result<(reqwest::Client, Arc<Jar>)> {
    let jar = Arc::new(Jar::default());
    if let Some(cookie) = cookie {
        for url in [AUTH_URL, MY_SJTU_URL] {
            jar.add_cookie_str(cookie, &Url::parse(url).unwrap());
        }
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(15))
        .redirect(Policy::limited(32))
        .cookie_provider(jar.clone())
        .build()?;
    Ok((client, jar))
}

// Apis here are for course video
// We take references from: https://github.com/prcwcy/sjtu-canvas-video-download/blob/master/sjtu_canvas_video.py
impl Client {
    pub(super) fn legacy_video_url(&self, path: &str) -> Url {
        #[cfg(test)]
        if let Some(origin) = &self.legacy_video_origin {
            return origin.join(path).unwrap();
        }
        Url::parse(VIDEO_ORIGIN).unwrap().join(path).unwrap()
    }

    pub fn init_cookie(&self, cookie: &str) {
        self.jar
            .add_cookie_str(cookie, &self.legacy_video_url(VIDEO_APP_PATH));
    }

    // The extra login flow may bounce across jAccount and my.sjtu domains,
    // so we attach the cookie to both hosts before probing protected pages.
    fn attach_ja_auth_cookie(&self, cookie: &str) {
        for url in [AUTH_URL, MY_SJTU_URL] {
            self.jar.add_cookie_str(cookie, &Url::parse(url).unwrap());
        }
    }

    pub async fn get_uuid(&self) -> Result<Option<String>> {
        let (client, jar) = jaccount_session(None)?;
        let resp = client.get(MY_SJTU_URL).send().await?.error_for_status()?;
        let body = resp.text().await?;
        let re = Regex::new(
            r#"uuid\s*[:=]\s*["']?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})["']?"#,
        )
        .unwrap();

        let Some(uuid) = re.captures(&body).and_then(|c| c.get(1)) else {
            return Ok(None);
        };
        let uuid = uuid.as_str().to_owned();
        // Separate windows can have active codes. Bound abandoned attempts.
        let mut pending = self.qr_logins.lock().unwrap();
        if pending.len() >= 8 {
            pending.pop_front();
        }
        pending.push_back(QrLogin { uuid: uuid.clone(), client, jar });
        Ok(Some(uuid))
    }

    pub async fn express_login(&self, uuid: &str) -> Result<Option<String>> {
        let attempt = {
            let mut pending = self.qr_logins.lock().unwrap();
            let Some(index) = pending.iter().position(|item| item.uuid == uuid) else {
                return Ok(None);
            };
            pending.remove(index).unwrap()
        };
        attempt.client.get(EXPRESS_LOGIN_URL).query(&[("uuid", uuid)])
            .send().await?.error_for_status()?;
        let domain = Url::parse(AUTH_URL).unwrap();
        Ok(attempt.jar.cookies(&domain)
            .and_then(|value| get_cookie_value(value.to_str().ok()?, "JAAuthCookie"))
            .filter(|cookie| !cookie.is_empty()))
    }

    pub async fn login_video_website(&self, cookie: &str) -> Result<Option<String>> {
        let (_, jar) = self.open_legacy_video_session(cookie).await?;
        let url = self.legacy_video_url(VIDEO_APP_PATH);
        let cookies = jar
            .cookies(&url)
            .and_then(|value| value.to_str().ok().map(str::to_owned));
        if let Some(cookies) = &cookies {
            self.init_cookie(cookies);
        }
        Ok(cookies)
    }

    pub(super) async fn open_legacy_video_session(
        &self,
        cookie: &str,
    ) -> Result<(reqwest::Client, Arc<Jar>)> {
        // Keep the legacy OAuth flow isolated from Canvas LTI launches. Both
        // services use jAccount, but mixing their transient cookies in the
        // shared jar can make the legacy endpoint redirect back to itself.
        let (login_client, login_jar) = jaccount_session(Some(cookie))?;
        let login_url = self.legacy_video_url(VIDEO_LOGIN_PATH);
        let response = login_client
            .get(login_url.clone())
            .send()
            .await?
            .error_for_status()?;
        if response.url().origin() != login_url.origin() {
            return Err(AppError::LoginError);
        }
        Ok((login_client, login_jar))
    }

    pub async fn login_canvas_website(&self, cookie: &str) -> Result<()> {
        self.attach_ja_auth_cookie(cookie);
        let response = self.get_request(CANVAS_LOGIN_URL, None::<&str>).await?;
        let url = response.url();
        if let Some(domain) = url.domain() {
            if domain == "jaccount.sjtu.edu.cn" {
                return Err(AppError::LoginError);
            }
        }
        Ok(())
    }

    pub async fn check_extra_login_status(&self, cookie: &str) -> Result<bool> {
        if cookie.trim().is_empty() || cookie.trim() == "JAAuthCookie=" {
            return Ok(false);
        }
        let (client, _) = jaccount_session(Some(cookie))?;
        // Warm up the SSO chain first. Without this request, the first direct
        // API probe can report unauthenticated even when the cookie is valid.
        let warmup = client.get(MY_SJTU_URL).send().await?;
        if !warmup.status().is_success() || warmup.url().domain() == Some("jaccount.sjtu.edu.cn") {
            return Ok(false);
        }
        let response = client.get(MY_SJTU_ACCOUNT_URL).send().await?;
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED {
            return Ok(false);
        }
        if !status.is_success() {
            return Ok(false);
        }
        let body = response.text().await?;
        Ok(!body.trim().is_empty())
    }

    async fn get_page_items<T: Serialize + DeserializeOwned>(
        &self,
        client: &reqwest::Client,
        url: &str,
    ) -> Result<Vec<T>> {
        let mut page_index = 1;
        let mut all_items = vec![];

        loop {
            let paged_url = format!("{url}pageSize=100&pageIndex={page_index}");
            let value = self
                .get_json_with_cookie::<_, Value>(client, &paged_url, None::<&str>)
                .await?;
            let item_page: ItemPage<T> = parse_legacy_item_page_value(&value)?;
            all_items.extend(item_page.list);
            let page = &item_page.page;
            if page.page_count == 0 || page.page_next == page_index {
                break;
            }
            page_index += 1;
        }
        Ok(all_items)
    }

    pub async fn login_classroom_video(&self) -> Result<()> {
        self.with_video_launch(VIDEO_SPACE_LAUNCH_URL, |_| async { Ok(()) }).await
    }

    #[cfg(test)]
    async fn get_video_space_token_from_url(&self, launch_url: &str) -> Result<String> {
        let client = reqwest::Client::builder()
            .redirect(Policy::none())
            .cookie_provider(self.jar.clone())
            .build()?;
        self.follow_video_launch(&client, launch_url).await
    }

    pub(super) async fn follow_video_launch(&self, client: &reqwest::Client, launch_url: &str) -> Result<String> {
        tokio::time::timeout(std::time::Duration::from_secs(20), self.follow_video_launch_inner(client, launch_url))
            .await.map_err(|_| AppError::LoginError)?
    }

    async fn follow_video_launch_inner(&self, client: &reqwest::Client, launch_url: &str) -> Result<String> {
        let mut request = client.get(launch_url);
        for _ in 0..16 {
            let response = request.send().await?.error_for_status()?;
            let base = response.url().clone();
            if base.domain() == Some("jaccount.sjtu.edu.cn") {
                return Err(AppError::LoginError);
            }
            if let Some(location) = response.headers().get("location") {
                let next = base
                    .join(location.to_str()?)
                    .map_err(|_| AppError::LoginError)?;
                if let Some(token) = jwt_token_from_location(next.as_str()) {
                    return Ok(token);
                }
                request = client.get(next);
                continue;
            }
            let body = response.text().await?;
            let document = Document::from(body.as_str());
            let embedded_token = document
                .find(Name("iframe"))
                .filter_map(|node| node.attr("src"))
                .find_map(jwt_token_from_location);
            if let Some(token) = embedded_token {
                return Ok(token);
            }
            let (action, data) = self.get_form_submission_from_doc(document)?;
            request = client
                .post(self.resolve_form_action(&base, &action)?)
                .form(&data);
        }
        Err(AppError::VideoDownloadError(
            "Video space login did not finish".into(),
        ))
    }

    pub async fn list_video_space_courses(&self) -> Result<Vec<Course>> {
        self.with_video_launch(VIDEO_SPACE_LAUNCH_URL, |token| async move {
            self.list_video_space_courses_with_token(&token).await
        }).await
    }

    async fn list_video_space_courses_with_token(&self, token: &str) -> Result<Vec<Course>> {
        let mut courses = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for page in 1..=1000 {
            let response = self
                .cli
                .get(format!(
                    "{RESOURCE_MANAGE_BASE_URL}/v1/group_subject_vod_list/t-1"
                ))
                .header("jwt-token", token)
                .header(REFERER, RESOURCE_MANAGE_UI_URL)
                .query(&[
                    ("page.pageIndex", page.to_string()),
                    ("page.pageSize", "100".into()),
                    ("page.orders[0].asc", "false".into()),
                    ("page.orders[0].field", "updateTime".into()),
                ])
                .send()
                .await?
                .error_for_status()?;
            let value: Value = response.json().await?;
            let batch = video_space_courses_from_response(&value)?;
            let empty = batch.is_empty();
            let previous_len = courses.len();
            courses.extend(batch.into_iter().filter(|course| seen.insert(course.id)));
            let total = value_as_i64(api_data(&value)?.get("rowCount"));
            if empty || total.is_some_and(|total| courses.len() as i64 >= total) {
                return Ok(courses);
            }
            if previous_len == courses.len() {
                return Err(AppError::VideoDownloadError(
                    "Video course pagination made no progress".into(),
                ));
            }
        }
        Err(AppError::VideoDownloadError(
            "Video course pagination limit reached".into(),
        ))
    }

    pub async fn get_video_space_videos(&self, teaching_class_id: i64) -> Result<Vec<CanvasVideo>> {
        self.with_video_launch(VIDEO_SPACE_LAUNCH_URL, |token| async move {
            self.get_videos_for_teaching_class(teaching_class_id, &token, VideoSource::VideoSpace).await
        }).await
    }

    fn get_form_submission_from_doc(
        &self,
        document: Document,
    ) -> Result<(String, HashMap<String, String>)> {
        let form = document
            .find(Name("form"))
            .next()
            .ok_or_else(|| AppError::VideoDownloadError("No launch form found".to_string()))?;
        let action = form
            .attr("action")
            .filter(|action| !action.is_empty())
            .ok_or_else(|| AppError::VideoDownloadError("Launch form has no action".to_string()))?
            .to_owned();

        let mut data = HashMap::new();
        for input in form.find(Name("input")) {
            if let Some(name) = input.attr("name") {
                if let Some(value) = input.attr("value") {
                    data.insert(name.to_owned(), value.to_owned());
                }
            }
        }
        Ok((action, data))
    }

    fn resolve_form_action(&self, base_url: &Url, action: &str) -> Result<String> {
        base_url
            .join(action)
            .map(|url| url.to_string())
            .map_err(|error| AppError::VideoDownloadError(format!("Invalid launch URL: {error}")))
    }

    async fn get_launch_form_from_url(
        &self,
        client: &reqwest::Client,
        url: &str,
    ) -> Result<(String, HashMap<String, String>)> {
        let response = client.get(url).send().await?.error_for_status()?;
        let response_url = response.url().clone();
        let body = response.text().await?;
        let document = Document::from(body.as_str());
        let (action, data) = self.get_form_submission_from_doc(document)?;
        Ok((self.resolve_form_action(&response_url, &action)?, data))
    }

    async fn get_course_external_tool_urls(
        &self,
        client: &reqwest::Client,
        course_id: i64,
    ) -> Result<Vec<String>> {
        let base_url = Url::parse(self.base_url.read().await.trim_end_matches('/')).map_err(|error| {
            AppError::VideoDownloadError(format!("Invalid Canvas base URL: {error}"))
        })?;
        let url = base_url
            .join(&format!("/api/v1/courses/{course_id}/tabs"))
            .map_err(|error| {
                AppError::VideoDownloadError(format!("Invalid Canvas tabs URL: {error}"))
            })?;
        let response = client.get(url).send().await?.error_for_status()?;
        let value: Value = serde_json::from_slice(&response.bytes().await?)?;
        Ok(external_tool_urls_from_tabs(&value, &base_url))
    }

    async fn get_video_teaching_class_id(&self, token: &str) -> Result<i64> {
        let url = format!("{RESOURCE_MANAGE_BASE_URL}/lms/launch-context");
        let response = self
            .cli
            .get(url)
            .header("jwt-token", token)
            .header(REFERER, RESOURCE_MANAGE_UI_URL)
            .send()
            .await?
            .error_for_status()?;
        let value: Value = serde_json::from_slice(&response.bytes().await?)?;
        let data = api_data(&value)?;
        value_as_i64(
            data.get("canvasRecord")
                .and_then(|record| record.get("teachingClassId")),
        )
        .ok_or_else(|| AppError::VideoDownloadError("Teaching class id is missing".to_string()))
    }

    pub async fn get_canvas_videos(&self, course_id: i64) -> Result<Vec<CanvasVideo>> {
        self.with_canvas_video_launch(course_id, |id, token| async move {
            self.get_videos_for_teaching_class(id, &token, VideoSource::Canvas).await
        }).await
    }

    async fn with_canvas_video_launch<T, F>(
        &self,
        course_id: i64,
        request: impl Fn(i64, Arc<str>) -> F + Send + Sync,
    ) -> Result<T>
    where
        T: Send,
        F: Future<Output = Result<T>> + Send,
    {
        let url = format!("https://oc.sjtu.edu.cn/courses/{course_id}/external_tools/{CANVAS_VIDEO_TOOL_ID}");
        self.with_video_launch(&url, |token| {
            let request = &request;
            async move {
                let id = self.get_video_teaching_class_id(&token).await?;
                request(id, token).await
            }
        }).await
    }

    async fn with_live_video_launch<T, F>(
        &self,
        canvas_course_id: Option<i64>,
        teaching_class_id: Option<i64>,
        request: impl Fn(i64, Arc<str>) -> F + Send + Sync,
    ) -> Result<T>
    where
        T: Send,
        F: Future<Output = Result<T>> + Send,
    {
        if let Some(id) = teaching_class_id.filter(|id| *id > 0) {
            self.with_video_launch(VIDEO_SPACE_LAUNCH_URL, |token| request(id, token)).await
        } else if let Some(id) = canvas_course_id.filter(|id| *id > 0) {
            self.with_canvas_video_launch(id, request).await
        } else {
            Err(AppError::VideoDownloadError("当前课程没有可用的直播来源".into()))
        }
    }

    pub async fn get_video_live_sessions(&self, canvas_course_id: Option<i64>, teaching_class_id: Option<i64>) -> Result<CanvasLiveList> {
        self.with_live_video_launch(canvas_course_id, teaching_class_id, |id, token| async move {
            let response = self.cli.get(format!("{RESOURCE_MANAGE_BASE_URL}/v1/vod_live/t-1"))
                .header(REFERER, RESOURCE_MANAGE_UI_URL).header("jwt-token", token.as_ref())
                .query(&[("page.pageIndex", "1".to_string()), ("page.pageSize", "1000".to_string()),
                    ("page.orders[0].asc", "true".to_string()), ("page.orders[0].field", "courBeginTime".to_string()),
                    ("liveDay", "0".to_string()), ("teclId", id.to_string())])
                .send().await?.error_for_status()?;
            live_sessions_from_response(&serde_json::from_slice(&response.bytes().await?)?)
        }).await.map_err(live_metadata_error)
    }

    pub async fn get_video_live_info(&self, course_id: &str, canvas_course_id: Option<i64>, teaching_class_id: Option<i64>) -> Result<CanvasLiveInfo> {
        self.with_live_video_launch(canvas_course_id, teaching_class_id, |_, token| async move {
            let response = self.cli.get(format!("{RESOURCE_MANAGE_BASE_URL}/v1/course_vod_videoinfos"))
                .header(REFERER, RESOURCE_MANAGE_UI_URL).header("jwt-token", token.as_ref())
                .query(&[("courseId", course_id), ("playType", "3")])
                .send().await?.error_for_status()?;
            live_info_from_response(&serde_json::from_slice(&response.bytes().await?)?)
        }).await.map_err(live_metadata_error)
    }

    async fn get_legacy_canvas_course_id(
        &self,
        client: &reqwest::Client,
        course_id: i64,
        list_url: &Url,
    ) -> Result<Option<String>> {
        let tool_urls = self.get_course_external_tool_urls(client, course_id).await?;
        for tool_url in tool_urls {
            let Ok((action, data)) = self.get_launch_form_from_url(client, &tool_url).await else {
                continue;
            };
            let Ok(response) = client.post(&action).form(&data).send().await else {
                continue;
            };
            if !response.status().is_redirection() {
                continue;
            }
            let Some(location) = response.headers().get("location") else {
                continue;
            };
            let Ok(location) = location.to_str() else {
                continue;
            };
            let Ok(action_url) = Url::parse(&action) else {
                continue;
            };
            let Ok(location) = action_url.join(location) else {
                continue;
            };
            if location.origin() != list_url.origin() {
                continue;
            }
            // The legacy page embeds the still-percent-encoded token directly in
            // JavaScript and posts that value. Decoding it here changes the token
            // and makes findVodVideoList return an empty list.
            if let Some(canvas_course_id) = raw_query_parameter(&location, "canvasCourseId") {
                return Ok(Some(canvas_course_id));
            }
        }
        Ok(None)
    }

    async fn get_legacy_videos_from_lti(
        &self,
        client: &reqwest::Client,
        course_id: i64,
        list_url: Url,
    ) -> Result<Vec<CanvasVideo>> {
        let Some(canvas_course_id) = self
            .get_legacy_canvas_course_id(client, course_id, &list_url)
            .await?
        else {
            return Ok(Vec::new());
        };
        let response = client
            .post(list_url)
            .form(&[
                ("pageIndex", "1"),
                ("pageSize", "1000"),
                ("canvasCourseId", canvas_course_id.as_str()),
            ])
            .send()
            .await?
            .error_for_status()?;
        let response: LegacyCanvasVideoResponse =
            crate::utils::json::parse_json(&response.bytes().await?)?;
        Ok(response
            .body
            .map(|body| body.list.into_iter().map(CanvasVideo::from).collect())
            .unwrap_or_default())
    }

    async fn find_legacy_subjects(
        &self,
        client: &reqwest::Client,
        course_name: &str,
    ) -> Result<Vec<LegacySubject>> {
        let response = client
            .post(self.legacy_video_url("/app/system/course/subject/findSubjectVodList"))
            .form(&[
                ("termTimeId", ""),
                ("firstFromCache", "true"),
                ("subjectName", course_name),
                ("orderByType", "1"),
                ("clroType", ""),
                ("pageIndex", "1"),
                ("pageSize", "100"),
            ])
            .send()
            .await?
            .error_for_status()?;
        let value: Value = crate::utils::json::parse_json(&response.bytes().await?)?;
        let page: ItemPage<LegacySubject> = parse_legacy_item_page_value(&value)?;
        Ok(page.list)
    }

    pub async fn get_legacy_videos(
        &self,
        course_id: i64,
        course_name: &str,
        term_name: &str,
        teacher_names: &[String],
        video_cookies: &str,
    ) -> Result<Vec<CanvasVideo>> {
        let list_url = self.legacy_video_url(LEGACY_VIDEO_LIST_PATH);
        let lti = match self.legacy_canvas_browser_client().await {
            Ok(client) => self.get_legacy_videos_from_lti(&client, course_id, list_url).await,
            Err(error) => Err(error),
        };
        let lti_succeeded = match lti {
            Ok(videos) if !videos.is_empty() || course_name.trim().is_empty() => return Ok(videos),
            Ok(_) => true,
            Err(error) if !(matches!(error, AppError::LoginError) || video_auth_rejected(&error)) || course_name.trim().is_empty() => {
                return Err(error);
            }
            Err(_) => {
                tracing::info!("Legacy Canvas video session rejected; trying the legacy website");
                false
            }
        };

        match self
            .with_legacy_video_session(video_cookies, |client| async move {
                self.search_legacy_videos(&client, course_name, term_name, teacher_names)
                    .await
            })
            .await
        {
            Ok(videos) => Ok(videos),
            Err(error) if lti_succeeded && is_legacy_login_error(&error) => {
                tracing::info!(
                    "Legacy website session unavailable after empty LTI result; treating course as having no legacy recordings"
                );
                Ok(Vec::new())
            }
            Err(error) => Err(error),
        }
    }

    async fn search_legacy_videos(
        &self,
        client: &reqwest::Client,
        course_name: &str,
        term_name: &str,
        teacher_names: &[String],
    ) -> Result<Vec<CanvasVideo>> {
        let normalized_name = normalize_legacy_match(course_name);
        let normalized_teachers: Vec<String> = teacher_names
            .iter()
            .map(|teacher| normalize_legacy_match(teacher))
            .filter(|teacher| !teacher.is_empty())
            .collect();
        let subjects = self.find_legacy_subjects(client, course_name).await?;
        let mut candidates: Vec<LegacySubject> = subjects
            .into_iter()
            .filter(|subject| subject.subject_id > 0 && subject.tecl_id > 0)
            .filter(|subject| normalize_legacy_match(&subject.subject_name) == normalized_name)
            .collect();
        if candidates
            .iter()
            .any(|subject| legacy_subject_matches_term(subject, term_name))
        {
            candidates.retain(|subject| legacy_subject_matches_term(subject, term_name));
        }
        if !normalized_teachers.is_empty() {
            let teacher_matches = |subject: &LegacySubject| {
                normalized_teachers.contains(&normalize_legacy_match(&subject.user_name))
            };
            if candidates.iter().any(teacher_matches) {
                candidates.retain(teacher_matches);
            }
        }

        let mut videos = Vec::new();
        for subject in candidates {
            if let Some(course) = self
                .get_video_course_with_client(client, subject.subject_id, subject.tecl_id)
                .await?
            {
                videos.extend(legacy_videos_from_course(course));
            }
        }
        Ok(videos)
    }

    pub async fn get_legacy_video_info(
        &self,
        video_id: &str,
        video_cookies: &str,
    ) -> Result<VideoInfo> {
        match self.get_legacy_lti_video_info(video_id).await {
            Ok(info) => Ok(info),
            Err(error) => {
                let Ok(numeric_id) = video_id.parse() else {
                    return Err(error);
                };
                self.with_legacy_video_session(video_cookies, |client| async move {
                    let key = self
                        .get_oauth_consumer_key_with_client(&client)
                        .await?
                        .ok_or(AppError::LoginError)?;
                    self.get_video_info_with_client(&client, numeric_id, &key).await
                })
                .await
            }
        }
    }

    async fn get_legacy_lti_video_info(&self, video_id: &str) -> Result<VideoInfo> {
        let response = self
            .video_browser_client()
            .await
            .post(self.legacy_video_url(LEGACY_VIDEO_INFO_PATH))
            .form(&[
                ("playTypeHls", "true"),
                ("id", video_id),
                ("isAudit", "true"),
            ])
            .send()
            .await?
            .error_for_status()?;
        let response: LegacyVideoInfoResponse =
            crate::utils::json::parse_json(&response.bytes().await?)?;
        if response.code != 200 {
            return Err(AppError::VideoDownloadError(response.desc));
        }
        response.body.ok_or_else(|| {
            AppError::VideoDownloadError("Legacy video service returned no data".to_string())
        })
    }

    async fn get_videos_for_teaching_class(
        &self,
        teaching_class_id: i64,
        token: &str,
        source: VideoSource,
    ) -> Result<Vec<CanvasVideo>> {
        let url = format!("{RESOURCE_MANAGE_BASE_URL}/v1/subject_vod_list_new");
        let resp = self
            .cli
            .get(url)
            .header(REFERER, RESOURCE_MANAGE_UI_URL)
            .header("jwt-token", token)
            .query(&[
                ("page.pageIndex", "1".to_string()),
                ("page.pageSize", "1000".to_string()),
                ("teclIds", teaching_class_id.to_string()),
                ("page.orders[0].asc", "false".to_string()),
                ("page.orders[0].field", "courBeginTime".to_string()),
                ("schoolOpenStatusFlag", "false".to_string()),
            ])
            .send()
            .await?
            .error_for_status()?;
        let value: Value = serde_json::from_slice(&resp.bytes().await?)?;
        canvas_videos_from_response(&value, source)
    }

    pub async fn get_oauth_consumer_key(&self) -> Result<Option<String>> {
        self.get_oauth_consumer_key_with_client(&self.cli).await
    }

    async fn get_oauth_consumer_key_with_client(
        &self,
        client: &reqwest::Client,
    ) -> Result<Option<String>> {
        let request = client.get(self.legacy_video_url(VIDEO_OAUTH_KEY_PATH)).build()?;
        let resp = self.debug_store.send(client, request).await?.error_for_status()?;
        let body = resp.text().await?;
        let document = Document::from(body.as_str());

        let Some(meta) = document
            .find(Name("meta"))
            .find(|n: &Node| n.attr("id").unwrap_or_default() == "xForSecName")
        else {
            return Ok(None);
        };
        let Some(v) = meta.attr("vaule") else {
            return Ok(None);
        };
        let bytes = &STANDARD.decode(v)?;
        Ok(Some(format!("{}", String::from_utf8_lossy(bytes))))
    }

    pub async fn get_video_course(
        &self,
        subject_id: i64,
        tecl_id: i64,
    ) -> Result<Option<VideoCourse>> {
        self.get_video_course_with_client(&self.cli, subject_id, tecl_id).await
    }

    async fn get_video_course_with_client(
        &self,
        client: &reqwest::Client,
        subject_id: i64,
        tecl_id: i64,
    ) -> Result<Option<VideoCourse>> {
        let url = self.legacy_video_url(&format!(
            "/app/system/resource/vodVideo/getCourseListBySubject?orderField=courTimes&subjectId={subject_id}&teclId={tecl_id}&",
        ));
        let mut courses = self.get_page_items(client, url.as_str()).await?;
        Ok((!courses.is_empty()).then(|| courses.remove(0)))
    }

    fn get_oauth_signature(
        &self,
        video_id: i64,
        oauth_nonce: &str,
        oauth_consumer_key: &str,
    ) -> String {
        let signature_string = format!("/app/system/resource/vodVideo/getvideoinfos?id={video_id}&oauth-consumer-key={oauth_consumer_key}&oauth-nonce={oauth_nonce}&oauth-path={OAUTH_PATH}&{OAUTH_RANDOM}&playTypeHls=true");
        let md5 = Md5::digest(signature_string);
        format!("{md5:x}")
    }

    fn get_oauth_nonce(&self) -> String {
        let now = SystemTime::now();
        let since_the_epoch = now.duration_since(UNIX_EPOCH).expect("Time went backwards");
        (since_the_epoch.as_nanos() / 1_000_000).to_string()
    }

    pub(crate) async fn download_video_stream(
        &self,
        video: &VideoPlayInfo,
        path: &std::path::Path,
        report: impl Fn(ProgressPayload) + Send,
        cancel: &CancellationToken,
    ) -> Result<()> {
        let request = self
            .cli
            .get(&video.rtmp_url_hdv)
            .header(REFERER, RESOURCE_MANAGE_UI_URL)
            .header(ACCEPT_ENCODING, "identity");
        let probe = video_read(
            cancel,
            request
                .try_clone()
                .expect("video GET is cloneable")
                .header(RANGE, "bytes=0-0")
                .send(),
        )
        .await?;
        let (size, supports_range) = parse_download_probe(probe.status(), probe.headers());
        let parallel = supports_range
            && size >= VIDEO_RANGE_MIN_SIZE
            && valid_video_response(&probe, StatusCode::PARTIAL_CONTENT)
            && video_range_matches(&probe, 0, 0, size);
        let progress = VideoDownloadProgress::new(video.id.to_string(), report);

        if parallel {
            drop(probe);
            let output = tokio::fs::File::create(path).await?;
            output.set_len(size).await?;
            let output = Mutex::new(output);
            progress.emit(size);
            let transfer = VideoRangeDownload {
                request,
                output: &output,
                progress: &progress,
                cancel,
                size,
            };
            let download = stream::iter((0..size).step_by(VIDEO_CHUNK_SIZE as usize).map(Ok))
                .try_for_each_concurrent(VIDEO_RANGE_WORKERS, |start| transfer.download(start))
                .await;
            // Drain any outstanding file writes before cleanup, including on Windows.
            let flush = output.into_inner().flush().await;
            download?;
            flush?;
        } else {
            let mut response = if probe.status() == StatusCode::OK {
                probe
            } else {
                drop(probe);
                video_read(cancel, request.send()).await?
            };
            if !valid_video_response(&response, StatusCode::OK) {
                return Err(AppError::VideoDownloadError(format!(
                    "录播服务器未返回可下载的视频（HTTP {}）",
                    response.status()
                )));
            }
            let size = response.content_length().unwrap_or_default();
            progress.emit(size);
            let mut output = tokio::fs::File::create(path).await?;
            let download: Result<()> = async {
                while let Some(chunk) = video_read(cancel, response.chunk()).await? {
                    output.write_all(&chunk).await?;
                    progress.add(chunk.len() as u64, size);
                }
                Ok(())
            }
            .await;
            let flush = output.flush().await;
            download?;
            flush?;
            if size != 0 && progress.bytes() != size {
                return Err(AppError::VideoDownloadError("录播下载提前中断".into()));
            }
        }
        unless_cancelled(cancel, async { Ok(()) }).await?;
        let bytes = progress.bytes();
        if bytes == 0 {
            return Err(AppError::VideoDownloadError(
                "录播服务器返回了空视频".into(),
            ));
        }
        progress.emit(bytes);
        Ok(())
    }

    pub async fn download_video(
        &self,
        video: &VideoPlayInfo,
        save_path: &std::path::Path,
        progress_handler: impl Fn(ProgressPayload) + Send,
    ) -> Result<()> {
        self.download_video_stream(
            video,
            save_path,
            progress_handler,
            &CancellationToken::new(),
        )
        .await
    }

    pub async fn get_canvas_video_info(&self, video_id: &str) -> Result<VideoInfo> {
        let (generation, token) = self.current_video_launch().await;
        // Course launches can replace the shared JWT while the video remains
        // playable. An empty VOD response or a rejected JWT gets one fresh launch.
        let result = self.canvas_video_info_response(video_id, &token).await.and_then(|value| {
            if value.get("data").is_some_and(Value::is_null) && optional_api_data(&value)?.is_none() {
                Ok(None)
            } else {
                video_info_from_response(&value).map(Some)
            }
        });
        match result {
            Ok(Some(info)) => return Ok(info),
            Ok(None) => (),
            Err(error) if video_token_rejected(&error) => (),
            Err(error) => return Err(error),
        }
        let token = self.fresh_video_launch(VIDEO_SPACE_LAUNCH_URL, generation).await?;
        video_info_from_response(&self.canvas_video_info_response(video_id, &token).await?)
    }

    async fn canvas_video_info_response(&self, video_id: &str, token: &str) -> Result<Value> {
        // A batch and the player share this endpoint. Pace request starts, not the whole transfer.
        static NEXT: Mutex<Option<tokio::time::Instant>> = Mutex::const_new(None);
        let mut retried = false;
        loop {
            {
                let mut next = NEXT.lock().await;
                if let Some(deadline) = *next {
                    tokio::time::sleep_until(deadline).await;
                }
                *next = Some(tokio::time::Instant::now() + Duration::from_millis(350));
            }
            let result = self.request_canvas_video_info(video_id, token).await;
            let limited = match &result {
                Ok(value) => value_as_i64(value.get("status")) == Some(429)
                    || value_as_i64(value.get("code")) == Some(429)
                    || first_string(value, &["message", "msg"]).contains("请求过于频繁"),
                Err(AppError::Network(error)) => error.status() == Some(reqwest::StatusCode::TOO_MANY_REQUESTS),
                _ => false,
            };
            if !limited { return result; }
            *NEXT.lock().await = Some(tokio::time::Instant::now() + Duration::from_secs(2));
            if retried {
                return Err(AppError::VideoDownloadError("平台请求过于频繁，请稍后重试".into()));
            }
            retried = true;
        }
    }

    async fn request_canvas_video_info(&self, video_id: &str, token: &str) -> Result<Value> {
        let url = format!("{RESOURCE_MANAGE_BASE_URL}/v1/course_vod_urls_new");
        let resp = self
            .cli
            .get(url)
            .query(&[("courseId", video_id)])
            .header("jwt-token", token)
            .header(REFERER, RESOURCE_MANAGE_UI_URL)
            .timeout(std::time::Duration::from_secs(15))
            .send()
            .await?
            .error_for_status()?;
        Ok(serde_json::from_slice(&resp.bytes().await?)?)
    }

    pub async fn get_video_info(
        &self,
        video_id: i64,
        oauth_consumer_key: &str,
    ) -> Result<VideoInfo> {
        self.get_video_info_with_client(&self.cli, video_id, oauth_consumer_key).await
    }

    async fn get_video_info_with_client(
        &self,
        client: &reqwest::Client,
        video_id: i64,
        oauth_consumer_key: &str,
    ) -> Result<VideoInfo> {
        let mut form_data = HashMap::new();
        let oauth_nonce = self.get_oauth_nonce();
        let oauth_signature = self.get_oauth_signature(video_id, &oauth_nonce, oauth_consumer_key);


        let video_id_str = video_id.to_string();
        form_data.insert("playTypeHls", "true");
        form_data.insert("id", &video_id_str);
        form_data.insert(OAUTH_RANDOM_P1, OAUTH_RANDOM_P1_VAL);
        form_data.insert(OAUTH_RANDOM_P2, OAUTH_RANDOM_P2_VAL);

        let response = client
            .post(self.legacy_video_url(VIDEO_INFO_PATH))
            .form(&form_data)
            .header(ACCEPT, "application/json")
            .header("oauth-consumer-key", oauth_consumer_key)
            .header("oauth-nonce", oauth_nonce)
            .header("oauth-path", OAUTH_PATH)
            .header("oauth-signature", oauth_signature)
            .send()
            .await?
            .error_for_status()?;
        let bytes = response.bytes().await?;
        let video = utils::json::parse_json(&bytes)?;
        Ok(video)
    }

    pub async fn get_subtitle(
        &self,
        canvas_course_id: i64,
    ) -> Result<CanvasVideoSubTitleResponseBody> {
        self.get_subtitle_at(RESOURCE_MANAGE_BASE_URL, canvas_course_id).await
    }

    async fn get_subtitle_at(&self, base: &str, canvas_course_id: i64) -> Result<CanvasVideoSubTitleResponseBody> {
        self.get_subtitle_at_version(base, canvas_course_id).await.map(|(sub, _)| sub)
    }

    pub async fn get_subtitle_with_source(&self, canvas_course_id: i64) -> Result<(CanvasVideoSubTitleResponseBody, bool)> {
        self.get_subtitle_with_source_at(RESOURCE_MANAGE_BASE_URL, canvas_course_id).await
    }

    pub async fn get_original_subtitle(&self, canvas_course_id: i64) -> Result<CanvasVideoSubTitleResponseBody> {
        let token = self.token.read().await.clone();
        let response = self.cli.get(format!("{RESOURCE_MANAGE_BASE_URL}/v1/course/ai/translate/{canvas_course_id}"))
            .query(&[("useOriginal", true)])
            .header("jwt-token", token).header(REFERER, RESOURCE_MANAGE_UI_URL)
            .timeout(std::time::Duration::from_secs(15)).send().await?.error_for_status()?;
        subtitles_from_response(&response.json::<Value>().await?)
    }

    async fn get_subtitle_with_source_at(&self, base: &str, canvas_course_id: i64) -> Result<(CanvasVideoSubTitleResponseBody, bool)> {
        let status = async {
            let token = self.token.read().await.clone();
            let response = self.cli.get(format!("{base}/v1/course/ai/transcript/optimize/tasks"))
                .query(&[("courseId", canvas_course_id)])
                .header("jwt-token", token)
                .header(REFERER, RESOURCE_MANAGE_UI_URL)
                .timeout(std::time::Duration::from_secs(5)).send().await?.error_for_status()?;
            let value: Value = response.json().await?;
            let data = api_data(&value)?;
            Ok::<bool, AppError>(data.as_array().is_some_and(|tasks| tasks.iter().any(|task| {
                task["courseId"].as_i64() == Some(canvas_course_id) && task["status"].as_i64() == Some(3)
            })))
        };
        let (subtitles, optimized) = tokio::join!(self.get_subtitle_at_version(base, canvas_course_id), status);
        let (subtitles, preferred_version) = subtitles?;
        // useOriginal=false can return the original while optimization is pending.
        // Only label AI+ after confirming success, and never for a fallback fetch.
        Ok((subtitles, preferred_version && optimized.unwrap_or(false)))
    }

    async fn get_subtitle_at_version(&self, base: &str, canvas_course_id: i64) -> Result<(CanvasVideoSubTitleResponseBody, bool)> {
        let url = format!("{base}/v1/course/ai/translate/{canvas_course_id}");
        let mut last_error = None;
        // The service returns the original while optimization is pending. An
        // unavailable/empty optimized response must not hide usable originals.
        for original in [false, true] {
            let result = async {
                let token = self.token.read().await.clone();
                let resp = self.cli.get(&url)
                    .query(&[("useOriginal", original)])
                    .header("jwt-token", token)
                    .header(REFERER, RESOURCE_MANAGE_UI_URL)
                    .timeout(std::time::Duration::from_secs(15))
                    .send().await?.error_for_status()?;
                let value: Value = resp.json().await?;
                subtitles_from_response(&value)
            }.await;
            match result {
                Ok(mut sub) => {
                    let usable = |line: &CanvasVideoSubTitle| !line.res.trim().is_empty() && line.ed > line.bg;
                    sub.before_assembly_list.retain(usable);
                    sub.after_assembly_list.retain(usable);
                    if !sub.before_assembly_list.is_empty() || !sub.after_assembly_list.is_empty() { return Ok((sub, !original)); }
                },
                Err(error) => last_error = Some(error),
            }
        }
        match last_error { Some(error) => Err(error), None => Ok((Default::default(), false)) }
    }

    // Canvas labels `res` as source language; `zh` and `en` are translations.
    // The request's useOriginal flag selects the refinement version, not a language.
    pub fn convert_to_srt(&self, subtitle: &[CanvasVideoSubTitle]) -> Result<String> {
        let mut srt = String::new();
        for (i, item) in subtitle.iter().enumerate() {
            // Start time & End time in milliseconds
            // Convert to SRT format: HH:MM:SS,ms --> HH:MM:SS,ms
            let start_time = format_time(item.bg);
            let end_time = format_time(item.ed);

            let text = item.res.clone();
            srt.push_str(&format!("{}\n", i + 1));
            srt.push_str(&format!("{start_time} --> {end_time}\n"));
            srt.push_str(&format!("{text}\n\n"));
        }
        Ok(srt)
    }

    pub async fn get_video_text_summary(&self, course_id: i64) -> Result<Vec<VideoChapterSegment>> {
        self.get_video_text_summary_at(RESOURCE_MANAGE_BASE_URL, VIDEO_SPACE_LAUNCH_URL, course_id).await
    }

    pub(super) async fn get_video_text_summary_at(
        &self, base: &str, launch_url: &str, course_id: i64,
    ) -> Result<Vec<VideoChapterSegment>> {
        self.with_video_launch(launch_url, |token| async move {
            let request = self.cli.get(format!("{base}/v1/course/ai/textSummary/{course_id}"))
                .header("jwt-token", token.as_ref())
                .header(REFERER, RESOURCE_MANAGE_UI_URL)
                .timeout(Duration::from_secs(15))
                .build()?;
            let response = self.execute_request(request).await?;
            let value: Value = self.parse_response_json(response).await?;
            chapters_from_response(&value)
        }).await
    }

    pub async fn get_ppt(&self, canvas_course_id: i64) -> Result<Vec<CanvasVideoPPT>> {
        self.get_ppt_at(
            RESOURCE_MANAGE_BASE_URL,
            VIDEO_SPACE_LAUNCH_URL,
            canvas_course_id,
            Duration::from_secs(15),
        ).await
    }

    pub(super) async fn get_ppt_at(
        &self, base: &str, launch_url: &str, course_id: i64, timeout: Duration,
    ) -> Result<Vec<CanvasVideoPPT>> {
        self.with_video_launch(launch_url, |token| async move {
            self.request_ppt(base, course_id, &token, timeout).await
        }).await
    }

    async fn request_ppt(
        &self, base: &str, course_id: i64, token: &str, timeout: Duration,
    ) -> Result<Vec<CanvasVideoPPT>> {
        let url = format!("{base}/v1/course/ai/ppt");
        let request = self
            .cli
            .get(url)
            .query(&[("courseId", course_id)])
            .header("jwt-token", token)
            .header(REFERER, RESOURCE_MANAGE_UI_URL)
            .timeout(timeout)
            .build()
            .inspect_err(|_| {
                log_ppt_failure("ppt_list", "request", None, None, "unknown", None);
            })?;
        let response = self.execute_request(request).await.inspect_err(|_| {
            log_ppt_failure("ppt_list", "request", None, None, "unknown", None);
        })?;
        let status = Some(response.status().as_u16());
        let content_type = ppt_content_type(response.headers());
        let value: Value = self
            .parse_response_json(response)
            .await
            .inspect_err(|error| {
                let step = match error {
                    AppError::Network(error) if error.is_status() => "http_status",
                    AppError::Network(_) => "body",
                    AppError::JsonDeserialize(..) | AppError::JsonParse(_) => "json_decode",
                    _ => "response",
                };
                log_ppt_failure("ppt_list", step, None, status, content_type, None);
            })?;
        ppts_from_response(&value).inspect_err(|_| {
            log_ppt_failure("ppt_list", "schema", None, status, content_type, None);
        })
    }

    /// Downloads PPT images and converts them to a PDF document
    pub async fn download_ppt_pdf<F: Fn(ProgressPayload) + Send + 'static>(
        self: Arc<Self>,
        ppts: &[CanvasVideoPPT],
        save_path: &str,
        progress_handler: F,
    ) -> Result<()> {
        let total = ppts.len() as u64;
        if !ppts.iter().any(|ppt| ppt.ppt_img_url.is_some()) {
            return Err(AppError::VideoDownloadError("PPT 切片缺少可用图片".into()));
        }
        let mut warning: Vec<PdfWarnMsg> = Vec::new();
        // extract savename from save_path
        let save_name = get_file_name(save_path);

        let mut images: Vec<RawImage> = Vec::new();
        // Process each PPT slide
        for (index, ppt) in ppts.iter().enumerate() {
            let Some(ppt_img_url) = &ppt.ppt_img_url else {
                continue;
            };
            let request = self.cli.get(ppt_img_url).timeout(Duration::from_secs(30)).build().inspect_err(|_| {
                log_ppt_failure("ppt_image", "request", Some(index), None, "unknown", None);
            })?;
            let response = self.execute_request(request).await.map_err(|error| {
                log_ppt_failure("ppt_image", "request", Some(index), None, "unknown", None);
                AppError::VideoDownloadError(format!(
                    "第 {} 张 PPT 切片下载失败：{}", index + 1, error.without_url()
                ))
            })?;
            let status = Some(response.status().as_u16());
            let content_type = ppt_content_type(response.headers());
            let request_id = response.extensions().get::<RequestLogId>().cloned();
            // A login/error page must remain an HTTP failure, never an image-decode failure.
            let response = response.error_for_status().inspect_err(|_| {
                log_ppt_failure(
                    "ppt_image",
                    "http_status",
                    Some(index),
                    status,
                    content_type,
                    None,
                );
            })?;
            let image_data = match response.bytes().await {
                Ok(bytes) => bytes,
                Err(error) => {
                    if let Some(request_id) = &request_id {
                        self.debug_store
                            .capture_response_failure(request_id, "response_body_read_failed")
                            .await;
                    }
                    log_ppt_failure("ppt_image", "body", Some(index), status, content_type, None);
                    return Err(error.into());
                }
            };
            if let Some(request_id) = &request_id {
                self.debug_store
                    .capture_response_body(request_id, image_data.len())
                    .await;
            }

            tracing::info!("Downloaded image {}: {} bytes", index, image_data.len());

            // TODO: Add To PDF
            let image = match RawImage::decode_from_bytes(&image_data, &mut warning) {
                Ok(image) => image,
                Err(error) => {
                    if let Some(request_id) = &request_id {
                        self.debug_store
                            .capture_response_failure(request_id, "ppt_image_decode_failed")
                            .await;
                    }
                    log_ppt_failure(
                        "ppt_image",
                        "decode",
                        Some(index),
                        status,
                        content_type,
                        Some(image_data.len()),
                    );
                    return Err(AppError::VideoDownloadError(format!(
                        "Invalid PPT image {index}: {error}"
                    )));
                }
            };
            images.push(image);

            // Report progress
            progress_handler(ProgressPayload {
                uuid: format!("ppt_{save_name}"),
                processed: index as u64,
                total,
            });
        }

        // TODO: Create A PDF Document
        let mut doc = PdfDocument::new(save_path);
        let mut pages: Vec<PdfPage> = Vec::new();

        for image in images {
            let dpi = 300.0; // 假设默认 300 DPI
            let conversion_factor = 25.4 / dpi;
            let width = Mm(image.width as f32 * conversion_factor);
            let height = Mm(image.height as f32 * conversion_factor);
            let image_xobject_id = doc.add_image(&image);
            let page_contents = vec![Op::UseXobject {
                id: image_xobject_id.clone(),
                transform: XObjectTransform::default(),
            }];
            let page = PdfPage::new(width, height, page_contents); // Adjust page size dynamically
            pages.push(page);
        }

        // TODO: Save PDF
        let pdf_bytes: Vec<u8> = doc
            .with_pages(pages)
            .save(&PdfSaveOptions::default(), &mut warning);

        let mut file = File::create(save_path)?;
        file.write_all(&pdf_bytes)?;
        file.flush()?;
        tracing::info!(warning_count = warning.len(), "PPT PDF saved");

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use reqwest::header::{HeaderMap, HeaderValue, ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE};

    #[test]
    fn text_summary_combines_labels_and_skims_in_playback_seconds() {
        let response = serde_json::json!({"data": {
            "courId": 123456,
            "mindmap": {"nodes": [{"label": "课程导论", "children": [
                {"label": "例题讲解", "timeRanges": [{"start": 1029, "end": 1500}, {"start": 1029, "end": 1500}]},
                {"label": "核心概念", "timeRanges": [{"start": 60, "end": 1029}, {"start": -1, "end": 60}, {"start": 4, "end": 4}]}
            ]}]},
            "summary": {"documentSkims": [
                {"overview": "讲解核心概念的定义", "content": "本段主要介绍核心概念", "timeRanges": [{"start": 60, "end": 1029}]}
            ]}
        }});
        assert_eq!(chapters_from_response(&response).unwrap(), vec![
            VideoChapterSegment { title: "核心概念".into(), overview: Some("讲解核心概念的定义".into()), start_sec: 60.0, end_sec: 1029.0 },
            VideoChapterSegment { title: "例题讲解".into(), overview: None, start_sec: 1029.0, end_sec: 1500.0 },
        ]);
    }

    #[test]
    fn text_summary_accepts_skim_only_and_empty_payloads() {
        let response = serde_json::json!({"data": {"summary": {"documentSkims": [
            {"overview": "课程导入", "content": "背景介绍", "timeRanges": [{"start": 0.5, "end": 10}]},
            {"timeRanges": [{"start": 10, "end": 20}]}
        ]}}});
        assert_eq!(chapters_from_response(&response).unwrap(), vec![
            VideoChapterSegment { title: "课程导入".into(), overview: Some("背景介绍".into()), start_sec: 0.5, end_sec: 10.0 },
        ]);
        for data in [Value::Null, serde_json::json!({}), serde_json::json!([])] {
            assert!(chapters_from_response(&serde_json::json!({"data": data})).unwrap().is_empty());
        }
    }

    #[test]
    fn live_command_errors_display_service_messages_without_download_prefix() {
        let error = live_sessions_from_response(&serde_json::json!({
            "status": 404, "message": "当前课程暂未安排直录播",
        })).unwrap_err();
        assert_eq!(live_metadata_error(error).to_string(), "当前课程暂未安排直录播");
        let error = AppError::VideoAuthorizationError("请重新登录".into());
        assert_eq!(live_metadata_error(error).to_string(), "请重新登录");
    }

    #[test]
    fn video_service_reports_a_rejected_jwt_inside_a_successful_http_response() {
        let response = serde_json::json!({"status": 10013, "data": null});
        let error = canvas_videos_from_response(&response, VideoSource::VideoSpace).unwrap_err();
        assert!(video_token_rejected(&error));
    }

    #[tokio::test]
    async fn missing_subtitles_are_normal_results_but_service_failures_remain_errors() {
        use httpmock::prelude::*;
        for response in [
            serde_json::json!({"status":200,"data":null}),
            serde_json::json!({"status":200,"data":{"beforeAssemblyList":[],"afterAssemblyList":[]}}),
            serde_json::json!({"status":200,"data":{"beforeAssemblyList":null,"afterAssemblyList":null}}),
        ] {
            let server = MockServer::start();
            let subtitle = server.mock(|when, then| {
                when.method(GET).path("/v1/course/ai/translate/1");
                then.json_body(response.clone());
            });
            let client = Client::new_without_proxy(server.base_url().as_str(), "", "", "", None);
            let (sub, optimized) = client.get_subtitle_at_version(&server.base_url(), 1).await.unwrap();
            assert!(sub.before_assembly_list.is_empty() && sub.after_assembly_list.is_empty());
            assert!(!optimized);
            subtitle.assert_hits(2);
        }
        for response in [serde_json::json!({"status":401,"data":null}), serde_json::json!({"status":500,"data":null}), serde_json::json!({}), serde_json::json!({"data":"bad payload"})] {
            assert!(subtitles_from_response(&response).is_err());
        }
    }

    #[test]
    fn english_source_is_not_replaced_with_available_translations() {
        let response = serde_json::json!({"data":{"beforeAssemblyList":[{
            "bg":1000,"ed":5000,"res":"Today we discuss CNNs and pooling.",
            "zh":"今天我们讨论卷积神经网络和池化。","en":"An alternative translation."
        }]}});
        let subtitles = subtitles_from_response(&response).unwrap();
        let srt = Client::default().convert_to_srt(&subtitles.before_assembly_list).unwrap();
        assert!(srt.contains("Today we discuss CNNs and pooling."));
        assert!(!srt.contains("今天我们讨论") && !srt.contains("An alternative translation."));
    }

    #[test]
    fn absent_slides_are_not_service_failures() {
        for value in [serde_json::json!({"data":null}), serde_json::json!({"data":{"docList":null}}), serde_json::json!({"data":{"docList":[]}})] {
            assert!(ppts_from_response(&value).unwrap().is_empty());
        }
        for value in [serde_json::json!({"status":401,"data":null}), serde_json::json!({}), serde_json::json!({"data":"bad"}), serde_json::json!({"data":{"docList":"bad"}})] {
            assert!(ppts_from_response(&value).is_err());
        }
    }

    #[tokio::test]
    async fn subtitles_prefer_optimized_and_fall_back_for_empty_invalid_or_failed_response() {
        use httpmock::prelude::*;
        for optimized in [serde_json::json!({"data":{"beforeAssemblyList":[{"bg":1000,"ed":2000,"res":"精校术语"}]}}),
            serde_json::json!({"data":{"beforeAssemblyList":[]}}),
            serde_json::json!({"data":{"beforeAssemblyList":[{"res":"没有时间戳"}]}}),
            serde_json::json!({"status":500,"data":null})] {
            let server = MockServer::start();
            let edited = server.mock(|when, then| {
                when.method(GET).path("/v1/course/ai/translate/1").query_param("useOriginal", "false");
                then.json_body(optimized.clone());
            });
            let raw = server.mock(|when, then| {
                when.method(GET).path("/v1/course/ai/translate/1").query_param("useOriginal", "true");
                then.json_body(serde_json::json!({"data":{"beforeAssemblyList":[{"bg":1000,"ed":2000,"res":"原始文字"}]}}));
            });
            let client = Client::new_without_proxy(server.base_url().as_str(), "", "", "", None);
            let sub = client.get_subtitle_at(&server.base_url(), 1).await.unwrap();
            let has_optimized = optimized["data"]["beforeAssemblyList"][0]["ed"] == 2000;
            assert_eq!(sub.before_assembly_list[0].res, if has_optimized { "精校术语" } else { "原始文字" });
            edited.assert_hits(1); raw.assert_hits(usize::from(!has_optimized));
        }
    }

    #[tokio::test]
    async fn ai_plus_requires_a_successful_matching_task_and_a_usable_preferred_version() {
        use httpmock::prelude::*;
        for (task_status, task_course, preferred_valid, expected) in [(3, 1, true, true), (6, 1, true, false), (3, 2, true, false), (3, 1, false, false)] {
            let server = MockServer::start();
            server.mock(|when, then| {
                when.method(GET).path("/v1/course/ai/transcript/optimize/tasks").query_param("courseId", "1");
                then.json_body(serde_json::json!({"data":[{"courseId":task_course,"status":task_status}]}));
            });
            server.mock(|when, then| {
                when.method(GET).path("/v1/course/ai/translate/1").query_param("useOriginal", "false");
                then.json_body(if preferred_valid { serde_json::json!({"data":{"beforeAssemblyList":[{"bg":1,"ed":2,"res":"可用字幕"}]}}) } else { serde_json::json!({"data":{}}) });
            });
            server.mock(|when, then| {
                when.method(GET).path("/v1/course/ai/translate/1").query_param("useOriginal", "true");
                then.json_body(serde_json::json!({"data":{"beforeAssemblyList":[{"bg":1,"ed":2,"res":"原字幕"}]}}));
            });
            let client = Client::new_without_proxy(server.base_url().as_str(), "", "", "", None);
            let (_, optimized) = client.get_subtitle_with_source_at(&server.base_url(), 1).await.unwrap();
            assert_eq!(optimized, expected);
        }
    }

    #[test]
    fn test_live_list_keeps_upcoming_sections_and_requires_valid_times() {
        let list = live_sessions_from_response(&serde_json::json!({"status":200, "timestamp":150, "data":{"records":[
            {"id":1,"teclId":2,"subjName":"测试课程","teacNames":["教师"],"liveStartTime":100,"liveEndTime":200,"liveEnable":1,"courLiveOpen":1},
            {"id":2,"teclId":2,"liveStartTime":200,"liveEndTime":300,"liveEnable":1,"courLiveOpen":0},
            {"id":3,"liveStartTime":200,"liveEndTime":100},
            {"id":0,"liveStartTime":100,"liveEndTime":200}
        ]}})).unwrap();
        assert_eq!(list.server_time, 150);
        assert_eq!(list.sessions.len(), 2);
        assert_eq!(list.sessions[0].teacher_name, "教师");
        assert!(list.sessions[1].enabled);
    }

    #[test]
    fn test_live_info_preserves_signed_urls_and_encodes_camera_tokens() {
        let value = serde_json::json!({"status":200,"timestamp":150,"data":{
            "lvcrLiveStatus":1,"liveStartTime":100,"liveEndTime":200,"courseDeviceViewDtoList":[
                {"chanNameMain":"老师","deviceStatus":1,"chanNameMainPlayUrl":"https://mss2.sjtu.edu.cn/live/a.m3u8?auth_key=signed","mainTokenStr":"a+b=="},
                {"chanNameMain":"课件","deviceStatus":1,"chanNameMainPlayUrl":"https://mss2.sjtu.edu.cn/live/b.m3u8?auth_key=other"},
                {"deviceStatus":0,"chanNameMainPlayUrl":"https://mss2.sjtu.edu.cn/live/c.m3u8"},
                {"chanNameMainPlayUrl":"https://mss2.sjtu.edu.cn/live/a.flv"}
            ]}});
        let info = live_info_from_response(&value).unwrap();
        assert_eq!(info.tracks.len(), 2);
        let url = Url::parse(&info.tracks[0].url).unwrap();
        let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(query.get("auth_key").unwrap(), "signed");
        assert_eq!(query.get("account_token").unwrap(), "a+b==");
        assert_eq!(info.tracks[1].name, "课件");
        let mut closed = value.clone(); closed["data"]["lvcrLiveStatus"] = 0.into();
        assert!(live_info_from_response(&closed).unwrap_err().to_string().contains("权限"));
        closed = value.clone(); closed["timestamp"] = 200.into();
        assert!(live_info_from_response(&closed).unwrap_err().to_string().contains("已结束"));
        closed = value.clone(); closed["timestamp"] = 99.into();
        assert!(live_info_from_response(&closed).unwrap_err().to_string().contains("未开始"));
        closed = value; closed["data"]["errorMsg"] = "直播未开放".into();
        assert!(live_info_from_response(&closed).unwrap_err().to_string().contains("直播未开放"));
    }

    #[tokio::test]
    async fn ppt_export_embeds_png_slides_in_pdf() {
        let server = httpmock::MockServer::start();
        let mut png = std::io::Cursor::new(Vec::new());
        ::image::DynamicImage::new_rgb8(20, 10).write_to(&mut png, ::image::ImageOutputFormat::Png).unwrap();
        let slide = server.mock(|when, then| {
            when.path("/slide.png");
            then.header("content-type", "image/png").body(png.into_inner());
        });
        let client = Arc::new(Client::new_without_proxy(server.base_url().as_str(), "", "", "", None));
        let output = std::env::temp_dir().join(format!("ppt-{}.pdf", uuid::Uuid::new_v4()));
        client.download_ppt_pdf(&[CanvasVideoPPT {
            ppt_img_url: Some(server.url("/slide.png")), ..Default::default()
        }], output.to_str().unwrap(), |_| {}).await.unwrap();
        let pdf = fs::read(&output).unwrap();
        fs::remove_file(&output).unwrap();
        slide.assert_hits(1);
        assert!(pdf.starts_with(b"%PDF-"));
        assert!(pdf.windows(b"/Subtype/Image".len()).any(|bytes| bytes == b"/Subtype/Image"));
    }

    #[tokio::test]
    async fn test_ppt_image_http_and_decode_failures_are_distinct_and_safe() {
        use httpmock::{Method::GET, MockServer};

        let server = MockServer::start();
        let body = "private-response-body";
        for (status, mime, expected_error) in [
            (401, "text/html; charset=private-header-value", "HTTP 401"),
            (
                200,
                "image/png; extra=private-header-value",
                "ppt_image_decode_failed",
            ),
        ] {
            let route = format!("/private-image-{status}");
            let request_mock = server.mock(|when, then| {
                when.method(GET)
                    .path(&route)
                    .query_param("signature", "signed-private-value");
                then.status(status).header("content-type", mime).body(body);
            });
            let client = Arc::new(Client::new_without_proxy(
                server.base_url().as_str(),
                "",
                "",
                "",
                None,
            ));
            client.set_debug_mode(true);
            let slides = vec![CanvasVideoPPT {
                ppt_img_url: Some(format!(
                    "{}?signature=signed-private-value",
                    server.url(&route)
                )),
                ..Default::default()
            }];
            let output = std::env::temp_dir()
                .join(format!("private-ppt-output-{}.pdf", uuid::Uuid::new_v4()));
            let error = client
                .clone()
                .download_ppt_pdf(&slides, output.to_str().unwrap(), |_| {})
                .await
                .unwrap_err();

            request_mock.assert();
            assert!(!output.exists(), "a failed image must not create a PDF");
            if status == 401 {
                assert!(
                    matches!(&error, AppError::Network(error) if error.status() == Some(StatusCode::UNAUTHORIZED))
                );
                assert!(!error.to_string().contains("Invalid PPT image"));
            } else {
                assert!(error.to_string().contains("Invalid PPT image 0"));
            }
            let logs = client.list_network_logs().await;
            assert_eq!(logs.len(), 1);
            assert_eq!(logs[0].status, Some(status));
            assert_eq!(logs[0].ok, Some(false));
            assert_eq!(logs[0].error.as_deref(), Some(expected_error));
            let diagnostics = format!("{logs:?}\n{}", serde_json::to_string(&error).unwrap());
            for private in [
                "signed-private-value",
                "private-response-body",
                "private-header-value",
                "private-image",
                "private-ppt-output",
            ] {
                assert!(
                    !diagnostics.contains(private),
                    "leaked {private}: {diagnostics}"
                );
            }
        }
    }

    #[test]
    fn test_ppt_response_preserves_full_text_keywords_and_seek_times() {
        // Synthetic content with the field names used by the service.
        let response: Value = serde_json::from_str(include_str!("fixtures/ppt_ocr_response.json")).unwrap();
        let slides = ppts_from_response(&response).unwrap();
        assert_eq!(slides.len(), 2);
        assert_eq!(slides[0].create_sec, "359");
        assert_eq!(slides[1].create_sec, "1768");
        assert_eq!(slides[0].ocr.len(), 5);
        assert_eq!(slides[1].ocr[1].word, "ISBN");
        assert_eq!(slides[1].ocr_text, response["data"]["docList"][1]["ocrText"].as_str().unwrap());
        let (text, available, untimed) = crate::app::ppt::material_timeline("videoSpace:example", &[], &slides);
        assert!(available);
        assert_eq!(untimed, 0);
        assert!(text.contains("#video=videoSpace%3Aexample&t=1768"));
        assert!(text.contains("核对标题、版本和馆藏位置"));
        assert!(!text.contains("[仅关键词]"));
        assert_eq!(text.matches("核对标题、版本和馆藏位置").count(), 1);
        assert_eq!(crate::app::ppt::filter_export_slides(slides, true).0.len(), 2);
    }

    #[test]
    fn test_ppt_ocr_cleanup_keeps_original_evidence_and_subtitle_timeline() {
        let body = "基本概念：先介绍问题的背景和定义，再给出推导步骤及示例，最后说明结论的适用条件，并对不同方法的特点进行比较。";
        let response = serde_json::json!({"data": {"docList": [
            {"createSec": 10, "imageUrl": "https://example.test/one.png", "ocrText": body},
            {"createSec": 20, "imageUrl": "https://example.test/two.png", "ocrText": format!("{body}补充一条说明。")}
        ]}});
        let original = ppts_from_response(&response).unwrap();
        let (kept, _) = crate::app::ppt::simplify_animation_slides(original.clone(), true);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].ocr_text, original[1].ocr_text);
        assert_eq!(kept[0].ppt_img_url, original[1].ppt_img_url);
        assert_eq!(kept[0].related_slide_secs, vec!["10"]);
        let subtitles = vec![CanvasVideoSubTitle { bg: 15000, res: "继续讲解".into(), ..Default::default() }];
        let (text, available, _) = crate::app::ppt::material_timeline("videoSpace:example", &subtitles, &kept);
        assert!(available);
        assert!(text.contains("&t=15) [字幕] 继续讲解"));
        assert!(text.contains("&t=20) [PPT OCR"));
    }

    #[test]
    fn test_ppt_full_text_only_and_zero_seek_time_take_precedence() {
        let slides = ppts_from_response(&serde_json::json!({"data": {"docList": [
            {"imageSeekTime": 0, "createSec": 999, "imageSnapshotTime": "1970-01-01 08:00:00", "ocrText": "全文独立可用", "textKeywordList": []},
            {"imageSnapshotTime": "1970-01-01 08:00:02", "ocrText": "时间未知全文"}
        ]}})).unwrap();
        assert_eq!(slides.len(), 2);
        assert_eq!(slides[0].create_sec, "0");
        assert_eq!(slides[1].create_sec, "");
        let (text, available, untimed) = crate::app::ppt::material_timeline("canvas:0", &[], &slides);
        assert!(available);
        assert_eq!(untimed, 1);
        assert!(text.contains("&t=0)"));
        assert!(text.contains("全文独立可用"));
        assert!(text.contains("时间未知全文"));
        assert!(!text.contains("&t=999"));
    }

    #[test]
    fn test_ppt_preserves_ocr_across_service_shapes_and_missing_images() {
        let slides = ppts_from_response(&serde_json::json!({"data": {"docList": [
            {"createSec": 356, "imageUrl": "https://example.test/one.png", "ocr": [{"word": "语法分析"}, {"word": "解析树"}]},
            {"createSec": "00:07:01", "pptImgUrl": "https://example.test/two.png", "ocr": ["Parser", {"text": "规约"}, null, {"word": ""}]},
            {"time": "bad", "ocr": "[{\"word\":\"无图片文字\"}]"},
            {"createSec": 0, "url": "https://example.test/empty.png"}
        ]}})).unwrap();
        assert_eq!(slides.len(), 4);
        assert_eq!(slides[0].create_sec, "356");
        assert_eq!(slides[0].ocr[0].word, "语法分析");
        assert_eq!(slides[1].ocr.len(), 2);
        assert_eq!(slides[1].ocr[1].word, "规约");
        assert_eq!(slides[2].ocr[0].word, "无图片文字");
        assert_eq!(slides[2].ppt_img_url, None);
        assert!(slides[3].ocr.is_empty());
    }

    #[test]
    fn test_video_ai_availability_uses_material_hints_without_material_probes() {
        let records = serde_json::json!({"data": {"records": [
            {"id": 1, "vodStatus": 5, "courTransferFlag": 0, "coursePptSliceStatus": 0, "transcriptOptimizeTaskStatus": 0},
            {"id": 2, "vodStatus": 6, "courTransferFlag": 1, "coursePptSliceStatus": 0},
            {"id": 3, "vodStatus": 7, "courTransferFlag": false, "coursePptSliceStatus": 5},
            {"id": 4, "transcriptOptimizeTaskStatus": 3},
            {"id": 5, "courTransferFlag": "0", "coursePptSliceStatus": "4", "transcriptOptimizeTaskStatus": "1"},
            {"id": 6, "courTransferFlag": true},
            {"id": 7, "vodStatus": 5},
            {"id": 8, "courTransferFlag": null, "coursePptSliceStatus": null, "transcriptOptimizeTaskStatus": null},
            {"id": 9, "courTransferFlag": 0, "coursePptSliceStatus": 0, "transcriptOptimizeTaskStatus": 3},
            {"id": 10, "courTransferFlag": 0},
            {"id": 11, "coursePptSliceStatus": 4}
        ]}});
        let videos = canvas_videos_from_response(&records, VideoSource::Canvas).unwrap();
        assert_eq!(videos.iter().map(|v| v.ai_available).collect::<Vec<_>>(),
            vec![Some(false), Some(true), Some(true), None, Some(false), Some(true), None, None, Some(false), None, None]);
        assert!(videos[0].playable);
        assert!(!videos[1].playable);
        assert!(!videos[2].playable);
        assert_eq!((videos[1].ppt_available, videos[1].subtitle_available), (Some(false), Some(true)));
        assert_eq!((videos[2].ppt_available, videos[2].subtitle_available), (Some(true), Some(false)));
        assert_eq!((videos[6].ppt_available, videos[6].subtitle_available), (None, None));
        assert_eq!(videos[7].ppt_available, Some(false));
        let space = canvas_videos_from_response(&records, VideoSource::VideoSpace).unwrap();
        assert_eq!(space[2].ai_available, Some(true));
        let mut serialized = serde_json::to_value(&videos[0]).unwrap();
        assert_eq!(serialized["aiAvailable"], false);
        assert_eq!(serialized["pptAvailable"], false);
        assert_eq!(serialized["subtitleAvailable"], false);
        serialized.as_object_mut().unwrap().remove("aiAvailable");
        assert_eq!(serde_json::from_value::<CanvasVideo>(serialized).unwrap().ai_available, None);
    }

    #[test]
    fn test_video_ai_availability_does_not_depend_on_transcript_optimization() {
        for optimized_status in 0..=6 {
            // Raw transcription remains usable even if optimization failed.
            assert_eq!(canvas_video_ai_available(&serde_json::json!({
                "courTransferFlag": 1, "coursePptSliceStatus": 0,
                "transcriptOptimizeTaskStatus": optimized_status,
            })), Some(true));
            // OCR-only materials are sufficient for the existing summary workflow.
            assert_eq!(canvas_video_ai_available(&serde_json::json!({
                "courTransferFlag": 0, "coursePptSliceStatus": 5,
                "transcriptOptimizeTaskStatus": optimized_status,
            })), Some(true));
            // Optimization success alone must not declare materials available.
            assert_eq!(canvas_video_ai_available(&serde_json::json!({
                "courTransferFlag": 0, "coursePptSliceStatus": 0,
                "transcriptOptimizeTaskStatus": optimized_status,
            })), Some(false));
            assert_eq!(canvas_video_ai_available(&serde_json::json!({
                "transcriptOptimizeTaskStatus": optimized_status,
            })), None);
        }
    }

    #[test]
    fn test_video_space_courses_use_teaching_class_ids() {
        let courses = video_space_courses_from_response(&serde_json::json!({
            "status": 200, "data": { "rowCount": 2, "records": [
                {"id": 7, "teclId": "910", "subjName": "测试课程甲",
                 "teacNames": ["测试教师甲"], "acyeBeginYear": 2098, "acyeEndYear": 2099,
                 "acteName": "一", "acteId": 42},
                {"teclId": 911, "subjName": "测试课程乙"}
            ]}
        }))
        .unwrap();
        assert_eq!(courses.len(), 2);
        assert_eq!(courses[0].id, 910);
        assert_eq!(courses[0].teachers[0].display_name, "测试教师甲");
        assert_eq!(courses[0].term.name, "2098-2099 第一学期");
        assert_eq!(courses[1].name, "测试课程乙");
        assert!(video_space_courses_from_response(&serde_json::json!({
            "data": {"records": [{"id": 7}]}
        }))
        .is_err());
        assert!(video_space_courses_from_response(&serde_json::json!({
            "status": 401, "message": "expired"
        }))
        .is_err());
    }

    #[test]
    fn test_legacy_subject_term_matching() {
        let subject = LegacySubject {
            subject_id: 1,
            subject_name: "测试课程".to_string(),
            tecl_id: 2,
            user_name: "测试教师".to_string(),
            begin_year: 2098,
            end_year: 2099,
            term_time: 1,
        };
        assert!(legacy_subject_matches_term(&subject, "2098-2099 Fall"));
        assert!(legacy_subject_matches_term(&subject, "2098-2099 秋"));
        assert!(!legacy_subject_matches_term(&subject, "2098-2099 Spring"));
    }

    #[test]
    fn test_legacy_subject_accepts_null_fields() {
        let subject: LegacySubject = crate::utils::json::parse_json(
            r#"{"subjectId":1,"subjectName":"测试课程","teclId":2,"userName":null,"beginYear":2098,"endYear":2099,"termTime":1}"#.as_bytes(),
        )
        .unwrap();
        assert_eq!(subject.user_name, "");
    }

    #[test]
    fn test_legacy_canvas_course_id_keeps_percent_encoding() {
        let url = Url::parse(
            "https://courses.sjtu.edu.cn/lti/app?canvasCourseId=abc%2Fdef%2Bghi",
        )
        .unwrap();
        assert_eq!(
            raw_query_parameter(&url, "canvasCourseId").as_deref(),
            Some("abc%2Fdef%2Bghi")
        );
    }

    #[tokio::test]
    async fn legacy_recordings_keep_lti_cookies_and_refresh_the_old_site_after_forbidden() {
        use crate::model::{PageInfo, Video};
        use httpmock::prelude::*;

        let canvas = MockServer::start();
        let video = MockServer::start();
        let exchange = canvas.mock(|when, then| {
            when.method(GET).path("/login/session_token").header_exists("authorization");
            then.json_body(serde_json::json!({"session_url": canvas.url("/consume-ticket")}));
        });
        canvas.mock(|when, then| {
            when.method(GET).path("/consume-ticket");
            then.status(200).header("Set-Cookie", "canvas_session=valid; Path=/api/v1");
        });
        let tabs = canvas.mock(|when, then| {
            when.method(GET).path("/api/v1/courses/123/tabs").header("Cookie", "canvas_session=valid");
            then.json_body(serde_json::json!([{
                "id": "context_external_tool_456",
                "html_url": "/courses/123/external_tools/456"
            }]));
        });
        let form = canvas.mock(|when, then| {
            when.method(GET).path("/courses/123/external_tools/456");
            then.body(format!(
                r#"<form action="{}"><input name="signed" value="yes"></form>"#,
                video.url("/lti/launch")
            ));
        });
        let launch = video.mock(|when, then| {
            when.method(POST).path("/lti/launch").body("signed=yes");
            then.status(302)
                .header("Set-Cookie", "legacy_session=valid; Path=/lti")
                .header("Location", "/lti/app?canvasCourseId=abc%2Fdef");
        });
        let list = video.mock(|when, then| {
            when.method(POST)
                .path("/lti/vodVideo/findVodVideoList")
                .header("Cookie", "legacy_session=valid")
                .body_contains("canvasCourseId=abc%252Fdef");
            then.json_body(serde_json::json!({"body": {"list": [{"videoId": "123"}]}}));
        });
        let mut client = Client::new_without_proxy(canvas.base_url().as_str(), "", "", "", None);
        client.legacy_video_origin = Some(Url::parse(&video.base_url()).unwrap());
        client.cli = reqwest::Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .cookie_store(true)
            .build()
            .unwrap();
        client.configure_video_auth("canvas-token", "", false).await;
        let recordings = client
            .get_legacy_videos(123, "Algorithms", "2025-2026 秋", &[], "")
            .await
            .unwrap();
        assert_eq!(recordings.len(), 1);
        assert_eq!(recordings[0].video_id, "123");
        exchange.assert_hits(1);
        tabs.assert();
        form.assert();
        launch.assert();
        list.assert();
        list.delete_async().await;

        let rejected_lti = video.mock(|when, then| {
            when.method(POST)
                .path("/lti/vodVideo/findVodVideoList")
                .header("Cookie", "legacy_session=valid");
            then.status(403);
        });
        let expired_cookie = "legacy_app=expired";
        let subject_path = "/app/system/course/subject/findSubjectVodList";
        let rejected_cookie = video.mock(|when, then| {
            when.method(POST).path(subject_path).header("Cookie", expired_cookie);
            then.status(403);
        });
        let login = video.mock(|when, then| {
            when.method(GET).path("/app/oauth/2.0/login").query_param("login_type", "outer");
            then.status(302)
                .header("Set-Cookie", "legacy_app=fresh; Path=/app")
                .header("Location", "/app/home");
        });
        let home = video.mock(|when, then| {
            when.method(GET).path("/app/home").header("Cookie", "legacy_app=fresh");
            then.status(200);
        });
        let subjects = video.mock(|when, then| {
            when.method(POST)
                .path(subject_path)
                .body_contains("subjectName=Algorithms")
                .header("Cookie", "legacy_app=fresh");
            then.json_body(serde_json::json!({
                "page": PageInfo::default(),
                "list": [{
                    "subjectId": 42, "teclId": 84, "subjectName": "Algorithms",
                    "userName": "Teacher", "beginYear": 2025, "endYear": 2026, "termTime": 1
                }]
            }));
        });
        let course = video.mock(|when, then| {
            when.method(GET)
                .path("/app/system/resource/vodVideo/getCourseListBySubject")
                .query_param("subjectId", "42")
                .query_param("teclId", "84")
                .query_param("pageIndex", "1")
                .header("Cookie", "legacy_app=fresh");
            then.json_body(serde_json::json!(ItemPage {
                list: vec![VideoCourse {
                    subj_name: "Algorithms".into(),
                    response_vo_list: vec![Video { id: 456, ..Default::default() }],
                    ..Default::default()
                }],
                ..Default::default()
            }));
        });
        let rejected_lti_info = video.mock(|when, then| {
            when.method(POST).path(LEGACY_VIDEO_INFO_PATH).body_contains("id=456");
            then.status(403);
        });
        let consumer_key = video.mock(|when, then| {
            when.method(GET)
                .path("/app/vodvideo/vodVideoPlay.d2j")
                .header("Cookie", "legacy_app=fresh");
            then.body(r#"<meta id="xForSecName" vaule="bGVnYWN5LWtleQ==">"#);
        });
        let playback = video.mock(|when, then| {
            when.method(POST)
                .path(VIDEO_INFO_PATH)
                .body_contains("id=456")
                .header("oauth-consumer-key", "legacy-key")
                .header_exists("oauth-signature")
                .header("Cookie", "legacy_app=fresh");
            then.json_body(serde_json::json!(VideoInfo { id: 456, ..Default::default() }));
        });

        client.configure_video_auth("canvas-token", "test-jaccount", false).await;
        let teachers = ["Teacher".to_owned()];
        let recordings = client
            .get_legacy_videos(123, "Algorithms", "2025-2026 秋", &teachers, expired_cookie)
            .await
            .unwrap();
        assert_eq!(recordings.len(), 1);
        assert_eq!(recordings[0].video_id, "456");
        let info = client
            .get_legacy_video_info(&recordings[0].video_id, expired_cookie)
            .await
            .unwrap();
        assert_eq!(info.id, 456);
        rejected_lti_info.assert();
        consumer_key.assert();
        playback.assert();
        home.assert();
        subjects.assert();
        course.assert();

        client.configure_video_auth("another-account", "", true).await;
        let error = client
            .get_legacy_videos(123, "Algorithms", "2025-2026 秋", &teachers, expired_cookie)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("请前往设置扫码登录"));
        rejected_lti.assert_hits(2);
        rejected_cookie.assert_hits(2);
        login.assert_hits(1);
    }

    #[test]
    fn test_parse_legacy_item_page_handles_privilege_and_error_envelopes() {
        let privilege_denied = serde_json::json!({
            "success": false,
            "error_description": "The request requires higher privileges",
            "error": "invalid_request"
        });
        assert!(matches!(
            parse_legacy_item_page_value::<LegacySubject>(&privilege_denied),
            Err(AppError::LoginError)
        ));

        let closed = serde_json::json!({
            "success": false,
            "message": "课程点播已关闭"
        });
        assert_eq!(
            parse_legacy_item_page_value::<LegacySubject>(&closed)
                .unwrap_err()
                .to_string(),
            "课程点播已关闭"
        );

        let code_only = serde_json::json!({ "success": false, "error": "vod_disabled" });
        assert_eq!(
            parse_legacy_item_page_value::<LegacySubject>(&code_only)
                .unwrap_err()
                .to_string(),
            "vod_disabled"
        );

        let generic = serde_json::json!({ "success": false });
        assert_eq!(
            parse_legacy_item_page_value::<LegacySubject>(&generic)
                .unwrap_err()
                .to_string(),
            "旧版课堂视频服务返回异常"
        );

        let null_fields = serde_json::json!({ "page": null, "list": null });
        let parsed = parse_legacy_item_page_value::<LegacySubject>(&null_fields).unwrap();
        assert!(parsed.list.is_empty());

        let invalid = serde_json::json!({ "unexpected": 1 });
        assert!(matches!(
            parse_legacy_item_page_value::<LegacySubject>(&invalid),
            Err(AppError::JsonParse(_))
        ));
    }

    #[tokio::test]
    async fn test_get_legacy_videos_handles_closed_vod_and_http_200_privilege_error() {
        use crate::model::PageInfo;
        use httpmock::prelude::*;

        let canvas = MockServer::start();
        let video = MockServer::start();
        let tabs = canvas.mock(|when, then| {
            when.method(GET).path("/api/v1/courses/456/tabs");
            then.json_body(serde_json::json!([{
                "id": "context_external_tool_9",
                "html_url": "/courses/456/external_tools/9"
            }]));
        });
        let form = canvas.mock(|when, then| {
            when.method(GET).path("/courses/456/external_tools/9");
            then.body(format!(
                r#"<form action="{}/lti/launch"><input name="oauth" value="ok"></form>"#,
                video.base_url()
            ));
        });
        let launch = video.mock(|when, then| {
            when.method(POST).path("/lti/launch");
            then.status(302)
                .header("Set-Cookie", "legacy_session=valid; Path=/")
                .header("Location", "/lti/view?canvasCourseId=closed123");
        });
        let empty_lti = video.mock(|when, then| {
            when.method(POST)
                .path("/lti/vodVideo/findVodVideoList")
                .body_contains("canvasCourseId=closed123");
            then.json_body(serde_json::json!({"code": 200, "body": {"list": null}}));
        });
        let subject_path = "/app/system/course/subject/findSubjectVodList";
        let mut unauthenticated_subjects = video.mock(|when, then| {
            when.method(POST).path(subject_path);
            then.status(200).json_body(serde_json::json!({
                "success": false,
                "error_description": "The request requires higher privileges",
                "error": "invalid_request"
            }));
        });

        let mut client = Client::new_without_proxy(canvas.base_url().as_str(), "", "", "", None);
        client.legacy_video_origin = Some(Url::parse(&video.base_url()).unwrap());
        client.cli = reqwest::Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .cookie_store(true)
            .build()
            .unwrap();
        let recordings = client
            .get_legacy_videos(456, "Closed Course", "2025-2026 秋", &[], "")
            .await
            .unwrap();
        assert!(recordings.is_empty());
        tabs.assert();
        form.assert();
        launch.assert();
        empty_lti.assert();
        unauthenticated_subjects.assert();
        unauthenticated_subjects.delete();

        // With an extra login cookie, an HTTP 200 privilege rejection triggers session refresh.
        let expired_cookie = "legacy_app=stale";
        let stale_subjects = video.mock(|when, then| {
            when.method(POST)
                .path(subject_path)
                .header("Cookie", expired_cookie);
            then.status(200).json_body(serde_json::json!({
                "success": false,
                "error_description": "The request requires higher privileges",
                "error": "invalid_request"
            }));
        });
        let login = video.mock(|when, then| {
            when.method(GET)
                .path("/app/oauth/2.0/login")
                .query_param("login_type", "outer");
            then.status(302)
                .header("Set-Cookie", "legacy_app=fresh; Path=/app")
                .header("Location", "/app/home");
        });
        let home = video.mock(|when, then| {
            when.method(GET).path("/app/home").header("Cookie", "legacy_app=fresh");
            then.status(200);
        });
        let refreshed_subjects = video.mock(|when, then| {
            when.method(POST)
                .path(subject_path)
                .header("Cookie", "legacy_app=fresh");
            then.json_body(serde_json::json!({
                "page": PageInfo::default(),
                "list": []
            }));
        });
        client.configure_video_auth("", "test-jaccount", false).await;
        let recordings = client
            .get_legacy_videos(456, "Closed Course", "2025-2026 秋", &[], expired_cookie)
            .await
            .unwrap();
        assert!(recordings.is_empty());
        stale_subjects.assert_hits(1);
        login.assert_hits(1);
        home.assert_hits(1);
        refreshed_subjects.assert_hits(1);
    }

    #[test]
    fn test_external_tool_urls_from_tabs_uses_only_tool_tabs() {
        let base_url = Url::parse("https://canvas.example/").unwrap();
        let tabs = serde_json::json!([
            {
                "id": "context_external_tool_400001",
                "html_url": "/courses/42/external_tools/400001"
            },
            {
                "id": "context_external_tool_400002",
                "html_url": "https://canvas.example/courses/42/external_tools/400002"
            },
            {"id": "modules", "html_url": "/courses/42/modules"}
        ]);
        assert_eq!(
            external_tool_urls_from_tabs(&tabs, &base_url),
            vec![
                "https://canvas.example/courses/42/external_tools/400001".to_string(),
                "https://canvas.example/courses/42/external_tools/400002".to_string(),
            ]
        );
    }

    #[tokio::test]
    async fn test_video_space_login_forms_and_redirect() {
        use httpmock::prelude::*;
        let server = MockServer::start();
        let launch = server.mock(|when, then| {
            when.method(GET).path("/launch");
            then.status(200).body(
                r#"<form action="/sso" method="post"><input name="launch" value="test"></form>"#,
            );
        });
        let sso = server.mock(|when, then| {
            when.method(POST).path("/sso").body("launch=test");
            then.status(302)
                .header("Location", "/ui/#/?jwt_token=test%2Btoken");
        });
        let client = Client::new_without_proxy(server.base_url().as_str(), "", "", "", None);
        assert_eq!(
            client
                .get_video_space_token_from_url(&server.url("/launch"))
                .await
                .unwrap(),
            "test+token"
        );
        launch.assert();
        sso.assert();
    }

    #[tokio::test]
    #[ignore = "requires the live SJTU authentication service"]
    async fn test_get_uuid() -> Result<()> {
        let cli = Client::default();
        let uuid = cli.get_uuid().await?;
        assert!(uuid.is_some());
        let uuid: String = uuid.unwrap();
        assert!(!uuid.is_empty());
        Ok(())
    }

    #[tokio::test]
    async fn download_streams_clamped_ranges_and_finishes_at_total() -> Result<()> {
        use axum::{body::Body, http::Response, routing::get, Router};
        let size = 4 * VIDEO_CHUNK_SIZE + 13;
        let requests = Arc::new(StdMutex::new(Vec::new()));
        let server_requests = requests.clone();
        let router = Router::new().route(
            "/video",
            get(move |headers: axum::http::HeaderMap| {
                let requests = server_requests.clone();
                async move {
                    let range = headers["range"]
                        .to_str()
                        .unwrap()
                        .strip_prefix("bytes=")
                        .unwrap();
                    let (start, end) = range.split_once('-').unwrap();
                    let (start, end): (u64, u64) = (start.parse().unwrap(), end.parse().unwrap());
                    requests.lock().unwrap().push((start, end));
                    let body = stream::unfold(start, move |offset| async move {
                        if offset > end {
                            return None;
                        }
                        if end != 0 && offset - start < 256 * 1024 {
                            tokio::time::sleep(Duration::from_millis(80)).await;
                        }
                        let next = (offset + 64 * 1024).min(end + 1);
                        let bytes: Vec<_> = (offset..next)
                            .map(|position| (position % 251) as u8)
                            .collect();
                        Some((Ok::<_, std::convert::Infallible>(bytes), next))
                    });
                    Response::builder()
                        .status(206)
                        .header("accept-ranges", "bytes")
                        .header("content-range", format!("bytes {start}-{end}/{size}"))
                        .header("content-length", end - start + 1)
                        .body(Body::from_stream(body))
                        .unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}/video", listener.local_addr()?);
        let server = tokio::spawn(async { axum::serve(listener, router).await.unwrap() });

        let output = crate::utils::file::TempFile::with_extension(
            std::env::temp_dir().to_string_lossy(),
            "mp4",
        )?;
        let client = Client::new_without_proxy(url.as_str(), "", "", "", None);
        let video = VideoPlayInfo {
            rtmp_url_hdv: url,
            ..Default::default()
        };
        let events = StdMutex::new(Vec::new());
        client
            .download_video(&video, std::path::Path::new(output.path()), |event| {
                events.lock().unwrap().push(event)
            })
            .await?;

        let mut ranges = requests.lock().unwrap().clone();
        ranges.sort_unstable();
        let expected: Vec<_> = std::iter::once((0, 0))
            .chain(
                (0..size)
                    .step_by(VIDEO_CHUNK_SIZE as usize)
                    .map(|start| (start, (start + VIDEO_CHUNK_SIZE - 1).min(size - 1))),
            )
            .collect();
        assert_eq!(ranges, expected);
        let bytes = fs::read(output.path())?;
        assert_eq!(bytes.len() as u64, size);
        assert!(bytes
            .iter()
            .enumerate()
            .all(|(offset, byte)| *byte == (offset % 251) as u8));
        let events = events.into_inner().unwrap();
        assert!(events
            .iter()
            .any(|event| (0..VIDEO_CHUNK_SIZE).contains(&event.processed) && event.processed > 0));
        assert!(events
            .windows(2)
            .all(|pair| pair[0].processed <= pair[1].processed));
        let final_event = events.last().unwrap();
        assert_eq!((final_event.processed, final_event.total), (size, size));
        server.abort();
        Ok(())
    }

    #[tokio::test]
    async fn download_falls_back_when_ranges_are_ignored_or_the_video_is_small() -> Result<()> {
        use httpmock::prelude::*;
        for supports_range in [false, true] {
            let server = MockServer::start_async().await;
            let original = b"video bytes";
            let probe = server
                .mock_async(|when, then| {
                    when.method(GET).path("/video").header("Range", "bytes=0-0");
                    if supports_range {
                        then.status(206)
                            .header("Content-Range", "bytes 0-0/11")
                            .body(&original[..1]);
                    } else {
                        // Some origins advertise ranges and still ignore the request.
                        then.status(200)
                            .header("Accept-Ranges", "bytes")
                            .body(original);
                    }
                })
                .await;
            let full = server
                .mock_async(|when, then| {
                    when.method(GET).path("/video").matches(|request| {
                        request.headers.as_ref().is_none_or(|headers| {
                            !headers
                                .iter()
                                .any(|(name, _)| name.eq_ignore_ascii_case("range"))
                        })
                    });
                    then.status(200).body(original);
                })
                .await;
            let url = server.url("/video");
            let client = Client::new_without_proxy(url.as_str(), "", "", "", None);
            let video = VideoPlayInfo {
                rtmp_url_hdv: url,
                ..Default::default()
            };
            let output = crate::utils::file::TempFile::with_extension(
                std::env::temp_dir().to_string_lossy(),
                "mp4",
            )?;
            let events = StdMutex::new(Vec::new());
            client
                .download_video(&video, std::path::Path::new(output.path()), |event| {
                    events.lock().unwrap().push(event)
                })
                .await?;
            assert_eq!(fs::read(output.path())?.as_slice(), original);
            probe.assert_hits_async(1).await;
            full.assert_hits_async(usize::from(supports_range)).await;
            let events = events.into_inner().unwrap();
            let final_event = events.last().unwrap();
            assert_eq!((final_event.processed, final_event.total), (11, 11));
        }
        Ok(())
    }

    #[tokio::test]
    async fn download_cancels_while_waiting_for_stream_bytes() -> Result<()> {
        use axum::{body::Body, http::Response, routing::get, Router};
        use futures::StreamExt;
        let router = Router::new().route(
            "/video",
            get(|| async {
                let body =
                    stream::once(async { Ok::<_, std::convert::Infallible>(b"video".as_slice()) })
                        .chain(stream::pending());
                Response::builder()
                    .header("content-length", 10)
                    .body(Body::from_stream(body))
                    .unwrap()
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}/video", listener.local_addr()?);
        let server = tokio::spawn(async { axum::serve(listener, router).await.unwrap() });
        let client = Client::new_without_proxy(url.as_str(), "", "", "", None);
        let video = VideoPlayInfo {
            rtmp_url_hdv: url,
            ..Default::default()
        };
        let output = crate::utils::file::TempFile::with_extension(
            std::env::temp_dir().to_string_lossy(),
            "mp4",
        )?;
        let started = tokio::sync::Notify::new();
        let cancel = CancellationToken::new();
        let (result, ()) = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(
                client.download_video_stream(
                    &video,
                    std::path::Path::new(output.path()),
                    |event| {
                        assert_eq!(event.processed, 0);
                        started.notify_one();
                    },
                    &cancel
                ),
                async {
                    started.notified().await;
                    cancel.cancel();
                }
            )
        })
        .await
        .expect("cancellation interrupts the waiting response");
        assert!(matches!(result, Err(AppError::VideoSyncCancelled)));
        server.abort();
        Ok(())
    }

    #[test]
    fn test_parse_download_probe_with_partial_content() {
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_RANGE, HeaderValue::from_static("bytes 0-0/5485935"));
        let (size, supports_range) = parse_download_probe(StatusCode::PARTIAL_CONTENT, &headers);
        assert_eq!(size, 5_485_935);
        assert!(supports_range);
    }

    #[test]
    fn test_parse_download_probe_with_content_length_only() {
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_LENGTH, HeaderValue::from_static("5485935"));
        headers.insert(ACCEPT_RANGES, HeaderValue::from_static("none"));
        let (size, supports_range) = parse_download_probe(StatusCode::OK, &headers);
        assert_eq!(size, 5_485_935);
        assert!(!supports_range);
    }

    #[test]
    fn test_get_cookie_value_keeps_equals_in_value() {
        let cookies = "foo=bar; JAAuthCookie=abc==; other=value";

        assert_eq!(
            get_cookie_value(cookies, "JAAuthCookie"),
            Some("abc==".to_owned())
        );
    }

    #[test]
    fn test_get_oauth_signature() -> Result<()> {
        let cli = Client::default();
        let oauth_nonce = "1709784720392";
        let id = 3601811;
        let oauth_consumer_key = "DADD2CA9923D5E31331C4B79B39A1E4B";
        assert_eq!(
            "2b499a5303048d6522118e79711c5ee0",
            cli.get_oauth_signature(id, oauth_nonce, oauth_consumer_key)
        );
        Ok(())
    }
}
