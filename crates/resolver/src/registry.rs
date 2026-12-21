//! Resolver 注册与解析链。

use std::sync::Arc;

use crate::{
    adapters::{DirectResolver, GalleryResolver, YtdlpResolver},
    error::ResolverError,
    types::{LiveStatus, PlaylistEntry, ProbeResult, ResolverContext, ResolverRequest},
    MediaResolver,
};

/// 一条解析链的失败原因：哪个 Resolver 因为什么失败。
///
/// 调用方用它做精确的错误映射（例如「没装 yt-dlp」应返回工具未就绪，
/// 而「上游 403」应返回网关错误），`probe_with` 仍会把它们压成一句文案。
#[derive(Debug, Clone)]
pub struct ResolverFailure {
    pub resolver_id: String,
    pub error: ResolverError,
}

impl ResolverFailure {
    pub fn new(resolver_id: impl Into<String>, error: ResolverError) -> Self {
        Self {
            resolver_id: resolver_id.into(),
            error,
        }
    }
}

/// 解析链：按顺序尝试，直到某个 Resolver 返回成功或真实错误。
pub struct ResolverRegistry {
    resolvers: Vec<Arc<dyn MediaResolver>>,
}

impl Default for ResolverRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl ResolverRegistry {
    /// 默认顺序保持现有行为：直链 → yt-dlp → gallery-dl。
    pub fn new() -> Self {
        Self::with_resolvers(vec![
            Arc::new(DirectResolver),
            Arc::new(YtdlpResolver),
            Arc::new(GalleryResolver),
        ])
    }

    pub fn with_resolvers(resolvers: Vec<Arc<dyn MediaResolver>>) -> Self {
        Self { resolvers }
    }

    pub fn get(&self, id: &str) -> Option<Arc<dyn MediaResolver>> {
        self.resolvers
            .iter()
            .find(|resolver| resolver.id() == id)
            .cloned()
    }

