//! 原始文件字节流（迭代 21 / D-066）。
//!
//! 播放器要能拖动进度条就必须支持 `Range`：浏览器内核在 seek 时会带
//! `Range: bytes=N-` 单独请求后半段，服务端返回 200 全量的话 `<video>` 会
//! 直接把进度条锁死（表现为「能播不能拖」）。
//!
//! 只实现**单段** Range。多段（`bytes=0-1,5-9`）按 RFC 7233 允许忽略，
//! 这里退回 200 全量 —— 没有播放器会这么请求，实现多段纯属浪费。

use std::path::PathBuf;

use axum::{
    body::Body,
    extract::Path,
    http::{
        header::{self},
        HeaderMap, HeaderValue, StatusCode,
    },
    response::{IntoResponse, Response},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio_util::io::ReaderStream;

use crate::{assets::db, error::ApiError, LibState};

/// 单段字节范围（闭区间）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end: u64,
}

impl ByteRange {
    /// 闭区间字节数。
    pub fn byte_len(&self) -> u64 {
        self.end - self.start + 1
    }
}

/// Range 解析结果：`Ok(None)` 表示按全量返回 200。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeReject {
    /// 语法上无法满足（起点越界、结尾早于开头），按 RFC 返回 416。
    Unsatisfiable,
}

/// 解析 `Range` 头。语法非法一律当成「没有 Range」，返回全量（RFC 7233 §3.1）。
pub fn parse_range(raw: Option<&str>, file_size: u64) -> Result<Option<ByteRange>, RangeReject> {
    let Some(raw) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let Some(spec) = raw.strip_prefix("bytes=") else {
        // 其他单位（items=...）不支持
        return Ok(None);
    };
    if spec.contains(',') {
        // 多段不支持：退回全量，比 206 只给第一段更安全
        return Ok(None);
    }
    let Some((from, to)) = spec.split_once('-') else {
        return Ok(None);
    };
    let (from, to) = (from.trim(), to.trim());

    if from.is_empty() {
        // `bytes=-N`：最后 N 字节
        let Ok(suffix) = to.parse::<u64>() else {
            return Ok(None);
        };
        if suffix == 0 || file_size == 0 {
            return Err(RangeReject::Unsatisfiable);
        }
        let start = file_size.saturating_sub(suffix);
        return Ok(Some(ByteRange {
            start,
            end: file_size - 1,
        }));
    }

    let Ok(start) = from.parse::<u64>() else {
        return Ok(None);
    };
    if start >= file_size {
        return Err(RangeReject::Unsatisfiable);
    }
    let end = if to.is_empty() {
        file_size - 1
    } else {
        match to.parse::<u64>() {
            // 超出末尾按文件末尾截断（RFC 允许）
            Ok(value) => value.min(file_size - 1),
            Err(_) => return Ok(None),
        }
    };
    if end < start {
        return Err(RangeReject::Unsatisfiable);
    }
    Ok(Some(ByteRange { start, end }))
}

