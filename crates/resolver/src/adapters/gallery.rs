//! gallery-dl Resolver：解析图集 / 漫画页。

use std::path::PathBuf;

use async_trait::async_trait;
use hdm_api_contract::{GalleryDlContent, GalleryItemDTO, MediaType};

use crate::{
    error::ResolverError,
    types::{
        ProbeResult, QualityOption, ResolverCapabilities, ResolverContext, ResolverPayload,
        ResolverRequest, RESOLVER_GALLERYDL,
    },
    MediaResolver,
};

const PROBE_ITEM_LIMIT: usize = 80;

pub struct GalleryResolver;

#[async_trait]
impl MediaResolver for GalleryResolver {
    fn id(&self) -> &'static str {
        RESOLVER_GALLERYDL
    }

    fn capabilities(&self) -> ResolverCapabilities {
        ResolverCapabilities {
            probe: true,
            download: true,
            playlist: true,
            live: false,
            quality_options: false,
        }
    }

    async fn probe(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
    ) -> Result<ProbeResult, ResolverError> {
        let raw = request.url.trim();
        if raw.is_empty() {
            return Err(ResolverError::InvalidRequest("缺少链接 url".to_string()));
        }
        let url = download::validate_url(raw).map_err(ResolverError::InvalidRequest)?;
        let exe: PathBuf = ctx
            .gallerydl
            .clone()
            .ok_or_else(|| ResolverError::tool_missing("gallery-dl"))?;

        let started = std::time::Instant::now();
        let mut command = tokio::process::Command::new(&exe);
        command
            .args(["-j", "--range", &format!("1-{PROBE_ITEM_LIMIT}"), &url])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }

        let output = match tokio::time::timeout(ctx.gallery_timeout, command.output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(error)) => {
                return Err(ResolverError::upstream(format!(
                    "启动 gallery-dl 失败: {error}"
                )))
            }
            Err(_) => return Err(ResolverError::timeout(ctx.gallery_timeout.as_secs())),
        };

        let stdout = String::from_utf8_lossy(&output.stdout);
        let items = parse_dump_json(&stdout);
        if items.is_empty() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(ResolverError::upstream(describe_failure(&stderr)));
        }

        Ok(to_probe_result(
            &url,
            &items,
            started.elapsed().as_millis() as u64,
        ))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct GalleryItem {
    pub url: String,
    pub filename: Option<String>,
    pub extension: Option<String>,
}

/// 解析 `gallery-dl -j` 的 NDJSON。元数据行没有 url，直接跳过。
pub fn parse_dump_json(text: &str) -> Vec<GalleryItem> {
    let mut items = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        let Some(url) = value
            .get("url")
            .or_else(|| value.get("file_url"))
            .and_then(|value| value.as_str())
            .map(str::to_string)
        else {
            continue;
        };
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            continue;
        }
        items.push(GalleryItem {
            url,
            filename: value
                .get("filename")
                .and_then(|value| value.as_str())
                .map(str::to_string),
            extension: value
                .get("extension")
                .and_then(|value| value.as_str())
                .map(str::to_string),
        });
        if items.len() >= PROBE_ITEM_LIMIT {
            break;
        }
    }
    items
}

pub fn to_probe_result(url: &str, items: &[GalleryItem], _elapsed_ms: u64) -> ProbeResult {
    let title = url
        .split(['?', '#'])
        .next()
        .and_then(|path| path.trim_end_matches('/').rsplit('/').next())
        .filter(|segment| !segment.is_empty())
        .unwrap_or("图集")
        .to_string();

    let entries: Vec<GalleryItemDTO> = items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            let file_name = item
                .filename
                .clone()
                .or_else(|| {
                    item.extension
                        .as_ref()
                        .map(|ext| format!("image-{}.{ext}", index + 1))
                })
                .unwrap_or_else(|| format!("image-{}", index + 1));
            GalleryItemDTO {
                index: index as u32 + 1,
                url: item.url.clone(),
                file_name,
                extension: item.extension.clone(),
            }
        })
        .collect();

    let content = GalleryDlContent {
        url: url.to_string(),
        title: title.clone(),
        entry_count: entries.len() as u32,
        items: entries,
    };

    ProbeResult {
        resolver_id: RESOLVER_GALLERYDL.to_string(),
        source_url: url.to_string(),
        canonical_url: url.to_string(),
        title,
        media_type: MediaType::Image,
        is_playlist: true,
        is_live: false,
        entry_count: content.entry_count,
        qualities: vec![QualityOption::original()],
        payload: ResolverPayload::Gallery(content),
    }
}

fn describe_failure(stderr: &str) -> String {
    stderr
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| "这个地址 gallery-dl 解析不出图集".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ndjson_and_skips_metadata_lines() {
        let text = concat!(
            "{\"title\":\"meta\"}\n",
            "{\"url\":\"https://a.com/1.jpg\",\"filename\":\"1.jpg\",\"extension\":\"jpg\"}\n",
            "{\"file_url\":\"https://a.com/2.png\"}\n",
            "{\"url\":\"ftp://a.com/3.jpg\"}\n",
        );
        let items = parse_dump_json(text);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].url, "https://a.com/1.jpg");
        assert_eq!(items[1].extension, None);
    }

    #[test]
    fn builds_gallery_result() {
        let items = vec![GalleryItem {
            url: "https://a.com/1.jpg".to_string(),
            filename: Some("1.jpg".to_string()),
            extension: Some("jpg".to_string()),
        }];
        let result = to_probe_result("https://example.com/gallery/42", &items, 8);
        assert_eq!(result.resolver_id, RESOLVER_GALLERYDL);
        assert_eq!(result.entry_count, 1);
        assert_eq!(result.media_type, MediaType::Image);
        match result.payload {
            ResolverPayload::Gallery(content) => {
                assert_eq!(content.title, "42");
                assert_eq!(content.items[0].index, 1);
            }
            _ => panic!("应为图集结果"),
        }
    }
}
