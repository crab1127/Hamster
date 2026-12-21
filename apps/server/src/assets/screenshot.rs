//! 网页截图入库（迭代 25 / D-076）。
//!
//! 截图是**普通 `file` 素材**：真 PNG 落盘，缩略图、详情预览、抽色、全文索引、
//! 回收站全部复用现有链路。与普通图片唯一的差别是 `capture_kind` 这一列来源标记
//! （`page` / `region`），卡片靠它打「整页 / 区域截图」角标。
//!
//! 为什么不走 `/api/import/url`：那条路是「服务端去把图下载回来」，而截图的字节
//! 只在用户浏览器里（页面可能需要登录态、可能是 `blob:`），服务器无从下载，
//! 只能由扩展上传（D-076）。
//!
//! 文件名的取舍：`{标题} - 整页截图.png`，与库里 `file_name` 完全一致，
//! 用户在资源管理器里看到的名字和素材库里看到的是同一个；撞名加 ` (2)`。

use std::path::{Path, PathBuf};

use hdm_api_contract::{CaptureKind, ScreenshotCreateResponse};
use reqwest::Url;

use crate::{
    assets::{db, dto, hash, import, scanner},
    config::ServerConfig,
    db::Db,
    error::ApiError,
    utils,
};

/// 单张截图上限。整页 30000px 的 PNG 实测几 MB，32MB 给足余量。
///
/// 注意 axum 默认 body 上限只有 2MB，路由上必须显式放宽（`DefaultBodyLimit`），
/// 否则整页截图会先被框架以 413 拒掉，根本走不到这里的校验。
pub(crate) const MAX_SCREENSHOT_BYTES: usize = 32 * 1024 * 1024;
/// 单边像素上限：浏览器画布最长边 65535，再大也画不出可用图。
const MAX_EDGE: u32 = 60_000;
/// 文件名主干上限，与导入图片同一口径（Windows 路径总长有限）。
const MAX_STEM_CHARS: usize = 60;
/// 标题上限，与手动改 `file_name` 的口径一致。
const MAX_TITLE_CHARS: usize = 512;
/// 同目录撞名时的重试次数。正常一页截几次就到头了。
const MAX_NAME_TRIES: u32 = 50;

/// PNG 文件头。`image` 的格式探测也认这个，但先挡一道能省一次解码前的解析。
const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// `POST /api/assets/screenshots`：把扩展截下来的 PNG 存成一条素材。
///
/// 只保存，**不访问** `page_url`——所以不像导入那样需要 SSRF 拦截，内网文档
/// 也能截（用户自己的系统截图本来就该能存）。
pub async fn create_screenshot(
    db: &Db,
    global: &Db,
    library_id: &str,
    config: &ServerConfig,
    kind: CaptureKind,
    page_url: Option<&str>,
    title: Option<&str>,
    bytes: &[u8],
) -> Result<ScreenshotCreateResponse, ApiError> {
    let (width, height) = inspect_png(bytes)?;
    // 页面地址只用来回填来源：非法就当没传，不能让一张好图因为 URL 存不进来。
    let page = page_url.and_then(|raw| super::web::normalize_url(raw).ok());
    let stem = file_stem(kind, title, page.as_deref());

    // staging 目录写 PNG（先落 imports，再由 ingest_staged 归位到独占 assets/{id}/）。
    let dir = config.imports_dir().join(import::month_dir());
    tokio::fs::create_dir_all(&dir).await.map_err(|error| {
        ApiError::Internal(anyhow::anyhow!(
            "创建截图目录失败 {}: {error}",
            dir.display()
        ))
    })?;

    let (path, _file_name) = write_png(&dir, &stem, bytes).await?;
    let fast_hash = fast_hash_of(&path).await?;
    // 归位：素材独占 assets/{id}/原名，缩略图同目录；判重时归位目录自动清理。
    let settled = scanner::ingest_staged(db, global, library_id, config, &path)
        .await
        .map_err(ApiError::Internal)?;
    let settled_path = PathBuf::from(&settled.file_path);
    let resolved = import::resolve_asset(db, &settled_path, &fast_hash, settled.outcome).await?;

    // 判重命中时 ingest_staged 已删掉归位目录（含本次副本），这里无需再删文件。
    if !resolved.deduped {
        // 只有新记录才打来源标记：判重说明库里那张图可能是别处导入的，
        // 不该因为这次截图顺手给它贴上「截图」标签。
        mark_capture(db, &resolved.asset_id, kind, width, height).await?;
        if let Some(url) = page.as_deref() {
            let platform = Url::parse(url).ok().as_ref().and_then(import::platform_of);
            import::backfill_source(db, &resolved.asset_id, url, platform.as_deref()).await?;
        }
    }

    let row = db::get_asset(db, &resolved.asset_id)
        .await?
        .ok_or(ApiError::AssetNotFound)?;
    let mut items = dto::load_asset_dtos(db, std::slice::from_ref(&row)).await?;
    let asset = items.pop().ok_or(ApiError::AssetNotFound)?;

    Ok(ScreenshotCreateResponse {
        asset,
        deduped: resolved.deduped,
    })
}

