//! 统一错误类型：所有 handler 返回 `Result<_, ApiError>`，响应体固定为 ErrorResponse。

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use hdm_api_contract::{ErrorBody, ErrorResponse};

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("asset not found")]
    AssetNotFound,
    /// 请求前缀里的库 id 不在注册表里（迭代 42）。
    #[error("library not found")]
    LibraryNotFound,
    /// 库在注册表里，但本地库文件打不开（migration checksum 对不上、目录损坏等）。
    #[error("{0}")]
    LibraryUnavailable(String),
    #[error("tag not found")]
    TagNotFound,
    #[error("scan not found")]
    ScanNotFound,
    #[error("board not found")]
    BoardNotFound,
    #[error("board node not found")]
    BoardNodeNotFound,
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("invalid filter")]
    InvalidFilter,
    #[error("invalid tag name: {0}")]
    InvalidTagName(String),
    #[error("invalid request: {0}")]
    InvalidRequest(String),
    /// 远程导入的 URL 非法（非 http(s)、解析失败、指向私网/回环）。
    #[error("invalid url: {0}")]
    InvalidUrl(String),
    /// 远程资源不是图片（魔数 / SVG 头都认不出；HTML 错误页等）。
    #[error("unsupported media type")]
    UnsupportedType,
    /// 下载远程资源失败：上游非 2xx、超时、连接中断。
    #[error("fetch failed: {0}")]
    FetchFailed(String),
    #[error("file too large")]
    FileTooLarge,
    #[error("duplicate tag")]
    DuplicateTag,
    #[error("watch root already exists")]
    DuplicateWatchRoot,
    /// 新增的监控根与已有根是父子关系：要么已被覆盖，要么已经监控着它的子目录。
    #[error("{detail}")]
    WatchRootOverlap { detail: String },
    #[error("asset path conflict: another active asset occupies the same path")]
    AssetPathConflict,
    #[error("thumbnail not ready")]
    ThumbnailNotReady,
    #[error("unsupported format")]
    UnsupportedFormat,
    #[error("ffmpeg unavailable")]
    FfmpegUnavailable,
    #[error("database unavailable")]
    DatabaseUnavailable,
    #[error("embedding model not ready")]
    ModelNotReady,
    #[error("upstream unavailable: {0}")]
    UpstreamUnavailable(String),
    /// 采集依赖的外部工具（yt-dlp / ffmpeg）还没装好（迭代 18 / D-061）。
    #[error("{tool} 尚未就绪")]
    ToolNotReady { tool: String, hint: String },
    #[error("download task not found")]
    DownloadTaskNotFound,
    /// `Range` 起点越界或结尾早于开头（迭代 21 / D-066）。
    #[error("requested range not satisfiable")]
    RangeNotSatisfiable,
    /// 素材没有该语言的字幕。
    #[error("subtitle not found")]
    SubtitleNotFound,
    #[error("notification not found")]
    NotificationNotFound,
    /// 设置 key 不在已知注册表里，或值非法（防止脏设置写进 app_settings）。
    #[error("invalid setting: {0}")]
    InvalidSetting(String),
    /// 素材没有 `source_url`，无法回原站补拉字幕。
    #[error("asset has no source url")]
    NoSourceUrl,
    /// 补拉字幕失败：yt-dlp 报错、上游拒绝、字幕文件解析不出片段。
    #[error("subtitle fetch failed: {0}")]
    SubtitleFetchFailed(String),
    /// 只有 `preparing` / `downloading` 能暂停；只有 `paused` / `failed` 能继续。
    #[error("download task is not in a state that allows this action: {0}")]
    DownloadTaskState(String),
    #[error("not implemented")]
    NotImplemented,
    /// 独立部署启用了 `HDM_AUTH_TOKEN`，请求未带有效口令。
    #[error("unauthorized")]
    Unauthorized,
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl ApiError {
    fn status(&self) -> StatusCode {
        match self {
            Self::InvalidPath(_)
            | Self::InvalidFilter
            | Self::InvalidTagName(_)
            | Self::FileTooLarge
            | Self::InvalidUrl(_)
            | Self::InvalidRequest(_)
            | Self::InvalidSetting(_) => StatusCode::BAD_REQUEST,
            Self::UpstreamUnavailable(_)
            | Self::FetchFailed(_)
            | Self::SubtitleFetchFailed(_) => StatusCode::BAD_GATEWAY,
            Self::AssetNotFound
            | Self::LibraryNotFound
            | Self::TagNotFound
            | Self::ScanNotFound
            | Self::BoardNotFound
            | Self::BoardNodeNotFound
            | Self::DownloadTaskNotFound
            | Self::SubtitleNotFound
            | Self::NotificationNotFound
            | Self::ThumbnailNotReady => StatusCode::NOT_FOUND,
            Self::DuplicateTag
            | Self::DuplicateWatchRoot
            | Self::WatchRootOverlap { .. }
            | Self::AssetPathConflict
            | Self::ToolNotReady { .. }
            | Self::DownloadTaskState(_)
            | Self::NoSourceUrl => StatusCode::CONFLICT,
            Self::UnsupportedFormat | Self::UnsupportedType => StatusCode::UNPROCESSABLE_ENTITY,
            Self::FfmpegUnavailable
            | Self::DatabaseUnavailable
            | Self::ModelNotReady
            | Self::LibraryUnavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
            Self::RangeNotSatisfiable => StatusCode::RANGE_NOT_SATISFIABLE,
            Self::NotImplemented => StatusCode::NOT_IMPLEMENTED,
            Self::Unauthorized => StatusCode::UNAUTHORIZED,
            Self::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    fn code(&self) -> &'static str {
        match self {
            Self::AssetNotFound => "ASSET_NOT_FOUND",
            Self::LibraryNotFound => "LIBRARY_NOT_FOUND",
            Self::LibraryUnavailable(_) => "LIBRARY_UNAVAILABLE",
            Self::TagNotFound => "TAG_NOT_FOUND",
            Self::ScanNotFound => "SCAN_NOT_FOUND",
            Self::BoardNotFound => "BOARD_NOT_FOUND",
            Self::BoardNodeNotFound => "BOARD_NODE_NOT_FOUND",
            Self::InvalidPath(_) => "INVALID_PATH",
            Self::InvalidFilter => "INVALID_FILTER",
            Self::InvalidTagName(_) => "INVALID_TAG_NAME",
            Self::InvalidRequest(_) => "INVALID_REQUEST",
            Self::InvalidSetting(_) => "INVALID_SETTING",
            Self::InvalidUrl(_) => "INVALID_URL",
            Self::UnsupportedType => "UNSUPPORTED_TYPE",
            Self::FetchFailed(_) => "FETCH_FAILED",
            Self::FileTooLarge => "FILE_TOO_LARGE",
            Self::DuplicateTag => "DUPLICATE_TAG",
            Self::DuplicateWatchRoot => "DUPLICATE_WATCH_ROOT",
            Self::WatchRootOverlap { .. } => "WATCH_ROOT_OVERLAP",
            Self::AssetPathConflict => "ASSET_PATH_CONFLICT",
            Self::ThumbnailNotReady => "THUMBNAIL_NOT_READY",
            Self::UnsupportedFormat => "UNSUPPORTED_FORMAT",
            Self::FfmpegUnavailable => "FFMPEG_UNAVAILABLE",
            Self::DatabaseUnavailable => "DATABASE_UNAVAILABLE",
            Self::ModelNotReady => "MODEL_NOT_READY",
            Self::UpstreamUnavailable(_) => "UPSTREAM_UNAVAILABLE",
            Self::ToolNotReady { .. } => "TOOL_NOT_READY",
            Self::DownloadTaskNotFound => "DOWNLOAD_TASK_NOT_FOUND",
            Self::DownloadTaskState(_) => "DOWNLOAD_TASK_STATE",
            Self::RangeNotSatisfiable => "RANGE_NOT_SATISFIABLE",
            Self::SubtitleNotFound => "SUBTITLE_NOT_FOUND",
            Self::NotificationNotFound => "NOTIFICATION_NOT_FOUND",
            Self::NoSourceUrl => "NO_SOURCE_URL",
            Self::SubtitleFetchFailed(_) => "SUBTITLE_FETCH_FAILED",
            Self::NotImplemented => "NOT_IMPLEMENTED",
            Self::Unauthorized => "UNAUTHORIZED",
            Self::Internal(_) => "INTERNAL_ERROR",
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = self.status();
        let code = self.code();

        // 内部错误只把细节写日志；响应体不暴露路径/SQL。debug 构建才带 details 方便本地排查。
        let (message, details) = match &self {
            Self::Internal(error) => {
                let detail = format!("{error:#}");
                tracing::error!(error = %detail, "internal error");
                let details = cfg!(debug_assertions).then_some(detail);
                ("internal error".to_string(), details)
            }
            other => (other.to_string(), None),
        };

        let body = ErrorResponse {
            error: ErrorBody {
                code: code.to_string(),
                message,
                details,
            },
        };
        (status, Json(body)).into_response()
    }
}

#[cfg(test)]
mod tests {
    use axum::{body::to_bytes, http::StatusCode};
    use hdm_api_contract::ErrorResponse;

    use super::*;

    #[tokio::test]
    async fn not_implemented_serializes_to_contract() {
        let response = ApiError::NotImplemented.into_response();
        assert_eq!(response.status(), StatusCode::NOT_IMPLEMENTED);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body.error.code, "NOT_IMPLEMENTED");
        assert_eq!(body.error.message, "not implemented");
        assert!(body.error.details.is_none());
    }

    #[tokio::test]
    async fn internal_error_hides_details_in_release_shape() {
        let response = ApiError::Internal(anyhow::anyhow!("C:/secret/path.db")).into_response();
        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);

        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body.error.code, "INTERNAL_ERROR");
        assert_eq!(body.error.message, "internal error");
    }
}
