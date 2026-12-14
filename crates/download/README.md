# download

媒体下载引擎（分类 / 选引擎 / CLI 参数 / 命名）。无 DB、无 Axum。

## 引擎矩阵

| 输入 | 引擎 |
|------|------|
| 图片直链 | HTTP（import） |
| 整文件直链 &lt; 10MiB 或无 aria2 | HTTP |
| 整文件直链 ≥ 10MiB 且 aria2 可用 | aria2 |
| 页面链接 | yt-dlp（`-o` 用标题） |
| m3u8 / 分片 / 无扩展名 B 站 CDN | 拒绝直下 → 页面解析 |
| torrent / magnet | 配置预留，默认关 |

## 测试

```bash
cargo test -p download
```
