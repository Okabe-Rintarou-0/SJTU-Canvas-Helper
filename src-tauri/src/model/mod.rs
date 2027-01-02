use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::HashMap;
mod subtitle_proofread;
pub use subtitle_proofread::*;

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Course {
    pub id: i64,
    #[serde(default)]
    pub uuid: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub course_code: String,
    #[serde(default)]
    pub enrollments: Vec<Enrollment>,
    #[serde(default)]
    pub access_restricted_by_date: Option<bool>,
    #[serde(default)]
    pub teachers: Vec<Teacher>,
    #[serde(default)]
    pub term: Term,
    #[serde(default, deserialize_with = "deserialize_nullable_string")]
    pub syllabus_body: String,
}

// Canvas uses null as well as an omitted/empty string for an unpublished syllabus.
fn deserialize_nullable_string<'de, D>(deserializer: D) -> std::result::Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Option::<String>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Teacher {
    pub id: i64,
    pub anonymous_id: String,
    pub display_name: String,
    pub avatar_image_url: String,
    pub html_url: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Term {
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub start_at: Option<String>,
    #[serde(default)]
    pub end_at: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub workflow_state: String,
}

impl Course {
    pub fn is_access_restricted(&self) -> bool {
        self.access_restricted_by_date.unwrap_or_default()
    }
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct File {
    pub id: i64,
    pub uuid: String,
    pub folder_id: i64,
    pub display_name: String,
    pub filename: String,
    #[serde(default, deserialize_with = "deserialize_nullable_string")]
    pub url: String,
    pub size: u64,
    pub locked: bool,
    #[serde(default)]
    pub mime_class: String,
    #[serde(default, rename = "content-type")]
    pub content_type: String,
    #[serde(default)]
    pub preview_url: Option<String>,
    pub modified_at: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UserSubmissions {
    pub user_id: i64,
    #[serde(default)]
    pub submissions: Vec<Submission>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Folder {
    pub id: i64,
    pub name: String,
    pub full_name: String,
    pub parent_folder_id: Option<i64>,
    pub locked: bool,
    pub folders_url: String,
    pub files_url: String,
    pub files_count: i64,
    pub folders_count: i64,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub enum Account {
    #[default]
    Default,
    #[serde(untagged)]
    Custom(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AccountInfo {
    pub current_account: Account,
    pub all_accounts: Vec<Account>,
}

impl Default for AccountInfo {
    fn default() -> Self {
        Self {
            current_account: Default::default(),
            all_accounts: vec![Default::default()],
        }
    }
}

impl AccountInfo {
    #[allow(dead_code)]
    pub fn custom<T: Into<String>>(name: T) -> Self {
        Self {
            current_account: Account::Custom(name.into()),
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Eq, Default)]
pub enum AccountType {
    #[default]
    Default,
    JI,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    #[default]
    Light,
    Dark,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LlmApiKeyEntry {
    pub name: String,
    pub key: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilePreviewMode {
    Canvas,
    #[default]
    Inline,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppConfig {
    // Accounts configured before the setup wizard lack this flag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub onboarding_completed: Option<bool>,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub save_path: String,
    #[serde(default)]
    pub account_type: AccountType,
    #[serde(default)]
    pub serve_as_plaintext: String,
    #[serde(default)]
    pub llm_api_key: String,
    #[serde(default)]
    pub llm_base_url: String,
    #[serde(default)]
    pub llm_model: String,
    #[serde(default)]
    pub llm_temperature: Option<f32>,
    #[serde(default)]
    pub llm_api_keys: Vec<LlmApiKeyEntry>,
    #[serde(default)]
    pub llm_active_api_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_summary_prompt: Option<String>,
    #[serde(default)]
    pub ja_auth_cookie: String,
    #[serde(default)]
    pub video_cookies: String,
    #[serde(default)]
    pub oauth_consumer_key: String,
    #[serde(default = "default_proxy_port")]
    pub proxy_port: u16,
    #[serde(default)]
    pub jbox_login_info: JBoxLoginInfo,
    #[serde(default)]
    pub course_assignment_file_bindings: HashMap<i64, Vec<File>>,
    #[serde(default)]
    pub show_alert_map: HashMap<String, bool>,
    #[serde(default)]
    pub theme: Theme,
    #[serde(default)]
    pub compact_mode: bool,
    #[serde(default)]
    pub file_preview_mode: FilePreviewMode,
    #[serde(default)]
    pub video_workspace_v2: bool,
    #[serde(default)]
    pub video_composition: Option<VideoComposition>,
    #[serde(default)]
    pub agent_send_with_modifier: bool,
    #[serde(default = "default_enabled")]
    pub agent_auto_title: bool,
    #[serde(default, deserialize_with = "crate::external_agent::Provider::deserialize_config_list")]
    pub(crate) trusted_external_agents: Vec<crate::external_agent::Provider>,
    #[serde(default, deserialize_with = "crate::external_agent::Provider::deserialize_config_list")]
    pub(crate) disabled_external_agents: Vec<crate::external_agent::Provider>,
    #[serde(default, deserialize_with = "crate::external_agent::Provider::deserialize_config_list")]
    pub(crate) enabled_additional_external_agents: Vec<crate::external_agent::Provider>,
    #[serde(default)]
    pub experimental_ppt_cleanup: bool,
    #[serde(default = "default_enabled")]
    pub experimental_video_topics: bool,
    #[serde(default)]
    pub experimental_campus_schedule: bool,
    #[serde(default)]
    pub experimental_attendance: bool,
    #[serde(default)]
    pub color_primary: Option<String>,
    #[serde(default)]
    pub mcp_enabled: bool,
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
    #[serde(default)]
    pub debug_mode: bool,
}

fn default_mcp_port() -> u16 {
    3100
}

fn default_enabled() -> bool {
    true
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            onboarding_completed: None,
            token: Default::default(),
            save_path: Default::default(),
            account_type: Default::default(),
            serve_as_plaintext: Default::default(),
            ja_auth_cookie: Default::default(),
            video_cookies: Default::default(),
            oauth_consumer_key: Default::default(),
            proxy_port: 3030,
            jbox_login_info: Default::default(),
            course_assignment_file_bindings: Default::default(),
            show_alert_map: Default::default(),
            llm_api_key: Default::default(),
            llm_base_url: Default::default(),
            llm_model: Default::default(),
            llm_temperature: Default::default(),
            theme: Default::default(),
            compact_mode: Default::default(),
            file_preview_mode: Default::default(),
            video_workspace_v2: false,
            video_composition: None,
            agent_send_with_modifier: false,
            agent_auto_title: default_enabled(),
            trusted_external_agents: Vec::new(),
            disabled_external_agents: vec![
                crate::external_agent::Provider::OpenCode,
                crate::external_agent::Provider::Codex,
            ],
            enabled_additional_external_agents: Vec::new(),
            experimental_ppt_cleanup: false,
            experimental_video_topics: default_enabled(),
            experimental_campus_schedule: false,
            experimental_attendance: false,
            color_primary: Default::default(),
            mcp_enabled: Default::default(),
            mcp_port: 3100,
            debug_mode: Default::default(),
            llm_api_keys: Default::default(),
            llm_active_api_key: Default::default(),
            video_summary_prompt: None,
        }
    }
}

fn default_proxy_port() -> u16 {
    3030
}

#[cfg(test)]
mod onboarding_tests {
    use super::AppConfig;

    #[test]
    fn automatic_agent_titles_default_on_and_can_be_disabled() {
        assert!(AppConfig::default().agent_auto_title);
        let legacy: AppConfig = serde_json::from_str(r#"{}"#).unwrap();
        assert!(legacy.agent_auto_title);
        let disabled: AppConfig = serde_json::from_str(r#"{"agent_auto_title":false}"#).unwrap();
        assert!(!disabled.agent_auto_title);
    }

    #[test]
    fn external_agent_preferences_survive_retired_providers() {
        use crate::external_agent::Provider;

        let config: AppConfig = serde_json::from_str(
            r#"{"token":"existing-token","disabled_external_agents":["opencode","codex-acp"],"enabled_additional_external_agents":["antigravity","pi","qoder","grok-build","future-agent"]}"#,
        )
        .unwrap();
        assert_eq!(config.token, "existing-token");
        assert_eq!(config.disabled_external_agents, [Provider::OpenCode]);
        assert_eq!(
            config.enabled_additional_external_agents,
            [Provider::GrokBuild]
        );
        let legacy: AppConfig = serde_json::from_str("{}").unwrap();
        assert!(legacy.disabled_external_agents.is_empty());
        assert_eq!(
            AppConfig::default().disabled_external_agents,
            [Provider::OpenCode, Provider::Codex]
        );
    }

    #[test]
    fn file_preview_mode_defaults_to_inline_and_round_trips() {
        use super::FilePreviewMode;
        let mut config: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(config.file_preview_mode, FilePreviewMode::Inline);
        assert_eq!(AppConfig::default().file_preview_mode, FilePreviewMode::Inline);
        for (mode, value) in [(FilePreviewMode::Inline, "inline"), (FilePreviewMode::Canvas, "canvas")] {
            config.file_preview_mode = mode;
            let saved = serde_json::to_value(&config).unwrap();
            assert_eq!(saved["file_preview_mode"], value);
            let loaded: AppConfig = serde_json::from_value(saved).unwrap();
            assert_eq!(loaded.file_preview_mode, config.file_preview_mode);
        }
    }

    #[test]
    fn video_workspace_defaults_to_legacy_and_round_trips() {
        let mut config: AppConfig = serde_json::from_str(r#"{"token":"existing-token"}"#).unwrap();
        assert!(!config.video_workspace_v2);
        assert!(!AppConfig::default().video_workspace_v2);
        for enabled in [true, false] {
            config.video_workspace_v2 = enabled;
            let saved = serde_json::to_string(&config).unwrap();
            let loaded: AppConfig = serde_json::from_str(&saved).unwrap();
            assert_eq!(loaded.video_workspace_v2, enabled);
        }
    }

    #[test]
    fn onboarding_status_preserves_legacy_accounts_and_round_trips() {
        let mut config: AppConfig = serde_json::from_str(r#"{"token":"existing-token"}"#).unwrap();
        assert_eq!(config.onboarding_completed, None);
        for completed in [false, true] {
            config.onboarding_completed = Some(completed);
            let saved = serde_json::to_string(&config).unwrap();
            let loaded: AppConfig = serde_json::from_str(&saved).unwrap();
            assert_eq!(loaded.onboarding_completed, Some(completed));
        }
    }
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProgressPayload {
    pub uuid: String,
    pub processed: u64,
    pub total: u64,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct User {
    pub id: i64,
    pub name: String,
    pub created_at: String,
    pub sortable_name: String,
    pub short_name: String,
    #[serde(default)]
    pub login_id: String,
    #[serde(default)]
    pub email: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct CourseMember {
    #[serde(flatten)]
    pub user: User,
    #[serde(default)]
    pub enrollments: Option<Vec<CourseMembership>>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct CourseMembership {
    #[serde(rename = "type")]
    pub enrollment_type: Option<String>,
    pub role: Option<String>,
    pub created_at: Option<String>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LLMChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Colors {
    pub custom_colors: HashMap<String, String>,
}

#[derive(Default, Serialize)]
pub struct CalendarLockDates {
    pub events: Vec<CalendarEvent>,
    pub incomplete: bool,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CalendarEvent {
    pub title: String,
    pub workflow_state: String,
    pub id: String,
    #[serde(rename = "type")]
    pub type_field: String,
    pub assignment: Assignment,
    pub html_url: String,
    pub context_code: String,
    pub context_name: String,
    #[serde(default)]
    pub end_at: Option<String>,
    #[serde(default)]
    pub start_at: Option<String>,
    pub url: String,
    pub important_dates: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum GradingType {
    PassFail,
    Percent,
    LetterGrade,
    GpaScale,
    #[default]
    Points,
    NotGraded,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Assignment {
    pub id: i64,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub unlock_at: Option<String>,
    #[serde(default)]
    pub lock_at: Option<String>,
    #[serde(default)]
    pub points_possible: Option<f64>,
    pub course_id: i64,
    pub name: String,
    #[serde(default)]
    pub needs_grading_count: Option<i32>,
    pub html_url: String,
    pub submission_types: Vec<String>,
    #[serde(default)]
    pub allowed_extensions: Vec<String>,
    pub has_submitted_submissions: bool,
    pub published: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked_for_user: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_submitted: Option<bool>,
    #[serde(default)]
    pub submissions_download_url: String,
    pub submission: Option<Submission>,
    #[serde(default)]
    pub overrides: Vec<AssignmentOverride>,
    #[serde(default)]
    pub all_dates: Vec<AssignmentDate>,
    #[serde(default)]
    pub score_statistics: Option<ScoreStatistics>,
    #[serde(default)]
    pub grading_type: GradingType,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AssignmentDate {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub base: bool,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub unlock_at: Option<String>,
    #[serde(default)]
    pub lock_at: Option<String>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AssignmentOverride {
    pub id: i64,
    pub assignment_id: i64,
    #[serde(default)]
    pub quiz_id: i64,
    #[serde(default)]
    pub context_module_id: i64,
    #[serde(default)]
    pub student_ids: Vec<i64>,
    #[serde(default)]
    pub group_id: i64,
    #[serde(default)]
    pub course_section_id: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub all_day: bool,
    #[serde(default)]
    pub all_day_date: Option<String>,
    #[serde(default)]
    pub unlock_at: Option<String>,
    #[serde(default)]
    pub lock_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowState {
    Submitted,
    #[default]
    Unsubmitted,
    Graded,
    PendingReview,
    #[serde(other)]
    Unknown,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Submission {
    pub id: i64,
    #[serde(default)]
    pub submitted_at: Option<String>,
    #[serde(default)]
    pub grade: Option<String>,
    pub assignment_id: i64,
    pub user_id: i64,
    pub late: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excused: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub late_policy_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redo_request: Option<bool>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    #[serde(default)]
    pub submission_comments: Vec<SubmissionComment>,
    pub workflow_state: WorkflowState,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Attachment {
    pub id: i64,
    pub uuid: String,
    #[serde(default)]
    pub folder_id: Option<i64>,
    pub display_name: String,
    pub filename: String,
    #[serde(default)]
    pub url: String,
    pub size: i64,
    pub locked: bool,
    #[serde(default)]
    pub mime_class: String,
    #[serde(default, rename = "content-type")]
    pub content_type: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[allow(clippy::enum_variant_names)]
pub enum EnrollmentRole {
    #[default]
    StudentEnrollment,
    TaEnrollment,
    TeacherEnrollment,
    ObserverEnrollment,
    DesignerEnrollment,
    #[serde(alias = "临时学生")]
    TemporaryStudentEnrollment,
    #[serde(other)]
    Other,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Enrollment {
    #[serde(rename = "type")]
    pub tp: String,
    pub role: EnrollmentRole,
    pub role_id: i64,
    pub user_id: i64,
    pub enrollment_state: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ItemPage<T>
where
    T: Serialize + DeserializeOwned,
{
    pub page: PageInfo,
    #[serde(deserialize_with = "Vec::<T>::deserialize")]
    pub list: Vec<T>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub page_index: i64,
    pub page_size: i64,
    pub page_count: i64,
    pub page_first: i64,
    pub page_last: i64,
    pub page_next: i64,
    pub page_prev: i64,
    pub page_show_begin: i64,
    pub page_show_end: i64,
    pub page_show_count: i64,
    pub row_count: i64,
    pub row_begin: i64,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoCourse {
    pub vide_play_count: i64,
    pub vide_comment_average: f64,
    pub vide_paly_time: i64,
    pub vide_paly_times: i64,
    pub vide_img_url: String,
    pub subj_name: String,
    pub subj_id: i64,
    pub cour_id: i64,
    pub response_vo_list: Vec<Video>,
    pub cour_times: i64,
    pub subj_img_url: String,
    pub tecl_id: i64,
    pub tecl_name: String,
    pub index_count: i64,
    pub cspl_id: i64,
    pub teti_begin_year: i64,
    pub teti_end_year: i64,
    pub teti_term: i64,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    pub id: i64,
    pub user_name: String,
    pub user_id: i64,
    pub vide_name: String,
    pub vide_play_count: i64,
    pub vide_comment_average: f64,
    pub vide_paly_time: i64,
    pub vide_paly_times: i64,
    pub vide_source: i64,
    pub subj_id: i64,
    pub cour_id: i64,
    pub cour_begin_time: i64,
    pub cour_end_time: i64,
    pub cour_times: i64,
    pub index_count: i64,
    pub cspl_id: i64,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    pub id: i64,
    pub cour_id: i64,
    pub vide_source: i64,
    pub smse_id: i64,
    pub vide_vod_id: i64,
    pub cmin_id: i64,
    pub devi_puid: String,
    pub vide_record_channel_num: i64,
    pub vide_begin_time: String,
    pub vide_end_time: String,
    pub vide_play_time: i64,
    pub vide_name: String,
    pub vide_play_count: i64,
    pub vide_comment_count: i64,
    pub vide_comment_average: f64,
    pub cour_times: i64,
    pub cour_name: String,
    pub organization_name: String,
    pub subj_id: i64,
    pub clro_id: i64,
    pub clro_name: String,
    pub user_id: i64,
    pub user_name: String,
    pub subj_name: String,
    pub tecl_name: String,
    pub tecl_id: i64,
    pub rtmp_url_hdv: String,
    pub user_avatar: String,
    pub login_user_id: i64,
    pub vide_begin_time_ms: i64,
    pub vide_end_time_ms: i64,
    pub video_play_response_vo_list: Vec<VideoPlayInfo>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPlayInfo {
    pub id: i64,
    pub vide_play_time: i64,
    pub client_ip_type: i64,
    pub rtmp_url_hdv: String,
    pub cdvi_channel_num: i64,
    pub cdvi_view_num: i64,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JboxLoginResult {
    #[serde(default)]
    pub user_id: i64,
    #[serde(default)]
    pub user_token: String,
    #[serde(default)]
    pub expires_in: i64,
    #[serde(default)]
    pub is_new_user: bool,
    #[serde(default)]
    pub status: i32,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalSpaceInfo {
    #[serde(default)]
    pub library_id: String,
    #[serde(default)]
    pub space_id: String,
    #[serde(default)]
    pub access_token: String,
    #[serde(default)]
    pub expires_in: i64,
    #[serde(default)]
    pub status: i64,
    #[serde(default)]
    pub message: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JBoxLoginInfo {
    #[serde(default)]
    pub library_id: String,
    #[serde(default)]
    pub space_id: String,
    #[serde(default)]
    pub access_token: String,
}

impl From<PersonalSpaceInfo> for JBoxLoginInfo {
    fn from(p: PersonalSpaceInfo) -> Self {
        JBoxLoginInfo {
            library_id: p.library_id,
            space_id: p.space_id,
            access_token: p.access_token,
        }
    }
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Headers {
    #[serde(rename = "x-amz-date")]
    pub x_amz_date: String,
    #[serde(rename = "x-amz-content-sha256")]
    pub x_amz_content_sha256: String,
    pub authorization: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartChunkUploadPart {
    pub headers: Headers,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartChunkUploadContext {
    pub confirm_key: String,
    pub domain: String,
    pub path: String,
    pub upload_id: String,
    pub parts: HashMap<String, StartChunkUploadPart>,
    pub expiration: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JBoxErrorMessage {
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub status: i64,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum JBoxConflictStrategy {
    #[default]
    Overwrite,
    Rename,
    Ask,
}

impl JBoxConflictStrategy {
    pub fn as_query_value(self) -> &'static str {
        match self {
            Self::Overwrite => "overwrite",
            Self::Rename => "rename",
            Self::Ask => "ask",
        }
    }
}

fn deserialize_optional_u64<'de, D>(deserializer: D) -> std::result::Result<Option<u64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum StringOrU64 {
        U64(u64),
        String(String),
    }

    match Option::<StringOrU64>::deserialize(deserializer)? {
        None => Ok(None),
        Some(StringOrU64::U64(value)) => Ok(Some(value)),
        Some(StringOrU64::String(value)) => Ok(value.trim().parse::<u64>().ok()),
    }
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JBoxEntry {
    #[serde(default)]
    pub name: String,
    #[serde(default, rename = "type")]
    pub entry_type: String,
    #[serde(default, deserialize_with = "deserialize_optional_u64")]
    pub size: Option<u64>,
    #[serde(default)]
    pub modification_time: Option<String>,
    #[serde(default)]
    pub creation_time: Option<String>,
    #[serde(default)]
    pub crc64: Option<String>,
    #[serde(default)]
    pub e_tag: Option<String>,
    #[serde(default)]
    pub file_type: Option<String>,
    #[serde(skip_deserializing)]
    pub path: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JBoxDirectoryListing {
    #[serde(default)]
    pub contents: Vec<JBoxEntry>,
    #[serde(default)]
    pub next_marker: Option<String>,
    #[serde(default)]
    pub has_more: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_optional_u64")]
    pub total_num: Option<u64>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmChunkUploadResult {
    #[serde(default)]
    pub path: Vec<String>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    #[serde(rename = "type")]
    pub type_: String,
    #[serde(default)]
    pub creation_time: String,
    #[serde(default)]
    pub modification_time: String,
    #[serde(default)]
    pub content_type: String,
    #[serde(default)]
    pub size: String,
    #[serde(default)]
    pub e_tag: String,
    #[serde(default)]
    pub crc64: String,
    #[serde(default)]
    #[serde(rename = "isOverwritten", alias = "isOverwrittened")]
    pub is_overwrittened: bool,
    #[serde(default)]
    pub virus_audit_status: i64,
    #[serde(default)]
    pub sensitive_word_audit_status: i64,
    #[serde(default)]
    pub preview_by_doc: bool,
    #[serde(default)]
    pub preview_by_ci: bool,
    #[serde(default)]
    pub preview_as_icon: bool,
    #[serde(default)]
    pub file_type: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MediaComment {
    #[serde(rename = "content-type")]
    pub content_type: String,
    pub display_name: String,
    pub media_id: String,
    pub media_type: String,
    pub url: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubmissionComment {
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub author_id: i64,
    #[serde(default)]
    pub author_name: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub avatar_path: String,
    #[serde(default)]
    pub media_comment: Option<MediaComment>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[allow(clippy::large_enum_variant)]
pub enum SubmissionUploadResult {
    Success(SubmissionUploadSuccessResponse),
    Error(SubmissionUploadErrorResponse),
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubmissionUploadSuccessResponse {
    #[serde(default)]
    pub upload_url: String,
    #[serde(default)]
    pub upload_params: SubmissionUploadParams,
    #[serde(default)]
    pub file_param: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubmissionUploadParams {
    #[serde(rename = "x-amz-credential")]
    pub x_amz_credential: String,
    #[serde(rename = "x-amz-algorithm")]
    pub x_amz_algorithm: String,
    #[serde(rename = "x-amz-date")]
    pub x_amz_date: String,
    #[serde(rename = "Filename")]
    pub filename: String,
    pub key: String,
    pub acl: String,
    #[serde(rename = "Policy")]
    pub policy: String,
    #[serde(rename = "x-amz-signature")]
    pub x_amz_signature: String,
    pub success_action_redirect: String,
    #[serde(rename = "content-type")]
    pub content_type: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubmissionUploadErrorResponse {
    pub status: String,
    pub message: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QRCodeScanResult {
    pub file: File,
    pub contents: Vec<String>,
}

#[derive(Default, Debug, Clone, Serialize, Deserialize)]
pub struct QRCodeScanReport {
    pub results: Vec<QRCodeScanResult>,
    pub total_files: usize,
    pub image_files: usize,
    pub scanned_images: usize,
    pub failed_images: usize,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiscussionTopic {
    pub id: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub last_reply_at: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub delayed_post_at: Option<String>,
    #[serde(default)]
    pub posted_at: Option<String>,
    #[serde(default)]
    pub user_name: Option<String>,
    #[serde(default)]
    pub lock_at: Option<String>,
    #[serde(default)]
    pub assignment_id: Option<i64>,
    #[serde(default)]
    pub podcast_has_student_posts: Option<bool>,
    #[serde(default)]
    pub discussion_type: String,
    #[serde(default)]
    pub allow_rating: Option<bool>,
    #[serde(default)]
    pub only_graders_can_rate: Option<bool>,
    #[serde(default)]
    pub sort_by_rating: Option<bool>,
    #[serde(default)]
    pub is_section_specific: Option<bool>,
    #[serde(default)]
    pub discussion_subentry_count: i64,
    #[serde(default)]
    pub permissions: Permissions,
    #[serde(default)]
    pub require_initial_post: Option<bool>,
    #[serde(default)]
    pub user_can_see_posts: Option<bool>,
    #[serde(default)]
    pub podcast_url: Option<String>,
    #[serde(default)]
    pub read_state: String,
    #[serde(default)]
    pub unread_count: i64,
    #[serde(default)]
    pub subscribed: Option<bool>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    #[serde(default)]
    pub published: Option<bool>,
    #[serde(default)]
    pub can_unpublish: Option<bool>,
    #[serde(default)]
    pub locked: Option<bool>,
    #[serde(default)]
    pub can_lock: Option<bool>,
    #[serde(default)]
    pub comments_disabled: Option<bool>,
    #[serde(default)]
    pub html_url: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub can_group: Option<bool>,
    #[serde(default)]
    pub locked_for_user: Option<bool>,
    #[serde(default)]
    pub lock_explanation: String,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub assignment: Option<Assignment>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Permissions {
    #[serde(default)]
    pub attach: bool,
    #[serde(default)]
    pub update: bool,
    #[serde(default)]
    pub reply: bool,
    #[serde(default)]
    pub delete: bool,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FullDiscussion {
    #[serde(default)]
    pub unread_entries: Vec<i64>,
    #[serde(default)]
    pub new_entries: Vec<i64>,
    #[serde(default)]
    pub participants: Vec<Participant>,
    #[serde(default)]
    pub view: Vec<DiscussionView>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Participant {
    pub id: i64,
    #[serde(default)]
    pub anonymous_id: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub avatar_image_url: String,
    #[serde(default)]
    pub html_url: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiscussionView {
    pub id: i64,
    #[serde(default)]
    pub parent_id: Option<i64>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub editor_id: Option<i64>,
    #[serde(default)]
    pub rating_count: Option<i64>,
    #[serde(default)]
    pub rating_sum: Option<i64>,
    #[serde(default)]
    pub deleted: Option<bool>,
    #[serde(default)]
    pub user_id: Option<i64>,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub replies: Vec<Reply>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Reply {
    pub id: i64,
    #[serde(default)]
    pub user_id: i64,
    #[serde(default)]
    pub parent_id: i64,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub rating_count: Option<i64>,
    #[serde(default)]
    pub rating_sum: Option<i64>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScoreStatistics {
    pub min: f64,
    pub max: f64,
    pub mean: f64,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasVideo {
    pub source: VideoSource,
    pub video_id: String,
    pub user_name: String,
    pub video_name: String,
    pub classroom_name: String,
    pub course_begin_time: String,
    pub course_end_time: String,
    pub week_number: i64,
    pub week_day: i64,
    pub lesson_number: i64,
    pub daily_lesson_number: i64,
    pub playable: bool,
    /// Raw transcript/PPT readiness hint from the list; None means unknown.
    #[serde(default)]
    pub ai_available: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ppt_available: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle_available: Option<bool>,
    pub availability: String,
    pub availability_label: String,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoSource {
    #[default]
    Canvas,
    VideoSpace,
    Legacy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLiveSession {
    pub id: String,
    pub teaching_class_id: i64,
    pub title: String,
    pub teacher_name: String,
    pub classroom_name: String,
    pub begin_time: String,
    pub end_time: String,
    pub start_time: i64,
    pub finish_time: i64,
    pub enabled: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLiveList {
    pub sessions: Vec<CanvasLiveSession>,
    pub server_time: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLiveTrack {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLiveInfo {
    pub start_time: i64,
    pub finish_time: i64,
    pub server_time: i64,
    pub tracks: Vec<CanvasLiveTrack>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub enum RelationshipNodeType {
    #[default]
    Default,
    Me,
    Course,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationshipNode {
    pub id: String,
    pub label: String,
    pub node_type: RelationshipNodeType,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RelationshipEdge {
    pub source: String,
    pub target: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RelationshipTopo {
    pub nodes: Vec<RelationshipNode>,
    pub edges: Vec<RelationshipEdge>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoAggregateParams {
    pub main_video_path: String,
    pub sub_video_path: String,
    pub output_dir: String,
    pub output_name: String,
    #[serde(default)]
    pub composition: VideoComposition,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoCorner {
    TopLeft, TopRight, BottomLeft, BottomRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoComposition {
    pub screen_main: bool,
    pub corner: VideoCorner,
    pub size: u8,
    pub opacity: u8,
}

impl Default for VideoComposition {
    fn default() -> Self {
        Self { screen_main: true, corner: VideoCorner::BottomRight, size: 25, opacity: 100 }
    }
}

impl VideoComposition {
    pub fn valid(self) -> bool {
        (10..=50).contains(&self.size) && (10..=100).contains(&self.opacity)
    }

    pub fn fingerprint(self) -> String {
        format!(":pip1:{}:{:?}:{}:{}", self.screen_main, self.corner, self.size, self.opacity)
    }
}

pub enum LogLevel {
    Debug = 0,
    Info = 1,
    Warn = 2,
    Error = 3,
}

impl From<i32> for LogLevel {
    fn from(value: i32) -> Self {
        match value {
            0 => LogLevel::Debug,
            1 => LogLevel::Info,
            2 => LogLevel::Warn,
            3 => LogLevel::Error,
            _ => LogLevel::Debug,
        }
    }
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnualCourseStatistic {
    pub course_id: i64,
    pub course_name: String,
    pub assignment_count: i32,
    pub submitted_count: i32,
    pub late_count: i32,
    pub graded_count: i32,
    pub total_points_possible: f64,
    pub total_score: f64,
    pub submit_time_list: Vec<String>,
    #[serde(default)]
    pub deadline_deltas: Vec<i64>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnualReport {
    pub year: i32,
    #[serde(default)]
    pub available_years: Vec<i32>,
    pub active_day_count: i32,
    pub first_submit_at: Option<String>,
    pub last_submit_at: Option<String>,
    pub course_to_statistic: HashMap<i64, AnnualCourseStatistic>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasVideoSubTitleResponseBody {
    #[serde(default, deserialize_with = "deserialize_nullable_subtitles")]
    pub after_assembly_list: Vec<CanvasVideoSubTitle>,
    #[serde(default, deserialize_with = "deserialize_nullable_subtitles")]
    pub before_assembly_list: Vec<CanvasVideoSubTitle>,
}

fn deserialize_nullable_subtitles<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<CanvasVideoSubTitle>, D::Error> {
    Ok(Option::<Vec<CanvasVideoSubTitle>>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CanvasVideoSubTitle {
    // Begin
    pub bg: u64,
    pub course_id: i64,
    // End
    pub ed: u64,
    // English Translation
    pub en: Option<String>,
    // TODO: `id` in "Before Assembly"
    // Original Recognition Result
    pub res: String,
    // TODO: Tenant Organization Code in "Before Assembly"
    pub video_id: i64,
    // Translated from English Version
    pub zh: Option<String>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasVideoPPT {
    pub create_sec: String,
    pub ocr: Vec<CanvasVideoPPTOcr>,
    #[serde(default)]
    pub ocr_text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub animation_start_sec: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub related_slide_secs: Vec<String>,
    pub ppt_img_url: Option<String>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasVideoPPTOcr {
    pub word: String,
}

// check https://developerdocs.instructure.com/services/canvas/resources/modules
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModuleState {
    Locked,
    Unlocked,
    Started,
    Completed,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "PascalCase")]
pub enum ModuleItemType {
    File,
    Page,
    Discussion,
    Assignment,
    Quiz,
    SubHeader,
    ExternalUrl,
    ExternalTool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CompletionRequirement {
    #[serde(rename = "type")]
    pub type_: String,
    pub min_score: Option<u32>,
    pub completed: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ContentDetails {
    pub points_possible: Option<f64>,
    pub due_at: Option<String>,
    pub unlock_at: Option<String>,
    pub lock_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ModuleItem {
    pub id: i64,
    pub module_id: u64,
    pub position: u32,
    pub title: String,
    pub indent: u32,
    #[serde(rename = "type")]
    pub type_: ModuleItemType,
    pub content_id: Option<u64>,
    pub html_url: String,
    pub url: Option<String>,
    pub page_url: Option<String>,
    pub external_url: Option<String>,
    pub new_tab: Option<bool>,
    pub completion_requirement: Option<CompletionRequirement>,
    pub content_details: Option<ContentDetails>,
    pub published: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Module {
    pub id: i64,
    pub position: u32,
    pub name: String,
    pub unlock_at: Option<String>,
    pub require_sequential_progress: bool,
    pub prerequisite_module_ids: Vec<u64>,
    pub items_count: u32,
    pub items_url: String,
    pub items: Option<Vec<ModuleItem>>,
    pub state: Option<ModuleState>,
    pub completed_at: Option<String>,
    pub publish_final_grade: Option<bool>,
    pub published: Option<bool>,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DebugHttpHeader {
    pub name: String,
    pub value: String,
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NetworkRequestLog {
    pub id: String,
    pub timestamp: String,
    pub source: String,
    pub method: String,
    pub url: String,
    pub status: Option<u16>,
    pub ok: Option<bool>,
    pub duration_ms: Option<u64>,
    pub request_headers: Vec<DebugHttpHeader>,
    pub response_headers: Vec<DebugHttpHeader>,
    pub request_body: Option<String>,
    pub request_body_truncated: bool,
    pub response_body: Option<String>,
    pub response_body_truncated: bool,
    pub error: Option<String>,
}
