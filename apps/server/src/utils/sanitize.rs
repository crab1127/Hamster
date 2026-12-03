//! 用户输入 → FTS5 查询串。
//!
//! FTS5 的 `MATCH` 把 `"` `*` `(` `)` `:` `-` `^` 以及 `AND`/`OR`/`NOT`/`NEAR` 都当成语法，
//! 直接拼用户输入会 500 甚至 panic。这里的策略是**白名单**：只保留字母/数字/汉字，
//! 其余字符一律变成空格，再把每个词包成 `"词"*` 做前缀匹配。
//!
//! 为什么是前缀匹配：`unicode61` 分词器把一串连续汉字当成**一个** token，
//! “美食视频”只有一个 token，所以搜“美食”只能靠前缀命中。中间词搜不到是已知限制，
//! 升级 trigram 属于 P1（见 DECISIONS D-023）。

/// 查询串最长字符数。超长输入直接截断，防止病态查询拖垮 FTS。
pub const MAX_QUERY_CHARS: usize = 200;

/// FTS5 的布尔运算符，作为独立词出现时丢弃（它们不可能是用户想搜的内容）。
const OPERATORS: [&str; 4] = ["AND", "OR", "NOT", "NEAR"];

/// 返回可直接绑给 `assets_fts MATCH ?` 的字符串；**空串表示不该加 MATCH 条件**
/// （`MATCH ''` 是语法错误，调用方必须跳过）。
pub fn sanitize_fts_query(raw: &str) -> String {
    let truncated = raw.chars().take(MAX_QUERY_CHARS).collect::<String>();

    // 不用 regex：`char::is_alphanumeric` 已经覆盖 ASCII 字母数字与中日韩汉字，
    // 还省掉一个依赖（`\p{Alphanumeric}` 在 Rust regex 里本来也不合法）。
    let mut cleaned = String::with_capacity(truncated.len());
    for ch in truncated.chars() {
        if ch.is_alphanumeric() {
            cleaned.push(ch);
        } else {
            cleaned.push(' ');
        }
    }

    cleaned
        .split_whitespace()
        .filter(|word| !OPERATORS.contains(&word.to_ascii_uppercase().as_str()))
        .map(|word| format!("\"{word}\"*"))
        .collect::<Vec<_>>()
        .join(" AND ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chinese_word_becomes_prefix_phrase() {
        assert_eq!(sanitize_fts_query("美食"), "\"美食\"*");
        assert_eq!(sanitize_fts_query("  美食  "), "\"美食\"*");
    }

    #[test]
    fn multiple_words_are_anded() {
        assert_eq!(sanitize_fts_query("美食 视频"), "\"美食\"* AND \"视频\"*");
        assert_eq!(sanitize_fts_query("cat,dog"), "\"cat\"* AND \"dog\"*");
    }

    #[test]
    fn quotes_and_operators_are_neutralized() {
        // `"` 变空格后拆成两个词，不会闭合前缀引号。
        assert_eq!(sanitize_fts_query("a\"b"), "\"a\"* AND \"b\"*");
        // FTS 语法符号全部失效。
        assert_eq!(sanitize_fts_query("a* OR b"), "\"a\"* AND \"b\"*");
        // `not` 是运算符，同样被丢弃。
        assert_eq!(sanitize_fts_query("(a):b-not"), "\"a\"* AND \"b\"*");
        // 纯运算符没有实际词，返回空串，调用方跳过 MATCH。
        assert_eq!(sanitize_fts_query("AND OR"), "");
        assert_eq!(sanitize_fts_query("and or not near"), "");
    }

    #[test]
    fn symbols_only_yields_empty() {
        assert_eq!(sanitize_fts_query(""), "");
        assert_eq!(sanitize_fts_query("   "), "");
        assert_eq!(sanitize_fts_query("!!!"), "");
        assert_eq!(sanitize_fts_query("\"*()^"), "");
    }

    #[test]
    fn long_input_is_truncated() {
        let raw = "美".repeat(500);
        let sanitized = sanitize_fts_query(&raw);
        // 截断到 200 个字符，前引号 + 后引号 + 星号
        assert_eq!(sanitized.chars().count(), MAX_QUERY_CHARS + 3);
    }
}
