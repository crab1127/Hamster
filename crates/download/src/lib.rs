//! 媒体下载引擎：分类、选引擎、拼 CLI、命名。
//!
//! **不包含** DB / HTTP 路由 / 资源库入库。server 负责任务表与 spawn。
//!
//! 分流摘要：
//! - 图片 / 小文件 / 无 aria2 → HTTP
//! - 大文件直链 → aria2（可带 Referer）
//! - 页面链接 → yt-dlp（下载用 id，完成后改成过滤后的标题）
//! - HLS/分片 → 拒绝直下
//! - torrent/magnet → 配置预留，默认关闭

pub mod aria2;
pub mod classify;
pub mod config;
pub mod cookies;
pub mod engine;
pub mod filename;
pub mod live;
pub mod ytdlp;

pub use aria2::{build_args as aria2_build_args, Aria2Mode, Aria2Request};
pub use classify::{
    canonical_extension, classify, classify_content_type, extension_from_content_type,
    is_image_ext, looks_like_direct_file, looks_like_image, looks_like_magnet, looks_like_stream,
    looks_like_torrent, stable_url_key, ResponseKind, SourceKind,
};
pub use config::{DownloadConfig, DEFAULT_SMALL_FILE_THRESHOLD_BYTES};
pub use cookies::{
    cookie_header_value, cookie_scope_domain, host_of, netscape_cookie_file, same_cookie_scope,
    TempCookieFile,
};
pub use engine::{choose_engine, ChooseError, Engine};
pub use filename::{
    display_media_filename, filename_hint, sanitize_filename, url_basename, url_extension,
    YTDLP_OUTPUT_TEMPLATE,
};
pub use live::{
    container_for, parse_progress_bytes, parse_progress_duration_ms, pick_format, record_args,
    remux_mp4_args, LiveContainer, RecordRequest, MIN_RECORD_BYTES,
};
pub use ytdlp::{
    clamp_limit, download_args, download_args_with_headers, flat_playlist_args,
    flat_playlist_args_with_cookie, parse_done_line, parse_error_line, parse_probe_json,
    parse_progress_line, parse_search_json, probe_args, probe_args_with_cookie, search_args,
    search_target, subtitle_fetch_args, validate_format_id, validate_url, ProbeFormat, ProbeInfo,
    ProgressLine, Provider, Quality, SearchHit, BROWSER_USER_AGENT, DEFAULT_SEARCH_LIMIT,
    MAX_SEARCH_LIMIT, SUBTITLE_FORMAT, SUBTITLE_LANGS,
};