/// 校验字节并读出像素尺寸。
pub(crate) fn inspect_png(bytes: &[u8]) -> Result<(u32, u32), ApiError> {
    if bytes.is_empty() {
        return Err(ApiError::InvalidRequest("截图内容为空".to_string()));
    }
    if bytes.len() > MAX_SCREENSHOT_BYTES {
        return Err(ApiError::FileTooLarge);
    }
    if !bytes.starts_with(&PNG_MAGIC) {
        // 扩展只发 PNG；收到别的说明调用方写错了，不该悄悄重编码。
        return Err(ApiError::UnsupportedType);
    }

    let reader =
        image::ImageReader::with_format(std::io::Cursor::new(bytes), image::ImageFormat::Png);
    let (width, height) = reader.into_dimensions().map_err(|error| {
        tracing::warn!(%error, "截图不是可解析的 PNG");
        ApiError::UnsupportedType
    })?;
    if width == 0 || height == 0 || width > MAX_EDGE || height > MAX_EDGE {
        return Err(ApiError::InvalidRequest(format!(
            "截图像素尺寸不合法: {width}x{height}"
        )));
    }
    Ok((width, height))
}

/// 文件名主干：`{标题} - 整页截图`；没标题就用域名，都没有就只留动作名。
fn file_stem(kind: CaptureKind, title: Option<&str>, page_url: Option<&str>) -> String {
    let label = match kind {
        CaptureKind::Page => "整页截图",
        CaptureKind::Region => "区域截图",
    };
    let base = title
        .map(|raw| {
            safe_stem(
                raw.chars()
                    .take(MAX_TITLE_CHARS)
                    .collect::<String>()
                    .as_str(),
            )
        })
        .filter(|value| !value.is_empty())
        .or_else(|| {
            page_url
                .map(super::web::host_of)
                .filter(|host| !host.is_empty())
        });

    match base {
        Some(base) => format!("{base} - {label}"),
        None => label.to_string(),
    }
}

/// 标题 → 安全文件名主干。保留中文（Windows/macOS 都支持），只挡真正非法的字符。
fn safe_stem(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars().take(MAX_STEM_CHARS) {
        let safe =
            !ch.is_control() && !matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*');
        out.push(if safe { ch } else { '_' });
    }
    // Windows 会吃掉结尾的点和空格，先自己剥掉。
    out.trim_matches(|ch: char| ch == '.' || ch.is_whitespace())
        .to_string()
}

