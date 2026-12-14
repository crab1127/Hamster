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
use image::{DynamicImage, ImageFormat};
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
pub const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "bmp", "gif", "tif", "tiff", "avif", "heic", "heif", "ico",
    "svg", "tga", "dds", "hdr", "exr", "qoi", "pnm",
];
pub const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "mov", "mkv", "avi", "webm", "flv", "ts", "wmv", "mpg", "mpeg", "3gp", "ogv",
    "asf", "m2ts", "mts", "vob", "f4v",
];
pub const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "wav", "flac", "aac", "m4a", "ogg", "opus", "wma", "aiff", "aif", "ac3", "weba", "oga",
    "mid", "midi",
];

/// 这个扩展名**有真实缩略图来源**吗。
///
/// 注意语义：这不是准入判断。准入只看导入过滤规则（default-allow），
/// 这里只决定「入库后要不要建缩略图任务」。只有图片/视频/音频会被解码：
/// 图片缩放、视频抽帧、音频画波形。文档类、psd 与未知格式（`.sql`、`.zip`…）
/// 没有真实画面，入库后按扩展名显示文件类型图标（迭代 36），不入缩略图队列。
pub fn has_thumbnail_source(extension: Option<&str>) -> bool {
    matches!(
        media_kind(extension),
        MediaKind::Image | MediaKind::Video | MediaKind::Audio
    )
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

/// 按扩展名分类。`Other` 是「没有真实缩略图来源」的格式：文档、psd 与各类未知扩展名。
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
pub struct ThumbnailSet {
    /// 唯一一张预览图的绝对路径：`{thumbnails_dir}/{asset_id}/__preview.webp`。
    pub path: PathBuf,
    pub width: u32,
    pub height: u32,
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

/// 单张缩略图落点：`{dir}/{asset_id}/__preview.webp`（迭代 47）。
///
/// `dir` 由调用方按 `storage_mode` 决定（见 `analysis::run_thumbnail`）：
/// - managed 素材独占 `{库根}/assets/{asset_id}/` 文件夹 → 传 `assets_dir`，
///   缩略图落在素材同目录，做到「素材与缩略图同目录」；
/// - reference 素材文件散落在用户自己的目录 → 传 `thumbnails_dir`，写进库内
///   `{库根}/thumbnails/{asset_id}/`，避免污染源目录和 watcher 自激。
///
/// 文件名与灵泉一致（`__preview.webp`），全库只生成一张 512 档预览图。
pub fn thumbnail_path(dir: &Path, asset_id: &str) -> PathBuf {
    dir.join(asset_id).join("__preview.webp")
}

/// 唯一缩略图的最长边（像素）。取原 `large` 档，兼顾清晰度与体积。
const PREVIEW_MAX_EDGE: u32 = 512;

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

/// 从一张静态图（原图或 ffmpeg 抽出的帧）生成唯一一张预览 WebP。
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
    let (target_width, target_height) =
        fit_dimensions(source_width, source_height, PREVIEW_MAX_EDGE);
    let target = thumbnail_path(thumbnails_dir, asset_id);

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

    Ok(ThumbnailSet {
        path: target,
        width: target_width,
        height: target_height,
        source_width: Some(source_width),
        source_height: Some(source_height),
    })
}

/// 视频抽一帧、音频画波形，产出临时 PNG 路径。
async fn extract_still(
    ffmpeg: &Path,
    source: &Path,
    kind: MediaKind,
) -> Result<PathBuf, ThumbnailError> {
    // 抽帧的中间 PNG 放系统临时目录，不混进素材/缩略图目录（迭代 47）。
    let temp_dir = std::env::temp_dir().join(format!("mediaforge-frame-{}", uuid::Uuid::now_v7()));
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .with_context(|| format!("创建临时目录失败: {}", temp_dir.display()))?;
    let output = temp_dir.join("frame.png");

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
        // 静图回落：AVIF / HEIC / 部分 SVG 等 `image` 解不开的格式。
        MediaKind::Image => {
            command
                .arg("-i")
                .arg(source)
                .args(["-frames:v", "1"])
                .args(["-vf", "scale=min(512\\,iw):-2"]);
        }
        MediaKind::Other => return Err(ThumbnailError::UnsupportedFormat),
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

/// 生成唯一一张预览图。图片走 `spawn_blocking`，视频/音频先异步抽帧再缩放。
///
/// `preview_dir` 是缩略图落点的父目录，由调用方按 storage_mode 决定
/// （managed 素材传 assets_dir 落到素材同目录；reference 传 thumbnails_dir）。
pub async fn generate_all(
    asset_id: &str,
    source: &Path,
    extension: Option<&str>,
    preview_dir: &Path,
    ffmpeg: Option<PathBuf>,
) -> Result<ThumbnailSet, ThumbnailError> {
    let kind = media_kind(extension);
    let asset_id = asset_id.to_string();
    let preview_dir = preview_dir.to_path_buf();

    match kind {
        MediaKind::Image => {
            let source_owned = source.to_path_buf();
            let direct = {
                let source = source_owned.clone();
                let asset_id = asset_id.clone();
                let preview_dir = preview_dir.clone();
                tokio::task::spawn_blocking(move || {
                    from_still_image(&source, &asset_id, &preview_dir)
                })
                .await
                .map_err(|error| {
                    ThumbnailError::Internal(anyhow::anyhow!("缩略图任务 panic: {error}"))
                })?
            };
            match direct {
                Ok(set) => Ok(set),
                // AVIF / HEIC / 部分 SVG：`image` 解不开时用 ffmpeg 转一帧再压 WebP。
                Err(_) => {
                    let ffmpeg = ffmpeg.ok_or(ThumbnailError::FfmpegUnavailable)?;
                    let frame = extract_still(&ffmpeg, &source_owned, MediaKind::Image).await?;
                    let frame_for_task = frame.clone();
                    let result = tokio::task::spawn_blocking(move || {
                        from_still_image(&frame_for_task, &asset_id, &preview_dir)
                    })
                    .await
                    .map_err(|error| {
                        ThumbnailError::Internal(anyhow::anyhow!("缩略图任务 panic: {error}"))
                    });
                    let _ = tokio::fs::remove_file(&frame).await;
                    if let Some(parent) = frame.parent() {
                        let _ = tokio::fs::remove_dir(parent).await;
                    }
                    // ffmpeg 转出来的尺寸可当作源尺寸写回（比没有强）。
                    result?
                }
            }
        }
        MediaKind::Video | MediaKind::Audio => {
            let ffmpeg = ffmpeg.ok_or(ThumbnailError::FfmpegUnavailable)?;
            let frame = extract_still(&ffmpeg, source, kind).await?;

            let frame_for_task = frame.clone();
            let result = tokio::task::spawn_blocking(move || {
                from_still_image(&frame_for_task, &asset_id, &preview_dir)
            })
            .await
            .map_err(|error| {
                ThumbnailError::Internal(anyhow::anyhow!("缩略图任务 panic: {error}"))
            });

            let _ = tokio::fs::remove_file(&frame).await;
            // 清掉系统临时目录下这次抽帧的专属空目录。
            if let Some(parent) = frame.parent() {
                let _ = tokio::fs::remove_dir(parent).await;
            }

            // 抽帧尺寸不是源文件尺寸，不能拿去覆盖 assets.width/height。
            let mut set = result??;
            set.source_width = None;
            set.source_height = None;
            Ok(set)
        }
        // 历史队列里可能残留文档/psd 的 thumbnail job（占位图时代入队）。
        // 这类格式没有真实画面，直接判 fatal 丢弃，不再生成占位图。
        MediaKind::Other => return Err(ThumbnailError::UnsupportedFormat),
    }
}

/// 落库：把唯一缩略图路径写回 `assets.thumbnail_path`；图片顺带补 `assets.width/height`。
pub async fn persist(db: &Db, asset_id: &str, set: &ThumbnailSet) -> anyhow::Result<()> {
    let now = now_rfc3339();
    let asset_id = asset_id.to_string();
    let path = set.path.to_string_lossy().to_string();
    let (width, height) = (i64::from(set.width), i64::from(set.height));
    let (source_width, source_height) = (set.source_width, set.source_height);

    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE assets SET thumbnail_path = ?, thumbnail_width = ?, thumbnail_height = ?, updated_at = ? WHERE id = ?",
        )
        .bind(&path)
        .bind(width)
        .bind(height)
        .bind(&now)
        .bind(&asset_id)
        .execute(&pool)
        .await?;

        if let (Some(width), Some(height)) = (source_width, source_height) {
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

/// 删除某个素材的缩略图（清 `assets.thumbnail_path` + 磁盘文件）。
///
/// 素材内容变化时必须调用：否则 `generate_all` 看到旧文件会直接复用，永远显示旧图。
pub async fn remove_asset_thumbnails(db: &Db, asset_id: &str) -> anyhow::Result<()> {
    let asset_id = asset_id.to_string();
    let path = db
        .write(move |pool| async move {
            let row: Option<(String,)> =
                sqlx::query_as("SELECT thumbnail_path FROM assets WHERE id = ?")
                    .bind(&asset_id)
                    .fetch_optional(&pool)
                    .await?;
            sqlx::query(
                "UPDATE assets SET thumbnail_path = NULL, thumbnail_width = NULL, thumbnail_height = NULL WHERE id = ?",
            )
            .bind(&asset_id)
            .execute(&pool)
            .await?;
            Ok(row.map(|(path,)| path))
        })
        .await?;

    if let Some(path) = path {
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
    use image::{Rgb, RgbImage};

    /// 缩略图来源是**能力判断**，不是准入判断：未知格式能入库，但不生成任何图。
    #[test]
    fn thumbnail_source_covers_known_formats_only() {
        assert!(has_thumbnail_source(Some("jpg")));
        assert!(has_thumbnail_source(Some("mp4")));
        assert!(has_thumbnail_source(Some("mp3")));
        // 迭代 36：文档类/psd 的纯色占位图没有信息量，前端改用文件类型图标。
        assert!(!has_thumbnail_source(Some("psd")));
        assert!(!has_thumbnail_source(Some("pdf")));
        assert!(!has_thumbnail_source(Some("docx")));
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
        let path = thumbnail_path(Path::new("/data/thumbnails"), "a1");
        assert!(path.ends_with("a1/__preview.webp"), "{}", path.display());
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
        assert_eq!((set.width, set.height), (100, 80), "小图不应放大");
        assert!(set.path.exists());
        assert!(fs::metadata(&set.path).unwrap().len() > 0);
    }

}
