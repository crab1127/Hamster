//! Resolver 错误类型。
//!
//! 关键是把「这个 Resolver 不处理该地址」与「处理时失败了」分开：
//! 前者继续走下一条解析链，后者作为最终失败原因返回给调用方。

use thiserror::Error;

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum ResolverError {
    /// 当前 Resolver 不处理这个输入，继续尝试下一个。
    #[error("not applicable")]
    NotApplicable,

    /// 请求本身非法（空 URL、非 http(s)、危险参数等）。
    #[error("请求无效：{0}")]
    InvalidRequest(String),

    /// 依赖的外部工具未安装。
    #[error("缺少工具：{tool}")]
    ToolMissing { tool: String },

    /// Resolver 不支持该能力（如自定义爬虫没有 playlist 接口）。
    #[error("不支持：{feature}")]
    Unsupported { feature: &'static str },

    /// 上游解析失败。
    #[error("{0}")]
    Upstream(String),

    /// 解析超时。
    #[error("解析超时（{secs} 秒）")]
    Timeout { secs: u64 },

    /// 整条解析链都没有结果，携带聚合后的原因。
    #[error("{0}")]
    ChainExhausted(String),
}

impl ResolverError {
    pub fn not_applicable() -> Self {
        Self::NotApplicable
    }

    pub fn is_not_applicable(&self) -> bool {
        matches!(self, Self::NotApplicable)
    }

    pub fn upstream(message: impl Into<String>) -> Self {
        Self::Upstream(message.into())
    }

    pub fn tool_missing(tool: impl Into<String>) -> Self {
        Self::ToolMissing { tool: tool.into() }
    }

    pub fn unsupported(feature: &'static str) -> Self {
        Self::Unsupported { feature }
    }

    pub fn timeout(secs: u64) -> Self {
        Self::Timeout { secs }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_not_applicable_from_real_failure() {
        assert!(ResolverError::not_applicable().is_not_applicable());
        assert!(!ResolverError::upstream("boom").is_not_applicable());
    }

    #[test]
    fn messages_are_user_readable() {
        assert_eq!(
            ResolverError::tool_missing("yt-dlp").to_string(),
            "缺少工具：yt-dlp"
        );
        assert_eq!(
            ResolverError::timeout(30).to_string(),
            "解析超时（30 秒）"
        );
    }
}
