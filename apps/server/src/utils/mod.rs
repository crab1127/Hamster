//! 跨模块通用工具：时间格式、路径处理、搜索串净化。

pub mod path;
pub mod sanitize;

use time::{format_description::well_known::Rfc3339, OffsetDateTime};

/// 数据库里的时间统一为 RFC3339（UTC）字符串，前端只负责展示格式化。
pub fn now_rfc3339() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp_is_rfc3339() {
        let now = now_rfc3339();
        assert!(now.contains('T'), "RFC3339 应包含 T: {now}");
        assert!(
            OffsetDateTime::parse(&now, &Rfc3339).is_ok(),
            "无法解析的时间: {now}"
        );
    }
}
