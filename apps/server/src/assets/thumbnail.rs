//! 缩略图生成：图片缩放、视频抽帧、音频波形，统一输出 WebP。
//!
//! 设计要点：
//! - 视频/音频先让 ffmpeg 抽一张 PNG（不依赖 ffmpeg 的 libwebp），再用 `image` 压成 WebP。
//! - 一次生成三档，避免同一个源文件跑三次 ffmpeg。
//! - 目标文件存在且非空时直接复用（幂等）；源文件变了由扫描逻辑先删旧图再重新入队。

use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use anyhow::Context;
use hdm_api_contract::ThumbnailSize;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use tokio::process::Command;

use crate::{db::Db, utils::now_rfc3339};

/// ffmpeg 抽帧超时。慢机器上 4K 视频首帧解码也可能要几秒，30s 足够。
const FFMPEG_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Image,
    Video,
    Audio,
    Other,
}

/// 扩展名清单是**唯一事实源**：`media_kind` 与「历史素材元数据回填」的 SQL 都引用它。
///
/// 回填要挑出「视频/音频但缺 duration」的素材，把清单抄进 SQL 里迟早会漂移。
pub const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp", "gif", "tif", "tiff"];
pub const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "mov", "mkv", "avi", "webm", "flv", "ts", "wmv", "mpg", "mpeg",
];
pub const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "flac", "aac", "m4a", "ogg", "opus"];

/// 文档类扩展名（迭代 33）。
///
/// 这些格式有预览器（PDF/Office 在前端按需加载），但服务端既不抽帧也不解码：
/// `media_kind` 仍归到 `MediaKind::Other`，因此缩略图走占位图、embedding 跳过。
/// 单独列出来是为了让**扫描白名单**能放行它们，而不用把 `Other` 整体放开
/// （放开 `Other` 会让 `.exe`、`.zip` 之类全进库）。
pub const DOCUMENT_EXTENSIONS: &[&str] = &[
    "pdf", "doc", "docx", "xls", "xlsx", "xlsm", "ppt", "pptx", "csv", "tsv", "md", "markdown",
    "txt", "svg",
];

/// 是否属于「可入库的文档类格式」。大小写不敏感。
pub fn is_document_extension(extension: Option<&str>) -> bool {
    extension
        .map(|value| value.to_ascii_lowercase())
        .is_some_and(|value| DOCUMENT_EXTENSIONS.contains(&value.as_str()))
}

/// 这个扩展名**值得生成缩略图**吗。
///
/// 注意语义：这不是准入判断。准入只看导入过滤规则（default-allow），
/// 这里只决定「入库后要不要建缩略图任务」——图片/视频/音频有真实缩略图，
/// psd 与文档类给纯色占位图，其余未知格式（`.sql`、`.zip`…）**不入队**，
/// 前端对无缩略图已有图标兜底。准入放开之后这类文件可能成批出现，
/// 每个都出三张占位 WebP 纯属浪费磁盘。
pub fn has_thumbnail_source(extension: Option<&str>) -> bool {
    match media_kind(extension) {
        MediaKind::Image | MediaKind::Video | MediaKind::Audio => true,
        MediaKind::Other => {
            let extension = extension.map(str::to_ascii_lowercase);
            matches!(extension.as_deref(), Some("psd"))
                || is_document_extension(extension.as_deref())
        }
    }
}

