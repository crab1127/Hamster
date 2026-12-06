//! 关键词搜索：跑一次 yt-dlp 并把输出解析成结构化结果（迭代 18 / D-061）。

use std::{path::Path, time::Duration};

use model_runtime::{parse_search_json, search_args, Provider, SearchHit};

/// 搜索是同步阻塞用户的，必须有上限。实测 27 条约 22s，这里留到 90s 兜住慢网。
const SEARCH_TIMEOUT: Duration = Duration::from_secs(90);

/// 跑搜索。失败时返回一句可直接展示给用户的话。
pub async fn run(
    ytdlp: &Path,
    provider: Provider,
    keyword: &str,
    limit: u32,
) -> Result<Vec<SearchHit>, String> {
    let args = search_args(provider, keyword, limit);

    let mut command = tokio::process::Command::new(ytdlp);
    command
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let output = match tokio::time::timeout(SEARCH_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Err(format!("启动 yt-dlp 失败: {error}")),
        Err(_) => return Err("搜索超时（90 秒），可换个关键词或减少条数".to_string()),
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let items: Vec<SearchHit> = stdout
        .lines()
        .filter_map(parse_search_json)
        // flat 模式才会出现的空标题；非 flat 下正常不会有
        .filter(|hit| !hit.title.trim().is_empty())
        .take(limit as usize)
        .collect();

    if items.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        // 优先取 yt-dlp 自己给的 ERROR 行，它比我们拼的话准
        let detail = stderr
            .lines()
            .find_map(model_runtime::parse_error_line)
            .unwrap_or_else(|| {
                let tail = stderr.lines().rev().find(|line| !line.trim().is_empty());
                tail.map(str::to_string)
                    .unwrap_or_else(|| "没有搜到结果".to_string())
            });
        return Err(detail);
    }

    Ok(items)
}