/// 先写 `.part` 再改名：中途失败不会在 imports 目录留半张图。
async fn write_png(dir: &Path, stem: &str, bytes: &[u8]) -> Result<(PathBuf, String), ApiError> {
    for index in 1..=MAX_NAME_TRIES {
        let file_name = if index == 1 {
            format!("{stem}.png")
        } else {
            format!("{stem} ({index}).png")
        };
        let path = dir.join(&file_name);
        if path.exists() {
            continue;
        }

        let temp = dir.join(format!("{}.part", uuid::Uuid::now_v7()));
        tokio::fs::write(&temp, bytes).await.map_err(|error| {
            ApiError::Internal(anyhow::anyhow!("写入截图失败 {}: {error}", temp.display()))
        })?;
        if let Err(error) = tokio::fs::rename(&temp, &path).await {
            let _ = tokio::fs::remove_file(&temp).await;
            return Err(ApiError::Internal(anyhow::anyhow!(
                "重命名截图失败 {} -> {}: {error}",
                temp.display(),
                path.display()
            )));
        }
        return Ok((path, file_name));
    }

    Err(ApiError::Internal(anyhow::anyhow!(
        "截图文件名冲突过多: {stem}"
    )))
}

async fn fast_hash_of(path: &Path) -> Result<String, ApiError> {
    let owned = path.to_path_buf();
    tokio::task::spawn_blocking(move || hash::fast_hash(&owned))
        .await
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("哈希任务 panic: {error}")))?
        .map_err(ApiError::Internal)
}

