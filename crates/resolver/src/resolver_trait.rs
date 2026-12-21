//! 统一媒体解析器接口。

use async_trait::async_trait;

use crate::{
    error::ResolverError,
    types::{
        LiveStatus, PlaylistEntry, ProbeResult, ResolverCapabilities, ResolverContext,
        ResolverRequest,
    },
};

/// 一个 Resolver 负责理解一类来源，并把它翻译成统一的 `ProbeResult`。
///
/// 阶段 1 只要求实现 `probe`；`list_playlist` / `check_live` 先给默认实现，
/// 供后续订阅与直播模块使用，不实现就是明确报「不支持」。
#[async_trait]
pub trait MediaResolver: Send + Sync {
    fn id(&self) -> &'static str;

    fn capabilities(&self) -> ResolverCapabilities;

    async fn probe(
        &self,
        ctx: &ResolverContext,
        request: &ResolverRequest,
    ) -> Result<ProbeResult, ResolverError>;

    /// 枚举播放列表条目。用 `ResolverRequest` 而非裸 URL，是为了透传订阅保存的 Cookie /
    /// Referer——很多合集页需要登录态才列得全。
    async fn list_playlist(
        &self,
        _ctx: &ResolverContext,
        _request: &ResolverRequest,
    ) -> Result<Vec<PlaylistEntry>, ResolverError> {
        Err(ResolverError::unsupported("playlist"))
    }

    /// 查询直播间当前状态。同样收 `ResolverRequest`，直播间常需登录态 Cookie 才查得准。
    async fn check_live(
        &self,
        _ctx: &ResolverContext,
        _request: &ResolverRequest,
    ) -> Result<LiveStatus, ResolverError> {
        Err(ResolverError::unsupported("live"))
    }
}
