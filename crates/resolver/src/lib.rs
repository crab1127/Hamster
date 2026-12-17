//! 统一媒体解析协议与内置适配器。
//!
//! 阶段 1 只做「解析层抽象」：不改 HTTP 路由、不改任务表、不改现有页面行为。
//! server 侧下一步只需把 `CollectService::probe` 改成调用 `ResolverRegistry`。

pub mod adapters;
pub mod error;
pub mod registry;
pub mod resolver_trait;
pub mod types;

pub use error::ResolverError;
pub use registry::{ResolverFailure, ResolverRegistry};
pub use resolver_trait::MediaResolver;
pub use types::*;