/// 尺寸与来源标记一次写完。`COALESCE` 只填空缺，缩略图任务先写过也不冲突。
async fn mark_capture(
    db: &Db,
    asset_id: &str,
    kind: CaptureKind,
    width: u32,
    height: u32,
) -> Result<(), ApiError> {
    let asset_id = asset_id.to_string();
    let capture = kind.as_str().to_string();
    let now = utils::now_rfc3339();
    let (width, height) = (width as i32, height as i32);

    db.write(move |pool| async move {
        sqlx::query(
            "UPDATE assets
                SET width = COALESCE(width, ?),
                    height = COALESCE(height, ?),
                    capture_kind = ?,
                    updated_at = ?
              WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(width)
        .bind(height)
        .bind(&capture)
        .bind(&now)
        .bind(&asset_id)
        .execute(&pool)
        .await?;
        Ok(())
    })
    .await
    .map_err(|error: anyhow::Error| ApiError::Internal(error))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png_bytes(width: u32, height: u32) -> Vec<u8> {
        let image = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
            width,
            height,
            image::Rgb([10, 20, 30]),
        ));
        let mut buffer = std::io::Cursor::new(Vec::new());
        image
            .write_to(&mut buffer, image::ImageFormat::Png)
            .expect("编码 PNG");
        buffer.into_inner()
    }

    #[test]
    fn png_validation_and_stem() {
        let bytes = png_bytes(40, 30);
        assert_eq!(inspect_png(&bytes).unwrap(), (40, 30));

        // 空 / 非 PNG / 假扩展名都要拒掉。
        assert!(inspect_png(&[]).is_err());
        assert!(matches!(
            inspect_png(b"<html>not an image</html>"),
            Err(ApiError::UnsupportedType)
        ));

        let page = Url::parse("https://www.example.com/post/1").unwrap();
        assert_eq!(
            file_stem(CaptureKind::Page, Some("深度/学习"), Some(page.as_str())),
            "深度_学习 - 整页截图"
        );
        // 没标题用域名；连页面都没有就只留动作名。
        assert_eq!(
            file_stem(CaptureKind::Region, None, Some(page.as_str())),
            "example.com - 区域截图"
        );
        assert_eq!(file_stem(CaptureKind::Page, Some("   "), None), "整页截图");
        // 结尾的点 / 空格在 Windows 上会被吃掉，入库前先剥掉。
        assert_eq!(
            file_stem(CaptureKind::Page, Some("标题. "), None),
            "标题 - 整页截图"
        );
    }

    #[tokio::test]
    async fn screenshot_is_a_file_asset_with_capture_kind() -> anyhow::Result<()> {
        let fx = crate::test_support::dual_db().await;
        let config = (*fx.config).clone();
        let db = fx.library.clone();
        let global = fx.global.clone();
        let library_id = fx.library_id.clone();

        let created = create_screenshot(
            &db,
            &global,
            &library_id,
            &config,
            CaptureKind::Page,
            Some("https://example.com/post/1"),
            Some("一篇好文章"),
            &png_bytes(80, 60),
        )
        .await?;

        assert!(!created.deduped);
        // 关键断言：截图仍然是 file 素材，不是新 kind（D-076）。
        assert_eq!(created.asset.kind, hdm_api_contract::AssetKind::File);
        assert_eq!(created.asset.capture_kind, Some(CaptureKind::Page));
        assert_eq!(created.asset.file_name, "一篇好文章 - 整页截图.png");
        assert_eq!(
            created.asset.source_url.as_deref(),
            Some("https://example.com/post/1")
        );
        assert_eq!(
            created.asset.platform_source.as_deref(),
            Some("example.com")
        );
        assert_eq!(
            (created.asset.width, created.asset.height),
            (Some(80), Some(60))
        );
        // 正文标记只对剪藏有意义，截图不该被当成「带正文的链接」。
        assert!(!created.asset.has_content);

        // 迭代 48：截图归位到独占 assets/{id}/，父目录名 == 素材 id。
        let path = Path::new(&created.asset.file_path);
        assert!(path.exists(), "截图文件应该已经落盘: {}", path.display());
        assert!(path.starts_with(config.assets_dir()));
        assert_eq!(
            path.parent()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str()),
            Some(created.asset.id.as_str()),
            "父目录名应等于素材 id"
        );

        // 同内容再截一次：命中 fast_hash 判重，不新增素材，也不多留一份文件。
        let again = create_screenshot(
            &db,
            &global,
            &library_id,
            &config,
            CaptureKind::Page,
            Some("https://example.com/post/1"),
            Some("一篇好文章"),
            &png_bytes(80, 60),
        )
        .await?;
        assert!(again.deduped);
        assert_eq!(again.asset.id, created.asset.id);
        assert_eq!(again.asset.capture_kind, Some(CaptureKind::Page));

        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM assets")
            .fetch_one(db.pool())
            .await?;
        assert_eq!(total, 1, "判重后只该有一条素材");
        Ok(())
    }

    #[tokio::test]
    async fn region_shots_from_same_page_do_not_collide() -> anyhow::Result<()> {
        let fx = crate::test_support::dual_db().await;
        let config = (*fx.config).clone();
        let db = fx.library.clone();
        let global = fx.global.clone();
        let library_id = fx.library_id.clone();

        // 同一页面连截两张不同区域：文件名相同但内容不同，必须并存。
        let first = create_screenshot(
            &db,
            &global,
            &library_id,
            &config,
            CaptureKind::Region,
            Some("https://example.com/doc"),
            Some("文档"),
            &png_bytes(30, 30),
        )
        .await?;
        let second = create_screenshot(
            &db,
            &global,
            &library_id,
            &config,
            CaptureKind::Region,
            Some("https://example.com/doc"),
            Some("文档"),
            &png_bytes(30, 31),
        )
        .await?;

        assert!(!first.deduped && !second.deduped);
        assert_ne!(first.asset.id, second.asset.id);
        assert_ne!(first.asset.file_path, second.asset.file_path);
        // 迭代 48：两素材各占 assets/{id}/ 独占目录，不再共用目录撞名，故无「(2)」后缀。
        assert_eq!(second.asset.file_name, "文档 - 区域截图.png");
        assert_eq!(second.asset.capture_kind, Some(CaptureKind::Region));
        Ok(())
    }

    #[tokio::test]
    async fn bad_page_url_does_not_block_the_shot() -> anyhow::Result<()> {
        let fx = crate::test_support::dual_db().await;
        let config = (*fx.config).clone();
        let db = fx.library.clone();
        let global = fx.global.clone();
        let library_id = fx.library_id.clone();

        let created = create_screenshot(
            &db,
            &global,
            &library_id,
            &config,
            CaptureKind::Page,
            Some("chrome://extensions"),
            None,
            &png_bytes(20, 20),
        )
        .await?;
        assert!(!created.deduped);
        // 非法页面地址直接丢弃，不写 source_url，但图照样入库。
        assert!(created.asset.source_url.is_none());
        assert_eq!(created.asset.file_name, "整页截图.png");
        Ok(())
    }
}
