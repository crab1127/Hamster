//! 网页素材：链接与摘录（迭代 23）。
//!
//! 两者都是 `assets` 里的一条记录（`asset_kind = 'link' / 'text'`），所以素材列表、
//! 搜索、标签、合集、回收站全部复用同一套逻辑——**没有第二个库，也没有「收集箱」页面**。
//!
//! - 链接：`file_path` 与 `source_url` 都是那个网址，`file_name` 是标题（缺省用域名）。
//!   只保存不访问，因此不做 SSRF 拦截，内网文档也能收藏。
//! - 摘录：正文进 `description`（已被 `assets_fts` 收录，天然可搜），`file_path` 为空串。

use hdm_api_contract::{
    AssetDTO, ClipCreateResponse, CreateClipRequest, CreateLinkRequest, CreateTextRequest,
    CreateWebAssetResponse, ImportUrlRequest, ImportUrlResponse,
};
use reqwest::Url;
use uuid::Uuid;

use crate::{
    assets::{db, dto, import, search},
    config::ServerConfig,
    db::Db,
    error::ApiError,
    utils::now_rfc3339,
};

/// 标题上限，与手动改 `file_name` 的口径一致。
const MAX_TITLE_CHARS: usize = 512;
/// 摘录正文上限：和手动编辑描述同一个限制，避免出现两套规则。
const MAX_TEXT_CHARS: usize = 2000;
/// 剪藏正文上限（按字符）。一篇长文 5 万字足够；20 万字符之外的输入基本是误传了整个 HTML。
const MAX_CLIP_CHARS: usize = 200_000;
/// 没有标题时，用正文首行当名字，最多取这么多字符。
const SNIPPET_CHARS: usize = 60;

pub(crate) fn normalize_url(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed).map_err(|_| ApiError::InvalidUrl(trimmed.to_string()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiError::InvalidUrl(trimmed.to_string()));
    }
    Ok(parsed.to_string())
}

pub(crate) fn host_of(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_string))
        .map(|host| host.trim_start_matches("www.").to_string())
        .unwrap_or_default()
}

fn normalize_title(raw: Option<&str>) -> Option<String> {
    raw.map(|text| text.trim().chars().take(MAX_TITLE_CHARS).collect::<String>())
        .filter(|text| !text.is_empty())
}

/// 正文第一段有字的行当标题：够长就截断加省略号（跳过开头的空行）。
fn first_line(content: &str) -> String {
    let line = content
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let mut snippet: String = line.chars().take(SNIPPET_CHARS).collect();
    if line.chars().count() > SNIPPET_CHARS {
        snippet.push('…');
    }
    if snippet.is_empty() {
        "摘录".to_string()
    } else {
        snippet
    }
}

async fn load_one(db: &Db, id: &str) -> Result<AssetDTO, ApiError> {
    let row = db::get_asset(db, id).await?.ok_or(ApiError::AssetNotFound)?;
    let mut items = dto::load_asset_dtos(db, std::slice::from_ref(&row)).await?;
    let mut asset = items.pop().ok_or(ApiError::AssetNotFound)?;
    asset.content = read_content(db, id).await?;
    Ok(asset)
}

/// 读剪藏正文。列表不带正文（会把响应撑大），只有详情 / 剪藏响应才补这一次查询。
pub async fn read_content(db: &Db, id: &str) -> Result<Option<String>, ApiError> {
    let raw: Option<Option<String>> = sqlx::query_scalar("SELECT content FROM assets WHERE id = ?")
        .bind(id)
        .fetch_optional(db.pool())
        .await
        .map_err(anyhow::Error::from)?;
    Ok(raw.flatten())
}

