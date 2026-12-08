//! 素材域内部结构。
//!
//! 跨端传输的请求/响应一律定义在 `hdm_api_contract`，这里只放服务端自用的参数。

use hdm_api_contract::{AssetDTO, AssetKind, CaptureKind, TagDTO};

use crate::db::Db;

use super::{db, models::AssetRow};

/// 分页参数。默认第 1 页、每页 50，上限 200。
#[derive(Debug, Clone, Copy)]
pub struct Pagination {
    pub page: i64,
    pub page_size: i64,
}

impl Pagination {
    pub fn new(page: Option<i64>, page_size: Option<i64>) -> Self {
        let page = page.unwrap_or(1).max(1);
        let page_size = page_size.unwrap_or(50).clamp(1, 200);
        Self { page, page_size }
    }

    pub fn offset(self) -> i64 {
        (self.page - 1) * self.page_size
    }
}

/// 把数据库行与关联数据组装成跨端 DTO。
///
/// `tags` / `projects` 由调用方批量查好后传入（禁止在这里逐条查库），
/// `has_thumbnail` 以 `thumbnails` 表是否有行为准。
pub fn asset_dto(
    row: &AssetRow,
    tags: Vec<TagDTO>,
    projects: Vec<String>,
    has_thumbnail: bool,
) -> AssetDTO {
    AssetDTO {
        id: row.id.clone(),
        kind: AssetKind::from_db(&row.asset_kind),
        file_path: row.file_path.clone(),
        file_name: row.file_name.clone(),
        extension: row.extension.clone(),
        mime_type: row.mime_type.clone(),
        file_size: row.file_size,
        width: row.width,
        height: row.height,
        duration_ms: row.duration_ms,
        fps: row.fps,
        sample_rate: row.sample_rate,
        channels: row.channels,
        color_dominant: row.color_dominant.clone(),
        color_palette: parse_palette(row.color_palette.as_deref()),
        platform_source: row.platform_source.clone(),
        source_url: row.source_url.clone(),
        rating: row.rating,
        description: row.description.clone(),
        // 正文只在详情接口补（列表带全文会把响应撑爆），见 `attach_content`。
        content: None,
        // 但「有没有正文」列表就要知道：卡片据此区分「剪藏」与「纯链接」。
        has_content: row.has_content != 0,
        capture_kind: CaptureKind::from_db(row.capture_kind.as_deref()),
        usage_status: row.usage_status,
        tags,
        projects,
        has_thumbnail,
        created_at: row.created_at.clone(),
        updated_at: row.updated_at.clone(),
        deleted_at: row.deleted_at.clone(),
        // 相似度只有语义检索知道，由搜索分支自己回填。
        score: None,
    }
}

/// 调色板在库里存成 JSON 数组字符串；脏数据只告警并退化成空数组，不让整个列表 500。
fn parse_palette(raw: Option<&str>) -> Vec<String> {
    let Some(raw) = raw.filter(|value| !value.is_empty()) else {
        return Vec::new();
    };
    match serde_json::from_str::<Vec<String>>(raw) {
        Ok(palette) => palette,
        Err(error) => {
            tracing::warn!(%error, "color_palette 不是合法 JSON 数组，按空调色板处理");
            Vec::new()
        }
    }
}

/// 批量查标签/项目/缩略图状态后再组装，列表与搜索共用，避免 N+1。
pub async fn load_asset_dtos(db: &Db, rows: &[AssetRow]) -> anyhow::Result<Vec<AssetDTO>> {
    let ids = rows.iter().map(|row| row.id.clone()).collect::<Vec<_>>();
    let tags = db::load_tags_for_assets(db, &ids).await?;
    let projects = db::load_projects_for_assets(db, &ids).await?;
    let with_thumbnail = db::assets_with_thumbnail(db, &ids).await?;

    Ok(rows
        .iter()
        .map(|row| {
            asset_dto(
                row,
                tags.get(&row.id).cloned().unwrap_or_default(),
                projects.get(&row.id).cloned().unwrap_or_default(),
                with_thumbnail.contains(&row.id),
            )
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pagination_is_clamped() {
        let p = Pagination::new(Some(0), Some(10_000));
        assert_eq!(p.page, 1);
        assert_eq!(p.page_size, 200);
        assert_eq!(p.offset(), 0);

        let p = Pagination::new(Some(3), Some(50));
        assert_eq!(p.offset(), 100);
    }

    #[test]
    fn palette_parsing_is_defensive() {
        assert_eq!(parse_palette(None), Vec::<String>::new());
        assert_eq!(parse_palette(Some("")), Vec::<String>::new());
        assert_eq!(
            parse_palette(Some(r##"["#ff0000","#0000ff"]"##)),
            vec!["#ff0000".to_string(), "#0000ff".to_string()]
        );
        // 脏数据不能让列表接口 500。
        assert_eq!(parse_palette(Some("not json")), Vec::<String>::new());
    }
}
