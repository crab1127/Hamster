//! 模型运行时错误。

use std::path::PathBuf;

#[derive(Debug, thiserror::Error)]
pub enum ModelError {
    #[error("unknown model id: {0}")]
    UnknownModel(String),
    #[error("model is already downloading: {0}")]
    AlreadyDownloading(String),
    #[error("model is not ready: {0}")]
    NotReady(String),
    #[error("checksum mismatch for {path}: expected {expected}, got {actual}")]
    ChecksumMismatch {
        path: PathBuf,
        expected: String,
        actual: String,
    },
    #[error("download cancelled")]
    Cancelled,
    #[error("invalid preferences: {0}")]
    InvalidPreferences(String),
    #[error("empty input: {0}")]
    EmptyInput(String),
    #[error("unknown tool id: {0}")]
    UnknownTool(String),
    #[error("tool is not supported on this platform: {0}")]
    UnsupportedTool(String),
    #[error("cannot resolve release for {tool}: {reason}")]
    ReleaseUnavailable { tool: String, reason: String },
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, ModelError>;