/// 视频 + 音频扩展名，拼成 SQL 的 `IN (...)` 字面量列表（值来自常量，无注入面）。
///
/// 历史素材元数据回填用它挑候选：图片不走 ffmpeg 探测，不该混进来。
pub fn av_extension_sql_list() -> String {
    VIDEO_EXTENSIONS
        .iter()
        .chain(AUDIO_EXTENSIONS.iter())
        .map(|extension| format!("'{extension}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// 按扩展名分类。白名单之外的格式在扫描阶段就被跳过，`Other` 只用于 psd 之类“占位”素材。
pub fn media_kind(extension: Option<&str>) -> MediaKind {
    let extension = extension.unwrap_or("").to_ascii_lowercase();
    if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        MediaKind::Image
    } else if VIDEO_EXTENSIONS.contains(&extension.as_str()) {
        MediaKind::Video
    } else if AUDIO_EXTENSIONS.contains(&extension.as_str()) {
        MediaKind::Audio
    } else {
        MediaKind::Other
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ThumbnailError {
    /// 配置里没有 ffmpeg，属于不可恢复错误：不该重试。
    #[error("ffmpeg 不可用")]
    FfmpegUnavailable,
    #[error("不支持的格式")]
    UnsupportedFormat,
    #[error("ffmpeg 执行失败: {0}")]
    Ffmpeg(String),
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl ThumbnailError {
    /// 致命错误直接让任务落 `failed`，不要耗 3 次重试。
    pub fn is_fatal(&self) -> bool {
        matches!(self, Self::FfmpegUnavailable | Self::UnsupportedFormat)
    }
}

#[derive(Debug, Clone)]
pub struct GeneratedThumbnail {
    pub size: ThumbnailSize,
    pub width: u32,
    pub height: u32,
    pub path: PathBuf,
}

#[derive(Debug, Clone)]
pub struct ThumbnailSet {
    pub items: Vec<GeneratedThumbnail>,
    /// 源文件原始尺寸，只有图片能拿到；视频/音频为 `None`。
    pub source_width: Option<u32>,
    pub source_height: Option<u32>,
}

/// 等比缩放到最长边 `max_edge`，且**不放大**；宽高至少 1，避免极端长图算出 0。
pub fn fit_dimensions(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    if width == 0 || height == 0 {
        return (1, 1);
    }
    if width <= max_edge && height <= max_edge {
        return (width, height);
    }

    let longest = width.max(height) as f64;
    let ratio = f64::from(max_edge) / longest;
    let scaled_width = ((f64::from(width) * ratio).round() as u32).max(1);
    let scaled_height = ((f64::from(height) * ratio).round() as u32).max(1);
    (scaled_width.min(max_edge), scaled_height.min(max_edge))
}

/// `{thumbnails_dir}/{asset_id}_{size}.webp`
pub fn thumbnail_path(dir: &Path, asset_id: &str, size: ThumbnailSize) -> PathBuf {
    dir.join(format!("{asset_id}_{}.webp", size.as_str()))
}

fn is_reusable(path: &Path) -> bool {
    fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.len() > 0)
        .unwrap_or(false)
}

fn save_webp(image: &DynamicImage, target: &Path) -> Result<(), ThumbnailError> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .with_context(|| format!("创建缩略图目录失败: {}", parent.display()))?;
    }
    image
        .save_with_format(target, ImageFormat::WebP)
        .map_err(|error| {
            ThumbnailError::Internal(anyhow::anyhow!(
                "写入缩略图失败 {}: {error}",
                target.display()
            ))
        })
}

/// 从一张静态图（原图或 ffmpeg 抽出的帧）生成三档 WebP。
fn from_still_image(
    source: &Path,
    asset_id: &str,
    thumbnails_dir: &Path,
) -> Result<ThumbnailSet, ThumbnailError> {
    let image = image::open(source).map_err(|error| {
        ThumbnailError::Internal(anyhow::anyhow!(
            "解码图片失败 {}: {error}",
            source.display()
        ))
    })?;

    let source_width = image.width();
    let source_height = image.height();
    let mut items = Vec::with_capacity(3);

    for size in ThumbnailSize::all() {
        let (target_width, target_height) =
            fit_dimensions(source_width, source_height, size.max_edge());
        let target = thumbnail_path(thumbnails_dir, asset_id, size);

        if !is_reusable(&target) {
            let resized = if (target_width, target_height) == (source_width, source_height) {
                image.clone()
            } else {
                image.resize_exact(
                    target_width,
                    target_height,
                    image::imageops::FilterType::Lanczos3,
                )
            };
            save_webp(&resized, &target)?;
        }

        items.push(GeneratedThumbnail {
            size,
            width: target_width,
            height: target_height,
            path: target,
        });
    }

    Ok(ThumbnailSet {
        items,
        source_width: Some(source_width),
        source_height: Some(source_height),
    })
}

/// 非图片/视频/音频格式（本轮主要是 psd）生成纯色占位图，不画文字。
fn placeholder(
    asset_id: &str,
    extension: Option<&str>,
    thumbnails_dir: &Path,
) -> Result<ThumbnailSet, ThumbnailError> {
    let color = placeholder_color(extension);
    let (source_width, source_height) = (800u32, 600u32);
    let canvas = DynamicImage::ImageRgb8(RgbImage::from_pixel(
        source_width,
        source_height,
        Rgb([color.0, color.1, color.2]),
    ));

    let mut items = Vec::with_capacity(3);
    for size in ThumbnailSize::all() {
        let (target_width, target_height) =
            fit_dimensions(source_width, source_height, size.max_edge());
        let target = thumbnail_path(thumbnails_dir, asset_id, size);
        if !is_reusable(&target) {
            let resized = canvas.resize_exact(
                target_width,
                target_height,
                image::imageops::FilterType::Lanczos3,
            );
            save_webp(&resized, &target)?;
        }
        items.push(GeneratedThumbnail {
            size,
            width: target_width,
            height: target_height,
            path: target,
        });
    }

    Ok(ThumbnailSet {
        items,
        source_width: None,
        source_height: None,
    })
}

fn placeholder_color(extension: Option<&str>) -> (u8, u8, u8) {
    match extension.unwrap_or("").to_ascii_lowercase().as_str() {
        "psd" => (32, 78, 173),
        "ai" => (255, 143, 0),
        _ => (110, 118, 129),
    }
}

/// 视频抽一帧、音频画波形，产出临时 PNG 路径。
async fn extract_still(
    ffmpeg: &Path,
    source: &Path,
    kind: MediaKind,
    thumbnails_dir: &Path,
) -> Result<PathBuf, ThumbnailError> {
    let temp_dir = thumbnails_dir.join(".tmp");
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .with_context(|| format!("创建临时目录失败: {}", temp_dir.display()))?;
    let output = temp_dir.join(format!("frame_{}.png", uuid::Uuid::now_v7()));

    let mut command = Command::new(ffmpeg);
    command
        .arg("-nostdin")
        .arg("-y")
        .arg("-loglevel")
        .arg("error");

    match kind {
        MediaKind::Video => {
            command
                // 取第 0.5 秒，黑场概率比第 0 帧低。
                .args(["-ss", "00:00:00.5"])
                .arg("-i")
                .arg(source)
                .args(["-frames:v", "1"])
                // 不在 shell 里执行，逗号仍需为 ffmpeg 的 filter 解析器转义。
                .args(["-vf", "scale=min(512\\,iw):-2"]);
        }
        MediaKind::Audio => {
            command.arg("-i").arg(source).args([
                "-filter_complex",
                "showwavespic=s=512x256:colors=0x4f8cff",
                "-frames:v",
                "1",
            ]);
        }
        _ => return Err(ThumbnailError::UnsupportedFormat),
    }

    command
        .arg(&output)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            ThumbnailError::FfmpegUnavailable
        } else {
            ThumbnailError::Internal(anyhow::anyhow!("启动 ffmpeg 失败: {error}"))
        }
    })?;

    let result = tokio::time::timeout(FFMPEG_TIMEOUT, child.wait_with_output()).await;
    match result {
        Err(_) => {
            let _ = tokio::fs::remove_file(&output).await;
            Err(ThumbnailError::Ffmpeg("抽帧超时".to_string()))
        }
        Ok(Err(error)) => Err(ThumbnailError::Internal(anyhow::anyhow!(
            "等待 ffmpeg 失败: {error}"
        ))),
        Ok(Ok(output_result)) if !output_result.status.success() => {
            let stderr = String::from_utf8_lossy(&output_result.stderr);
            Err(ThumbnailError::Ffmpeg(stderr.trim().to_string()))
        }
        Ok(Ok(_)) => Ok(output),
    }
}