/// 从正文里抽出本地图片引用（`mf-asset://<id>`）。
///
/// 不做正则：id 是 UUID（十六进制与连字符），扫前缀 + 取合法字符比拉一个正则依赖划算。
fn extract_asset_refs(content: &str) -> Vec<String> {
    const PREFIX: &str = "mf-asset://";
    let mut refs = Vec::new();
    for (index, _) in content.match_indices(PREFIX) {
        let rest = &content[index + PREFIX.len()..];
        let id: String = rest
            .chars()
            .take_while(|c| c.is_ascii_hexdigit() || *c == '-')
            .collect();
        if !id.is_empty() {
            refs.push(id);
        }
    }
    refs
}

/// 给存量剪藏补标内联附件（迭代 26 之前入库的图片还是独立素材）。
///
/// 幂等：只碰 `attachment_of IS NULL` 的 file 素材，重复启动不会改坏已有归属。
/// 失败只影响「旧图片还显示在列表里」，不值得阻断启动。
pub async fn backfill_attachment_marks(db: &Db) -> anyhow::Result<u64> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, content FROM assets
         WHERE asset_kind = 'link' AND deleted_at IS NULL AND content LIKE '%mf-asset://%'",
    )
    .fetch_all(db.pool())
    .await?;

    let mut pairs: Vec<(String, String)> = Vec::new();
    for (parent_id, content) in rows {
        for child_id in extract_asset_refs(&content) {
            pairs.push((child_id, parent_id.clone()));
        }
    }
    if pairs.is_empty() {
        return Ok(0);
    }

    let updated = db
        .write(move |pool| async move {
            let mut updated = 0_u64;
            for (child, parent) in pairs {
                // 只认同一条正文多次引用同一张图的情况：第二次是空写，不会覆盖归属。
                let result = sqlx::query(
                    "UPDATE assets SET attachment_of = ?
                     WHERE id = ? AND asset_kind = 'file' AND attachment_of IS NULL",
                )
                .bind(&parent)
                .bind(&child)
                .execute(&pool)
                .await?;
                updated += result.rows_affected();
            }
            Ok(updated)
        })
        .await?;

    Ok(updated)
}

/// 把正文里该图片的原始地址换成本地占位符。
///
/// 只处理 turndown 产出的 `](url)` 形式；替换不上也不影响入库——图片照样下好了，
/// 只是正文仍指向原站地址（图片可能因防盗链显示不出来）。
fn replace_image(markdown: &str, remote: &str, asset_id: &str) -> String {
    markdown.replace(
        &format!("]({remote})"),
        &format!("](mf-asset://{asset_id})"),
    )
}

/// `POST /api/assets/links`：按网址幂等。命中已有链接时只更新标题，返回 `deduped=true`。
pub async fn create_link(
    db: &Db,
    request: CreateLinkRequest,
) -> Result<CreateWebAssetResponse, ApiError> {
    let url = normalize_url(&request.url)?;
    let host = host_of(&url);
    let title_input = normalize_title(request.title.as_deref());
    // 入库名不能为空：没有标题就用域名，用户至少能认出是哪个站。
    let file_name = title_input.clone().unwrap_or_else(|| host.clone());
    let insert_id = Uuid::now_v7().to_string();
    let now = now_rfc3339();

    let url_for_write = url.clone();
    let host_for_write = host;
    let name_for_write = file_name;
    let title_for_write = title_input;
    let id_for_write = insert_id;
    let now_for_write = now;

    let (asset_id, deduped) = db
        .write(move |pool| async move {
            let existing: Option<(String,)> = sqlx::query_as(
                "SELECT id FROM assets
                 WHERE asset_kind = 'link' AND source_url = ? AND deleted_at IS NULL
                 LIMIT 1",
            )
            .bind(&url_for_write)
            .fetch_optional(&pool)
            .await?;

            if let Some((existing_id,)) = existing {
                // 再收藏一次：只有这次带了标题才覆盖，别把上次抓到的标题换成域名。
                if title_for_write.is_some() {
                    sqlx::query("UPDATE assets SET file_name = ?, updated_at = ? WHERE id = ?")
                        .bind(&name_for_write)
                        .bind(&now_for_write)
                        .bind(&existing_id)
                        .execute(&pool)
                        .await?;
                    search::reindex_asset_in(&pool, &existing_id).await?;
                }
                return Ok((existing_id, true));
            }

            sqlx::query(
                "INSERT INTO assets
                   (id, asset_kind, file_path, file_name, platform_source, source_url,
                    usage_status, created_at, updated_at)
                 VALUES (?, 'link', ?, ?, ?, ?, 0, ?, ?)",
            )
            .bind(&id_for_write)
            .bind(&url_for_write)
            .bind(&name_for_write)
            .bind(&host_for_write)
            .bind(&url_for_write)
            .bind(&now_for_write)
            .bind(&now_for_write)
            .execute(&pool)
            .await?;
            search::reindex_asset_in(&pool, &id_for_write).await?;
            Ok((id_for_write, false))
        })
        .await
        .map_err(ApiError::from)?;

    let asset = load_one(db, &asset_id).await?;
    Ok(CreateWebAssetResponse { asset, deduped })
}

