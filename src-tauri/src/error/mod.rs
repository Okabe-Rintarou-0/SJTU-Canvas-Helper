use std::io;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum AppError {
    #[error("{0}")]
    Canvas(&'static str),
    #[error("Network error: {0}")]
    Network(#[from] reqwest::Error),
    #[error("Json deserialization error, object type: {1}, context: {2}")]
    JsonDeserialize(serde_json::Error, String, String),
    #[error("Json parse error, {}", crate::utils::json::error_context(.0))]
    JsonParse(#[from] serde_json::Error),
    #[error("I/O error: {0}")]
    IO(#[from] io::Error),
    #[error("Excel error: {0}")]
    Excel(#[from] rust_xlsxwriter::XlsxError),
    #[error("Base64 decode error: {0}")]
    Base64Decode(#[from] base64::DecodeError),
    #[error("To string error: {0}")]
    ToStrError(#[from] reqwest::header::ToStrError),
    #[error("Login error")]
    LoginError,
    #[error("交大云盘错误: {0}")]
    JBoxError(String),
    #[error("交大云盘登录已过期")]
    JBoxAuthExpired,
    #[error("交大云盘目录不存在")]
    JBoxDirectoryNotFound,
    #[error("交大云盘已有同名文件或目录")]
    JBoxNameConflict,
    #[error("Function unsupported")]
    #[allow(dead_code)]
    FunctionUnsupported,
    #[error("Document conversion failed: {0}")]
    DocumentConversion(String),
    #[error("File preview failed: {0}")]
    FilePreview(String),
    #[error("文件下载失败：{0}")]
    FileDownload(String),
    #[error("文件过大（超过 {0} MB），请下载到本地查看")]
    PreviewFileTooLarge(usize),
    #[error("Canvas 引用：{0}")]
    AgentReference(String),
    #[error("Submission upload error: {0}")]
    SubmissionUpload(String),
    #[error("Join error: {0}")]
    JoinError(#[from] tokio::task::JoinError),
    #[error("QRCode Image error: {0}")]
    QRCodeImage(#[from] image::ImageError),
    #[error("Account already exists")]
    AccountAlreadyExists,
    #[error("Account not exists")]
    AccountNotExists,
    #[error("Not allowed to delete default account")]
    NotAllowedToDeleteDefaultAccount,
    #[error("Not allowed to create default account")]
    NotAllowedToCreateDefaultAccount,
    #[error("Mutex error")]
    MutexError,
    #[error("Failed to open stdout")]
    OpenStdoutError,
    #[error("Failed to open stderr")]
    OpenStderrError,
    #[error("{0}")]
    VideoDownloadError(String),
    #[error("{0}")]
    VideoMetadataError(String),
    #[error("{0}")]
    VideoAssetUnavailable(String),
    #[error("视频同步已取消")]
    VideoSyncCancelled,
    #[error("课堂视频授权失败：{0}。请刷新后重试，或前往设置检查登录状态")]
    VideoAuthorizationError(String),
    #[error("Unsupported file extension {0}")]
    UnsupportedFileExtensionError(String),
    #[error("PDF extract output error: {0}")]
    PDFOutputError(#[from] pdf_extract::OutputError),
    #[error("Docx reader error: {0}")]
    DocxReaderError(#[from] docx_rs::ReaderError),
    #[error("{0}")]
    PortUnavailable(String),
    #[error("LLM error: {0}")]
    LLMError(String),
}

impl serde::Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::ser::Serializer,
    {
        let message = crate::diagnostics::sanitize_text(&self.to_string());
        tracing::warn!(error = %message, "Application operation failed");
        serializer.serialize_str(&message)
    }
}

pub type Result<T> = std::result::Result<T, AppError>;

pub(crate) async fn unless_cancelled<T>(
    cancel: &tokio_util::sync::CancellationToken,
    work: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(AppError::VideoSyncCancelled),
        result = work => result,
    }
}
