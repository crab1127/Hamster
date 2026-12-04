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
    #[error("tag not found")]
    TagNotFound,
    #[error("scan not found")]
    ScanNotFound,
    #[error("collection not found")]
    CollectionNotFound,
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("invalid filter")]
    InvalidFilter,
    #[error("invalid tag name: {0}")]
    InvalidTagName(String),
    #[error("invalid request: {0}")]
    InvalidRequest(String),
    #[error("file too large")]
    FileTooLarge,
    #[error("duplicate tag")]
    DuplicateTag,
    #[error("watch root already exists")]
    DuplicateWatchRoot,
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
    #[error("not implemented")]
    NotImplemented,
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
            | Self::InvalidRequest(_) => StatusCode::BAD_REQUEST,
            Self::AssetNotFound
            | Self::TagNotFound
            | Self::ScanNotFound
            | Self::CollectionNotFound
            | Self::ThumbnailNotReady => StatusCode::NOT_FOUND,
            Self::DuplicateTag | Self::DuplicateWatchRoot | Self::AssetPathConflict => {
                StatusCode::CONFLICT
            }
            Self::UnsupportedFormat => StatusCode::UNPROCESSABLE_ENTITY,
            Self::FfmpegUnavailable | Self::DatabaseUnavailable | Self::ModelNotReady => {
                StatusCode::SERVICE_UNAVAILABLE
            }
            Self::NotImplemented => StatusCode::NOT_IMPLEMENTED,
            Self::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    fn code(&self) -> &'static str {
        match self {
            Self::AssetNotFound => "ASSET_NOT_FOUND",
            Self::TagNotFound => "TAG_NOT_FOUND",
            Self::ScanNotFound => "SCAN_NOT_FOUND",
            Self::CollectionNotFound => "COLLECTION_NOT_FOUND",
            Self::InvalidPath(_) => "INVALID_PATH",
            Self::InvalidFilter => "INVALID_FILTER",
            Self::InvalidTagName(_) => "INVALID_TAG_NAME",
            Self::InvalidRequest(_) => "INVALID_REQUEST",
            Self::FileTooLarge => "FILE_TOO_LARGE",
            Self::DuplicateTag => "DUPLICATE_TAG",
            Self::DuplicateWatchRoot => "DUPLICATE_WATCH_ROOT",
            Self::AssetPathConflict => "ASSET_PATH_CONFLICT",
            Self::ThumbnailNotReady => "THUMBNAIL_NOT_READY",
            Self::UnsupportedFormat => "UNSUPPORTED_FORMAT",
            Self::FfmpegUnavailable => "FFMPEG_UNAVAILABLE",
            Self::DatabaseUnavailable => "DATABASE_UNAVAILABLE",
            Self::ModelNotReady => "MODEL_NOT_READY",
            Self::NotImplemented => "NOT_IMPLEMENTED",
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