/// 生成三档缩略图。图片/占位走 `spawn_blocking`，视频/音频先异步抽帧再缩放。
pub async fn generate_all(
    asset_id: &str,
    source: &Path,
    extension: Option<&str>,
    thumbnails_dir: &Path,
    ffmpeg: Option<PathBuf>,
) -> Result<ThumbnailSet, ThumbnailError> {
    let kind = media_kind(extension);
    let asset_id = asset_id.to_string();
    let thumbnails_dir = thumbnails_dir.to_path_buf();

    match kind {
        MediaKind::Image => {
            let source = source.to_path_buf();
            tokio::task::spawn_blocking(move || {
                from_still_image(&source, &asset_id, &thumbnails_dir)
            })
            .await
            .map_err(|error| {
                ThumbnailError::Internal(anyhow::anyhow!("缩略图任务 panic: {error}"))
            })?
        }
        MediaKind::Video | MediaKind::Audio => {
            let ffmpeg = ffmpeg.ok_or(ThumbnailError::FfmpegUnavailable)?;
            let frame = extract_still(&ffmpeg, source, kind, &thumbnails_dir).await?;

            let frame_for_task = frame.clone();
            let result = tokio::task::spawn_blocking(move || {
                from_still_image(&frame_for_task, &asset_id, &thumbnails_dir)
            })
            .await
            .map_err(|error| {
                ThumbnailError::Internal(anyhow::anyhow!("缩略图任务 panic: {error}"))
            });

            let _ = tokio::fs::remove_file(&frame).await;

            // 抽帧尺寸不是源文件尺寸，不能拿去覆盖 assets.width/height。
            let mut set = result??;
            set.source_width = None;
            set.source_height = None;
            Ok(set)
        }
        MediaKind::Other => {
            let extension = extension.map(ToString::to_string);
            tokio::task::spawn_blocking(move || {
                placeholder(&asset_id, extension.as_deref(), &thumbnails_dir)
            })
            .await
            .map_err(|error| {
                ThumbnailError::Internal(anyhow::anyhow!("占位图任务 panic: {error}"))
            })?
        }
    }
}