/// `POST /api/assets/texts`：存一段选中文字。同一页同一段文字只存一条。
pub async fn create_text(
    db: &Db,
    request: CreateTextRequest,
) -> Result<CreateWebAssetResponse, ApiError> {
    let content = request.content.trim();
    if content.is_empty() {
        return Err(ApiError::InvalidRequest("摘录内容为空".to_string()));
    }
    if content.chars().count() > MAX_TEXT_CHARS {
        return Err(ApiError::InvalidRequest(format!(
            "摘录最多 {MAX_TEXT_CHARS} 字，过长的内容请收藏原页链接"
        )));
    }

    let url = match request
        .url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(normalize_url(raw)?),
        None => None,
    };
    let host = url.as_deref().map(host_of).unwrap_or_default();
    let file_name = normalize_title(request.title.as_deref()).unwrap_or_else(|| first_line(content));

    let content_owned = content.to_string();
    let url_for_write = url.clone();
    let host_for_write = host.clone();
    let name_for_write = file_name.clone();
    let content_for_write = content_owned.clone();
    let insert_id = Uuid::now_v7().to_string();
    let now_for_write = now_rfc3339();

    let (asset_id, deduped) = db
        .write(move |pool| async move {
            // 同一来源页上的同一段文字重复保存没有意义；空 URL 也能比较。
            let existing: Option<(String,)> = sqlx::query_as(
                "SELECT id FROM assets
                 WHERE asset_kind = 'text'
                   AND COALESCE(source_url, '') = ?
                   AND description = ?
                   AND deleted_at IS NULL
                 LIMIT 1",
            )
            .bind(url_for_write.clone().unwrap_or_default())
            .bind(&content_for_write)
            .fetch_optional(&pool)
            .await?;

            if let Some((existing_id,)) = existing {
                return Ok((existing_id, true));
            }

            sqlx::query(
                "INSERT INTO assets
                   (id, asset_kind, file_path, file_name, platform_source, source_url,
                    description, usage_status, created_at, updated_at)
                 VALUES (?, 'text', '', ?, ?, ?, ?, 0, ?, ?)",
            )
            .bind(&insert_id)
            .bind(&name_for_write)
            .bind(&host_for_write)
            .bind(&url_for_write)
            .bind(&content_for_write)
            .bind(&now_for_write)
            .bind(&now_for_write)
            .execute(&pool)
            .await?;
            search::reindex_asset_in(&pool, &insert_id).await?;
            Ok((insert_id, false))
        })
        .await
        .map_err(ApiError::from)?;

    let asset = load_one(db, &asset_id).await?;
    Ok(CreateWebAssetResponse { asset, deduped })
}