    pub fn ids(&self) -> Vec<&'static str> {
        self.resolvers
            .iter()
            .map(|resolver| resolver.id())
            .collect()
    }

    /// `None` 表示自动链；`Some(id)` 表示用户/调用方显式指定单一 Resolver。
    pub fn chain(
        &self,
        resolver_id: Option<&str>,
    ) -> Result<Vec<Arc<dyn MediaResolver>>, ResolverError> {
        let Some(id) = resolver_id else {
            return Ok(self.resolvers.clone());
        };
        let resolver = self
            .get(id)
            .ok_or_else(|| ResolverError::InvalidRequest(format!("未知的解析器: {id}")))?;
        Ok(vec![resolver])
    }

    pub async fn probe(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
    ) -> Result<ProbeResult, ResolverError> {
        self.probe_with(ctx, request, None).await
    }

    pub async fn probe_with(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
        resolver_id: Option<&str>,
    ) -> Result<ProbeResult, ResolverError> {
        self.probe_detailed(ctx, request, resolver_id)
            .await
            .map_err(|failures| {
                if failures.is_empty() {
                    ResolverError::unsupported("source")
                } else if failures.len() == 1 && failures[0].resolver_id == "registry" {
                    // 解析链本身的参数错误（如未知 resolver），原样返回。
                    failures[0].error.clone()
                } else {
                    let detail = failures
                        .iter()
                        .map(|failure| format!("{}: {}", failure.resolver_id, failure.error))
                        .collect::<Vec<_>>()
                        .join("；");
                    ResolverError::ChainExhausted(detail)
                }
            })
    }

    /// 与 [`Self::probe_with`] 相同的解析顺序，但保留每条失败的原始类型。
    ///
    /// server 侧据此把「工具没装」「请求非法」「上游失败」映射回原有 HTTP 语义。
    pub async fn probe_detailed(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
        resolver_id: Option<&str>,
    ) -> Result<ProbeResult, Vec<ResolverFailure>> {
        let chain = match self.chain(resolver_id) {
            Ok(chain) => chain,
            Err(error) => return Err(vec![ResolverFailure::new("registry", error)]),
        };
        if chain.is_empty() {
            return Err(vec![ResolverFailure::new(
                "registry",
                ResolverError::InvalidRequest("没有可用的解析器".to_string()),
            )]);
        }

        let mut failures = Vec::new();
        for resolver in chain {
            match resolver.probe(ctx, request).await {
                Ok(result) => return Ok(result),
                Err(error) if error.is_not_applicable() => continue,
                Err(error) => failures.push(ResolverFailure::new(resolver.id(), error)),
            }
        }
        Err(failures)
    }

    /// 枚举播放列表条目。只考虑声明了 `playlist` 能力的 Resolver，
    /// `resolver_id = None` 时按注册顺序取第一个支持者（当前是 yt-dlp）。
    pub async fn list_playlist(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
        resolver_id: Option<&str>,
    ) -> Result<Vec<PlaylistEntry>, ResolverError> {
        let chain = self.chain(resolver_id)?;
        for resolver in chain {
            if !resolver.capabilities().playlist {
                continue;
            }
            match resolver.list_playlist(ctx, request).await {
                Ok(entries) => return Ok(entries),
                Err(error) if error.is_not_applicable() => continue,
                Err(error) => return Err(error),
            }
        }
        Err(ResolverError::unsupported("playlist"))
    }

    /// 查询直播间状态。只考虑声明了 `live` 能力的 Resolver；
    /// `resolver_id = None` 时按注册顺序取第一个支持者（当前是 yt-dlp）。
    pub async fn check_live(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
        resolver_id: Option<&str>,
    ) -> Result<LiveStatus, ResolverError> {
        let chain = self.chain(resolver_id)?;
        for resolver in chain {
            if !resolver.capabilities().live {
                continue;
            }
            match resolver.check_live(ctx, request).await {
                Ok(status) => return Ok(status),
                Err(error) if error.is_not_applicable() => continue,
                Err(error) => return Err(error),
            }
        }
        Err(ResolverError::unsupported("live"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{ProbeResult, QualityOption, ResolverCapabilities, ResolverPayload};
    use async_trait::async_trait;
    use hdm_api_contract::{DirectContent, MediaType};

    struct StubResolver {
        id: &'static str,
        result: Option<ProbeResult>,
        error: Option<ResolverError>,
    }

    impl StubResolver {
        fn ok(id: &'static str) -> Self {
            Self {
                id,
                result: Some(ProbeResult {
                    resolver_id: id.to_string(),
                    source_url: "https://example.com/x".to_string(),
                    canonical_url: "https://example.com/x".to_string(),
                    title: "x".to_string(),
                    media_type: MediaType::Video,
                    is_playlist: false,
                    is_live: false,
                    entry_count: 0,
                    qualities: vec![QualityOption::original()],
                    payload: ResolverPayload::Direct(DirectContent {
                        url: "https://example.com/x".to_string(),
                        canonical_url: "https://example.com/x".to_string(),
                        file_name: "x".to_string(),
                        extension: None,
                        size: None,
                        media_type: MediaType::Video,
                        cached: false,
                        elapsed_ms: 0,
                    }),
                }),
                error: None,
            }
        }

        fn err(id: &'static str, error: ResolverError) -> Self {
            Self {
                id,
                result: None,
                error: Some(error),
            }
        }
    }

    #[async_trait]
    impl MediaResolver for StubResolver {
        fn id(&self) -> &'static str {
            self.id
        }

        fn capabilities(&self) -> ResolverCapabilities {
            ResolverCapabilities {
                probe: true,
                ..Default::default()
            }
        }

        async fn probe(
            &self,
            _ctx: &ResolverContext,
            _request: &ResolverRequest,
        ) -> Result<ProbeResult, ResolverError> {
            if let Some(error) = &self.error {
                return Err(error.clone());
            }
            self.result
                .clone()
                .ok_or_else(ResolverError::not_applicable)
        }
    }

    #[test]
    fn default_chain_order_matches_existing_behavior() {
        assert_eq!(
            ResolverRegistry::new().ids(),
            vec!["direct", "ytdlp", "gallerydl"]
        );
    }

    #[tokio::test]
    async fn skips_not_applicable_and_uses_next_resolver() {
        let registry = ResolverRegistry::with_resolvers(vec![
            Arc::new(StubResolver::err("a", ResolverError::not_applicable())),
            Arc::new(StubResolver::ok("b")),
        ]);
        let result = registry
            .probe(&ResolverContext::default(), &ResolverRequest::default())
            .await
            .unwrap();
        assert_eq!(result.resolver_id, "b");
    }

    #[tokio::test]
    async fn aggregates_real_errors() {
        let registry = ResolverRegistry::with_resolvers(vec![
            Arc::new(StubResolver::err("a", ResolverError::upstream("boom"))),
            Arc::new(StubResolver::err("b", ResolverError::tool_missing("x"))),
        ]);
        let error = registry
            .probe(&ResolverContext::default(), &ResolverRequest::default())
            .await
            .unwrap_err();
        match error {
            ResolverError::ChainExhausted(message) => {
                assert!(message.contains("a"));
                assert!(message.contains("boom"));
                assert!(message.contains("b"));
            }
            other => panic!("unexpected error: {other}"),
        }
    }

    #[tokio::test]
    async fn detailed_probe_keeps_error_types_for_error_mapping() {
        let registry = ResolverRegistry::with_resolvers(vec![
            Arc::new(StubResolver::err(
                "a",
                ResolverError::tool_missing("yt-dlp"),
            )),
            Arc::new(StubResolver::err("b", ResolverError::upstream("boom"))),
        ]);
        let failures = registry
            .probe_detailed(
                &ResolverContext::default(),
                &ResolverRequest::default(),
                None,
            )
            .await
            .unwrap_err();
        assert_eq!(failures.len(), 2);
        assert_eq!(failures[0].resolver_id, "a");
        assert_eq!(failures[0].error, ResolverError::tool_missing("yt-dlp"));
        assert_eq!(failures[1].error, ResolverError::upstream("boom"));
    }

    #[tokio::test]
    async fn explicit_unknown_resolver_is_rejected() {
        let registry = ResolverRegistry::new();
        let error = registry
            .probe_with(
                &ResolverContext::default(),
                &ResolverRequest::default(),
                Some("does-not-exist"),
            )
            .await
            .unwrap_err();
        assert!(matches!(error, ResolverError::InvalidRequest(_)));
    }

    struct LiveStub {
        id: &'static str,
        status: LiveStatus,
    }

    #[async_trait]
    impl MediaResolver for LiveStub {
        fn id(&self) -> &'static str {
            self.id
        }

        fn capabilities(&self) -> ResolverCapabilities {
            ResolverCapabilities {
                live: true,
                ..Default::default()
            }
        }

        async fn probe(
            &self,
            _ctx: &ResolverContext,
            _request: &ResolverRequest,
        ) -> Result<ProbeResult, ResolverError> {
            Err(ResolverError::not_applicable())
        }

        async fn check_live(
            &self,
            _ctx: &ResolverContext,
            _request: &ResolverRequest,
        ) -> Result<LiveStatus, ResolverError> {
            Ok(self.status)
        }
    }

    #[tokio::test]
    async fn check_live_skips_resolvers_without_live_capability() {
        let registry = ResolverRegistry::with_resolvers(vec![
            Arc::new(StubResolver::ok("a")),
            Arc::new(LiveStub {
                id: "b",
                status: LiveStatus::Live,
            }),
        ]);
        let status = registry
            .check_live(
                &ResolverContext::default(),
                &ResolverRequest::default(),
                None,
            )
            .await
            .unwrap();
        assert_eq!(status, LiveStatus::Live);
    }

    #[tokio::test]
    async fn check_live_without_capable_resolver_is_unsupported() {
        let registry = ResolverRegistry::with_resolvers(vec![Arc::new(StubResolver::ok("a"))]);
        let error = registry
            .check_live(
                &ResolverContext::default(),
                &ResolverRequest::default(),
                None,
            )
            .await
            .unwrap_err();
        assert!(matches!(
            error,
            ResolverError::Unsupported { feature: "live" }
        ));
    }
}