/// 落库：`thumbnails` 三行 upsert；图片顺带补 `assets.width/height`。
pub async fn persist(db: &Db, asset_id: &str, set: &ThumbnailSet) -> anyhow::Result<()> {
    let now = now_rfc3339();
    let rows = set
        .items
        .iter()
        .map(|item| {
            (
                uuid::Uuid::now_v7().to_string(),
                item.size.as_str().to_string(),
                i64::from(item.width),
                i64::from(item.height),
                item.path.to_string_lossy().to_string(),
            )
        })
        .collect::<Vec<_>>();
    let asset_id = asset_id.to_string();

    db.write(move |pool| async move {
        for (id, size_type, width, height, file_path) in &rows {
            sqlx::query(
                "INSERT INTO thumbnails (id, asset_id, size_type, width, height, format, file_path, created_at)
                 VALUES (?, ?, ?, ?, ?, 'webp', ?, ?)
                 ON CONFLICT(asset_id, size_type) DO UPDATE SET
                     width = excluded.width,
                     height = excluded.height,
                     format = excluded.format,
                     file_path = excluded.file_path,
                     created_at = excluded.created_at",
            )
            .bind(id)
            .bind(&asset_id)
            .bind(size_type)
            .bind(width)
            .bind(height)
            .bind(file_path)
            .bind(&now)
            .execute(&pool)
            .await?;
        }

        if let (Some(width), Some(height)) = (set.source_width, set.source_height) {
            sqlx::query("UPDATE assets SET width = ?, height = ?, updated_at = ? WHERE id = ?")
                .bind(i64::from(width))
                .bind(i64::from(height))
                .bind(&now)
                .bind(&asset_id)
                .execute(&pool)
                .await?;
        }

        Ok(())
    })
    .await
}