/// 扩展名 → Content-Type。数据库里的 `mime_type` 是入库时猜的，扩展名更可靠，
/// 因此以扩展名为主，猜不到再退回 `mime_type`，最后是 `octet-stream`。
pub fn content_type_for(extension: Option<&str>, stored_mime: Option<&str>) -> &'static str {
    match extension.map(str::to_ascii_lowercase).as_deref() {
        Some("mp4") | Some("m4v") | Some("f4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("mov") => "video/quicktime",
        Some("avi") => "video/x-msvideo",
        Some("3gp") => "video/3gpp",
        Some("ogv") => "video/ogg",
        Some("asf") | Some("wmv") => "video/x-ms-wmv",
        Some("m2ts") | Some("mts") | Some("ts") => "video/mp2t",
        Some("vob") | Some("mpg") | Some("mpeg") => "video/mpeg",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("aac") => "audio/aac",
        Some("wav") => "audio/wav",
        Some("flac") => "audio/flac",
        Some("ogg") | Some("opus") | Some("oga") => "audio/ogg",
        Some("weba") => "audio/webm",
        Some("wma") => "audio/x-ms-wma",
        Some("aiff") | Some("aif") => "audio/aiff",
        Some("ac3") => "audio/ac3",
        Some("mid") | Some("midi") => "audio/midi",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("tif") | Some("tiff") => "image/tiff",
        Some("avif") => "image/avif",
        Some("heic") => "image/heic",
        Some("heif") => "image/heif",
        Some("ico") => "image/x-icon",
        Some("tga") => "image/x-tga",
        Some("dds") => "image/vnd-ms.dds",
        Some("hdr") => "image/vnd.radiance",
        Some("exr") => "image/x-exr",
        Some("qoi") => "image/qoi",
        Some("vtt") => "text/vtt",
        Some("srt") => "application/x-subrip",
        // 文档类：pdf.js / SheetJS 拿到正确类型才肯解析，也给浏览器内置 PDF 阅读器留了退路。
        Some("pdf") => "application/pdf",
        Some("doc") => "application/msword",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xls") => "application/vnd.ms-excel",
        Some("xlsx") | Some("xlsm") => {
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        }
        Some("ppt") => "application/vnd.ms-powerpoint",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        Some("csv") => "text/csv",
        Some("tsv") => "text/tab-separated-values",
        Some("md") | Some("markdown") => "text/markdown",
        Some("txt") => "text/plain; charset=utf-8",
        Some("svg") => "image/svg+xml",
        _ => match stored_mime {
            Some(mime) if mime.contains('/') => Box::leak(mime.to_string().into_boxed_str()),
            _ => "application/octet-stream",
        },
    }
}

/// 拼 ETag：内容哈希 + 体积。文件被外部替换时哈希会变，浏览器不会拿旧缓存。
fn build_etag(fast_hash: Option<&str>, file_size: u64) -> String {
    format!("\"{}-{file_size}\"", fast_hash.unwrap_or("nohash"))
}

fn if_none_match_hit(headers: &HeaderMap, etag: &str) -> bool {
    let Some(raw) = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    if raw.trim() == "*" {
        return true;
    }
    raw.split(',').any(|candidate| {
        let candidate = candidate.trim().trim_start_matches("W/");
        candidate == etag
    })
}

