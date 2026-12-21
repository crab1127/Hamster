//! 直链 Resolver：只做 URL / 响应头判型，不发网络请求。
//!
//! HEAD 探测由调用方（server）完成并通过 `ResolverRequest.remote` 传入，
//! 这样该 crate 不依赖 reqwest，也不会偷偷访问用户给的地址。

use std::path::Path;

use async_trait::async_trait;
use hdm_api_contract::{DirectContent, MediaType};

use crate::{
    error::ResolverError,
    types::{
        ProbeResult, QualityOption, ResolverCapabilities, ResolverContext, ResolverRequest,
        RESOLVER_DIRECT,
    },
    MediaResolver,
};

const AUDIO_EXT: &[&str] = &[
    "mp3", "m4a", "aac", "flac", "wav", "opus", "ogg", "wma", "aiff", "aif", "weba", "oga",
];
const VIDEO_EXT: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "avi", "m4v", "flv", "3gp", "ogv", "asf", "m2ts", "mts", "vob",
    "f4v", "wmv", "mpg", "mpeg",
];

pub struct DirectResolver;

#[async_trait]
impl MediaResolver for DirectResolver {
    fn id(&self) -> &'static str {
        RESOLVER_DIRECT
    }

    fn capabilities(&self) -> ResolverCapabilities {
        ResolverCapabilities {
            probe: true,
            download: true,
            playlist: false,
            live: false,
            quality_options: false,
        }
    }

    async fn probe(
        &self,
        _ctx: &ResolverContext,
        request: &ResolverRequest,
    ) -> Result<ProbeResult, ResolverError> {
        let raw = request.url.trim();
        if raw.is_empty() {
            return Err(ResolverError::InvalidRequest("缺少链接 url".to_string()));
        }
        let url = download::validate_url(raw).map_err(ResolverError::InvalidRequest)?;

        let remote = request.remote.clone().unwrap_or_default();
        let content_type = remote.content_type.as_deref();
        let size = remote.content_length;

        match download::classify_content_type(content_type) {
            download::ResponseKind::Html => Err(ResolverError::not_applicable()),
            download::ResponseKind::Stream => Err(ResolverError::unsupported("stream")),
            download::ResponseKind::Image
            | download::ResponseKind::Audio
            | download::ResponseKind::Video
            | download::ResponseKind::Document => Ok(build_result(&url, size, content_type)),
            download::ResponseKind::Unknown => {
                if download::looks_like_stream(&url) {
                    Err(ResolverError::unsupported("stream"))
                } else if download::looks_like_direct_file(&url) {
                    Ok(build_result(&url, size, content_type))
                } else {
                    Err(ResolverError::not_applicable())
                }
            }
        }
    }
}

fn build_result(url: &str, size: Option<u64>, content_type: Option<&str>) -> ProbeResult {
    let kind = download::classify_content_type(content_type);
    let media_type = match kind {
        download::ResponseKind::Image => MediaType::Image,
        download::ResponseKind::Audio => MediaType::Audio,
        download::ResponseKind::Video => MediaType::Video,
        _ => media_type_of_url(url),
    };

    let ct_ext = download::extension_from_content_type(content_type);
    let extension = ct_ext
        .clone()
        .or_else(|| download::url_extension(url).map(|ext| download::canonical_extension(&ext)));
    let base = download::filename_hint(url, None);
    let file_name = match &ct_ext {
        Some(ext) => replace_extension(&base, ext),
        None => base,
    };
    let file_name = if file_name.is_empty() || file_name == "_" {
        "download.bin".to_string()
    } else {
        file_name
    };

    let content = DirectContent {
        url: url.to_string(),
        canonical_url: url.to_string(),
        file_name,
        extension,
        size,
        media_type: media_type.clone(),
        cached: false,
        elapsed_ms: 0,
    };

    ProbeResult {
        resolver_id: RESOLVER_DIRECT.to_string(),
        source_url: url.to_string(),
        canonical_url: url.to_string(),
        title: content.file_name.clone(),
        media_type,
        is_playlist: false,
        is_live: false,
        entry_count: 0,
        qualities: vec![QualityOption::original()],
        payload: crate::types::ResolverPayload::Direct(content),
    }
}

fn media_type_of_url(url: &str) -> MediaType {
    let ext = download::url_extension(url)
        .map(|ext| download::canonical_extension(&ext))
        .unwrap_or_default();
    if download::is_image_ext(&ext) {
        MediaType::Image
    } else if AUDIO_EXT.contains(&ext.as_str()) {
        MediaType::Audio
    } else if VIDEO_EXT.contains(&ext.as_str()) {
        MediaType::Video
    } else {
        MediaType::Unknown
    }
}

fn replace_extension(name: &str, ext: &str) -> String {
    let stem = Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.is_empty())
        .unwrap_or(name);
    format!("{stem}.{ext}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::RemoteProbe;

    fn request(url: &str) -> ResolverRequest {
        ResolverRequest {
            url: url.to_string(),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn classifies_direct_file_from_content_type() {
        let resolver = DirectResolver;
        let mut req = request("https://cdn.example.com/v/clip.bin");
        req.remote = Some(RemoteProbe {
            status: Some(200),
            content_type: Some("video/mp4".to_string()),
            content_length: Some(4096),
        });
        let result = resolver
            .probe(&ResolverContext::default(), &req)
            .await
            .unwrap();
        assert_eq!(result.resolver_id, RESOLVER_DIRECT);
        assert_eq!(result.media_type, MediaType::Video);
        match result.payload {
            crate::types::ResolverPayload::Direct(content) => {
                assert_eq!(content.extension.as_deref(), Some("mp4"));
                assert_eq!(content.size, Some(4096));
            }
            _ => panic!("应为直链结果"),
        }
    }

    #[tokio::test]
    async fn html_is_not_applicable() {
        let resolver = DirectResolver;
        let mut req = request("https://example.com/page");
        req.remote = Some(RemoteProbe {
            content_type: Some("text/html".to_string()),
            ..Default::default()
        });
        let error = resolver
            .probe(&ResolverContext::default(), &req)
            .await
            .unwrap_err();
        assert!(error.is_not_applicable());
    }

    #[tokio::test]
    async fn stream_is_unsupported() {
        let resolver = DirectResolver;
        let req = request("https://cdn.example.com/live/index.m3u8");
        let error = resolver
            .probe(&ResolverContext::default(), &req)
            .await
            .unwrap_err();
        assert!(matches!(
            error,
            ResolverError::Unsupported { feature: "stream" }
        ));
    }

    #[tokio::test]
    async fn falls_back_to_url_extension() {
        let resolver = DirectResolver;
        let req = request("https://cdn.example.com/doc/file.PDF?x=1");
        let result = resolver
            .probe(&ResolverContext::default(), &req)
            .await
            .unwrap();
        assert_eq!(result.media_type, MediaType::Unknown);
        match result.payload {
            crate::types::ResolverPayload::Direct(content) => {
                assert_eq!(content.extension.as_deref(), Some("pdf"));
            }
            _ => panic!("应为直链结果"),
        }
    }
}