/// 删除某个素材的全部缩略图（DB 行 + 磁盘文件）。
///
/// 素材内容变化时必须调用：否则 `generate_all` 看到旧文件会直接复用，永远显示旧图。
pub async fn remove_asset_thumbnails(db: &Db, asset_id: &str) -> anyhow::Result<()> {
    let asset_id = asset_id.to_string();
    let paths = db
        .write(move |pool| async move {
            let rows: Vec<(String,)> =
                sqlx::query_as("SELECT file_path FROM thumbnails WHERE asset_id = ?")
                    .bind(&asset_id)
                    .fetch_all(&pool)
                    .await?;
            sqlx::query("DELETE FROM thumbnails WHERE asset_id = ?")
                .bind(&asset_id)
                .execute(&pool)
                .await?;
            Ok(rows.into_iter().map(|(path,)| path).collect::<Vec<_>>())
        })
        .await?;

    for path in paths {
        if let Err(error) = tokio::fs::remove_file(&path).await {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(path, %error, "删除旧缩略图失败");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 缩略图来源是**能力判断**，不是准入判断：未知格式能入库，但不出占位图。
    #[test]
    fn thumbnail_source_covers_known_formats_only() {
        assert!(has_thumbnail_source(Some("jpg")));
        assert!(has_thumbnail_source(Some("mp4")));
        assert!(has_thumbnail_source(Some("mp3")));
        // psd 与文档类给纯色占位图。
        assert!(has_thumbnail_source(Some("psd")));
        assert!(has_thumbnail_source(Some("pdf")));
        assert!(has_thumbnail_source(Some("docx")));
        // 准入放开后这类文件可能成批出现，逐个出三张占位 WebP 纯浪费。
        assert!(!has_thumbnail_source(Some("sql")));
        assert!(!has_thumbnail_source(Some("zip")));
        assert!(!has_thumbnail_source(Some("exe")));
        assert!(!has_thumbnail_source(None));
    }

    #[test]
    fn fit_dimensions_keeps_aspect_ratio() {
        assert_eq!(fit_dimensions(800, 600, 256), (256, 192));
        assert_eq!(fit_dimensions(600, 800, 256), (192, 256));
        assert_eq!(fit_dimensions(100, 100, 256), (100, 100));
        assert_eq!(fit_dimensions(256, 256, 256), (256, 256));
        assert_eq!(fit_dimensions(1024, 512, 512), (512, 256));
    }

    #[test]
    fn fit_dimensions_never_returns_zero() {
        assert_eq!(fit_dimensions(1, 10_000, 256), (1, 256));
        assert_eq!(fit_dimensions(10_000, 1, 256), (256, 1));
        assert_eq!(fit_dimensions(0, 0, 256), (1, 1));
    }

    #[test]
    fn media_kind_classifies_by_extension() {
        assert_eq!(media_kind(Some("JPG")), MediaKind::Image);
        assert_eq!(media_kind(Some("mp4")), MediaKind::Video);
        assert_eq!(media_kind(Some("mp3")), MediaKind::Audio);
        assert_eq!(media_kind(Some("psd")), MediaKind::Other);
        assert_eq!(media_kind(None), MediaKind::Other);
    }

    #[test]
    fn thumbnail_name_follows_convention() {
        let path = thumbnail_path(Path::new("/data/thumbnails"), "a1", ThumbnailSize::Medium);
        assert!(path.ends_with("a1_medium.webp"), "{}", path.display());
        assert_eq!(ThumbnailSize::Small.as_str(), "small");
        assert_eq!(ThumbnailSize::Large.max_edge(), 512);
    }

    #[test]
    fn small_image_is_not_upscaled() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("tiny.png");
        let image = RgbImage::from_pixel(100, 80, Rgb([10, 20, 30]));
        DynamicImage::ImageRgb8(image)
            .save_with_format(&source, ImageFormat::Png)
            .unwrap();

        let set = from_still_image(&source, "asset1", dir.path()).unwrap();
        assert_eq!((set.source_width, set.source_height), (Some(100), Some(80)));
        for item in &set.items {
            assert_eq!((item.width, item.height), (100, 80), "小图不应放大");
            assert!(item.path.exists());
            assert!(fs::metadata(&item.path).unwrap().len() > 0);
        }
    }

    #[test]
    fn unknown_extension_falls_back_to_placeholder() {
        let dir = tempfile::tempdir().unwrap();
        let set = placeholder("asset2", Some("psd"), dir.path()).unwrap();
        assert_eq!(set.items.len(), 3);
        assert!(set.source_width.is_none());
        for item in &set.items {
            assert!(item.path.exists(), "{}", item.path.display());
        }
    }
}
