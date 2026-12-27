# 数据模型

权威 SQL：`apps/server/migrations/global/` 与 `apps/server/migrations/library/`。  
基线文件一旦落地**不再改**；变更只新增 `000N_*.sql`。

仓库里若仍有顶层 `migrations/0001_init.sql` 等旧单库脚本，以 `global/` + `library/` 双库迁移为准（见 `apps/server/src/db/migration.rs`）。

## 1. 全局库 `{app_dir}/mediaforge.db`

| 表 | 作用 |
|---|---|
| `libraries` | 库注册表：id、name、root（唯一）、last_opened、created_at |
| `app_settings` | 扁平 KV（如默认采集库 id） |
| `analysis_jobs` | 后台分析队列：thumbnail / hash_full / color / embed / transcribe…；按 `(library_id, asset_id, job_type)` 约束活跃唯一 |
| `download_tasks` | 采集下载队列（engine: `ytdlp` / `aria2`）；完成后可填 `asset_id` |

跨库无 FK：`library_id` / `asset_id` 由应用层解释，库可先卸载。

## 2. 库库 `{library_root}/mediaforge.db`

### 2.1 素材

`assets` 是中心表。要点字段：

- `asset_kind`：`file` / `link` / `text` …
- `storage_mode`：`reference` | `managed`；managed 用 `rel_path`
- `description` / `content`：备注 vs 剪藏正文
- `attachment_of`：剪藏内联配图，浏览面可隐藏
- `thumbnail_*`：单张预览元数据（路径随搬库 rebase）
- `deleted_at`：软删除

唯一性（未删除时）：

- 同一 `fast_hash` 一条
- `file` 同一 `file_path` 一条
- `link` 同一 `source_url` 一条

### 2.2 整理

| 表 | 关系 |
|---|---|
| `tags` + `asset_tags` | 标签字典；素材 M:N |
| `watch_roots` | 物理监控根 |
| `virtual_folder_tree` + `asset_folder_members` | 虚拟树（`content.nodes[]` 扁平 JSON，节点含 `sort_order` 同级序号）；素材 M:N |
| `boards` | 画板；`content` 为 nodes/edges JSON（JSON Canvas 形态，含 `shape` 标注节点与自由端点边；素材以 `asset_id` 引用，允许同素材多实例） |

`copy` / `move` 导入（`mirror_folders`）不复制目录结构到磁盘——托管落点一律是
`assets/{asset_id}/原名`；源目录层级改为**镜像成虚拟夹**（顶层夹名取扫描根，
往下按相对路径逐级 `ensure`），所以在左侧树里看到的是层级一致的文件夹，
但物理路径仍是每素材一个独占目录。

### 2.3 检索附属

| 表 | 说明 |
|---|---|
| `assets_fts` | FTS5（unicode61）：名、路径、标签文本、转写、描述、正文 |
| `asset_embeddings` | 素材向量，主键 `(asset_id, model_id)` |
| `asset_subtitles` | 字幕轨元数据（sidecar 路径）；非 assets |
| `subtitle_segments` + `subtitle_segments_fts` | cue 文本；trigram FTS |
| `subtitle_windows` | 语义检索用的合并窗口 + 向量 |

## 3. 关系示意

```
libraries (global)
    │ 登记
    ▼
{library_root}/library.json + mediaforge.db
    │
    ├── assets ◄── asset_tags ──► tags
    │     │
    │     ├── asset_folder_members ──► virtual_folder_tree.nodes[].id
    │     ├── asset_embeddings
    │     ├── asset_subtitles ──► subtitle_segments
    │     │                         └── subtitle_windows
    │     └── attachment_of ──► assets（主剪藏）
    │
    ├── watch_roots
    └── boards

analysis_jobs / download_tasks (global) ──以 library_id + asset_id 指向──► assets
```

## 4. 时间与 ID

- 时间字段：RFC3339 文本
- 业务主键：UUID v7（字幕片段 / 窗口用自增整数便于 FTS）