pub async fn asset_content(
    state: LibState,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let row = db::get_asset(&state.db, &id)
        .await?
        .ok_or(ApiError::AssetNotFound)?;

    // 链接 / 摘录没有原始文件可播：直接回 415，别让前端以为文件丢了。
    if row.asset_kind != "file" {
        return Err(ApiError::UnsupportedType);
    }

    let path = PathBuf::from(&row.file_path);
    let metadata = match tokio::fs::metadata(&path).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // 文件被外部删了：素材记录还在，但没东西可播
            return Err(ApiError::AssetNotFound);
        }
        Err(error) => {
            return Err(anyhow::anyhow!("读取素材文件元数据失败 {}: {error}", row.file_path).into())
        }
    };
    if !metadata.is_file() {
        return Err(ApiError::AssetNotFound);
    }

    let file_size = metadata.len();
    let etag = build_etag(row.fast_hash.as_deref(), file_size);
    let content_type = content_type_for(row.extension.as_deref(), row.mime_type.as_deref());

    if if_none_match_hit(&headers, &etag) {
        return Ok((
            StatusCode::NOT_MODIFIED,
            [
                (header::ETAG, etag.clone()),
                (header::ACCEPT_RANGES, "bytes".to_string()),
            ],
        )
            .into_response());
    }

    let range_raw = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    let range = match parse_range(range_raw, file_size) {
        Ok(range) => range,
        Err(RangeReject::Unsatisfiable) => return Err(ApiError::RangeNotSatisfiable),
    };

    let (start, len, status) = match range {
        Some(range) => (range.start, range.byte_len(), StatusCode::PARTIAL_CONTENT),
        None => (0, file_size, StatusCode::OK),
    };

    let mut file = tokio::fs::File::open(&path)
        .await
        .map_err(|error| anyhow::anyhow!("打开素材文件失败 {}: {error}", row.file_path))?;
    if start > 0 {
        file.seek(SeekFrom::Start(start))
            .await
            .map_err(|error| anyhow::anyhow!("seek 失败 {}: {error}", row.file_path))?;
    }

    let stream = ReaderStream::new(file.take(len));
    let mut response = Response::new(Body::from_stream(stream));
    let headers_out = response.headers_mut();
    headers_out.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers_out.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers_out.insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&len.to_string()).expect("长度必然合法"),
    );
    headers_out.insert(
        header::ETAG,
        HeaderValue::from_str(&etag).expect("etag 只含 ASCII"),
    );
    if let Some(range) = range {
        headers_out.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&format!(
                "bytes {}-{}/{}",
                range.start, range.end, file_size
            ))
            .expect("Content-Range 只含 ASCII"),
        );
    }
    // 文件可能被用户在磁盘上替换，用 ETag 重新校验比长缓存安全
    headers_out.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=0, must-revalidate"),
    );
    *response.status_mut() = status;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: u64 = 1000;

    #[test]
    fn no_range_returns_full() {
        assert_eq!(parse_range(None, SIZE), Ok(None));
        assert_eq!(parse_range(Some(""), SIZE), Ok(None));
        assert_eq!(parse_range(Some("items=0-10"), SIZE), Ok(None));
    }

    #[test]
    fn first_n_bytes() {
        assert_eq!(
            parse_range(Some("bytes=0-1023"), SIZE),
            Ok(Some(ByteRange { start: 0, end: 999 }))
        );
        assert_eq!(
            parse_range(Some("bytes=0-1"), SIZE),
            Ok(Some(ByteRange { start: 0, end: 1 }))
        );
    }

    #[test]
    fn open_ended_returns_tail() {
        assert_eq!(
            parse_range(Some("bytes=500-"), SIZE),
            Ok(Some(ByteRange {
                start: 500,
                end: 999
            }))
        );
    }

    #[test]
    fn suffix_range_returns_last_bytes() {
        assert_eq!(
            parse_range(Some("bytes=-200"), SIZE),
            Ok(Some(ByteRange {
                start: 800,
                end: 999
            }))
        );
        // 后缀比文件大 → 整个文件
        assert_eq!(
            parse_range(Some("bytes=-5000"), SIZE),
            Ok(Some(ByteRange { start: 0, end: 999 }))
        );
    }

    #[test]
    fn start_beyond_end_is_unsatisfiable() {
        assert_eq!(
            parse_range(Some("bytes=1000-"), SIZE),
            Err(RangeReject::Unsatisfiable)
        );
        assert_eq!(
            parse_range(Some("bytes=999999-"), SIZE),
            Err(RangeReject::Unsatisfiable)
        );
        assert_eq!(
            parse_range(Some("bytes=0-0"), 0),
            Err(RangeReject::Unsatisfiable)
        );
    }

    #[test]
    fn reversed_range_is_unsatisfiable() {
        assert_eq!(
            parse_range(Some("bytes=300-200"), SIZE),
            Err(RangeReject::Unsatisfiable)
        );
    }

    #[test]
    fn multi_range_falls_back_to_full() {
        assert_eq!(parse_range(Some("bytes=0-1,5-9"), SIZE), Ok(None));
    }

    #[test]
    fn garbage_is_ignored() {
        assert_eq!(parse_range(Some("bytes=abc-def"), SIZE), Ok(None));
        assert_eq!(parse_range(Some("bytes=0"), SIZE), Ok(None));
        assert_eq!(parse_range(Some("bytes="), SIZE), Ok(None));
    }

    #[test]
    fn range_len_matches_inclusive_bounds() {
        let range = ByteRange { start: 10, end: 19 };
        assert_eq!(range.byte_len(), 10);
    }

    #[test]
    fn content_type_prefers_extension() {
        assert_eq!(
            content_type_for(Some("mp4"), Some("text/plain")),
            "video/mp4"
        );
        assert_eq!(content_type_for(Some("VTT"), None), "text/vtt");
        assert_eq!(content_type_for(None, Some("video/x-foo")), "video/x-foo");
        assert_eq!(content_type_for(None, None), "application/octet-stream");
        assert_eq!(
            content_type_for(Some("weird"), None),
            "application/octet-stream"
        );
    }

    #[test]
    fn etag_changes_with_content() {
        assert_ne!(build_etag(Some("aaa"), 1), build_etag(Some("bbb"), 1));
        assert_ne!(build_etag(Some("aaa"), 1), build_etag(Some("aaa"), 2));
        assert_eq!(build_etag(None, 5), "\"nohash-5\"");
    }
}