/// `POST /api/assets/clips`：把网页正文（markdown）存成一条链接素材（迭代 24）。
///
/// 与 `create_link` 用的是同一条记录：先收藏过链接的话，这次把正文补上去，不新建。
/// 正文里的图片逐张走 `/api/import/url` 落本地，再替换成 `mf-asset://<id>` 占位符；
/// 单张失败只记 warn，不阻断整篇入库——用户要的是「这篇留下来了」。
pub async fn create_clip(
    db: &Db,
    config: &ServerConfig,
    request: CreateClipRequest,
) -> Result<ClipCreateResponse, ApiError> {
    let url = normalize_url(&request.url)?;
    let markdown = request.markdown.trim();
    if markdown.is_empty() {
        return Err(ApiError::InvalidRequest("正文为空，无法剪藏".to_string()));
    }
    if markdown.chars().count() > MAX_CLIP_CHARS {
        return Err(ApiError::InvalidRequest(format!(
            "正文超过 {MAX_CLIP_CHARS} 字符，这不像是提取后的正文"
        )));
    }

    let host = host_of(&url);
    let title_input = normalize_title(request.title.as_deref());
    let file_name = title_input.clone().unwrap_or_else(|| host.clone());

    // 图片先落地，正文替换成本地占位符后再写库：避免出现「正文里有图、库里没图」的中间态。
    let mut markdown = markdown.to_string();
    let mut images_saved = 0usize;
    let mut images_failed = 0usize;
    // 本次**新下载**的图片：入库后标成这条素材的内联附件，不再单独出现在列表里。
    // 命中已有素材的（`deduped`）不碰——那可能是用户自己存过的图，也可能是另一篇
    // 剪藏正在用的图，改它的归属是不可逆的破坏（迭代 26）。
    let mut attachments: Vec<String> = Vec::new();
    for image in &request.images {
        let imported = import::import_url(
            db,
            config,
            ImportUrlRequest {
                url: image.url.clone(),
                referer: Some(url.clone()),
                file_name: None,
                cookie: request.cookie.clone(),
                user_agent: request.user_agent.clone(),
            },
        )
        .await;

        match imported {
            Ok(ImportUrlResponse {
                asset_id,
                deduped,
                ..
            }) => {
                images_saved += 1;
                if !deduped {
                    attachments.push(asset_id.clone());
                }
                markdown = replace_image(&markdown, &image.url, &asset_id);
            }
            Err(error) => {
                // 防盗链、图床挂了都只影响这一张图；正文保留原地址，用户仍能看到文字。
                images_failed += 1;
                tracing::warn!(
                    url = %image.url,
                    error = %format!("{error}"),
                    "剪藏图片下载失败，正文保留原地址"
                );
            }
        }
    }

    let insert_id = Uuid::now_v7().to_string();
    let now = now_rfc3339();
    let url_for_write = url.clone();
    let host_for_write = host;
    let name_for_write = file_name;
    let title_for_write = title_input;
    let content_for_write = markdown;
    let now_for_write = now;
    let attachments_for_write = attachments;

    let (asset_id, deduped) = db
        .write(move |pool| async move {
            let existing: Option<(String, String)> = sqlx::query_as(
                "SELECT id, file_name FROM assets
                 WHERE asset_kind = 'link' AND source_url = ? AND deleted_at IS NULL
                 LIMIT 1",
            )
            .bind(&url_for_write)
            .fetch_optional(&pool)
            .await?;

            let (parent_id, deduped) = if let Some((existing_id, existing_name)) = existing {
                // 本次正文一定非空，直接覆盖：再次剪藏同一页应该反映最新版本。
                // 标题只在本次带了的时候覆盖，别把它换成域名。
                let name = title_for_write.unwrap_or(existing_name);
                sqlx::query(
                    "UPDATE assets SET file_name = ?, content = ?, updated_at = ? WHERE id = ?",
                )
                .bind(&name)
                .bind(&content_for_write)
                .bind(&now_for_write)
                .bind(&existing_id)
                .execute(&pool)
                .await?;
                (existing_id, true)
            } else {
                sqlx::query(
                    "INSERT INTO assets
                       (id, asset_kind, file_path, file_name, platform_source, source_url,
                        content, usage_status, created_at, updated_at)
                     VALUES (?, 'link', ?, ?, ?, ?, ?, 0, ?, ?)",
                )
                .bind(&insert_id)
                .bind(&url_for_write)
                .bind(&name_for_write)
                .bind(&host_for_write)
                .bind(&url_for_write)
                .bind(&content_for_write)
                .bind(&now_for_write)
                .bind(&now_for_write)
                .execute(&pool)
                .await?;
                (insert_id, false)
            };

            // 新下载的配图标成附件：同一事务里完成，别留「图片已经在列表里闪一下」的窗口。
            if !attachments_for_write.is_empty() {
                let mut update =
                    sqlx::QueryBuilder::new("UPDATE assets SET attachment_of = ");
                update.push_bind(parent_id.clone());
                update.push(" WHERE attachment_of IS NULL AND id IN (");
                let mut separated = update.separated(", ");
                for child in &attachments_for_write {
                    separated.push_bind(child.clone());
                }
                separated.push_unseparated(")");
                update.build().execute(&pool).await?;
            }

            search::reindex_asset_in(&pool, &parent_id).await?;
            Ok((parent_id, deduped))
        })
        .await
        .map_err(ApiError::from)?;

    let asset = load_one(db, &asset_id).await?;
    Ok(ClipCreateResponse {
        asset,
        deduped,
        images_saved,
        images_failed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn link(url: &str, title: Option<&str>) -> CreateLinkRequest {
        CreateLinkRequest {
            url: url.to_string(),
            title: title.map(str::to_string),
        }
    }

    fn text(url: Option<&str>, content: &str) -> CreateTextRequest {
        CreateTextRequest {
            url: url.map(str::to_string),
            title: None,
            content: content.to_string(),
        }
    }

    fn clip(url: &str, title: Option<&str>, markdown: &str) -> CreateClipRequest {
        CreateClipRequest {
            url: url.to_string(),
            title: title.map(str::to_string),
            markdown: markdown.to_string(),
            // 图片走真实网络，单测只覆盖「无图」这条主路径。
            images: Vec::new(),
            cookie: None,
            user_agent: None,
        }
    }

    #[test]
    fn url_and_title_normalization() {
        assert_eq!(
            normalize_url(" https://example.com/a ").unwrap(),
            "https://example.com/a"
        );
        assert!(normalize_url("javascript:alert(1)").is_err());
        assert_eq!(host_of("https://www.bilibili.com/video/BV1"), "bilibili.com");
        assert_eq!(normalize_title(Some("  ")), None);
        assert_eq!(first_line("\n\n  第一行\n第二行"), "第一行");
    }

    #[tokio::test]
    async fn link_is_deduped_by_url_and_keeps_title() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let db = Db::connect(&dir.path().join("link.db")).await?;

        let first = create_link(&db, link("https://example.com/post/1", Some("好文章"))).await?;
        assert!(!first.deduped);
        assert_eq!(first.asset.kind, hdm_api_contract::AssetKind::Link);
        assert_eq!(first.asset.file_name, "好文章");
        assert!(!first.asset.has_thumbnail);

        // 再收藏一次但没带标题：命中同一条，标题不被域名覆盖。
        let second = create_link(&db, link("https://example.com/post/1", None)).await?;
        assert!(second.deduped);
        assert_eq!(second.asset.id, first.asset.id);
        assert_eq!(second.asset.file_name, "好文章");

        // 收藏不带标题的新网址：用域名兜底。
        let third = create_link(&db, link("https://news.ycombinator.com/item", None)).await?;
        assert_eq!(third.asset.file_name, "news.ycombinator.com");

        let list = db::list_assets(
            &db,
            db::AssetListParams {
                page_size: 50,
                offset: 0,
                sort: hdm_api_contract::SortField::CreatedAt,
                order: hdm_api_contract::SortOrder::Desc,
                project_id: None,
            },
        )
        .await?;
        assert_eq!(list.1, 2, "两条链接都应该出现在素材列表里");
        Ok(())
    }

    #[tokio::test]
    async fn text_is_deduped_by_content_and_indexed() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let db = Db::connect(&dir.path().join("text.db")).await?;

        let first = create_text(&db, text(Some("https://example.com/a"), "一段摘录")).await?;
        assert!(!first.deduped);
        assert_eq!(first.asset.kind, hdm_api_contract::AssetKind::Text);
        assert_eq!(first.asset.description.as_deref(), Some("一段摘录"));
        assert_eq!(first.asset.file_name, "一段摘录");

        let again = create_text(&db, text(Some("https://example.com/a"), "一段摘录")).await?;
        assert!(again.deduped);
        assert_eq!(again.asset.id, first.asset.id);

        // 正文进 FTS，能被关键词搜到。
        // unicode61 把整串中文当一个 token，这里必须用完整串匹配（前缀检索靠查询侧加 `*`）。
        let hits: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM assets_fts WHERE assets_fts MATCH '一段摘录'",
        )
        .fetch_one(db.pool())
        .await?;
        assert_eq!(hits, 1);

        assert!(create_text(&db, text(None, "   ")).await.is_err());
        Ok(())
    }

    #[tokio::test]
    async fn clip_upgrades_existing_link_and_indexes_body() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let db_path = dir.path().join("clip.db");
        let db = Db::connect(&db_path).await?;
        let config = ServerConfig {
            data_dir: dir.path().to_path_buf(),
            db_path,
            ..ServerConfig::default()
        };

        // 先只收藏链接。
        let collected = create_link(&db, link("https://example.com/post/2", Some("原标题"))).await?;

        // 再剪藏同一页：命中那条 link，正文补上去，不新建第二条。
        // 只收藏链接时没有正文，列表据此显示「链接」而不是「剪藏」。
        assert!(!collected.asset.has_content);

        let created = create_clip(
            &db,
            &config,
            clip("https://example.com/post/2", Some("新标题"), "# 正文\n\n第一段内容"),
        )
        .await?;
        assert!(created.deduped);
        assert_eq!(created.asset.id, collected.asset.id);
        assert!(created.asset.has_content);
        assert_eq!(created.asset.file_name, "新标题");
        assert_eq!(
            created.asset.content.as_deref(),
            Some("# 正文\n\n第一段内容")
        );
        assert_eq!(created.images_saved, 0);

        // 正文进 FTS（unicode61 中文整串一个 token，用完整串匹配）。
        let hits: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM assets_fts WHERE assets_fts MATCH '第一段内容'")
                .fetch_one(db.pool())
                .await?;
        assert_eq!(hits, 1);

        // 不带标题再剪一次：标题保留，正文换成最新版本。
        let again = create_clip(&db, &config, clip("https://example.com/post/2", None, "改过的正文"))
            .await?;
        assert_eq!(again.asset.file_name, "新标题");
        assert_eq!(again.asset.content.as_deref(), Some("改过的正文"));

        let list = db::list_assets(
            &db,
            db::AssetListParams {
                page_size: 50,
                offset: 0,
                sort: hdm_api_contract::SortField::CreatedAt,
                order: hdm_api_contract::SortOrder::Desc,
                project_id: None,
            },
        )
        .await?;
        assert_eq!(list.1, 1, "收藏 + 两次剪藏始终只有一条素材");

        // 空正文要拒掉，别把一条没有内容的链接当剪藏存进来。
        assert!(create_clip(&db, &config, clip("https://example.com/empty", None, "   "))
            .await
            .is_err());
        Ok(())
    }

    #[test]
    fn image_placeholder_replacement() {
        let markdown = "![图](https://cdn.example.com/a.png)\n\n正文";
        let replaced = replace_image(markdown, "https://cdn.example.com/a.png", "asset-1");
        assert_eq!(replaced, "![图](mf-asset://asset-1)\n\n正文");
        // 不在正文里的地址不被动到。
        assert_eq!(
            replace_image(markdown, "https://cdn.example.com/b.png", "asset-2"),
            markdown
        );
    }

    const IMG_A: &str = "0192a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    const IMG_B: &str = "0192a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";

    #[test]
    fn asset_refs_are_extracted_from_markdown() {
        let markdown = format!(
            "![a](mf-asset://{IMG_A})\n\n正文\n\n![a](mf-asset://{IMG_A}) ![c](https://x/y.png)"
        );
        // 同一张图在正文里出现两次就抽两次（UPDATE 幂等，多抽无害）。
        assert_eq!(extract_asset_refs(&markdown), vec![IMG_A, IMG_A]);
        assert!(extract_asset_refs("没有本地图片").is_empty());
        // 前缀后面没 id 的脏数据不产生空串。
        assert!(extract_asset_refs("![](mf-asset://)").is_empty());
    }

    /// 插入一条素材行，测试用的最小字段集。
    async fn insert_row(
        db: &Db,
        id: &str,
        kind: &str,
        content: Option<&str>,
        attachment_of: Option<&str>,
    ) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO assets (id, asset_kind, file_path, file_name, extension, file_size,
                                 content, attachment_of, usage_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'png', 10, ?, ?, 0, ?, ?)",
        )
        .bind(id)
        .bind(kind)
        .bind(if kind == "link" {
            "https://example.com/post".to_string()
        } else {
            format!("C:/media/{id}.png")
        })
        .bind(id)
        .bind(content)
        .bind(attachment_of)
        .bind("2026-12-08T00:00:00Z")
        .bind("2026-12-08T00:00:00Z")
        .execute(db.pool())
        .await?;
        Ok(())
    }

    async fn list_total(db: &Db) -> anyhow::Result<i64> {
        Ok(db::list_assets(
            db,
            db::AssetListParams {
                page_size: 50,
                offset: 0,
                sort: hdm_api_contract::SortField::CreatedAt,
                order: hdm_api_contract::SortOrder::Desc,
                project_id: None,
            },
        )
        .await?
        .1)
    }

    #[tokio::test]
    async fn backfill_marks_clip_images_and_hides_them_from_list() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let db = Db::connect(&dir.path().join("attach.db")).await?;

        let content = format!("![a](mf-asset://{IMG_A})\n\n正文");
        insert_row(&db, "clip-1", "link", Some(&content), None).await?;
        insert_row(&db, IMG_A, "file", None, None).await?;
        // 用户自己存的图（正文里没引用）不能被误标。
        insert_row(&db, IMG_B, "file", None, None).await?;

        assert_eq!(list_total(&db).await?, 3);

        let updated = backfill_attachment_marks(&db).await?;
        assert_eq!(updated, 1);
        let owner: Option<String> =
            sqlx::query_scalar("SELECT attachment_of FROM assets WHERE id = ?")
                .bind(IMG_A)
                .fetch_one(db.pool())
                .await?;
        assert_eq!(owner.as_deref(), Some("clip-1"));

        // 附件不参与浏览：列表里只剩剪藏本身和用户自己的图。
        assert_eq!(list_total(&db).await?, 2);

        // 幂等：再跑一次什么也不改。
        assert_eq!(backfill_attachment_marks(&db).await?, 0);
        Ok(())
    }

    #[tokio::test]
    async fn attachments_are_hidden_from_search_too() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let db = Db::connect(&dir.path().join("attach-search.db")).await?;

        insert_row(&db, "clip-1", "link", Some("正文"), None).await?;
        insert_row(&db, IMG_A, "file", None, None).await?;
        sqlx::query("UPDATE assets SET attachment_of = 'clip-1' WHERE id = ?")
            .bind(IMG_A)
            .execute(db.pool())
            .await?;
        // FTS 行照旧写（正文取图不依赖它，但索引完整性问题不该靠“搜索里过滤”兜）。
        search::reindex_asset_in(db.pool(), IMG_A).await?;

        let request = hdm_api_contract::SearchRequest {
            query: Some(IMG_A.to_string()),
            ..Default::default()
        };
        let result = search::execute_search(&db, request).await?;
        assert_eq!(result.total, 0, "内联附件不该出现在搜索结果里");
        Ok(())
    }
}
