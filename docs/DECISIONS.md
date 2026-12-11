# 决策记录（ADR）

> 只记录“已经定下、后续不要再翻案”的技术决策，以及被否掉的方案。
> 新决策追加在末尾，编号递增；不要改历史条目的结论（可补充“后续”）。

---

## D-001 契约唯一事实源是 `crates/api-contract`

- **日期**：2026-12-03
- **背景**：主文档曾写 `packages/shared/src/api.ts`，仓库实际以 Rust DTO 为准。
- **决策**：所有跨端 DTO 与路径常量定义在 `crates/api-contract/src/lib.rs`；`apps/web/src/api/types.ts` 手写同名类型同步；`packages/shared` 只放通用工具。
- **后果**：改接口必须同时改两处；换来的是不需要代码生成、不会出现双源漂移。
- **被否**：把 DTO 放 `packages/shared` 再从 TS 生成 Rust（多一步构建，且 serde 细节难对齐）。

## D-002 素材模块固定落在 `apps/server/src/assets/`

- **日期**：2026-12-03
- **背景**：模板手册写 `features/<name>.rs`，主文档写 `assets/`。
- **决策**：素材域用 `assets/`（`scanner/hash/thumbnail/analysis/search/collection`）；`features/` 保留给其他业务域。
- **后果**：与主文档目录图一致；手册中“业务变复杂抽到 features”不适用于素材。

## D-003 FTS5 用普通虚表，不用 `content=''`

- **日期**：2026-12-03
- **背景**：contentless 表不支持 `DELETE`/`UPDATE`，`reindex_asset` 会直接报错。
- **决策**：建普通 FTS5 表，`asset_id UNINDEXED`，按 `asset_id` 删除后重插。
- **后果**：写入量略增；换来 reindex 逻辑简单可靠。
- **后续**：素材量 > 10 万时考虑复用 `assets.rowid` 作为 FTS `rowid`，避免按 `asset_id` 全表扫。

## D-004 只用运行时 `query` / `query_as`，不用 `query!` 宏

- **日期**：2026-12-03
- **决策**：禁止编译期检查宏，全部运行时绑定；排序字段走白名单。
- **后果**：没有 `DATABASE_URL` 也能编译，CI 不需要 `sqlx prepare`；代价是 SQL 错误在运行时才暴露，靠集成测试兜底。

## D-005 扫描去重：路径优先，再 `fast_hash`

- **日期**：2026-12-03
- **决策**：
  1. 同路径且 hash 变化 → 更新原记录、清 `full_hash`、重建缩略图。
  2. 新路径但 hash 命中 → 视为移动/重命名，更新 `file_path`，不新增。
  3. 都未命中 → 插入。
- **后果**：同内容多副本只保留一条；需要多副本时加 `asset_locations` 表。
- **被否**：先按 hash 查再按路径更新（文件内容变化时会误判为移动，产生幽灵记录）。

## D-006 SQLite 用 WAL + 单写入口

- **日期**：2026-12-03
- **决策**：`journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5s`、`foreign_keys=ON`；所有写操作经过 `Db::write()`（`Semaphore(1)`）。
- **后果**：读并发不受影响，写串行；批量任务不会互相 `database is locked`。
- **被否**：多连接直接写 + 重试（在扫描 + worker 并发时抖动明显）。

## D-007 阶段验收以 API 为准，UI 集中在迭代 07

- **日期**：2026-12-03
- **背景**：主文档阶段 B 写“前端能看到缩略图列表”，但前端排在阶段 E，验收会卡住。
- **决策**：B/C/D 的验收全部用 curl + 响应体；界面在 07 统一做。
- **后果**：后端可以独立推进；UI 联调风险集中在一轮，需要预留时间。

## D-008 音频波形在迭代 02 实现

- **日期**：2026-12-03
- **背景**：主文档阶段 D 列了“音频波形图生成”，但它属于缩略图矩阵。
- **决策**：02 的 `thumbnail.rs` 一次做完图片/视频/音频；04 只做回归验证。
- **后果**：02 工作量略增；避免缩略图模块分两次改。

## D-009 迭代文档定义新增接口，主文档不回填

- **日期**：2026-12-03
- **背景**：批量操作、重复检测、监控目录在原第 4 节没有；如果两边都写会漂移。
- **决策**：
  - 契约以 `api-contract` 代码为准；
  - 新接口在对应迭代文档第 3 节描述；
  - 主文档第 4 节保持 v2.1 基线，不逐条追加。
- **后果**：查接口先看代码与迭代文档，不要只看主文档。

## D-010 D 阶段拆成 D1 / D2

- **日期**：2026-12-03
- **决策**：D1 = 颜色 + 批量 + 重复；D2 = 文件夹监控。
- **理由**：监控涉及事件循环、去抖、生命周期，与批量/颜色无耦合，混在一轮会让验收面过大。
- **后果**：05 可在 02 之后独立启动，不必等 04。

## D-011 视频抽帧先出 PNG，再由 `image` 转 WebP

- **日期**：2026-12-03
- **背景**：ffmpeg 是否带 libwebp 取决于构建，直接输出 `.webp` 在部分环境失败。
- **决策**：ffmpeg 只负责抽帧到临时 PNG，统一由 `image` crate 编码 WebP。
- **后果**：多一次磁盘写；换来跨平台稳定。

## D-012 扫描进度存内存，任务队列持久化

- **日期**：2026-12-03
- **决策**：`ScanRegistry` 放 `AppState`，进程重启后扫描状态丢失；`analysis_jobs` 落库并可续跑。
- **后果**：重启后前端看到的扫描进度消失，需要重新发起；未完成的缩略图/哈希任务会自动继续。

## D-013 前端虚拟滚动用 `@tanstack/react-virtual`

- **日期**：2026-12-03
- **决策**：只引这一个新依赖，配合 `useInfiniteQuery`；不引表格/虚拟列表组件库。
- **后果**：网格列数需按容器宽度自算，行高固定；换来包体小、可控。

---

## D-014 本地优先阶段 CORS 保持 `*`

- **日期**：2026-12-03
- **背景**：迭代 01 文档原计划把默认来源收紧到 Tauri + 本地 Vite。
- **决策**：暂不收紧，默认仍为 `["*"]`；`HDM_SERVER_CORS_ORIGIN` 可显式配置白名单。
- **理由**：当前只监听 `127.0.0.1`，主要服务本机桌面壳与开发页面；过早收紧会增加联调成本。
- **后果**：服务对任意网页来源开放。远程部署或监听非回环地址前必须改为白名单（记入待办）。

## D-015 删除 `/api/echo`

- **日期**：2026-12-03
- **决策**：移除 `ECHO_PATH`、`EchoRequest/EchoResponse`、服务端路由、前端 `api.echo` 与首页演示。
- **理由**：迭代 01 起有真实业务路由，echo 只用于模板冒烟；保留会与“只暴露业务接口”的目标冲突。
- **后果**：冒烟改用 `/api/health`；如后续需要调试端点，另建明确的 dev-only 路由。

## D-016 `Db::write` 使用 owned pool future

- **日期**：2026-12-03
- **背景**：`FnOnce(&SqlitePool) -> Fut` 无法表达“返回的 future 借用入参”，会触发 HRTB 限制；`Box::pin` 又会引入装箱与 `'static` 约束。
- **决策**：闭包接收 `SqlitePool` 的克隆（`Arc` 包装，开销极小），返回拥有所有权的 future：

```rust
pub async fn write<F, Fut, T>(&self, f: F) -> anyhow::Result<T>
where
    F: FnOnce(SqlitePool) -> Fut,
    Fut: Future<Output = anyhow::Result<T>> + Send,
    T: Send;
```

- **后果**：调用方写 `db.write(|pool| async move { ... }).await`；**不可重入**，事务在同一闭包内 `pool.begin()`。

## D-017 DTO 数值对齐 SQLite，可选字段省略 null

- **日期**：2026-12-03
- **决策**：
  - 维度/状态用 `i32`，大小/时长/分页用 `i64`，与 SQLite INTEGER 一致，避免 `u64 as i64` 的反复转换；
  - `Option` 字段 `skip_serializing_if = "Option::is_none"`，TS 用 `?:`，不输出 `null`。
- **后果**：与主文档第 4 节的 `| null` 写法不同，以基线与 `api-contract` 代码为准。

## D-018 同 hash 不同路径：原路径还在就是副本，原路径消失才算移动

- **日期**：2026-12-03
- **背景**：扫描去重若只按 `fast_hash` 判定，用户“复制一份”会把原记录的 `file_path` 改写成副本路径，原图从库里消失。
- **决策**：进入 `move_file` 前先看已存在记录的 `file_path` 是否仍在磁盘上：
  - 仍在 → `ProcessOutcome::Duplicate`，跳过当前文件，不改原记录；
  - 已不在 → 更新 `file_path/file_name/extension`，视为移动/重命名。
- **后果**：多副本只在库里保留**最先扫描到的那条路径**（目录遍历顺序），其余副本不入库；`skipped/duplicates` 分开计数便于前端提示。真正的多副本支持见 T-03。

## D-019 缩略图落盘约定：`{data_dir}/thumbnails/{asset_id}_{size}.webp`

- **日期**：2026-12-03
- **决策**：三档固定文件名、全部 WebP；视频/音频先用 ffmpeg 出 PNG 再由 `image` 压 WebP，不依赖 ffmpeg 的 libwebp。
- **理由**：文件名可推导 → 幂等判断只看「文件存在且非空」；避免 ffmpeg 编译时缺 `--enable-libwebp` 导致环境差异。
- **后果**：`thumbnails` 表仍记 `file_path`，读接口只信表；内容更新时先删 DB 行与磁盘文件再重建（否则会复用旧图）。

## D-020 可重试失败降优先级而非 sleep

- **日期**：2026-12-03
- **决策**：`handle_failure` 对可重试错误执行 `attempts+1`、`state=pending`、`priority-1`；达到 `max_attempts` 落 `failed`。不可恢复错误（ffmpeg 缺失、源文件不存在、格式不支持、未知 job 类型）直接终态。
- **理由**：全局 sleep 会拖慢正常任务；降优先级让同素材其他任务先跑，队列空时自然重试。
- **后果**：失败任务在 `analysis_jobs` 里可见且带 `error_message`，不会无限自旋。

## D-021 进程重启把残留 `running` 计为一次尝试

- **日期**：2026-12-03
- **决策**：`recover_stale_jobs` 在 `start()` 里、worker 启动之前执行：`attempts+1`，未达上限回 `pending`，达到上限落 `failed`，并清 `started_at`。
- **理由**：某任务每次执行都把进程带崩时，若不计数会无限重启；同时 `error_message` 用 `COALESCE` 保留首次失败原因。
- **后果**：被杀那次算一次尝试，最坏情况下任务少一次重试机会。

## D-022 查询参数解析失败也走统一错误体

- **日期**：2026-12-03
- **背景**：axum 的 `Query<T>` / `Json<T>` 拒绝默认返回纯文本 400/422，与前端统一解析 `ErrorResponse` 的约定不一致。
- **决策**：handler 用 `Result<Query<T>, QueryRejection>` / `Result<Json<T>, JsonRejection>` 接收，映射为 `ApiError::InvalidFilter` / `ApiError::InvalidRequest(body_text)`。
- **后果**：非法 `size`、非法 `sort`、坏 JSON 都返回 `{"error":{"code":...}}`；新增查询参数时不要直接用 `Query<T>`。

## D-023 迭代 02 不填视频/音频的 `width/height/duration_ms`

- **日期**：2026-12-03
- **决策**：本轮只用 `assets.width/height` 记录图片尺寸；视频/音频留空，未接 ffprobe。
- **后果**：按 `duration_ms` 排序时视频/音频排在空值一侧；需要时长展示或排序时，在迭代 04 接入 ffprobe 后回填。

## D-024 标签接口约定：201 创建、整单 404、`INVALID_TAG_NAME`

- **日期**：2026-12-03
- **决策**：
  - `POST /api/tags` 返回 **201** + `TagDTO`（其它写接口仍按 REST 语义：PATCH 200、DELETE 204、打标 204）；
  - 标签名 `trim` 后判空、上限 64 字符；颜色只接受 `#rrggbb`（存小写），非法统一 400 `INVALID_TAG_NAME`；
  - 打标请求里任一 `tag_id` 不存在 → **整单 404 `TAG_NOT_FOUND`**，不做部分成功；
  - `PATCH` 两个字段都没传（或都是空串）→ 400 `INVALID_FILTER`，避免无意义的写。
- **理由**：整单失败让前端只需处理一种结果，不会出现"部分标签打上了"的中间态；标签名与颜色的错误对用户是可修正输入，用独立错误码比 `INVALID_FILTER` 更利于提示。
- **后果**：`INVALID_TAG_NAME` 已登记到基线错误码表与主文档附录 D；重名仍靠 `tags.name` 唯一索引兜底，大小写敏感（英文 `Food` 与 `food` 视为两个标签，见 T-06）。

## D-025 FTS 查询净化：字符白名单 + 丢弃布尔运算符，不用 regex

- **日期**：2026-12-03
- **背景**：FTS5 的 `MATCH` 把 `"` `*` `(` `)` `:` `-` `^` 与 `AND`/`OR`/`NOT`/`NEAR` 都当语法，直接拼用户输入会 500 甚至 panic。
- **决策**：`utils::sanitize::sanitize_fts_query` 逐字符白名单（`char::is_alphanumeric()` 保留字母/数字/汉字，其余变空格），按空白切词后每词包成 `"词"*`（前缀匹配），用 ` AND ` 连接；`AND/OR/NOT/NEAR` 作为独立词直接丢弃；输入截断 200 字符；**净化后为空串时调用方必须跳过 MATCH**（`MATCH ''` 是语法错误）。
- **理由**：`\p{Alphanumeric}` 不是合法的 Rust regex 属性（写 `\p{L}\p{Nd}` 才行），而逐字符过滤本来就够用，还省掉 `regex` 依赖。
- **后果**：搜纯运算符（如 `AND OR`）等价于“不带关键词”；搜 `and` 这类单词命中不到同名文件——已知且可接受。

## D-026 FTS 维护集中在 `Db::write` 闭包内，`reindex` 不跨锁调用

- **日期**：2026-12-03
- **决策**：索引维护函数提供两种形态：`*_in(pool)` 供写闭包内调用，`reindex_asset(db)` / `reindex_all(db)` 供独立场景调用。触发点全部内联在原有写事务里：素材入库 / 同路径内容变化 / 移动重命名 / 合并软删（摘行）/ 打标 / 移除标签 / 标签改名（该标签下全部素材）/ 删标签（先取素材 id 再删）/ 软删素材（摘行）。
- **理由**：`Db::write` 用 `Semaphore(1)` 串行化且**不可重入**，在写闭包里再调 `reindex_asset` 会永久阻塞；把索引与业务写在同一个闭包里还能保证“失败一起回滚”的直觉。
- **后果**：新增写路径时必须自己补 `reindex_*_in`，否则会出现“库里有、搜不到”。启动时 `ensure_fts_backfill` 兜底：`assets_fts` 为空且 `assets` 非空就整库重建（迭代 02 的旧库靠它补齐）。
- **待办**：按 `asset_id` 删 FTS 行是全表扫，量级上来后改用 `assets.rowid` 作 FTS `rowid`（见 T-07）。

## D-027 `/api/search` 的校验边界：排序宽松、条件严格

- **日期**：2026-12-03
- **决策**：
  - `sort` / `order` 用宽松反序列化（未知值 → `None` → 回落 `created_at desc`），**不报错**；前端切排序不该整页失败。
  - 其余条件严格 400 `INVALID_FILTER`：`min_* > max_*`、`page <= 0`、`page_size <= 0`、`usage_status ∉ {0,1,2}`、`color_dominant` 非 `#hex` 前缀。
  - `page_size` 上限 200（超出截断而非报错），默认 50。
  - `POST /api/search` 手动读 `Bytes`：空 body 与 `{}` 都等价于“全部未删除素材”。
- **理由**：排序是展示偏好，条件筛选是数据语义，二者对错误输入的容忍度不同。
- **后果**：`SearchRequest` 的 `sort/order` 字段带 `deserialize_with`，序列化形状不变（前端 `types.ts` 无需改动）。

## D-028 素材软删语义与删文件安全

- **日期**：2026-12-03
- **决策**：`DELETE /api/assets/{id}?delete_file=false` 默认只写 `deleted_at`，同时：摘掉 `assets_fts` 行、删 `thumbnails` 行与磁盘缩略图、删除该素材 `pending`/`running` 的分析任务。`delete_file=true` 才删源文件，且必须通过 `utils::path::is_deletable_file`（绝对路径 + 普通文件 + 非符号链接），失败只 `warn!`，接口仍 204。重复删除幂等 204；从来不存在 → 404。
- **理由**：软删后 FTS 若还留着行，`MATCH` 会先命中再被 `deleted_at IS NULL` 过滤，纯属浪费；排队任务留着会给已删素材生成缩略图。删源文件是不可逆动作，把判断收在一个函数里便于审。
- **后果**：因为路径唯一索引带 `WHERE deleted_at IS NULL`，同一文件重新扫描会以**新 id** 重新入库（缩略图重建、标签不继承）。

## D-029 智能集合只存条件，不存结果

- **日期**：2026-12-03
- **决策**：`smart_collections.filter_json` 存 `FilterCondition` 的**规范化 JSON**（反序列化再序列化、省略 `None` 字段）；读取时走 `FilterCondition → SearchRequest → execute_search`，分页与排序由请求参数决定。创建/更新时就跑一次 `SearchFilter::from_request`，坏条件当场 400。
- **理由**：存结果就要处理失效与重建；存条件则新素材、打标、软删自动生效，不需要任何“刷新集合”。
- **后果**：集合求值的开销等于一次搜索（两次查询）；`color_dominant` 条件当前恒空，迭代 04 颜色提取后自动生效。

## D-030 颜色提取：先采样再量化，主色必须是调色板首位

- **日期**：2026-12-03
- **决策**：`assets/color.rs` 把图缩到 64×64 再统计；每通道取高 4 bit 做桶 key，桶内累计 RGB 和与像素数，用**桶内均值**生成 `#rrggbb`；Top 5 桶去重后作为调色板，`color_palette[0]` 恒等于 `color_dominant`。全透明图忽略 alpha 再统计一次，绝不返回空。
- **理由**：4K 图逐像素统计会让单任务从 50ms 变数秒；只取量化后的桶中心会把纯红算成 `#f00000`，用均值可还原真实颜色；调色板首位与主色一致，前端不用再判断两套数据谁更权威。
- **后果**：`AssetDTO` 增加 `color_palette: Vec<String>`（空数组时不序列化）。调色板在库里仍是 JSON 字符串，读取时解析，脏数据只告警并退化成空数组。

## D-031 颜色任务只对图片入队，内容替换时清空颜色

- **日期**：2026-12-03
- **决策**：`enqueue_default_jobs` 只在扩展名属于 `color::SUPPORTED_EXTENSIONS` 时入 `color` 任务；`JOB_COLOR` 的 handler 对非图片仍返回 `Ok({"skipped":"not_image"})`（双保险，避免历史队列里的脏任务被重试）。扫描器判断“同路径内容变化”时同时把 `color_dominant` / `color_palette` 置 NULL，让新任务重算。
- **理由**：视频/音频进队列只会被 worker 立刻跳过，白占调度名额；内容变了颜色必然变，不清空就会出现“视频显示上一版主色”这种脏数据。
- **后果**：`color` 任务优先级 3（低于 thumbnail 10 / hash_full 5），保证首屏缩略图先出。

## D-032 颜色存量回填：启动最多 1000 条，且不重复失败

- **日期**：2026-12-03
- **决策**：启动时 `enqueue_color_backfill(db, 1000)` 给 `color_dominant IS NULL` 的图片补任务；筛选条件额外带 `NOT EXISTS (SELECT 1 FROM analysis_jobs WHERE asset_id = a.id AND job_type = 'color')`。
- **理由**：老库可能有几万条素材，一次全塞进队列会把启动后的 worker 堵死；坏图失败后如果每次启动都重新入队，会变成永久噪声。
- **后果**：超过 1000 条的存量需要多次重启才能补完（本地工具可接受）；坏图不会自动重试，需要手动清 `analysis_jobs` 里的失败行。

## D-033 批量操作：单事务 + 上限 500 + 提交后统一 reindex

- **日期**：2026-12-03
- **决策**：`POST /api/assets/batch` 在**一个** `Db::write` 闭包里的单个事务内完成全部写入，事务提交后再调 `search::reindex_assets_in` 一次性重建受影响素材的 FTS 行。`asset_ids` 去重后为空或 > 500 → 400；`affected` 口径：打标/移标按 `asset_tags` 关系行数，改状态/软删按素材数；`skipped` 是请求里不存在或已软删的 id 数。删文件在事务外、`spawn_blocking` 里做，失败只 warn。
- **理由**：批量操作要么全成要么全不动；逐条 reindex 会产生 N 次 FTS 写；把 FTS 写放进事务里会和写锁互相等。文件删除是不可逆动作，绝不能因为数据库回滚而被“撤回一半”。
- **后果**：`add_tags` 幂等（第二次 `affected=0`）；标签存在性在事务外先查（写闭包只能返回 `anyhow::Error`，带不出 404），并发删标签的窗口在这个单用户工具里可忽略。

## D-034 重复检测只看 `full_hash`，正常扫描下通常为空

- **日期**：2026-12-03
- **决策**：`GET /api/assets/duplicates` 以 `full_hash` 分组（`HAVING COUNT(*) > 1`），单组最多返回 10 条，`wasted_bytes = Σ (count-1) × 平均 file_size`；只读，不做自动合并。
- **理由**：`fast_hash` 只读头尾，碰撞（头尾相同中间不同）会产生假重复，必须用 `full_hash` 定案；清理动作涉及删文件，必须由用户通过批量删除显式触发。
- **后果**：由于扫描入库时已按 `fast_hash` 拦掉副本（D-018），**正常库的重复列表通常是空的**；它真正的作用是兜住历史数据、手工导入、以及唯一索引被绕过的场景。验收时用直接写库造的同 `full_hash` 记录证明分组逻辑。

## D-035 监控去抖：2s 静默 + 5s 强制 flush，单 consumer 串行

- **日期**：2026-12-03
- **决策**：`assets/watcher.rs` 用 `HashMap<PathBuf, Pending>` 按路径聚合事件。最后一次事件后静默 2s 才处理；同一路径从首个事件起最多等 5s 强制处理；`take_due` 一次取走一批，处理串行，同一路径不会被并发入库。
- **理由**：一次保存（尤其是编辑器/浏览器下载）会连发多个 Create/Modify；不聚合就会对同一文件反复算 `fast_hash`、反复入队。只做静默窗口不做上限，持续写入的文件（日志、正在录制的视频）会永远等不到 2s 静默、永远不入库。
- **后果**：正常文件从落盘到可搜到约 2~3s（验收标准 5s）；持续变化的文件每 5s 尝试一次，稳定性检查不通过就放回队列，最多 60 轮后放弃并告警。

## D-036 监控只支持本地盘，网络盘不承诺

- **日期**：2026-12-03
- **决策**：用 `notify::recommended_watcher` 的原生后端（Windows `ReadDirectoryChangesW`、macOS FSEvents、Linux inotify），**不**加 `notify-debouncer-full`，也不做轮询降级。文档明确网络盘/SMB/WebDAV 不在支持范围。
- **理由**：网络盘的事件语义各平台不一致（丢事件、延迟数十秒、路径大小写不统一），要兜住只能开轮询，代价是全盘重扫；本地工具的用户主战场是本地磁盘，先不做。
- **后果**：网络盘上的目录即使加进 `watch_roots` 也可能不触发；删事件丢失时需要手动重扫。对账（定时对比磁盘与库）记为待办 T-10。

## D-037 增删判定看“处理时文件还在不在”，不看事件类型

- **日期**：2026-12-03
- **决策**：事件只用于唤醒；`handle_path` 里 `metadata` 成功就是新增/更新（交给 `scanner::process_file` 判 Inserted/Updated/Unchanged），`ErrorKind::NotFound` 才是删除。事件类型只过滤掉 `Access` 与 `Modify(Metadata)`。
- **理由**：重命名的表示在不同平台/后端是 `Remove(old)+Create(new)`、`Modify(Name)`、甚至只有 `Create`；按事件类型分派要写一堆平台分支。以文件系统现状为准，任何顺序都能收敛到正确结果，`Remove+Create` 的快速覆盖也不会误会成“先删后加”。
- **后果**：删除只在 `NotFound` 时发生，权限错误、瞬时 IO 错误不会误删记录；`Remove` 事件对应的路径如果又被创建，会被当作更新处理。

## D-038 稳定性检查：500ms 两次快照，不稳定就回队列

- **日期**：2026-12-03
- **决策**：处理前比较间隔 500ms 的两次 `metadata`（`len` + `modified`），一致才入库。不一致就 `Debouncer::retry` 放回队列（重新计静默窗口），累计 60 次（约 2 分钟）放弃并 warn。
- **理由**：复制 200MB 文件会先 Create 再持续 Modify，不检查就会把半截文件入库，`fast_hash` 错了之后也不会自愈（同一路径再触发时才重算）。用 `len + modified` 而不是只比 `len`，能挡住“大小碰巧相同但还在写”的情况。
- **后果**：大文件入库会晚 2~3s（多一次 500ms 采样）；验收时 20MB 分块写入（每块 1MB、间隔 0.3s）全过程库中无记录，写完约 2s 后才出现。

## D-039 监控删除复用软删，`delete_file` 语义不适用

- **日期**：2026-12-03
- **决策**：新增 `db::soft_delete_by_path(db, file_path) -> Option<asset_id>`，与单条 `DELETE /api/assets/{id}` 共用 `soft_delete_row`（`deleted_at` + 摘 FTS + 删缩略图行/文件 + 撤回 pending/running 任务）。监控路径只走这个函数，永远不删源文件。
- **理由**：磁盘上的文件已经没了，“删源文件”无从谈起；但缩略图、FTS 行、队列任务必须一起清，否则会留下搜得到、点不开的僵尸记录。
- **后果**：删除事件是幂等的（同一路径重复删除返回 `None`，不报错）；`assets` 行保留用于审计，重扫同一路径会以新 id 重新入库。

## D-040 托盘“添加素材”只发事件，不直接弹对话框

- **日期**：2026-12-03
- **决策**：托盘菜单项 `添加素材` 只做两件事：`show + set_focus` 主窗口，然后 `emit("tray://add-assets")`；真正的 `pick_assets` 由前端收到事件后发起。事件名常量在 Rust `commands::TRAY_ADD_ASSETS_EVENT`，前端 `lib/desktop.ts` 保持同名镜像。
- **理由**：对话框的调用方需要知道“选完之后干什么”（发扫描请求、刷新列表、提示进度），这些都是前端状态。如果托盘回调直接弹框，就得在 Rust 里再实现一遍扫描调用与结果展示，等于把业务搬进壳。发事件让两条入口（按钮 / 托盘）复用同一条前端流程。
- **后果**：托盘点击到弹框之间多一次 IPC 往返（毫秒级）；事件必须在主窗口加载完成后才能被收到，应用刚启动的极短窗口期内点托盘不会响应。

## D-041 扫描进度用 1s 轮询，不用 SSE

- **日期**：2026-12-03
- **决策**：`useScan` 每 1s 拉一次 `GET /api/assets/scan/{id}/status`，`done/failed/cancelled` 立即停止；完成时 `invalidateQueries(["assets"])` 并（桌面端）发系统通知。SSE 只承载 `asset://created|updated|deleted` 与 `watch://changed`。
- **理由**：扫描进度是**单任务、会结束、频率高**的状态，走 SSE 要处理断线重连、事件乱序、最后一帧丢失；轮询实现 20 行、失败可自愈、终态判定简单。列表变化是**多源、长期**的，才值得用 SSE。
- **后果**：进度最多滞后 1s；一次扫描多产生几十个 GET（本地服务，可忽略）。若将来支持并行多扫描，仍可复用同一轮询器。

## D-042 删除 `fetch:everything` script，ffmpeg 分发回归 T-02

- **日期**：2026-12-03
- **决策**：删掉根 `package.json` 与 `apps/desktop/package.json` 里的 `fetch:everything`（目标脚本 `apps/desktop/scripts/fetch-everything.ps1` 从未存在）；`bundle.resources` 也不加 `sidecars/*`。
- **理由**：留着一个必然失败的 npm script 比没有更糟——打包脚本调它会在最后一步炸掉，且报错指向“文件不存在”，容易误判成打包配置问题。加不存在的 `resources` 会让 `tauri build` 直接失败。
- **后果**：ffmpeg 仍走 PATH（开发期可用）。发布前必须先按 T-02 定方案（内置 sidecar 或首启下载），再补脚本与 `resources`。

## D-043 网格用原生 overflow + 固定行高虚拟化，不用 base-ui ScrollArea

- **日期**：2026-12-03
- **决策**：素材网格的滚动容器是普通 `div.overflow-y-auto`，用 `ResizeObserver` 监听宽度算列数（`MIN_CARD_WIDTH=180`），`@tanstack/react-virtual` 按**行**虚拟化，`estimateSize` 固定为 `CARD_HEIGHT(190) + CARD_GAP(12)`；卡片内部图片区固定 132px、文件名固定 2 行。侧栏也没有用 `@hdm/ui/sidebar`，直接写 `aside` + `button` 列表。
- **理由**：`useVirtualizer` 需要拿**真实滚动元素**做 `getScrollElement`；base-ui 的 `ScrollArea` 把滚动放在内部 Viewport 上，拿引用要穿透组件实现，升级组件就会坏。`sidebar` 那套是为可折叠 + 移动端抽屉设计的，本项目固定两栏、不需要折叠，引入反而多一层状态。固定行高是虚拟化的前提：高度随内容变会抖动。
- **后果**：列数由容器宽度算，`p-4` 的内边距要从宽度里减掉（否则最后一列被挤出去）；卡片高度写死 190，改版式要同步改 `CARD_HEIGHT`。滚动容器必须**始终挂载**——早期写成加载态提前 `return`，`ResizeObserver` 只在挂载时绑一次，结果宽度永远是 0、退化成单列。

## D-044 筛选状态以 URL 为唯一事实源，写入用 replaceState

- **日期**：2026-12-03
- **决策**：搜索词、类型、区间、状态、来源、标签、颜色、排序、当前视图全部编码进 URL query（`q` / `type` / `minw` / `mind` / `mins` / `status` / `src` / `tag` / `color` / `sort` / `order` / `view`），由 `features/search/filters.ts` 的 `readUrlState` / `writeUrlState` 双向转换。写回用 `history.replaceState`，只在进入页面时读一次，并监听 `popstate`。同时修掉 `appRouter` 的默认页重定向：`<Navigate to="/index">` 会丢掉 query，改成保留 `search`/`hash` 的 `RedirectKeepingSearch`。
- **理由**：刷新不丢筛选是硬需求，而“把状态存进 URL”顺带解决了分享链接、前进后退、调试复现三个问题，比引入状态库或 context 便宜。用 `pushState` 会把每一次按键都变成一条历史，后退键行为会变得莫名其妙。
- **后果**：筛选条件只用字符串存（数字字段不转 number），避免输入中途出现 `NaN`；“清空全部”与“重置”是两件事——前者连搜索词一起清，后者只清面板字段。带上 query 的深链接要求静态托管支持 SPA 回落（`/index?x=1` 必须回 `/index.html`），验收脚本因此换成了带 fallback 的静态服务器。

## D-045 智能集合复用搜索接口，不调集合素材接口

- **日期**：2026-12-03
- **决策**：点侧栏集合时，把 `collection.filter` 回填进筛选面板，数据仍走 `POST /api/search`；`/api/collections/{id}/assets` 前端不再调用。集合的“保存当前筛选”、重命名、删除走 `/api/collections` CRUD。
- **理由**：集合本质就是“存下来的条件”，回填后用户能在集合里继续加条件（“宽图里再筛标签”），这是最自然的预期；走集合接口则无法二次筛选。另外回填让 URL 自带全部条件，刷新与分享都能还原同一屏。
- **后果**：集合接口的 `total` 用不上了，集合项因此不显示计数（要做就得额外请求，或等服务端支持“条件 + 分页”合并）。改动任何筛选条件都会退出集合视图回到“全部素材”——条件已不是那个集合，保留高亮会误导。

## D-046 素材库改为 `_layout.tsx` + 每个菜单一个独立路由

- **日期**：2026-12-03
- **决策**：素材库不再是一个 `/index` 页面内切换 view，而是 `pages/library/_layout.tsx`（两栏壳）+ 四个页面：`/library/index`（全部素材）、`/library/unused`、`/library/used`、`/library/collections/:id`。侧栏用 `NavLink`，视图状态就是路由路径；`/index` 保留为兼容跳转（带 query），`defaultPage.index` 指向 `/library/index`。
- **理由**：视图一旦进了 URL 的 query（`?view=unused`），它就同时承担“筛选条件”和“导航位置”两个职责，改条件要不要清 view、切视图要不要清条件，两边互相打补丁（D-045 就是补丁）。拆成路由之后，“在哪”由 pathname 决定，“筛什么”由 search 决定，互不干扰，也顺带拿到前进后退、深链分享、侧栏高亮三件事。
- **后果**：布局由路由生成器负责挂载，多了一层“找祖先布局”的规则（D-049）；`/index` 和 `/` 变成重定向入口，会多一跳（query 保留）。切换视图会重置筛选条件（`NavLink` 的 `to` 不带 search）——这是刻意的：切到“未使用”还带着上次的搜索词更容易让人困惑。

## D-047 集合条件与附加条件叠加，取代 D-045 的“退出集合”

- **日期**：2026-12-03
- **决策**：进集合页时，面板里编辑的是 **URL 附加条件**，最终查询条件是 `mergeFilter(集合条件, 附加条件)`——附加条件里非空的字段覆盖集合定义。页面顶部固定一行“集合条件：<集合名>”，说明下方条件只在本集合内生效、不会改集合本身。
- **理由**：D-045 的做法是“点集合 = 把条件回填进面板，改了条件就退出集合”。回填之后用户分不清哪个条件是集合自带的、哪个是自己加的，而且一改搜索词就跳回全部素材，很跳。叠加模型的边界清楚：集合给的是下限，附加条件做二次筛选，清空输入框就退回集合定义，不会出现“清不掉集合条件”的状态。
- **后果**：`mergeFilter` 只认非空值，所以“把某字段显式清空”等于“不叠加”，语义上无法表达“把集合的宽≥200 改成不限制”（要做只能在侧栏改集合，本轮没做）。`/api/collections/{id}/assets` 仍然不使用，集合计数继续空缺。

## D-048 详情抽屉的状态放组件，不放 URL

- **日期**：2026-12-03
- **决策**：`AssetDetailDrawer` 的开关与当前素材由 `LibraryView` 的 `useState` 持有，不写进 URL；←/→ 直接改这个 state。
- **理由**：翻看素材是高频、短时的浏览行为，每点一张就往 URL 里写一次会把“筛选条件”这个事实源搅浑，也会让后退键变成“上一张”。筛选状态必须可分享，单张详情不是。
- **后果**：刷新页面会关掉抽屉；想分享某一张只能复制文件路径。真需要深链时再加 `?a=<id>`，与筛选参数并行即可。

## D-049 路由生成器挂“最近祖先布局”，并跳过动态默认页

- **日期**：2026-12-03
- **决策**：`routeGenerator` 不再只认直接父目录的 `_layout.tsx`：页面向下找最近的祖先布局，子路径相对化（`/library/collections/:id` → `collections/:id`）；布局之间按同样规则嵌套。生成 layout 的默认页重定向时，跳过含 `:` 或 `*` 的子路由。
- **理由**：按目录一对一挂载时，`library/collections/[id].tsx` 要么挂不上（中间没有 `collections/_layout.tsx`），要么得复制一份两栏壳，切换页面时整块重挂。最近祖先规则让“一层壳覆盖整棵子树”，页面目录也不用为了布局而加空壳文件。跳过动态默认页是必须的：否则访问 `/library/collections` 会被重定向到字面量 `/library/collections/:id`。
- **后果**：嵌套路由的子 path 必须不带前导 `/`，`toChildPath` 负责剥掉；`index` 重定向目标要拼回绝对路径。没有布局的页面（403/404/login）行为完全不变。

---

## D-050 按筛选全选先取 id，不扩批量契约

- **日期**：2026-12-04
- **决策**：迭代 08 的“选择全部筛选结果”新增 `POST /api/search/ids`，复用 `SearchFilter` 的同一套 WHERE 条件，只返回命中的 `asset_id` 列表；前端仍按 500 一批调用现有 `POST /api/assets/batch`，不把 `BatchRequest` 改成接受筛选条件。
- **理由**：`GET /api/assets` / `POST /api/search` 返回完整 `AssetDTO`，为了多选把几千条素材详情拉进浏览器既慢又浪费；而让 `batch` 直接吃筛选条件会把“查询范围”和“写操作”绑进一个长事务，违背 D-033 的单批上限与提交后统一 reindex。只取 id 能复用已经验证过的筛选语义，也不会改变批量事务边界。
- **后果**：多一次轻量接口与一份 DTO 镜像要维护；全选结果的 id 集合仍由前端持有，超大库会有内存与请求条数成本。若以后出现“服务端按条件批量”的明确需求，必须另立 ADR，不能悄悄改 `BatchRequest` 语义。

---

## D-051 `/api/search/ids` 忽略分页与排序，只复用筛选 WHERE

- **日期**：2026-12-04
- **决策**：`POST /api/search/ids` 复用 `SearchFilter::from_request` + `push_where`，但**不**取 `page/page_size`、不拼 `ORDER BY` 用调用方的 `sort/order`；固定按 `a.created_at ASC, a.id ASC` 返回全部命中 id。非法筛选（如 `min>max`）仍由 `from_request` 返回 400 `INVALID_FILTER`。
- **理由**：全选关心的是“有哪些”，不是“第几页、按什么顺序显示”。若 ids 接口沿用列表的分页/排序，前端必须再把 `page_size=200` 的最大值和排序透传，既容易漏页也会把“看到的顺序”误当成“选中的顺序”。固定顺序让重复调用结果稳定，便于核对 `search.total == ids.total`。
- **后果**：全选结果的顺序与当前列表显示顺序可能不同，但 SelectionBar 只关心 id 集合、不关心顺序，不影响批量语义。若未来需要“按当前顺序选中”再单独立项，不能给 ids 接口偷加分页。

---

## D-052 v0.2 IA：侧栏定稿与监控并入文件夹

- **日期**：2026-12-04
- **背景**：`docs/desgin/ui与功能.md` 初稿偏 Eagle 默认导航；仓库已交付「未使用/已使用、监控目录、重复文件、智能集合」。需收敛下一阶段形态。
- **决策**：
  1. 侧栏固定项：全部素材 / 标签管理 / 素材采集（占位）/ 回收站；组织区：文件夹 + **仅用户**智能合集；底部：设置。
  2. **去掉**一级导航「未使用」「已使用」；`usage_status` 可留库与筛选。
  3. **不要系统合集**；智能合集继续用户 CRUD，AI 日后只助写规则并经确认写入同一表。
  4. **监控目录不占侧栏**：物理文件夹以 `watch_roots` 为根，监控是属性；一期用 `path_prefix` 浏览，不建 `folders` 表（迭代 10）；虚拟夹放到迭代 12。
  5. 重复检测入口迁到设置（或工具栏），能力保留。
- **后果**：迭代 09–12 按该 IA 开发；旧路由需兼容重定向。与主规格 F-17「使用状态为 P1」不冲突——字段保留，只是不做侧栏入口。
- **被否**：侧栏同时保留监控页与文件夹树；系统合集占位节点。

---

## D-053 文件夹一期：watch_roots 当物理根 + path_prefix，不建 folders 表

- **日期**：2026-12-04
- **背景**：IA 要求「文件夹」一等导航，与独立监控页重复；完整 folders/虚拟夹表成本高。
- **决策**：
  1. 侧栏文件夹根 = `watch_roots`；添加 = create + scan；移除 = 只停监控。
  2. 浏览用 `SearchRequest.path_prefix`（`normalize_for_db` + 尾部分隔符 + LIKE ESCAPE）；`include_subfolders` 默认 true。
  3. 子目录懒展开：`GET /api/watch-roots/{id}/subfolders?rel=`，按已入库 path 聚合，不扫盘、不挂多层 notify。
  4. 路由 `/folders/:id?sub=`；`sub`/`deep` 与筛选 query 共存。
- **后果**：一期无虚拟夹；素材量大时 subfolders 有 1 万 path 上限。虚拟夹见迭代 12。
- **被否**：本轮新建 `folders` 表替换 `watch_roots`。

---

## D-054 回收站：软删列表 + restore/purge 分端点

- **日期**：2026-12-04
- **背景**：`DELETE /api/assets/{id}` 已是软删且对已删记录幂等；回收站需要列表、还原、彻底删除。
- **决策**：
  1. `GET /api/trash` 只列 `deleted_at IS NOT NULL`；`AssetDTO.deleted_at` 可选。
  2. `POST /api/assets/{id}/restore`：清 `deleted_at`、重建 FTS、入队 thumbnail/color；若同 `file_path` 已有活跃素材 → `409 ASSET_PATH_CONFLICT`。
  3. `DELETE /api/trash/{id}` / `POST /api/trash/empty`：硬删库行；`delete_file` 默认 false。
  4. 禁止对未进回收站的素材直接 purge（`INVALID_REQUEST`）。
- **后果**：软删仍会清缩略图行，还原后需等任务重生成；路径冲突需用户手动处理。
- **被否**：给普通 DELETE 加 `purge=true` 兼做硬删（语义混杂）。

---

## D-055 虚拟文件夹：独立表 + 映射，不改 file_path

- **日期**：2026-12-04
- **背景**：迭代 10 用 watch_roots + path_prefix 解决物理浏览；整理仍需「不搬文件」的归类。
- **决策**：
  1. 表：`virtual_folders`（树，`parent_id` CASCADE）+ `asset_folder_members`（多对多）。
  2. API：`/api/virtual-folders` CRUD、`/tree`、`/{id}/members` 增删；search 增加 `virtual_folder_id`（仅直接成员，不递归）。
  3. 路由：物理 `/folders/:id`，虚拟 `/folders/v/:id`；侧栏同区用「监 / 虚」角标区分。
  4. 拖入 / 批量「加入虚拟夹」只写映射；删除虚拟夹只清节点与映射。
- **后果**：虚拟夹与磁盘树无关；同一素材可挂多个虚拟夹；成员浏览不含子孙夹。
- **被否**：用 folders 表替换 watch_roots；拖拽改磁盘路径。

---

## D-056 本地模型：`model-runtime` crate + 文件校验即 ready

- **日期**：2026-12-04
- **背景**：语义搜索 / 合集 AI 需要可安装的本地权重；下载与业务域耦合会拖垮 server。
- **决策**：
  1. 新建 workspace crate **`model-runtime`**，负责 catalog、下载源、校验、本地 state；server 只注入 `{data_dir}/models` 并暴露 HTTP。
  2. 下载源：`official` / `domestic`（国内镜像基址可配）；切换只影响新下载。
  3. **Ready = 清单文件齐全且 sha256 通过**；本轮不做推理引擎烟测加载。
  4. 模型按 `role`（如 `embedding_clip` / `llm_instruct`）分类，同 role 仅能启用一个。
  5. 设置页 `/settings#models` 管理安装与启用，不占侧栏一级导航。
- **后果**：真正 CLIP/LLM 推理在 G2/G3 再接；catalog 内 URL 可随镜像策略调整。
- **被否**：把下载逻辑塞进 `apps/server/src/assets/`；安装完成必须成功 `load()` 才算 ready。

---

## D-057 语义搜索：CLIP ONNX + BLOB 向量 + 进程内 Top-K

- **日期**：2026-12-04
- **背景**：G1 已能安装/启用 Chinese-CLIP；需要把向量检索接到库与搜索栏。
- **决策**：
  1. 推理放在 `model-runtime`（`ort` + HF `tokenizer.json`）；图文共用 Xenova 联合 ONNX，dummy 另一侧输入。
  2. 向量表 `asset_embeddings` 存 f32 little-endian BLOB（512 维，已 L2 normalize）；**本期不用 sqlite-vec**（与 sqlx 集成成本高，库规模先进程内余弦 Top-K）。
  3. `analysis_jobs` 增加 `embed`；视频用 medium 缩略图；缺 tokenizer 文件时按下载源自动补齐。
  4. 契约：`semantic_query`、`similar_to_asset_id`；与 FTS `query` 互斥优先语义（同时传则语义）。
- **后果**：十万级素材后可能要迁 sqlite-vec 或 ANN；换 CLIP 模型需重算 embedding（按 `model_id` 区分）。
- **被否**：本轮强绑 sqlite-vec；为语义搜另起微服务。

---

## D-058 素材用户描述：字段 + FTS，不做自动 caption

- **日期**：2026-12-04
- **背景**：希望入库有可读说明、搜索可命中；自动看图说话成本高（VLM）。
- **决策**：
  1. `assets.description`（可空，最长 2000 字）；`PATCH` 空串清空。
  2. 重建 `assets_fts` 增加 `description` 列，改描述时同步 reindex。
  3. **本期不做** VLM 自动描述 / 描述向量 / RAG。
- **后果**：普通搜索可搜备注；语义搜仍走 CLIP 图向量。自动 caption 另立迭代。
- **被否**：入库强制跑多模态 LLM；把描述塞进 `transcript` 列糊弄。

---

## D-059 描述文本 RAG 一期：独立文本向量，不替换 CLIP

- **日期**：2026-12-04
- **背景**：D-057 的 CLIP 跨模态检索上线后，实测短中文词（如「女」）召回不准：文本→图片余弦普遍只有 0.3 上下，且男人像得分高于女生图；同模态的文本→文本匹配更可控。D-058 已限定「当期不做描述向量 / RAG」，本决策**另立 G4 迭代**只做文本向量检索部分，VLM 自动描述仍未开工。
- **决策**：
  1. 新增 `embedding_text` 角色与中文文本 embedding 模型，复用 `asset_embeddings` 表按 `model_id` 隔离；不建新表、不加 migration。
  2. 文本向量输入**仅 `assets.description`**；空描述素材不建向量、不进入文本召回候选。文件名 / 标签 / transcript 暂不拼入。
  3. `SearchRequest.semantic_engine`（`clip` / `text`，默认 `clip`）决定 `semantic_query` 走哪路；`similar_to_asset_id` 恒走 CLIP；关键词 FTS 路径不变。
  4. `analysis_jobs` 增加 `embed_text`；description 变更入队、启动回填；任务执行时重读最新 description；清空描述删对应向量行。
  5. CLIP 与文本 RAG 两路并存，本轮不做融合，保留回退与 A/B 对比能力。
- **后果**：文本召回覆盖率受 description 填充率限制，需用户手填或后续 G5 上 VLM；多一个模型要下载 / 启用，未启用时 `text` 引擎报 `ModelNotReady`；换文本模型须按 `model_id` 全量重算；T-01（关键词搜不到中间词）仍未关闭。
- **被否**：直接替换 CLIP（会丢以图搜图能力）；用 FTS 前缀匹配冒充 RAG（同义词泛化差）；用 CLIP 文本塔做纯文本检索；本轮上 VLM（成本高且 caption 写错是硬漏召回，另立 G5）。

---

## D-060 外部工具按需在线安装：ffmpeg / yt-dlp 走托管目录 + 版本指针

- **日期**：2026-12-05
- **背景**：视频缩略图依赖 ffmpeg（D-042 起只走 `PATH` 与 `sidecars/`），用户机器上没装就报 `FFMPEG_UNAVAILABLE`；后续「从链接下载视频」还要 yt-dlp。T-02 一直悬着「内置 sidecar 还是首次启动下载」。两者都是单个可执行文件、版本迭代快、体积 20MB~120MB，塞进安装包既拖慢发布又很快过期。
- **决策**：
  1. 用户在设置页**按需下载**，托管到 `{data_dir}/tools/<id>/<version>/<exe>`，用 `{data_dir}/tools/<id>/current`（纯文本版本号）切换当前生效副本。卸载只删托管副本，`PATH` / `sidecars/` 里的一律不动。
  2. ffmpeg 解析顺序改为：显式 `MEDIAFORGE_FFMPEG` → **托管副本** → 可执行文件同级 `sidecars/` → `PATH`；解析放到任务执行时，**装完即生效**，不需要重启服务。
  3. 版本号以实测或安装记录为准，不猜：yt-dlp 取自 GitHub release 的 `tag_name`，ffmpeg 取自 gyan.dev 重定向后的文件名（`ffmpeg-9.1-essentials_build.zip`），安装后再跑一次 `-version` 烟测，失败即判安装失败。
  4. 完整性：yt-dlp 用 release 资产自带的 `digest`（sha256）校验；ffmpeg 上游不提供校验文件，退化为「解压后烟测通过」。
  5. 下载源只提供「官方 + 可选 GitHub 加速前缀」，前缀存 `{data_dir}/tools/preferences.json` 的 `github_proxy`，仅对 `github.com` 开头的 URL 生效；不复用模型那边的 `domestic_base`（那是 HF 镜像，语义不同）。
  6. 本轮只做 Windows 的 ffmpeg 自动下载；Linux / macOS 只识别系统已有可执行文件，界面明确说明。
- **后果**：T-02 关闭「内置 sidecar」分支，安装包不含二进制；首次使用视频缩略图前需要用户先装 ffmpeg（界面给出入口与错误码 `FFMPEG_UNAVAILABLE`）；托管目录多占 120MB 左右，可随时删除；ffmpeg 无上游哈希，最坏情况是下载到损坏包——烟测能拦住。
- **被否**：打包内置 ffmpeg（体积 + 版本陈旧）；首次启动静默下载（用户不知情、慢网卡在启动期）；用 ffmpeg-static npm 包（Tauri 侧无 Node 运行时）；把 yt-dlp 每次调用都现下（每次 23MB）；复用模型 catalog（模型是固定 sha256，工具的版本是运行时才知道的）。

---

## D-061 素材采集：yt-dlp 子进程 + 独立下载任务表 + 杀进程式暂停

- **日期**：2026-12-05
- **背景**：`/collect` 从迭代 09 起就是占位页，注释写着「下载引擎未接前不提供表单」。迭代 17 把 yt-dlp 装好了，现在要消费它：关键词搜索 → 选中 → 下载 → 入库，且下载要能暂停/恢复。这条链路有三个容易做错的地方：B 站搜索的风控、进度写库的锁竞争、暂停的语义。
- **决策**：
  1. **只用 yt-dlp 一个引擎**，搜索也走它（`bilisearch:` / `ytsearch:`），不另写站点解析。搜索**不加** `--flat-playlist`：实测 flat 模式下 `title` / `duration` / `thumbnails` 全为 null，界面没法看；代价是每条 ~0.8s 顺序解析，所以默认 8 条、上限 20 条、5 分钟内存缓存。
  2. **内置搜索请求头**：`Referer: https://www.bilibili.com/` + 固定浏览器 UA。实测裸跑 `bilisearch` 返回 412，加这两个头后正常；不做成用户配置项（用户无法理解，只会增加出错面）。
  3. **暂停 = 杀掉进程树**（`taskkill /T /F`，Unix 上按进程组），**恢复 = 同命令重跑**。yt-dlp 的 `.part` 文件天然是断点，`--continue` 是默认行为，实测续传日志为 `Resuming download at byte 1488595`。不用「挂起进程」：Windows 无 `SIGSTOP`，且挂起会长期占着连接与文件句柄。
  4. **下载任务独立表 `download_tasks`**，不复用 `analysis_jobs`——后者 `asset_id NOT NULL`，而下载发生在素材存在之前。状态机 `queued → preparing → downloading → completed`，另有 `paused` / `failed` / `cancelled`。**重启把在途任务改成 `paused` 而不记失败**（与 D-021 的 running 记一次尝试不同：下载有 `.part`，重试零成本）。
  5. **进度只进内存，DB 节流**：yt-dlp 约每 100ms 一行进度，直写会撞上 `Db::write()` 的 `Semaphore(1)`，与扫描/缩略图抢锁。进度存内存 `HashMap`，每 2s 或状态变化才落库；读接口用内存值覆盖 DB 行。`bytes_total` 取已知总量的滚动最大、`progress` 取高水位，避免多格式文件（视频+音频）出现 100%→80% 的倒退。
  6. **入库复用 `scanner::process_file`**；下载目录固定 `{data_dir}/downloads`，输出模板固定 `%(id)s.%(ext)s`（不接受用户模板，防路径穿越）；最终路径从 `--print after_move:filepath` 取，不靠 glob。
  7. **URL 只作位置参数下发**，必须是 `http`/`https` 且不以 `-` 开头，避免被当成 yt-dlp 选项（`--exec` 之类能执行任意命令）。
- **后果**：搜索强依赖 B 站可达性，YouTube 在本机网络下不可用（命令支持，但只做明确报错）；匿名下载最高 480P~720P，高清要 cookies（留作后续）；进度条在多格式场景是「近似值」，但保证单调；进程被杀后若正好停在 ffmpeg 合并阶段，会丢掉一次合并（`.part` 已改名），继续时重新下载——属可接受损耗；`download_tasks` 多一张表与一套状态机，与 `analysis_jobs` 的调度器不共用（下载是长任务，最多 2 并发，与 CPU 密集的分析任务限流维度不同）。
- **被否**：用 `analysis_jobs` 复用队列（`asset_id NOT NULL`，且重试语义相反）；自己解析 B 站搜索 API（要 wbi 签名，且形状随版本变，yt-dlp 已在维护）；进度每行写库（锁竞争 + 无谓 IO）；`NtSuspendProcess` 挂起进程（未文档化、句柄泄漏）；搜索走 `--flat-playlist` + 逐条补详情（进程数翻倍、延迟叠加）；把搜索头做成设置项（用户无认知，等于把风控问题外抛）。

---

## D-062 媒体元数据用 `ffmpeg -i` 解析，探测挂在缩略图任务上

- **日期**：2026-12-06
- **背景**：详情面板的「尺寸 / 时长 / 帧率」自基线起就是空的。根因不是没字段（`assets` 表 `0001` 就有 `width/height/duration_ms/fps`），而是**没人写**：图片从 `image` 解码拿宽高，视频/音频的 `generate_all` 抽帧后主动把源尺寸置空，之后没有任何环节去探测源文件。同时采集来的素材丢掉了原链接（`download_tasks.url` 没有回填到 `assets`），也没有评分维度。
- **决策**：
  1. **用 `ffmpeg -i` 解析 stderr，不用 ffprobe**。托管目录只解压 `ffmpeg.exe`（迭代 17 的 `extract_executable` 只取一个文件），managed 场景下 ffprobe 不存在；一段 stderr 已足够拿到 `Duration` / `WxH` / `fps` / `Hz` / `stereo|mono`。注意**退出码是 1**（`At least one output file must be specified`），属正常，不能当失败。
  2. **探测复用 `thumbnail` 任务，不新增 job type**。视频/音频缩略图本来就要跑 ffmpeg 并持有 `sem_video`，同一任务里探测不额外开并发；新建类型要多维护一份分派与限流，收益不足。
  3. **探测失败不让任务失败**。缩略图有独立价值，元数据缺失只是显示为空；失败只 `warn`，返回空元数据。
  4. **跳过 `attached_pic` 流**。mp3 内嵌封面会伪装成一条 Video 流，不跳过就会把 600×600 封面写成视频尺寸。
  5. **`rotation of ±90` 时交换宽高**（手机竖拍），按 stderr 里的 displaymatrix 判断。
  6. **历史素材靠启动回填**：把「视频/音频且 `duration_ms IS NULL`」的素材重新入队 `thumbnail`（缩略图文件已存在 → `is_reusable` 命中直接复用，实际只多一次探测），单次上限 200 条。迁移里做不到这件事——SQLite 无法解码媒体，回填必须是可重试的运行期行为。
  7. **来源与评分落新列**：`source_url`（采集入库时从 `download_tasks.url` 回填，可手动改）、`rating`（NULL = 未评分，1–5 有效，传 0 = 清除）。`platform_source` **只在为空时**按 provider 写入，不覆盖用户手填。
- **后果**：视频/音频入库到元数据可见之间隔一个任务周期（秒级）；探测依赖 ffmpeg 可用，纯 PATH-less 部署下元数据仍为空但缩略图任务本来就已失败，语义一致；回填上限 200 条意味着超大库首次启动可能要多轮才能补齐（用户再次启动即继续）；`rating` 与 `usage_status` 语义完全独立，不改既有批量 update 的行为。
- **被否**：新增 `probe` job 类型（多一套分派与信号量，换来的只是「不跑缩略图」）；扫描阶段同步探测（扫描是长循环，每文件 +100ms 会明显拖慢首屏）；用 ffprobe（托管包不带）；评分用 0 表示未评分（与「0 星」含义冲突）；采集时直接覆盖 `platform_source`（会冲掉用户手改）。

---

## D-063 浏览器扩展用 CRXJS 3 + Vite 8，manifest 编译期生成

- **日期**：2026-12-06
- **背景**：`apps/browser-extension/` 此前只是 `create-vite` 模板（还留着根 `index.html` / `src/main.tsx`），既没有 manifest 也没有扩展入口，装上就跑不起来。目标是把开发环境配好：能加载、能热更新、能跟本地服务端联调，并且和 `apps/web` 的栈（Vite 8 + React 19 + Tailwind 4 + React Compiler）保持一致。
- **决策**：
  1. **`@crxjs/vite-plugin` 3.0.0**（peer 明确写了 `vite ^8`）。manifest 用 `defineManifest` 写在 `manifest.config.ts`，由 `crx({ manifest })` 自动把 popup / background / content 加成构建输入，并改写产物路径与 `web_accessible_resources`——`dist` 直出可加载目录，不手写 `rollupOptions.input`。
  2. **dev server 固定 `127.0.0.1:5174` + `strictPort`**。HMR 的 websocket 地址会被写进扩展，端口漂移等于热更新静默失效；5173 留给 `apps/web`。
  3. **`host_permissions` 由 `VITE_API_BASE_URL` / `VITE_WEB_BASE_URL` 编译期推导**，只放本机两个 origin。这样改了端口权限会跟着改，不会出现「请求能发出但被拦」的错位。代价是换地址必须重新 build。
  4. **网络请求只走 background**：service worker 才有 `host_permissions`，popup / content script 一律不 fetch。消息协议集中到 `src/shared/messages.ts`，全部带 `mediaforge:` 前缀。
  5. **content script 只读 DOM，不注入 UI**；计数用 `img.currentSrc !== ""` 判「已解析出真实地址」，不再按 `naturalWidth > 1` 过滤（会把 CSS 缩放的 1px 图算成追踪像素，规则过严）。
  6. **图标用脚本生成纯 PNG**（黑底播放三角）落 `public/icons/`，不为了 4 个图标引入 `sharp` / `resvg`。
- **后果**：dev 模式下 `dist/src/popup/index.html` 只是一个「加载页」，真页面从 dev server 取——dev server 不在就显示 `An unknown error occurred`，属预期不是 bug。CRXJS 在 dev 会额外往 manifest 塞一条 `vendor/crx-iife-reload-bridge.js` 的 content_scripts、并把 content script 换成 loader，都是正常产物。只适配 Chromium 116+，Firefox 未做。
- **验收手法**（可复用）：headless Edge 带 `--load-extension=dist --disable-extensions-except=dist --remote-debugging-port`，扩展 id 从 `/json/list` 里的 service_worker target 取；**必须连 `/json/version` 给出的浏览器级 websocket** 才能发 `Target.createTarget`，连 service worker 的 target 会直接回 `Not allowed`。断言两件事：假 `/api/health` 返回的版本号能出现在 popup 文本里、popup → content script 的 `mediaforge:page-media` 能取到页面图片/视频数（实测 3/1，PASS）。
- **被否**：手写 `rollupOptions.input` + 自己拼 manifest（路径改写、`web_accessible_resources` 全要自己维护）；MV2（Chrome 已不支持新发布）；把 popup 拆成独立 Vite 多页应用（多一层构建，热更新还得自己接）。

---

## D-064 浏览器扩展定位：侧栏资源嗅探 + 一键入库，不做第二个素材库

- **日期**：2026-12-06
- **背景**：扩展的开发环境已就绪（D-063），但"做什么、和软件怎么连"没定。盘现状时发现两个硬事实：服务端**没有**"远程 URL 导入"接口（只有本地扫描与 yt-dlp 下载），桌面壳的服务端是**随机端口**（`ServerConfig::embedded()` → `port: 0`），扩展即使装上也连不上。用户拍板：第一版只做采集，入口加一个侧栏页做资源嗅探。
- **决策**：
  1. **定位是"采集入口"，不是第二个素材库**。浏览 / 管理 / 删除一律留在 `apps/web`；扩展只做两件事：在网页上把素材送进库、告诉你"这条已经进过库了"。
  2. **侧栏（Side Panel）为主入口，右键 + popup 为辅**。侧栏列出当前页全部图片 / 视频 / 音频，可筛选、可勾选、可批量入库；右键做单张收藏；popup 只放连接状态、最近入库与入口按钮。
  3. **嗅探三路合并**：DOM（`img`/`video`/`audio`/`srcset`/`poster`）+ `webRequest.onHeadersReceived`（按 `tabId` 过滤 `content-type`，覆盖 XHR / 播放器加载）+ `performance` 资源条目（补 webRequest 装之前的历史请求）。合并键是规范化 URL，同 URL 取信息更全的那条。
  4. **入库按体积分两路**：图片走新的 `POST /api/import/url`（同步、带 Referer / UA、并发 3）；视频 / 音频（含 HLS / DASH）复用 `POST /api/collect/tasks`，因为几十上百 MB 必须落在已有 `download_tasks` 的进度 / 暂停 / 断点状态机里，不能自己再写一套。
  5. **去重先按 `source_url` 查，未命中再靠 `process_file` 的 `fast_hash`**；命中返回 `deduped: true` + 已有 `asset_id`，不报错（批量导入时重复是常态）。
  6. **端口改成固定区间**：`embedded()` 从 3000 起 bind，占用则 +1 到 3010；扩展并探测这段区间，命中即缓存。**不上 Native Messaging**（要安装器写注册表 + 每浏览器注册清单，本轮性价比不足）。
  7. **import 必须自带 SSRF 防护**：只允许 http/https，解析后拒绝回环 / 私网 / 链路本地地址，重定向每跳重新校验，大小上限 100MB，MIME 与扩展名白名单。
- **后果**：manifest 要加 `webRequest` + `<all_urls>` host 权限，安装时提示"读取所有网站上的数据"（内容脚本本来就会触发同级提示）；`/api/health` 不能自证"是 MediaForge"，端口探测可能撞上别的本地服务（接受，真正解决要等鉴权，见 T-04）；3000–3010 全被占时扩展连不上，只能 App 内提示；`blob:` / `data:` 资源一律不可入库（服务端取不到），视频页统一走"整页采集"；`chrome.sidePanel.open()` 必须在用户手势中调用。
- **被否**：把 `apps/web` 的库浏览塞进侧栏（重复实现 + 双份维护）；Native Messaging 拿端口（本轮成本过高，留作端口区间失效后的升级路径）；批量导入接口 + 任务态（扩展侧并发 3 足够，服务端多一套状态机不划算）；扩展内 `blob → base64` 上传（大文件内存爆炸、还绕过服务端的大小限制）；"只保存到浏览器下载目录"（脱离库，等于没这个产品）；把以图查库（CLIP）放进本轮（需要图片上传 + 向量化接口，先让采集闭环跑起来）。

---

## D-065 远程导入接口：同步 201、逐跳校验、魔数定扩展名

- **日期**：2026-12-06
- **背景**：迭代 20 批次 1 落地 `POST /api/import/url`（D-064 的第 3、4、5、7 条）。写代码时发现几处 D-064 没写到的细节，这里一次性钉住，避免后面凭感觉改。
- **决策**：
  1. **同步完成，返回 201**。图片是几百 KB 级，扩展需要立刻知道 `asset_id` 与 `deduped` 才能更新列表状态；不为它引入任务态（视频走 `download_tasks`）。
  2. **重定向自己跟**：`redirect(Policy::none())` + 手工循环 ≤5 跳，每跳重新做私网校验。理由：reqwest 的 `redirect::Policy::custom` 回调是**同步**的，里面没法做 DNS 解析，用它等于漏掉「公网地址 302 到 127.0.0.1」这条 SSRF 路径。
  3. **落盘 `{data_dir}/imports/{yyyymm}/{fast_hash前8}-{stem}.{ext}`**。名字带哈希前缀的好处：同内容重复导入落到同一路径，`process_file` 直接判 `Unchanged`，既不重复占盘也不用额外查重。先写 `.part` 再改名（同目录 `rename`）。
  4. **扩展名以文件魔数为准**，`content-type` 只在下载前做一次预筛（`video/*`、`audio/*`、`text/*`、`application/json|xml` 直接 422），URL 后缀不可信。这样「HTML 错误页存成 `.jpg`」不会变成脏数据。
  5. **判重顺序：先 `source_url`（命中就一次请求都不发）→ 再 `fast_hash`**。判重命中时把本次下载的副本删掉（否则 `imports/` 里会堆无人认领的图），库内那条只 `COALESCE` 回填 `source_url` / `platform_source`，不覆盖用户手改值（与 D-062 一致）。
  6. **错误码复用**：大小超限沿用既有 `FileTooLarge`（`FILE_TOO_LARGE`），不按迭代文档再新造 `TOO_LARGE`；新增 `InvalidUrl`（400 `INVALID_URL`）、`UnsupportedType`（422 `UNSUPPORTED_TYPE`）、`FetchFailed`（502 `FETCH_FAILED`）。
  7. **请求体只要 `url` / `referer` / `file_name`**，迭代文档里原本写的 `page_title` 砍掉：扩展自己的 UI 要用页面标题，服务端没有该字段的落点（塞 description 会污染用户数据）。
  8. **宽高同步探测并 `COALESCE` 落库**：用户导入后立刻要在列表里看到尺寸，不能等缩略图任务调度。探测失败不影响导入成功。
- **后果**：单次导入有 30s 总时限（防「连上了不吐字节」），超大图 / 极慢站点会以 `FETCH_FAILED` 失败，需要用户另存后扫描；DNS 解析与实际连接之间仍有 TOCTOU 窗口（本机场景接受，彻底解决要在连接层固定 IP）；`imports/` 按月分目录，长期使用需要跟回收站一起考虑清理策略；`/api/health` 仍不能自证身份，端口探测可能撞别的本地服务（同 D-064）。
- **被否**：把图片也塞进 `collect` 任务（只为了统一，白搭一套进度/暂停状态机）；扩展把字节 base64 上传（大图内存爆炸，还绕过服务端大小校验）；先落盘再让缩略图任务去发现「其实不是图片」（脏数据 + 用户看到空壳记录）；用 reqwest 自动重定向、只校验第一跳（SSRF 漏洞）。

---

## D-066 桌面版端口可预测（3000–3010），扩展并行探测并记忆

- **日期**：2026-12-06
- **背景**：D-064 定下「`embedded()` 从 3000 起、占用则 +1」，迭代 20 批次 2 落地。要同时解决两件事：用户的真实库已有服务端占着 3000（实测在跑），扩展必须能连上；服务端重启后端口可能漂到 3001/3005，扩展要能重新发现而不是让用户手填地址。
- **决策**：
  1. **`embedded()` 用 `port: 3000` + `port_attempts: 11`**，`port_candidates()` 生成 3000–3010。只有 `AddrInUse` 才试下一个；其它错误（权限、地址不可用）直接失败——否则会把配置错误伪装成端口冲突。
  2. **`from_env()`（独立部署）保持 `port_attempts: 1`**。部署环境的端口是运维约定，静默漂移比启动失败更难排查；`HDM_SERVER_PORT` 指哪个就绑哪个。
  3. **端口提前绑定**：`validate()` 之后立刻 bind，不再等到建库 / 回填 / worker 全部就绪之后。初始化在慢盘上要几十秒，最后才暴露端口冲突等于让用户白等一场。代价是启动期间连接会在 backlog 里排队（桌面壳本来就在显示加载态）。
  4. **扩展侧候选地址由 `API_CANDIDATES` 生成**：`VITE_API_BASE_URL` 是本机地址 → 排第一、后面接 3000–3010（去重）；是远程地址 → 只认它，不做本机扫描。地址一律写 `127.0.0.1`（`localhost` 可能先解析到 `::1`）。
  5. **并行探测 + `Promise.any`**：11 个候选同时发，单个 1.5s 超时，先应答者胜。串行最坏要 16s，用户会以为扩展坏了。
  6. **命中条件包含字段校验**：`/api/health` 必须返回带 `version` 的 JSON，否则视为「不是 MediaForge」。别的进程占着 3000 也可能回 200。
  7. **记住上次成功的地址**：存 `chrome.storage.local`（`mediaforge.serverBaseUrl`）。下次先单请求试它，失败才整段重扫——worker 被回收、服务端换端口两种情况都能自愈。
  8. **「重新检测」= `force`**：跳过记忆地址直接扫全段，用于「用户刚把服务端换到别的端口」。
  9. **`host_permissions` 覆盖整段 11 条 + web origin**。少写一个端口，那个端口上跑着的服务端就会被 CORS 拦住，表现为「明明开着却显示未启动」。区间可用 `VITE_API_PORT_START` / `VITE_API_PORT_ATTEMPTS` 编译期调整（服务端不在默认区间时用），**manifest 与 `src/shared/config.ts` 读同一对变量**。
  10. **失败必须有信息量**：回包带 `tried`（试过的地址），界面显示「已探测端口 3000–3010，均无应答」，而不是一句「未连接」。
- **后果**：`/api/health` 仍不能自证身份，同机别的服务若恰好返回 `{version}` 会被误认（彻底解决要等鉴权，T-04）；3000–3010 全被占用时扩展只能提示未连接；改区间必须重新 build（`host_permissions` 是编译期产物）；Windows 上被 Hyper-V / WSL 保留的端口段会让服务端落到区间后段，功能不受影响但要靠日志里的「首选端口被占用」提示排查。
- **被否**：继续 `port: 0` + Native Messaging 问端口（要安装器写注册表，本轮性价比不足，留作区间失效后的升级路径）；死写 3000（用户开第二个实例就废）；串行探测（最坏 16s）；让 content script / popup 直接 fetch（无 `host_permissions`，且要把地址下发到每个页面）；只在启动时探测一次不记忆（每次开 popup 都扫 11 个端口）。

---

## D-067 字幕：sidecar 文件 + cue 级片段表 + trigram，播放器自绘字幕浮层

- **日期**：2026-12-06
- **背景**：迭代 21 要「有字幕就下、没字幕（迭代 22）就本地转写、按台词搜到并跳到那句话」。开工前实测三件事：① 前端**没有任何 `<video>`**，服务端也没有原始文件流接口，「跳到时间点」缺基座；② `.srt`/`.vtt` 落在 `MediaKind::Other`，扫描器只额外放行 `psd`，字幕天然不入库；③ 老 `assets_fts` 因 `unicode61` 只能前缀匹配中文（T-01），但字幕是全新表，不受这个包袱限制。
- **决策**：
  1. **字幕只做 sidecar，不进素材库**。落 `{data_dir}/subtitles/{asset_id}.{lang}.vtt`，固定命名（同 D-019 的缩略图风格）。理由：字幕不是「素材」，让它进库会污染网格、占配额、被当成可编辑媒体。
  2. **新增 `GET /api/assets/{id}/content`，手写单段 Range**（`bytes=a-b` / `a-` / `-n`），206 + `Content-Range` + `Accept-Ranges` + `ETag`/`If-None-Match`→304，越界 416。**不用** `tower-http::ServeFile`：它错误响应绕过统一 `ErrorResponse`、要额外 feature，而手写 80 行可单测、错误格式与全站一致。写出走 `ReaderStream`，不整文件读内存（采集来的视频上百 MB）。
  3. **片段表按 cue 级存，不做句级合并**。跳转精度等于 cue 起点，句级合并会让定位漂移；搜索展示需要的上下文在**读取时**把前后各 1 条拼上，不额外落库。
  4. **新表用 `tokenize='trigram'`，短词（< 3 字符）回退 `LIKE`**。trigram 对 2 字中文词不产生 token、MATCH 恒空，这是 tokenizer 的硬限制而不是 bug；片段表万级、`LIKE` 毫秒级，兜底可接受。升级路径是自建 bigram 倒排，记进本文「后果」。
  5. **老 `assets_fts` 一律不动**。字幕检索不碰 `assets_fts`，T-01 仍然挂着，等真有「文件名中间词搜不到」的反馈再单独立项。
  6. **播放器自绘字幕浮层，不用 `<track>`**。`<track>` 跨 origin 要 `crossorigin` + 服务端 CORS 配合，且无法高亮检索命中的词、无法点击某行跳转。改为拉 JSON 片段、按 `timeupdate` 取当前 cue 渲染；顺带让「点字幕行 seek」这种交互变自然。
  7. **seek 必须等 `loadedmetadata`**。`<video>` 在元数据就绪前设 `currentTime` 会被静默丢弃，表现为「点了没反应」。抽屉的 `seekMs` 只在 `readyState >= 1` 后消费一次。
  8. **下载侧字幕走临时目录再搬**。yt-dlp 用 video id 命名字幕，拿不到 `asset_id` 之前无法定终名：先 `-P "subtitle:{tmp}"`，入库拿到 id 后按语言优先级搬到正式位置。**无字幕不算失败**（yt-dlp 只 warn），`--no-warnings` 下完全静默。
  9. **视频输出改成 `-P home:DIR` + 相对 `-o`**。实测 yt-dlp 2026.07.04：`-o` 一旦是绝对路径，`-P subtitle:` 会被**直接吃掉**，字幕乖乖落到视频旁边（`downloads/{id}.{lang}.vtt`），暂存目录永远空 —— 表现为「字幕功能完全没生效」。相对 `-o` + 两条 `-P` 后各归各的目录。这条是踩出来的，别再改回绝对 `-o`。
  10. **trigram 的短词限制按「词」而不是按「整句」判**。只要多词查询里有一个词 < 3 字符，整条 `MATCH` 就会空，所以必须「所有词都 ≥ 3 字符才走 trigram」，否则整句退 `LIKE`。`und` 这类认不出的语言码排在最后但仍然保留 —— 语言码不认识不等于字幕没用。
- **后果**：B 站**匿名**只暴露 `danmaku`（弹幕），CC / 自动字幕要登录态，所以「原站有字幕」这条路在未登录场景基本是空的，本地 ASR（迭代 22）是必经之路而不是增强项；弹幕是滚动评论不是台词，不能当字幕入库。`subtitle_segments` 与 `subtitle_segments_fts` 双写，ingest 是「按 `(asset_id, lang)` 先删后插」所以幂等，但**必须包在既有 `Db::write` 闭包里**顺序调用，不能在外层再开事务（D-026 的可重入陷阱）。软删素材要同步清片段与 FTS 行，否则字幕检索会命中已删素材。2 字中文词走全表 `LIKE`，素材量上万后单次查询可能到几十毫秒。字幕语言只保首选一份（`zh-Hans/zh-CN/zh` 优先，其次 `en`），多语言并排留到后续。`base64`/`blob` 类来源没有 `source_url`，无法补拉字幕，只能等迭代 22 的 ASR。
- **被否**：把字幕文本塞进 `assets.description`（截断、稀释文件名 FTS、与 PATCH 互相覆盖）；字幕文件当普通素材入库（污染网格与配额）；给 `assets_fts` 加 trigram（要重建虚表 + 回灌全库，风险高收益低）；用 `<track>` 加载 VTT（跨域 + 无法高亮）；句级合并存储（丢精度且不可逆）；本轮一并做 whisper ASR（二进制在 GitHub release，本机直连实测失败，与字幕闭环混在一轮会把风险叠加）。

## D-068 侧栏 DOM 嗅探：锚点原图优先、尺寸只信 `w` 描述符、分页不做虚拟列表

- **日期**：2026-12-06
- **背景**：迭代 20 批次 3 落地侧栏骨架与 DOM 嗅探。写代码时实测出两件 D-064 没预见到的事：① `chrome.sidePanel.open()` 需要窗口 id，只能先在用户手势里异步取；② `<img srcset>` 的 `naturalWidth` 返回的是按 `sizes` 折算后的 **CSS 像素**（1600w 的图实测报 749），拿它当文件尺寸会骗人。
- **决策**：
  1. **侧栏是主入口，popup 保留但只做「状态 + 入口」**。`chrome.sidePanel.open()` 在 popup 按钮的点击里调用；失败（手势丢失 / 无窗口）把错误直接显示在按钮下方，不静默。manifest 加 `sidePanel` 权限与 `side_panel.default_path`，CRXJS 3 认这个字段，不需要手写 `rollupOptions.input`。
  2. **目标标签页 = 面板所在窗口的激活页**：`chrome.windows.getCurrent()` → `tabs.query({ active, windowId })`，拿不到才退回 `lastFocusedWindow`。侧栏不是标签页，`currentWindow: true` 在面板上下文的语义不可靠。
  3. **跟随标签页靠事件而不是轮询**：`tabs.onActivated` + `tabs.onUpdated`（只认当前 tabId）；同地址刷新（F5 / 页面自己 reload）不会改 URL，额外用一个 `nonce` 触发重扫。
  4. **DOM 嗅探只读、不发请求、不注入 UI**：按文档顺序扫 `img / video / audio`，`kind|url` 去重（同 URL 取尺寸最大的一条），上限 600 条（超出标 `truncated`）。`blob:` / `data:` 一律不入库，但要计数并在列表底部说明「已忽略」——静默丢掉会让用户以为扩展瞎了。
  5. **图片入库地址优先级：外层图片链接 → srcset 最大候选 → 懒加载 `data-src` → `currentSrc`**。缩略图网格的 `<a href="原图.jpg">` 是最常见的原图入口；srcset 取最大的那个（`<picture>` 的 source 一起参与比较），因为用户要收藏的是素材而不是页面挑的低分辨率版本。
  6. **尺寸只在可信时显示**：有 `w` 描述符就以它作为文件像素宽度（高度按同一张图的宽高比推）；没有描述符且「入库地址 == 当前显示那张」时才用 `naturalWidth`（为 0 再退回布局尺寸）。原图链接、懒加载图的尺寸未知就留空，**不拿 1×1 占位图冒充**——按占位图判小图会把真图误过滤掉。
  7. **列表分页 60 条，不引入虚拟列表**。200 条级别分页够用（验收 #8 明确允许分页），也少一个依赖；真实图库页靠「再显示 60 条」渐进展开。
  8. **不预埋入库按钮与状态列**：入库在批次 5 接通，半成品的「入库」按钮比没有更糟。本批每行只提供「在新标签页打开原文件」。
- **后果**：srcset 图的高度是估算值（宽高比来自 CSS 像素，实测 1600 宽会算出 1201），导入后由服务端回填真实尺寸；懒加载图与原图链接的尺寸要等入库后才显示；`blob:` 视频页只能等批次 5 的「整页采集」；侧栏 UI 在 headless 里用「面板页作为后台标签页 + 测试页为激活页」模拟（原生侧栏无法在 headless 打开），真实注册状态用 `chrome.sidePanel.getOptions({})` 断言。
- **被否**：在 effect 里同步 `setState({status:"loading"})`（React Compiler 的 `set-state-in-effect` 会拦，且多一轮渲染；改为用 `key` 比对派生 loading）；把 `poster` 单独列成一条图片（噪音）；用 `currentSrc` 当入库地址（收藏到的是缩略图）；认识 CDN 的「无扩展名图片 URL」（无法判断格式，交给服务端魔数判定）；本批就上虚拟列表（为一个 200 条的场景引入滚动测量与行高维护）。

---

## D-069 本地 ASR：whisper.cpp 托管二进制 + ggml 模型 + `transcribe` 任务，窗口向量做字幕语义检索

- **日期**：2026-12-06
- **背景**：迭代 21 的字幕链路只有在「原站有字幕」时才有输入，而 B 站匿名只给弹幕、YouTube 本机不可达 —— 真实库里绝大多数视频没有字幕，字幕检索实际上一直是空的。迭代 22 要补上「本地转写」这一环，并让字幕能按**意思**搜。开工前实测：whisper.cpp 仓库已迁到 `ggml-org/whisper.cpp`，`releases/latest` 的 tag 资产为空，二进制包内 `whisper-cli.exe` 依赖同目录十几个 DLL；`ggml-small-q5_1.bin` 190MB，sha256 等于 HF LFS oid；11 秒音频 small-q5_1 4 线程耗时 8.7 秒。
- **决策**：
  1. **ASR 用 whisper.cpp 的托管二进制，不引 ONNX / Python 运行时**。体积 9.2MB 的 `whisper-bin-x64.zip` + 190MB 单文件模型，CPU 上 0.8× 实时，对一个本地素材库足够；不引入 Python 环境、不引 `ort` 的第二套推理栈。
  2. **「最新版」= 最近 15 个 release 里第一个带 `whisper-bin-x64.zip` 的**。`releases/latest` 指向 `v1.9.6` 但资产为空（二进制只在 build 号 tag 上发布），直接用它会让「检查更新」永远拿不到下载地址。只发 CPU 包，CUDA / Vulkan 包 700MB+ 不在本轮。
  3. **解压要保留 exe + 全部 DLL**。新增 `extract_bundle`：把包内 `Release/` 下的 `whisper-cli.exe` 与所有 `*.dll` 平铺到 `tools/whisper/<version>/`。ffmpeg 那条「从 zip 里抽单个 exe」的路径不能复用 —— 只抽 exe 会得到「双击闪退」的成品，而且报错是系统级的（找不到 DLL），排查成本高。
  4. **模型进既有 `ModelManager`，新增 `ModelRole::AsrWhisper`**。ggml 不是 ONNX embedding，但安装 / 校验 / 启用 / 换源的流程与现有模型完全同构，没必要再造一套「模型仓库」；新角色让「同角色只能启用一个」的约束直接覆盖 ASR 模型。
  5. **转写是独立 `analysis_jobs` kind（`transcribe`），不复用 `embed`**。执行时长（分钟级）、失败原因（进程超时 / 模型缺失）、并发（1 个）与 embed 完全不同；混在一起会污染 `recover_stale_jobs` 与重试策略。优先级 6（低于缩略图 10，高于 color 3），保证浏览体验优先；窗口编码 `embed_subtitle` 用 4，排在转写之后。
  6. **先 ffmpeg 抽 16k 单声道 wav，再喂 whisper**。whisper-cli 只认 flac/mp3/ogg/wav，不认 mp4；抽出的 wav 落在 `{data_dir}/tmp/asr/`，转写完（成功或失败）都删——10 分钟视频约 19MB，堆着没意义。
  7. **语言靠日志抓，不额外跑一次检测**。`-l auto` 会在日志里打 `auto-detected language: en (p = …)`；**`-np` 会连这行一起吞掉**，所以不加 `-np`，从输出里正则取语言码，抓不到落 `und`。单独跑一次 `--detect-language` 等于把音频解两遍。
  8. **转写结果走迭代 21 的 `ingest_file(source="asr")`**，不另开一套落盘 / 索引逻辑。这样 ASR 字幕天然获得：字面检索、播放器浮层、时间点跳转、软删清理。
  9. **空转写不写空字幕轨**。静音 / 纯音乐视频会得到零片段，此时任务 `done` + `skipped: "empty_transcript"`，避免库里出现「有字幕轨但 0 行」的假状态（前端会显示「字幕 und · 0 条」）。
  10. **语义检索的召回单位是「窗口」而不是 cue**：相邻 cue 合并到 ≤12 秒且 ≤120 字后编码。cue 只有 2–5 秒，向量区分度低、召回碎；窗口独立成表（`subtitle_windows`），不往 `subtitle_segments` 加列 —— 策略调整时直接重建窗口表，cue 表不动。
  11. **素材级语义新增 `semantic_engine = subtitle`**：窗口分数按 `asset_id` 取 max 当素材分。这样「按意思找视频」与「按台词定位到具体秒」是同一个向量空间，不用维护两套模型。
  13. **抽轨后先做 PCM 静音检测，纯静音直接跳过 whisper**。实测 `anullsrc` 生成的 -91dB 静音视频，whisper-small-q5_1 仍幻觉出单字 "you" 并写成 1 条字幕轨；语义检索里这个短文本与长句的余弦虚高到 0.527，会挤进结果。检测方式是顺序扫 WAV chunk 取 `data` 段的 i16 峰值（≤64，约 -54dBFS），低于阈值就 `done + skipped: "silent_audio"`，不跑 whisper、不写轨、不编码窗口。解析不出 WAV 结构时**不判静音**，交给 whisper，宁可多跑一次也不误杀有声音的素材。whisper 真输出 0 条 cue 时另有 `skipped: "empty_transcript"` 兜底。
  12. **缺依赖用 200 + `status` 表达，不用 409**。`POST .../transcribe` 返回 `no_tool` / `no_model` / `unsupported` 时仍然是 200，`message` 说明去设置页装什么。理由：与 `FetchSubtitleResponse` 的 `created` / `none` / `exists` 同构，前端把它当「可操作提示」而不是异常；且这三态都不是请求格式错误，用 409 会让 `ApiError` 横幅吞掉具体文案。真正入不了队的写错误（数据库异常）才走 5xx。
- **后果**：CPU 转写是 0.8× 实时，1 小时视频要跑约 45 分钟，所以必须有任务队列 + 进度 + 可取消（而非同步请求）；转写期间 ffmpeg 与 whisper 各占一份 CPU，缩略图并发会互相挤，`semv_video`（2）与转写（1）需要分别限流。模型 190MB + 二进制 9MB 让「首次转写」有一次 ~200MB 下载，设置页必须把「模型未下载」与「工具未安装」分开提示。窗口向量随文本模型走，换模型后旧窗口向量作废（`model_id` 参与唯一键，换模型即重建）。`subtitle_windows` 不在外键体系之外——它有 `REFERENCES assets(id)`，但**软删时仍要显式删**，因为软删只是 `deleted_at` 置位（同 `asset_embeddings` 的坑）。中文 ASR 对专有名词、数字容易错（「二零二六」），字面检索因此会漏，这正是要做语义检索的原因之一。
- **被否**：引 Python `faster-whisper`（要 Python 环境 + CTranslate2，桌面分发成本高）；引 `whisper-rs` 编译进服务端（体积与编译时间都涨，且模型加载不能跨版本复用官方二进制）；把 ASR 做成同步 HTTP 接口（分钟级请求必然超时）；用 `large-v3` 做默认（3GB，CPU 上 3–5× 实时，体验不可接受）；窗口向量塞进 `asset_embeddings`（维度/来源不同，会污染素材级语义）；只做 cue 级向量（编码量 5–10 倍，且召回更碎）；下载 CUDA 包（700MB，且要先探测显卡型号）。

---

## D-070 网络嗅探按标签页聚合：`webRequest` 只观察、侧栏开着才保活、体积不取最大值

- **日期**：2026-12-06
- **背景**：迭代 20 批次 4 接通 `webRequest`。落地时实测出一个 D-064 没算到的事实：**MV3 的 service worker 空闲约 30 秒就被回收，而 `webRequest` 事件不能唤醒已终止的 worker**。实测序列：扩展装好 → worker 处理完 `onInstalled` → 打开页面（此时 worker 已死）→ 首屏 `img` / `fetch` 请求一条都记录不到，`chrome.storage.session` 里空；用消息把 worker 唤醒后，同一页面再发的请求才进得来（被记到对应 tab 上）。另外 `performance` 条目的 `transferSize` 对 Range 请求只报**片段**大小（2MB 的 `<video>` 实测报 300B），拿它当文件体积会把「按大小排序」排反。
- **决策**：
  1. **三路合并键 = `kind|规范化 URL`，优先级 `dom > network > performance`**。规范化只去 fragment、保留 query（CDN 用 `?w=1600` 区分不同文件，D-068 已确认）。同 URL 合并时尺寸 / 时长取更大，**体积只沿用高优先级来源的值、不取最大**——网络来的 `content-length` 是文件本体，`performance` 的 `transferSize` 可能只是一个 Range 片段。
  2. **`webRequest` 只观察，过滤三件事：`frameId === 0`、状态码 2xx、类型在 image/media/xmlhttprequest/other/object 里**。iframe 里的广告图 DOM 也扫不到（`all_frames: false`），两路保持一致；HTML / JSON / 字体的响应在这里就被丢掉，不占列表。
  3. **类型判定以 `content-type` 为准，HLS / DASH 清单归 video**（`application/vnd.apple.mpegurl`、`application/x-mpegurl`、`application/dash+xml`）。判不出再退回 URL 后缀——无扩展名的 CDN 图（`/cdn/abc123`）只有响应头能认出来，这是网络这一路相对 `performance` 的核心增量。
  4. **HLS `.ts` / DASH `.m4s` 分片只计数不列条目**。一个视频几百个分片，全列出来会把列表淹没；底部用「已忽略 N 个流分片」交代，不静默吞掉。
  5. **状态放内存 Map，异步镜像到 `chrome.storage.session`**（800ms 去抖）。worker 冷启动时侧栏往往就是第一个来客，不落盘的话刚加载完的页面一条都没有；session 域浏览器重启自动清空，不用另写过期逻辑。导航（`tabs.onUpdated` 的 `loading` / url 变化）与关闭（`tabs.onRemoved`）都清掉该 tab 的记录，否则上一页的素材会串进新页面。
  6. **侧栏打开期间用一条长连接保活 worker（20 秒 ping），卸载即断开**。这不是常驻：侧栏关掉后 worker 恢复正常的空闲回收。没有这条连接，网络这一路就只能在「恰好被别的消息唤醒」时工作，用户滚动画廊触发的懒加载、播放器新分片全都会漏。
  7. **首屏靠 `performance` 条目兜底，来源单独标记**。内容脚本读 `performance.getEntriesByType("resource")`，按后缀粗筛（上限 300 条），`transferSize` 为 0 就留空（跨源没 `Timing-Allow-Origin` 时拿不到）。列表行上「网络」/「性能」两个徽标就是为了让用户知道这条是补出来的、可信度不同。
  8. **排序三档：页面顺序（默认）/ 按大小 / 按尺寸**，未知值一律垫底。默认顺序必须先是 DOM 的文档顺序再追加补充条目——用户打开侧栏就是为了对照页面从上到下找图，按请求时间排会把人绕晕。
- **后果**：**首屏请求仍可能只有 `performance` 覆盖**（没有 MIME、无扩展名的 CDN 图会漏到侧栏打开之后才出现），这是 MV3 的硬限制，不是 bug；侧栏自己的缩略图请求会被记到自己那个 tab 下（按 tabId 取用不会串页，只是多占几条 session 存储）；单 tab 上限 400 条，超出标 `truncated` 并在底部说明；`performance` 的碎片化体积会让「按大小」在没有网络记录时不准，所以徽标要区分来源。
- **被否**：常驻 keepalive / 定时器（违反 MV3 生命周期设计，耗电且会被强制回收）；`chrome.debugger` 抓网络（要「调试」权限，页面顶部会常驻提示条）；把 `.ts` 分片列成素材（一页几百条）；用 `performance.transferSize` 覆盖 `content-length`（实测 2MB 视频报 300B）；DOM 与网络按文件名模糊匹配去重（同名的不同文件会被误合并，键必须用 URL）；把网络记录也写进 `chrome.storage.local`（浏览器重启后变成过期数据，还得自己写清理）。
- **后续**：第 2、3、7 条已被 **D-074** 修订（`frameId === 0` 只保留给图片类型、判型加入 `details.type` 与 `initiatorType`、首屏由内容脚本持续上报而不是一次性读）。

---

## D-071 扩展入库两路：图片 import 并发 3 + 单条状态机，音视频整页采集 + 轮询进度

- **日期**：2026-12-06
- **背景**：迭代 20 批次 5 把侧栏从「只看」接通到「能收」。服务端已有 `POST /api/import/url`（同步 201，D-065）与 `POST /api/collect/tasks`（yt-dlp，D-061），但扩展侧此前只探活、不发业务请求。落地要回答三件事：请求从哪个上下文发、并发怎么控、失败怎么让用户看懂。
- **决策**：
  1. **所有入库 HTTP 一律走 service worker**（`background/api.ts`）。popup / 侧栏是扩展页面，没有 `127.0.0.1:3000~3010` 的 host 权限，从它们直接 `fetch` 会被 CORS 挡；sw 有 `host_permissions`，且 `connectServer()` 已经探出**实际连上的地址**（端口会漂移，D-066）。每个请求都重新 `connectServer()`：命中记忆时只多一个 `/api/health`，服务端换端口能自愈。
  2. **图片 = `POST /api/import/url`，并发 3 队列**（`shared/importer.ts`）。N 个 worker 抢同一个游标，某条卡在慢图上时其它 worker 继续领活，比 `chunk(3)` 不会被一条慢请求拖住整批。单条状态机 `idle → queued → running → done / deduped / error`，`deduped`（重复导入）**不算失败**，单独给「已存在」徽标——批量导入撞到库里已有的图是常态。`referer` 传页面地址（绕防盗链 + 回填 `platform_source`），`file_name` 用 URL 末段，最终扩展名以服务端魔数为准。
  3. **音视频 = `POST /api/collect/tasks` + 2s 轮询 `GET /api/collect/tasks`**。直链可采，但 B 站 / YouTube 的 `<video src>` 往往是 `blob:`（播放器自拼的流），所以另给「采集本页」按钮用**页面地址**建任务，服务端 yt-dlp 才能解析。任务状态与页面解耦：切页后进度条仍在（下载是异步的），只有全部任务进入终态才停轮询。
  4. **错误码在扩展侧翻译成人话**（`shared/errors.ts`）。服务端 `ErrorBody.message` 是 `invalid url: ...` 这类内部文案，直接摆在素材行下看不懂；按 `code` 给确定中文（`INVALID_URL` → 「地址不合法：只允许公网 http(s)…」，`TOOL_NOT_READY` → 「yt-dlp 还没安装」）。`OFFLINE` / `NETWORK` / `BAD_RESPONSE` 是扩展侧自造码，未知码回落原始 message，不吞信息。
  5. **右键菜单 4 项**（`background/context-menu.ts`）：image → 单张 import；link → 图片后缀就 import、否则整页采集；video/audio 与 page → 整页采集（视频右键一律用页面地址，不用没用的 `blob:`）。注册在 `onInstalled`（先 `removeAll` 保证更新不残留），MV3 没有「列出菜单」的 API，额外把菜单清单写进 `chrome.storage.local` 供诊断 / 验收读取。
  6. **右键是无界面操作 → toolbar 徽标计数 + `chrome.storage.local` 的「最近入库」**。popup 打开时读这份记录并清徽标；侧栏批量入库也往里补（后台 `recentPush` 消息，fire-and-forget 不阻塞队列）。popup 对「采集中」的记录按任务 id 查实时进度，能走到「完成」。
  7. **勾选 / 状态按 `scopeKey`（tabId + URL + 刷新序号）隔离**，换页或刷新后旧状态自然失效，不在 effect 里同步 `setState`（React Compiler / oxlint 会拦）。已 `done` / `deduped` 的条目不再重发，失败项可重新勾选重试。
  8. **manifest 加 `contextMenus` 权限**，其余不变；`host_permissions` 仍是 3000–3010 + 站点通配（D-070）。
- **后果**：图片导入是同步下载，单请求超时放宽到 45s（不能复用探活的 1.5s），创建 collect 与列表查询用 10s；import 失败不重试（重试由用户点），但 `deduped` 会让「再入库一次」变成零副作用；popup 的「最近入库」按 URL 去重、上限 20 条，同一张图反复收藏不刷屏；右键收藏的结果只有徽标 + popup 可见，没做系统通知（避免再申请 `notifications` 权限）。
- **被否**：从 popup / 侧栏直接 `fetch` 服务端（无 host 权限、CORS 挡）；扩展侧自己做批量导入任务态（服务端明确不做批处理，D-064 已定并发 3 逐个调）；把 `deduped` 当错误显示（会让「重复收藏」看起来像失败）；音视频逐条对 CDN 直链建任务（带签名会过期、且 `blob:` 根本取不到地址）；用 `chrome.notifications` 反馈右键结果（多一个权限，popup 的记录已经够）；把入库状态写进 `chrome.storage`（按页面会话隔离更合适，刷新后本就该重新嗅探）。

---

## D-072 浏览器扩展：`<picture>` 的 AVIF 候选只用于预览，入库地址回退到 WebP / JPEG

- **日期**：2026-12-06
- **背景**：用户实测 B 站首页「浏览器明明加载了那么多图片，插件却只列出 3 条」。抓 DOM 确认：封面统一写成 `<picture><source type="image/avif" srcset="...avif"><source type="image/webp" srcset="...webp"><img src="//i0.hdslb.com/.../cover.jpg@672w_378h_1c_!web-home-common-cover"></picture>`，Edge / Chrome 实际加载 AVIF 分支。旧嗅探跟着 `currentSrc` 走，先把 `.avif` 按 D-068 的“不支持格式”拒掉，又没有再试同元素的 WebP / `img[src]`，于是整条封面被计入 `skipped.unsupported`。同时 B 站把裁剪参数写在扩展名后（`jpg@672w_...`），旧的后缀正则要求“以扩展名结尾”，连 `img[src]` 也认不出来。
- **决策**：
  1. **保持 D-068 不变：AVIF / SVG / ICO / HEIC 不入库**（服务端没有解码器）。但 `<picture>` 的多分支要逐个解析：按 `<source type>` 与 URL 后缀把不可入库候选标 `rejected`，`bestOfSrcset` 只在**可入库候选**里挑最大的；没有 `w` 描述符时不再被 AVIF 抢先。
  2. **`currentSrc` 不可入库时回退到 `img[src]`**（B 站这里是 JPEG/WebP 内容），而不是丢弃整条。原图链接 / srcset / `data-src` 的既有优先级不变，兜底只在最后追加。
  3. **预览地址与入库地址分开**：`currentSrc`（AVIF）仍可做侧栏缩略图，浏览器解得开；`url` 必须是服务端能解的地址。用 `img[src]` 兜底时 `naturalWidth` 描述的是同一张图，尺寸照常显示。
  4. **图片后缀正则允许 `@...` 参数尾缀**（`\.(jpe?g|...)(?:@[^/]*)?$`）。`content/sniff.ts` 与 `shared/media.ts` 同步更新，让 `img[src]`、`performance` 资源、`kindFromUrl` 都能认出 B 站图床的 `cover.jpg@672w_378h_1c_!web-home-common-cover`。
- **后果**：B 站首页实测从 3 条升到 36 条，入库地址是 `.webp` / `jpg@672w_...` 这类可解码内容，`image/avif` 仍被网络这一路拒绝；缩略图继续用浏览器实际加载的 AVIF，不额外增加一次下载。`@` 尾缀规则只放宽图片/音视频后缀识别，真正的类型仍由服务端魔数定。
- **被否**：打开 AVIF 入库（要改服务端解码器，超出扩展范围）；直接跟着 `currentSrc` 把 AVIF 交给 `/api/import/url`（必然 415）；把所有 `<source>` 合并成一条 srcset 再按权重挑（AVIF 的 `type` 会串到 WebP 候选上）；为 B 站写专用域名分支（图床规则其它站点也在用，`@...` 是通用尾缀）。

---

## D-073 请求头透传：浏览器原请求的 Cookie / Referer / UA 随 import 送到本机服务端

- **日期**：2026-12-06
- **背景**：对照其它扩展的实现后确认，只靠页面地址当 `Referer` 不够：不少图床校验的是**原图片请求自己的** `Referer` 与 `Cookie`，拿不到就 403。用户明确要求把这两个头传给本机软件。
- **决策**：
  1. **后台用 `chrome.webRequest.onSendHeaders` + `extraHeaders` 抓请求头**，按 `requestId` 暂存，等 `onHeadersReceived` 确认是可入库媒体后才按规范化 URL 留住 `referer / cookie / user-agent`。普通 HTML / JSON 的头不留；5 分钟过期、上限 200 条；`onCompleted` / `onErrorOccurred` 立即丢掉 requestId 那份。
  2. **请求头只存在 service worker 内存**：不进 `MediaItem`、不进 React state、不写 `storage.session` / `storage.local`，worker 回收即消失。侧栏发消息时只多带一个 `requestUrl`，真正的 cookie 由 `background/api.ts` 在发 HTTP 前补进请求体。
  3. **`requestUrl` 必须区分“浏览器实际加载的地址”和“入库地址”**。B 站封面浏览器请求的是 AVIF，DOM 嗅探把它换成可入库的 WebP/JPEG；请求头挂在 AVIF 上，拿 WebP 去查会查不到。于是 `ImportJob.requestUrl = item.thumbnailUrl ?? item.url`，`ExtensionMessage.requestUrl` 单独传给后台，不污染 HTTP 契约。
  4. **契约与服务端**：`ImportUrlRequest` 新增可选 `cookie` / `user_agent`，服务端 `fetch()` 逐跳使用；先做 CR/LF 与长度校验（Cookie ≤ 8192、UA ≤ 512），非法头当没传，不让一次导入失败。**Cookie / Referer 只对最初那个 host 使用**，跨站重定向立刻卸掉，防止把浏览器登录态带到第三方甚至被 SSRF 绕过。UA 缺省仍用服务端内置浏览器 UA。
  5. **只覆盖图片 `POST /api/import/url`**。音视频走 yt-dlp，它需要的是 cookies.txt / `--cookies-from-browser`，不是裸 header，属于另一件事。
- **后果**：防盗链资源成功率显著提高；扩展侧内存里短暂持有 cookie，但任何持久化层都看不到，服务端也不落盘、不记日志。真实 B 站首页端到端：侧栏 36 条，入库请求带 `cookie`（24 字符）、`referer=https://www.bilibili.com/`、`user_agent`（133 字符），入库 `url` 仍是可解码的 WebP。服务端单测 12/12、clippy 0 warning。
- **被否**：把 cookie 写进 `storage.session` 随快照一起持久化（worker 重启后仍留着登录态）；把 cookie 挂到 `MediaItem` 上让侧栏直接发（React state 与 popup 都会碰到敏感值）；无条件跟随重定向继续带 cookie（典型凭据外泄路径）；把裸 cookie header 塞给 yt-dlp（它不认，且登录态应走独立 cookies 文件）；照搬 `chrome.webRequest.OnBeforeSendHeadersOptions.EXTRA_HEADERS` 的写法——Chrome 不把这些 enum 暴露成运行时对象，`.filter(Boolean)` 会把 `extraHeaders` 悄悄丢掉，必须用字符串字面量。

---

## D-074 完整资源列表：放宽三处过滤 + 内容脚本持续上报 + 侧栏轮询

- **日期**：2026-12-07
- **背景**：用户实测反馈「嗅探到的资源和网页实际请求的不一致，视频 / 音频 / m3u8 一条都没有」。对着 devtools 逐条比对后定位到四处，都不是「识别规则写错」，而是入口条件与取数时机：
  1. 侧栏只在 `tabs.onUpdated` 的 `complete` 时拉一次快照，而 m3u8 / 分片 / 懒加载图都是**之后**才发出的，后台明明记着了 UI 永不显示（`NetworkSnapshot.updatedAt` 这个字段就是为轮询留的，此前全代码无人读）。
  2. `frameId === 0` + 内容脚本 `all_frames: false` 把 iframe 播放器整类挡掉；而真实视频站的播放器大量在 iframe 里。
  3. 判型只看 `content-type` 与 URL 后缀，`details.type` 完全没用——CDN 上最常见的「无后缀 URL + `application/octet-stream`」（B 站 m4s、`googlevideo.com/videoplayback`）整类判不出；`performance` 那路更死，只认后缀，也没用 `initiatorType`。
  4. `storage.session` 里的记录没有页面身份，冷启动时被无条件「按 id 补缺」；且 `persist()` 在 hydration 完成前就序列化整个 Map，会把上一份记录覆盖掉——表现为「列表里的图和这页对不上」。
- **决策**：
  1. **类型判定统一收在 `shared/media.ts` 一处**：`kindFromRequest(type, mime, url)` = MIME → `webRequest` 请求类型 → URL 后缀；`kindFromResource(url, initiatorType)` = 后缀 → `initiatorType`（`video`/`audio`/`img`）→ 清单特征。AVIF / SVG 这类「解不了」的 MIME 与后缀在任何一层都优先拒绝，`initiatorType` 不能翻案。
  2. **`frameId === 0` 只保留给 `image` 类型**：广告位绝大多数是「iframe + 图片」，按这个口径挡掉；`media` / `xmlhttprequest` / `object` 全帧放行，否则嵌入播放器永远嗅不到。内容脚本同理：DOM 只扫顶层（`all_frames: false`），`collector` 全帧跑但子框架只上报音视频与清单。
  3. **新增内容脚本 `content/collector.ts`（`document_start`、`all_frames`、独立通道）持续上报**：增量读 `performance` 条目（游标 + `seen` 去重），每 700ms 扫一次，批量 `sendMessage` 给后台。两个理由：一是它覆盖「worker 启动那一小段丢事件」与缓存命中；二是**消息本身会唤醒 worker**，等于顺手把 `webRequest` 也点亮。buffer 先 `setResourceTimingBufferSize(5000)`，`resourcetimingbufferfull` 时取走再清空（默认上限只有 250 条，一个带分片的页面很容易爆）。
  4. **侧栏每 2s 轮询网络快照，`updatedAt` 变了才换 state**：不重扫 DOM（那才是贵的），只拉后台的内存 Map。
  5. **记录带 `pageUrl` 身份**：`tabs.onUpdated` 无条件落盘一次（worker 睡着时导航，`records.delete` 返回 false，但 session 里仍留着旧页），`load()` 与 `getNetworkSnapshot()` 各校验一次，对不上整条丢弃；`persist()` 先 `await ready()` 再写，落盘前补 `pageUrl`。
  6. **304 与 206 都按真实信息处理**：304 是缓存命中（devtools 里看得见，列表里不能凭空消失）；206 的体积读 `content-range` 的 total，不再拿分段 `content-length` 充数（此前 2MB 视频显示 300KB）。
  7. **来源徽标按可信度升级**：同 URL 先由 `performance` 收下、后被 `webRequest` 看到时，`source` 从「性能」升为「网络」，`SOURCE_RANK` 与 `merge.ts` 共用一份。
  8. **单 tab 上限 400 → 600**，与 DOM 嗅探对齐。
- **后果**：真实 Chrome 158（headless + `Extensions.loadUnpacked`）实测三组用例：完整嗅探 **10/10 PASS**（m3u8 / 无后缀直链 / mp4 / 图片 / iframe 视频 / iframe m3u8 全部入列，iframe 图片不入列，`.m4s` 只计数）；worker 空闲回收后打开页面 **7/7 PASS**（首屏 5 条仍完整，记录落盘带 `pageUrl`）；侧栏实时刷新 **2/2 PASS**（面板打开后再发 m3u8，2s 内自动出现「视频 1 · 额外发现 1」）。
  **与 D-069 相反的实测结论**：Chrome 158 的 `webRequest` 事件**能够**唤醒已终止的 worker（`/api/play` 那条在 worker 确认死亡后被记为 `network`），所以「首屏一条都记录不到」更像是 worker 启动那一小段的事件丢失，而不是永久性盲区。collector 仍然保留：它覆盖启动窗口、缓存命中与 iframe，且不依赖 worker 生命周期。
- **被否**：`chrome.debugger` + CDP `Network` 做默认路径（顶部常驻「正在调试此浏览器」横幅、一 tab 只能挂一个调试器、与用户自开 DevTools 冲突、商店审核风险）；MAIN world 注入 hook `fetch`/`XHR`（crxjs 的 loader 依赖 `chrome.runtime.getURL`，MAIN world 里拿不到；且拿不到浏览器引擎自己发的 Range 请求，收益与复杂度不成正比）；把 `.ts` / `.m4s` 也列成条目（一页几百条）；对无后缀 URL 一律按视频收（会把 `manifest.json`、统计打点全变成「视频」）；把 `performance.transferSize` 当视频体积（Range 片段）。

---

## D-075 下线 popup：点扩展图标直接开侧栏

- **日期**：2026-12-07
- **背景**：popup 与侧栏内容高度重叠（服务端连接状态、当前页统计、最近入库、打开侧栏 / 素材库），用户明确要求「popup 浮层不做，点图标直接打开侧栏」。保留 `default_popup` 时点击只能弹浮层，等于多一次点击才能进主界面。
- **决策**：
  1. **action 去掉 `default_popup`**，点击行为交给 `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`。清单里不能同时写 `default_popup` 和这个开关——写了 popup 之后点击永远弹浮层。
  2. **开关在三处设置**：worker 模块顶层（冷启动即生效，用户第一次点图标就有效）、`onInstalled`（首装 / 更新）、`onStartup`（浏览器重启）。它按 profile 持久化，重复设置只是兜底。
  3. **删掉 `src/popup/` 与只服务它的协议**：`MESSAGE.pageMedia` / `PageMediaReply` / `PageMediaSummary` 和内容脚本里的 `summarizePage()`。删前确认全仓库没有第二个消费者（侧栏原本自带图片 / 视频列表，比 popup 的计数更细）。
  4. **「最近入库」的数据保留**（`background/recent.ts` + `storage.local`）：右键单张收藏的反馈仍要落地。清角标的时机从「popup 打开」改为「侧栏挂载时拉一次 `recent`」——后台 `recent` 分支本来就负责 `clearBadge()`，换调用方即可。
  5. 侧栏仍是唯一 UI：打开素材库的按钮侧栏已有，不再需要 popup 入口。
- **后果**：真实 Chrome 158（headless + `Extensions.loadUnpacked`）验证 **6/6 PASS**：`openPanelOnActionClick === true`、`action.getPopup()` 为空串、侧栏 `default_path` 正确、产物里不存在 popup 页面、侧栏页可加载。D-074 的三组回归不受影响（完整嗅探 10/10、冷启动 7/7、侧栏实时刷新 2/2）。
- **被否**：保留 popup 当「连接状态 + 快捷入口」（与侧栏重复，且违背用户明确要求）；用 `chrome.action.onClicked` 里手动 `sidePanel.open({ windowId })`（要先 `windows.getCurrent()`，多一次 await 就可能在旧版 Chrome 上丢手势；`setPanelBehavior` 是浏览器原生接管，也覆盖键盘 / 右键「打开侧栏」的入口）；顺手删掉「最近入库」记录（右键收藏后没有任何反馈，角标会永远留着）。

---

## D-076 侧栏不再「永远转圈」：`sendMessage` 回包校验 + 2.5s 超时 + 刷新页面出口

- **日期**：2026-12-07
- **背景**：D-075 之后用户点图标开侧栏，B 站首页一直停在骨架屏（`LoadingRows`），刷新按钮点了也没变化。排查发现不是嗅探慢，而是请求根本没回来：
  1. `chrome.tabs.sendMessage` 在**完全找不到接收方**时会 reject（`Receiving end does not exist`），但在**监听器还在、却没人调 `sendResponse`** 时会 **`resolve(undefined)`**——实测 8ms 返回，既不 reject 也不挂起。触发场景很常见：扩展在 `chrome://extensions` 里重载 / 更新后，页面里留着的是上一个扩展实例的内容脚本；或者页面在扩展安装之前就已经打开。
  2. `requestSniff` 把结果直接 `as SniffReply`，App 的 `.then` 里读 `domReply.ok` → `TypeError: Cannot read properties of undefined`。回调在 `setSnapshot` 之前就抛了，`.then` 链又没挂 `.catch`，于是 state 一次都没更新，`snapshot.key` 永远对不上当前页面 → `stale` 恒为真 → 骨架屏永久显示。
- **决策**：
  1. **所有 `sendMessage` 回包都要过 DTO 校验**（`shared/client.ts` 的 `isReply()`）：`health` / `network` / `sniff` / `callBackend` 四处都改。拿不到 `{ok: boolean}` 形状就折成 `{ ok: false, error: … }`，错误文案指向「刷新页面」而不是抛异常。
  2. **再加一层 2.5s 超时**（`withTimeout`）：真实世界里还存在「端口真的挂着不关」的情况（页面正在卸载、worker 启动中），光靠 undefined 校验救不了。原 promise 先挂空 catch，避免竞速输掉之后变成未处理的拒绝。
  3. **App 的 `Promise.all` 补 `.catch`**：不论哪条路以什么方式失败，都必须落一次 `setSnapshot`。状态机不能依赖「then 一定成功」这个假设。
  4. **错误态给「刷新页面」按钮**（`chrome.tabs.reload(tabId)`）：内容脚本失效时点「重试」没用（消息还是发给那个死掉的实例），必须让页面重新注入；重载触发 `tabs.onUpdated` 的 `complete`，侧栏会自动重嗅探，不需要用户再点。
  5. **快速路径优先**：`undefined` 回包只重试一次（400ms，覆盖"页面正在注入"），不等满 2.5s——实测从 2.5s 降到 406ms。
- **后果**：`ui.mjs` **6/6 PASS**——先在扩展安装前打开页面（模拟无内容脚本），侧栏 3s 内出现「无法读取这一页的素材 / 当前页面没有可用的内容脚本」+「刷新页面」+「重试」，点刷新后自动恢复出条目（`photo.jpg · 图片 · 80×80`）。`client.test.mjs` **11/11 PASS**（undefined 回包、正常 DTO 透传、真正挂起 2.5s 兜底、health/network 空回包、无接收方仍走原提示）。D-074 回归不受影响：完整嗅探 10/10、冷启动 7/7、实时刷新 2/2。
- **被否**：超时后自动 `tabs.reload`（用户可能正在播放 / 填表，替他刷新页面是不可接受的副作用）；只加超时不做 `undefined` 校验（快速路径仍会崩，且每次都要白等 2.5s）；在 `sendMessage` 外面套通用重试（对失效脚本重试无意义，只会重复踩同一个坑）；把 `snapshot.status` 直接由 promise 的 settle 决定（仍然假设「一定会 settle」，这次就是被这个假设坑的）。

## D-077 骨架屏必须有寿命：标签页解析加 1.5s 截止 + 6s 看门狗 + 「重新载入侧栏」

- **日期**：2026-12-07
- **背景**：D-076 上线后用户反馈「刷新了还是转圈」。用 Edge 155（用户实际用的浏览器，扩展从 `apps/browser-extension/dist` 解包加载）+ 本地站点与 B 站首页实测，**嗅探链路本身是通的**（B 站首页 26 条、三路合并正常、`额外发现 1 条`），所以问题不在判型/过滤/轮询。留在「转圈」这一状态唯一成立的解释是：**状态机根本没跑起来**，而 UI 缺一条能从这种状态里爬出来的路。两个真实成因：
  1. **侧栏页面的扩展上下文变成孤儿**：扩展在 `edge://extensions` / `chrome://extensions` 里被重载后，已经打开着的面板不会自动关闭，但 `chrome.windows.getCurrent()` / `chrome.tabs.query()` 的 Promise **既不 resolve 也不 reject**。`sync()` 卡在 `await` 上 → `tab` 永远是 `null`、`tabReady` 永远是 `false` → `stale` 恒为真 → 骨架屏永不结束，而且没有任何错误可显示。此时用户点「刷新页面」完全无效（问题不在网页），点「重试」也一样。
  2. **`dist` 被 dev server 改写成了 CRXJS dev 产物**：`pnpm dev:ext` 一启动就会把 `dist/manifest.json` 和 `src/sidepanel/index.html` 换成 dev 版——面板页只是个「CRXJS DEV MODE / Connecting to the Vite dev server…」加载页（每 ≤5s 重试一次，页面上还有 pulsing 圆点），必须能连上 `http://localhost:5174` 才会换成真界面。而本项目自己的约定是**统一用 `127.0.0.1`**（`localhost` 可能解析成 `::1`，Vite 只绑在 127.0.0.1）。dev server 没起、或 Edge 走 IPv6 连不上，面板就会永远停在那个加载态。
- **决策**：
  1. **`resolveTargetTab()` 带截止时间**（1.5s）并返回 `{ tab, reason: "ok" | "none" | "timeout" }`：`timeout` 单独区分，因为它是「上下文废了」而不是「这窗口没标签页」。超时后 UI 直接说明原因并给「重新载入侧栏」（`location.reload()`）——孤儿上下文只能整页重载。
  2. **骨架屏看门狗**（`WATCHDOG_MS = 6s`）：正常路径最慢也只到 `client.ts` 的 2.5s 超时，所以 6s 还在 loading 一定不是「慢」而是「卡」。到点转成失败态，文案带 `tabId` 与两条出口（刷新页面 / 重新载入侧栏）。
  3. **失败态记录 `console.warn`**（`[MediaForge] 页面嗅探失败` + 原因），以后拿控制台就能定位是脚本失效还是页面不支持。
  4. **交付/验收用生产构建**：`vite build` 出来的 `dist` 不依赖 5174，面板与内容脚本都是本地文件。dev 模式只用于开发时看 HMR，改完要回到 `vite build` 再 reload 扩展。
- **后果**：`target-tab.test.mjs` **7/7 PASS**（正常解析 0ms；`windows.getCurrent` 永不回包 → 304ms 返回 `timeout`；两个 API 都挂 → `timeout`；两个 API 都抛 → `none`；没有激活页 → `none`；`isSniffable` 只认 http(s)）。`watchdog.mjs` **5/5 PASS**（用 `Page.addScriptToEvaluateOnNewDocument` 把 `chrome.tabs.query` / `chrome.windows.getCurrent` 换成永不回包 → 面板 **1637ms** 出现「读不到当前标签页…点「重新载入侧栏」」，不再是骨架屏）。回归：Chrome 158 与 Edge 155 各跑一遍「本地站点 + 侧栏页」→ 列表 3 条、`额外发现 1 条`、直接嗅探 2 条，均正常；B 站首页 26 条正常。
- **被否**：把 `chrome.windows.getCurrent()` 换成同步的 `chrome.tabs.query({currentWindow:true})`（同样是异步 Promise，孤儿上下文里一样不回包）；超时后自动 `location.reload()` 循环重试（面板会无限自刷，用户看不到任何解释）；把 `dist` 提交成 dev 产物（浏览器一开就不能独立工作，等于给每个使用者装了个「必须有 5174」的隐式依赖）；只在 README 里写「记得用 127.0.0.1」（文案管不住 `pnpm dev:ext` 自动改写 dist）。

---

## D-078 嗅探补漏：页面身份下放到条目、补 `onResponseStarted`、Shadow DOM、AVIF 可列

- **日期**：2026-12-07
- **背景**：用户反馈「很多资源嗅探不到」。对照参考实现（anycdm 插件 `background/common/webRequest.ts`）逐条排查，定位到四个互相独立的漏点：
  1. **`pageUrl` 对不上就整表删除**（`background/network.ts` 的 `getNetworkSnapshot`）。SPA（B 站 / 小红书 / YouTube）用 `pushState` 换路由时，`tabs.onUpdated` 触发 `loading` → `records.delete(tabId)` → 但页面并没有重新加载，素材还在，网络记录却清空了。参考实现是按条目过滤（`item.winId !== activeTabId`）。
  2. **只听 `onHeadersReceived`**。MV3 下 Service Worker 拦截后返回的响应（PWA、图片 CDN 命中缓存）经常不触发该事件；参考实现用 `onResponseStarted`，并且不判 statusCode。
  3. **DOM 嗅探穿不透 Shadow DOM**：`document.querySelectorAll("img, video, audio")` 拿不到 shadowRoot 里的媒体元素，现代播放器 / Web Components 站点整片漏掉。
  4. **AVIF 被直接丢弃**：命中 `REJECTED_IMAGE` 就计入「不支持格式」，而 B 站 / 知乎 / 小红书的图片大量就是 AVIF。用户看不见就等于漏了。
- **决策**：
  1. **页面身份下放到条目**：`MediaItem` 增加 `pageUrl`，`getNetworkSnapshot` 只丢弃 `pageUrl` 对不上的条目，不再删整个标签页的记录。导航时仍清空（换页语义不变），但 SPA 路由变化不会误杀。
  2. **补 `onResponseStarted`**：与 `onHeadersReceived` 并行监听，按 `requestId` 去重（先到先记），并去掉 `statusCode` 白名单（只保留「有 content-type 才算」）。`206` 的 `content-range` 解析逻辑不变。
  3. **Shadow DOM 递归**：DOM 嗅探在 `document` 之外递归 open shadow root，深度上限 3 层、总元素数上限不变（600）。
  4. **AVIF / SVG / ICO 照常列出**：`MediaItem` 增加 `importable`；不可入库的条目在列表里显示并标记「不可入库」，勾选后入库按钮禁用并说明原因。宁可让用户看到一条不能点的，也不要静默吞掉。
  5. **`.ts` 不再无条件当分片**：只有本页出现过 `.m3u8` / `.mpd` 清单时才把 `.ts` / `.m4s` 计入分片，否则按视频收（`.ts` 也可能是完整 TS 容器）。
- **后果**：SPA 站滚动后切路由再切回，新路由素材正常进列表；Shadow DOM 站的图片能列出；AVIF 条目可见且标注。回归项：D-074 的三路合并、D-068 的 srcset 优先级、250 图压测分页均不受影响。
- **被否**：把 `MAX_PER_TAB` 提到 2000 硬扛（只是把问题推后，SPA 清空照样发生）；用 `chrome.debugger` 抓所有响应（顶部常驻调试横幅，普通用户不可接受）；把 AVIF 入库（服务端没有解码器，`detect_image` 会 422）；`.ts` 一律当分片（误杀 TS 容器直链）。

---

## D-079 链接解析走服务端 yt-dlp probe，不走浏览器直下

- **日期**：2026-12-07
- **背景**：参考插件（anycdm）的「解析」用本地 JS 提取器（40+ 站点规则）+ `chrome.downloads.download` 直连 CDN。两个问题：提取器随站点改版即失效；浏览器直下不带 Referer / Cookie（防盗链站 403）、DASH 音视频无法合并、下载完进不了素材库。用户明确要求「默认使用服务端的 yt-dlp」。
- **决策**：
  1. **新增 `POST /api/collect/probe`**：`yt-dlp -J --no-playlist --skip-download`，超时 30s，按 URL 缓存 5 分钟。返回 `kind / title / uploader / duration_ms / thumbnail_url / provider / is_playlist / formats[] / route`。
  2. **`route` 由服务端判定**：图片（后缀或 HEAD 的 `content-type: image/*`）→ `import`，前端走 `POST /api/import/url`；其余 → `collect`，走 `POST /api/collect/tasks`。前端不重复实现判型。
  3. **`format_id` 精确选格式**：契约 `CreateDownloadRequest` 新增 `format_id`，`download_args` 支持 `-f <id>`；校验不许以 `-` 开头（同 URL 的参数注入防护）。没有 `format_id` 时沿用 4 档 `quality`。
  4. **SSRF 复用**：probe 是用户手输任意地址，风险高于 import。直接把 `assets/import.rs` 的 `ensure_public_url` 提成 `pub(crate)` 供 `collect::probe` 调用（私网 / 回环 / 链路本地拒绝逻辑只有一份，没有为它单独开 `utils/net.rs`）。
  5. **拖拽入口**：侧栏 `dragover` / `drop` 必须无条件 `preventDefault`，否则浏览器会把面板导航到该 URL（面板直接废掉，只能关掉重开）。同时提供输入框粘贴，拖拽只是加分项。
  6. **不抄 `chrome.downloads`**：所有下载仍由服务端执行，扩展只负责建任务与显示进度。
- **后果**：粘贴 B 站链接 → 解析出标题 / 时长 / 格式 → 选 720P 建任务 → 入库带 `source_url` 与 `platform_source`。图片直链解析后走 import 同步入库。
- **被否**：在扩展里内置站点提取器（维护成本极高）；用 `chrome.downloads` 直下（防盗链、DASH 合并、入库三件事都做不了）；让前端自己判 `route`（判型逻辑会与服务端漂移）。

---

## D-080 侧栏改卡片网格 + 平铺筛选条，尺寸靠卡片回填

- **日期**：2026-12-07
- **背景**：侧栏原来是「一行一条」的列表 + 类型页签 + 排序下拉。要加分辨率 / 大小 / 方向筛选时暴露出两个前提问题：**列表里看不出图长什么样**（用户不知道该筛什么），以及**大量条目根本没有尺寸**（懒加载图的 `naturalWidth` 在嗅探瞬间是 0，`performance` / 网络两路也拿不到），分辨率筛选等于随机丢条目。
- **决策**：
  1. **列表改卡片网格**：`repeat(auto-fill, minmax(140px, 1fr))`，缩略图 `aspect-4/3` 占主体，格式 / 尺寸 / 体积压在图上的角标里。侧栏最窄 320px 时是 2 列，拉宽到 480px 自然变 3 列，不用断点。
  2. **尺寸在渲染时回填**：`<img onLoad>` 写 `naturalWidth/naturalHeight`，无封面的视频用 `<video preload="metadata">` 的 `onLoadedMetadata` 拿**视频本身**的分辨率（不能拿封面尺寸代替——B 站封面 672×378、视频 1080p）。回填值按 `sniffKey` 隔离存在 App 里，叠加在合并结果上，`MediaItem` 本身不写回（嗅探结果是纯数据，不因渲染而变）。
  3. **筛选条平铺、不放进抽屉**：侧栏只有 320–480px，抽屉一开就看不见列表了。类型做成分段按钮带条数，其余（分辨率 / 大小 / 格式 / 方向 / 排序）各一个原生 `<select>`；选中非默认值时描边高亮，另有「清除」。
  4. **未知值不参与筛选**：尺寸或体积为 `null` 的条目**不会被筛掉**（`matchesFilter` 只在有值时比较）。宁可留一条角标是「—」的，也不要让用户以为扩展又漏了。同理「隐藏小图」对尺寸未知的图片不生效。
  5. **不可入库的条目不可勾选**：`importable === false`（AVIF / HEIC）的卡片降透明度、顶部挂「不可入库」，按钮 `disabled`——列出但不让点，比静默吞掉诚实（承 D-078）。
  6. **两个功能平铺在顶部**：「嗅探」与「解析」是并列入口，用一排两个按钮切换，不做 Tabs 组件（侧栏顶部每一像素都要省给列表）。
- **后果**：B 站首页这类页面嗅探出 100+ 张图时，用户能按「≥1080p + 横图 + > 1MB」三步筛到真正想要的；懒加载图在滚动到之后补上尺寸，筛选结果随之更新。回归项：D-074 的三路合并顺序、D-075 的侧栏入口、250 图压测的分页（`PAGE_SIZE` 60 不变，只是每页从 60 行变 60 格）均不受影响。
- **被否**：把筛选做成抽屉 / 弹层（侧栏太窄，开着就看不见结果）；在嗅探阶段就等所有 `<img>` 加载完再返回（会把嗅探从毫秒级拖到秒级，且懒加载图根本不会加载）；把回填的尺寸写进 `chrome.storage` 的嗅探快照（渲染态污染数据层，换页后要清理，得不偿失）；用 `IntersectionObserver` 只在可见卡片上回填（实现更复杂，而 `preload=metadata` 本身已经是按需拉取）。

---

## D-081 解析结果累积成历史列表，「解析本页」做成显式按钮

- **日期**：2026-12-07
- **背景**：D-079 的解析面板只有「一个当前结果」：每次 `parse()` 先 `setResult(null)`，新解析一发起，上一条的标题、格式列表、已选画质全没了。实际用法却是**连着解析好几个链接再逐个下载**——用户拖第二个链接进来时，第一个的格式列表正好还在看。另一件事：用户反馈「当前页面也要解析」，但当前页**拖不进来**（拖拽只能拖页面里的元素，拖不进页面自身），而 D-079 只做了粘贴 / 拖拽入口，「解析本页」是第二行一个 ghost 小按钮，基本看不见。
- **决策**：
  1. **解析记录按地址累积**：`ProbeEntry[]`，`url` 当主键，最新的排最前，上限 12 条；同一地址再次解析只**刷新并置顶**那一条，不新增重复项。每条独立保存 `state / result / error / selector / referer`——选中的画质跟着条目走，不会因为解析了别的链接被重置。
  2. **并发解析各自独立**：去掉「只认最后一次」的全局 `seq`，改为每条带自己的 `seq`，回包时按 `url + seq` 匹配；连续拖三个链接会并行解析，先回来的先显示，不会互相覆盖。
  3. **状态放模块作用域**：顶部「嗅探 / 解析」是互斥视图，切走时 `ProbePanel` 会卸载。状态若挂在组件里，「切去嗅探看一眼再切回来」就等于清空。改用模块级 store + `useSyncExternalStore`，卸载重挂仍然在；比把状态提升到 `App` 干净，也不需要在 effect 里同步。
  4. **「解析本页」用 secondary 按钮放第一排**：与「从剪贴板」并列，读不到标签页地址时 `disabled` 并说明原因；解析中显示 spinner。当前页是视频页时这是唯一可行入口（页面 `blob:` 流拖不出来）。
  5. **条目可折叠**：默认展开刚解析的那条，其余折叠成一行（缩略图 + 标题 + 格式数 / 失败原因），点标题展开；折叠不等于删除，配合顶部「清空」一次性收拾。
  6. **失败也留着**：解析失败的条目保留并显示服务端原因（如 `INVALID_URL 拒绝内网地址`），带「重试」。错误信息本身是有用的（用户能看出是链接不对还是服务端没起），静默消失反而让人重复踩坑。
- **后果**：连着解析 B 站、YouTube、图片直链各一条后，三条结果同时在场，可以逐个挑画质下载；重复解析同一地址不会把列表撑成重复项。回归项：D-079 的服务端 probe 与 `format_id` 下载链路未改；解析请求仍不套 2.5s 超时（视频页解析十几秒）。
- **被否**：把历史塞进 `chrome.storage`（解析结果含几十个格式，跨会话恢复价值低，还要处理过期与容量）；做成「解析队列 / 批量下载」（用户要的是逐个确认画质，不是无人值守）；给「解析本页」加自动解析（打开侧栏就跑一次 yt-dlp，大多数页面是普通网页，白烧一次进程）。
## D-074 网页素材：链接与摘录就是素材，`asset_kind` 区分，没有收集箱与已读状态

- **日期**：2026-12-07
- **背景**：需求是「看到好的就保存起来」——网页稍后阅读、收藏、选中文本存素材。先后做过两版：第一版是独立收集箱（`saved_items` 表 + `/api/saved` + 独立页面 + `read_later` 状态），被明确否掉——**所有东西都该是素材**，稍后阅读只是「存个链接」，不该多一套库、多一个入口、多一个状态。
- **决策**：
  1. **链接与摘录都是 `assets` 的一行**，用 `asset_kind` 区分 `file` / `link` / `text`。列表、搜索、标签、合集、批量、回收站全部零改动复用；没有「收集箱」页面，也没有 `/saved` 路由。
  2. **不新增表、不重建 `assets`**：`file_path` 仍 `NOT NULL`——链接存 URL、摘录存空串；把「同一路径唯一」的部分索引改成 `AND asset_kind = 'file'` 即可放行，另加 `source_url` 上 `asset_kind = 'link'` 的唯一索引做网址去重。`saved_items` 直接 `DROP`。
  3. **只存网址，不抓正文**。抓正文要处理动态渲染、登录墙、懒加载、防盗链，失败率高且要长期维护；存 url + 标题是纯本地写入，成功率接近 100%。真正的「稍后再读」发生在用户点开链接那一刻。
  4. **不做待读/已读**。状态只会让「收藏」变成又一件要维护的事，用户明确不要。
  5. **摘录正文进 `description`**：该字段本来就被 `assets_fts` 收录，摘录因此天然可搜，不必新开一列或另建索引；上限沿用描述字段的 2000 字。
  6. **凡「当文件用」的地方都要让开**：`/content` 对非文件回 415；删源文件、还原补缩略图/主色都只对 `file` 执行；还原冲突检查文件看路径、链接看网址、摘录不检查（空串会让所有摘录互相判冲突）。
  7. **只存不访问，所以不做 SSRF 拦截**：`normalize_url` 只校验 `http(s)`，内网文档也能收藏——与 `import/url` 的严格校验是两件事。
  8. 扩展右键三项：收藏本页链接 / 收藏此链接 / 保存选中文本，全部走 `/api/assets/*`，结果写「最近入库」+ 徽标。
- **后果**：库里只有一种东西——素材；链接卡片显示域名、点开原页，摘录卡片直接显示正文。真实库（31 条素材、已应用 0010）升级 0011 无损；链接/摘录在搜索里能按标题、正文、域名命中（中文按 token，词中片段仍受 T-01 限制）。服务端 269 单测、clippy 0 warning，三端构建通过。
- **被否**：收集箱独立表 + 独立页面（两套库、两个入口，且要额外维护状态）；给 `assets` 加一堆 link 专用列（`link_url` / `note_content` 之类，等于在表里开特例）；把 `file_path` 改成可空（SQLite 要重建整张表，风险远大于收益）；用 `(url, kind)` 复合唯一（同一页既收藏又摘录会互相挡）；收藏时同步抓正文（失败率高，用户此刻也不需要正文）；把摘录另存 markdown 文件再入库（凭空产生磁盘垃圾）。

---

## D-075 网页剪藏：正文提取放扩展侧，图片本地化后以 `mf-asset://` 占位

- **日期**：2026-12-07
- **背景**：迭代 23 的 link 只存 URL + 标题。用户要求「不止存个链接，还要存网页内容」：抓 HTML → 提正文 → 转 markdown → 图片下载到本地 → 能索引显示。同时确认「采集本页」的 yt-dlp 入口对普通网页（baocut、知乎）必然 `Unsupported URL`，不能承担这件事。
- **决策**：
  1. **正文提取放在扩展 content script**（`@mozilla/readability` + `turndown`），不放服务端。服务端用 HTTP 抓只能拿到未登录、无 JS 执行的 HTML；用户浏览器里已登录、已渲染的 DOM 才是最终形态。代价是内容脚本 +51 KB。
  2. **正文存 `assets.content`，与 `description` 分开**。描述是「摘要 / 用户备注」，有 2000 字编辑上限；正文动辄上万字，且用户不该在描述框里编辑整篇文章。
  3. **仍是 `asset_kind='link'` 的一条记录**：`/api/assets/clips` 按 `source_url` 命中已有 link 时补正文、不新建，延续 D-074 的「一条素材」。正文再次剪藏时覆盖（反映最新版本），标题只在本次带了才覆盖。
  4. **图片是独立的 `file` 素材**，逐张走既有 `/api/import/url`，因此天然复用 referer/cookie/UA 绕防盗链、SSRF 防护、缩略图与颜色提取；正文里以 `mf-asset://<asset_id>` 占位。
  5. **占位符而不是相对路径**：Web 前端在 5173，`/api/...` 会解析到前端自己的源；服务端也不知道自己的对外地址（端口漂移，D-066）。把「用哪个 base」交给前端在渲染时决定。
  6. **`content` 只在详情接口返回**，列表与搜索不带——一页 50 条各带几万字会把响应撑到几 MB。搜索靠 FTS 的 `content` 列，不靠响应体。
  7. **失败静默退回「只存链接」**：提不出正文（首页 / 列表页 / 图片墙）、服务端拒收，都不留半截正文、不打扰用户。单张图失败只记 warn 并保留原地址，不阻断整篇。
  8. **SSRF 边界变了**：D-074 的 link 只存不访问，剪藏要真下载图片，所以复用 `NetPolicy::PUBLIC`（禁内网、限 5 次重定向、单张 100 MB）。
  9. yt-dlp 入口改名为「下载本页音视频到 MediaForge」并排到剪藏之后，避免继续被当成「存网页」。
- **后果**：真实库（34 条素材、已应用 0012）无损，FTS 回填 34 行；剪藏正文按中文整串命中（词中片段仍受 T-01 限制）；服务端 271 单测、clippy 0 warning，三端构建通过。
- **被否**：服务端抓 HTML（登录墙 / 动态渲染 / 懒加载全丢）；正文塞 `description`（2000 字上限 + 语义冲突）；新建 `web_clips` 表（同一条链接会变成两条，破坏一条素材原则）；新建 `clip` 类型（列表 / 搜索 / 回收站都要为新类型加分支，收益不如复用 link）；把正文存成磁盘上的 .md 文件再入库（凭空产生文件、回收站语义变复杂）；正文里保留原站图片地址（防盗链下显示不出来，等于没存）。

---

## D-076 网页截图：截图是 `file` 素材 + `capture_kind` 标记，字节由扩展上传并逐屏拼接

- **日期**：2026-12-07
- **背景**：迭代 20 的右键菜单只有「收藏图片 / 剪藏 / 选中文本」，用户要补上整页截图与区域截图。初版设想是给 `assets` 加 `asset_kind = 'image'`，落地前发现代价远大于收益。
- **决策**：
  1. **截图就是普通 `file` 素材**，PNG 落 `{data_dir}/imports/yyyyMM/`，缩略图 / 预览 / 抽色 / FTS / 回收站全部复用。新增 `assets.capture_kind`（`page` / `region` / NULL）只表达「怎么来的」。
  2. **不新增 `AssetKind`**：新 kind 会把它踢出 `file` 分支——`/content` 直接 415、缩略图任务跳过、还原冲突检查再加一条分支——换来一个只用来打角标的值。`asset_kind` 保持「怎么存的」（文件 / 链接 / 摘录），语义不被稀释。
  3. **字节必须由扩展上传**：截图只存在于用户浏览器（登录态 / `blob:` / 画布），服务端无从下载。新增 `POST /api/assets/screenshots`，请求体是**原始 PNG**，元信息（`page_url` / `title` / `kind`）走 query——不套 JSON+base64 省掉 33% 膨胀，也不用自定义请求头触发 preflight。
  4. **该路由单独叠 `DefaultBodyLimit::max(32MB)`**：axum 默认 body 上限 2MB，整页截图会先被框架 413 掉，根本走不到业务校验。`router.rs` 用 >2MB 的噪声 PNG 做回归。
  5. **整页走逐屏拼接**（`captureVisibleTab` + `OffscreenCanvas`），不用 `chrome.debugger`：后者虽然一次成像、零接缝，但要申请 `debugger` 权限、页面顶部常驻「正在调试」横条。代价是三个坑，均已处理——隐藏 `fixed/sticky` 元素（否则每屏一条导航重影）、屏间等 550ms（每秒 2 次硬限流）、贴图基准用**实际** `scrollY`（最后一屏会被夹回 `pageHeight - viewportHeight`）。
  6. **高度上限 30000 CSS 像素**，超出截前 30000px 并在反馈里说明；与 32MB 体积上限一起兜底。
  7. **区域截图先拍帧再铺遮罩**：顺序反了遮罩与提示条会印进图里。选区按 `dpr` 放大后裁切，并夹进图内边界。
  8. **同内容判重、同页多张共存**：不按 `source_url` 判重（一页可以截很多张），只按内容哈希判重（命中就删掉本次副本、返回已有素材）；文件名 `{标题} - 整页截图.png`，撞名加 ` (2)`，与新记录才写 `capture_kind`。
- **后果**：真实库副本已应用 0013——迁移前后 94 条素材不变，上传两张截图后 96 条（同内容那张判重不新增），原图字节一致、缩略图正常生成；服务端 276 单测、clippy 0 warning，三端构建通过。整页截图的拼接接缝、懒加载页面表现仍需装扩展人工实测。
- **被否**：新增 `asset_kind='image'`（见 2）；`chrome.debugger` 一次成像（权限与调试横条代价太大）；截图套 JSON + base64（+33% 体积）；服务端抓页面再渲染截图（拿不到登录态与真实渲染）；按 `source_url` 判重（同一页只能存一张）。

---

## D-077 列表返回 `has_content`（现算），不把正文塞进列表

- **日期**：2026-12-07
- **背景**：卡片要区分「带正文的剪藏」与「纯链接」，但正文只在详情接口返回（D-075 第 6 条），卡片拿不到任何标记。
- **决策**：`ASSET_COLUMNS` 里加 `CASE WHEN a.content IS NOT NULL AND a.content <> '' THEN 1 ELSE 0 END AS has_content`，`AssetRow.has_content: i64` → `AssetDTO.has_content: bool`。**不新增数据库列**：布尔是正文的派生属性，落库就多一处要维护的冗余；现算成本可忽略（`content` 本来就是表内列，比较长度不读全量）。
- **后果**：列表 / 搜索 / 详情 / 查重四处共用同一份列常量，一处改动全链路生效，不会出现某条链路漏字段。DTO 加 `#[serde(default)]`，旧前端不受影响。
- **被否**：新增 `has_content` 列（冗余、要写迁移与回填）；列表直接带 `content`（一页 50 条各带几万字，响应几 MB）；前端逐条查详情（N+1，一页 50 次请求）。

---

## D-078 剪藏配图记 `attachment_of`：图片只活在正文里，不进素材列表

- **日期**：2026-12-08
- **背景**：迭代 24 把正文图片下载成本地 `file` 素材，白拿了缩略图 / 判重 / 抽色 / FTS，但用户反馈「一篇文章带 8 张图，素材库就多 8 条卡片」，真正的收藏被淹没。
- **决策**：
  1. **新增 `assets.attachment_of`**（指向宿主素材 id，NULL = 独立素材），不新增 `AssetKind`：附件仍是普通 `file`，「`/content` 可用、缩略图照生成、回收站照管」这些行为一条都不用改，只是不参与浏览。
  2. **可见性只在一处定义**：`db::VISIBLE_FILTER = "a.deleted_at IS NULL AND a.attachment_of IS NULL"`，被列表、搜索（含 `/api/search/ids` 与语义检索候选池）、重复检测三处复用。各写一遍必然漂移成「列表看不到、搜索能搜到」。
  3. **只标本次新下载的图**（`deduped = false`）：命中已有素材时不改归属——那可能是用户自己存的图，也可能是另一篇剪藏正在用的图，改成隐藏附件不可逆。标记与写正文同一个写事务，避免图片在列表里闪一下。
  4. **存量回填**：启动时扫 `content LIKE '%mf-asset://%'` 的链接、抽出被引用的 id 补标，幂等、失败只告警。
  5. **彻底删除主素材时连带清孤儿附件**（行 + 缩略图 + FTS + 源文件），但要求「宿主行彻底不存在」且「没有活素材在正文里引用它」。后者防共用图被误删：同图按内容哈希只落盘一份，两篇剪藏引用同一张时删一篇不能毁另一篇。软删不动附件，用户还可能还原。
- **后果**：真实库副本迁移后回填 55 张、列表 96 → 41 条；新建剪藏后列表只 +1，图片 `/content` 200、搜索只命中文章；彻底删除后剪藏行、配图行、磁盘文件同时消失。
- **被否**：新增 `asset_kind='attachment'` / 独立 `clip_images` 表（前者要改所有文件语义分支，后者丢掉缩略图与 `/content`）；把正文图片全部外链不落盘（防盗链 + 原站删图就没了）；删除主素材时不论引用关系一律删附件（共用图会裂）。

---

## D-079 区域截图「拖 → 调 → 确认」：松手不落地，调整期间锁滚动

- **日期**：2026-12-08
- **背景**：迭代 25 的区域截图 `pointerup` 即 `resolve`，手抖框偏了只能重来。用户要求「框选后应显示框，可调位置尺寸」。
- **决策**：
  1. 三态交互：`draw`（遮罩上按下重画）→ `move` / `resize`（框内拖动、八个把手改大小）→ 确认（`确认` 按钮 / `Enter` / 双击框内）；`取消` / `Esc` 放弃。
  2. **调整期间锁滚动**：`wheel` / `touchmove` 用非 passive 监听 `preventDefault`，空格与方向键也拦掉。原因是那一帧在遮罩出现前就拍好了，画面一动裁切坐标就和图像对不上——宁可挡住，也不给出错位的截图。
  3. **框出现后整层半透明退成透明**，压暗交给框的 `box-shadow`：否则框内会被自己叠暗一层，看不清选中的是什么。
  4. **尺寸实时显示**（`宽 × 高`），并给最小 8px 夹持（拖 <8px 视为误点直接丢弃；确认时 <4px 只提示不退出）。
  5. `setPointerCapture` 捕获指针：划出窗口再松手也能收到 `pointerup`，不会留下关不掉的遮罩。
- **后果**：Edge headless + CDP 实测：拖框 400×260 → 拉 SE 把手 560×420 → 内部拖动位移 (−40,−40) → Enter 回传 `{260,160,560,420}`、遮罩移除。
- **被否**：`chrome.debugger` 一次成像（权限与顶部调试横条，见 D-076）；把整帧 dataURL 回灌页面做「冻结画面」（几 MB 消息、性能与 CSP 都不划算）；松手后弹系统级确认对话框（打断感强，且不如直接在框上拖直观）。

## D-082 三栏常驻：详情从浮层抽屉改成右侧第三栏

- **日期**：2026-12-08
- **背景**：用户要求布局「和其他素材管理软件一样」，三栏结构并整体美化。原来详情是 `Sheet` 浮层（440px + 遮罩），打开就盖住网格，本质仍是两栏。
- **决策**：
  1. 详情改为 `main` 的同级 `<aside>`，常驻 360px、`border-l` 分隔；未选中时渲染空态而不是不渲染，保证栏宽稳定。
  2. 工具条右侧一个按钮折叠详情栏，折叠后网格按剩余宽度重排（1440 下 3 → 5 列）。
  3. **`< 1180px` 自动收起**详情栏，放大回来不自动弹开：窄窗下 360px 会把网格挤成一条，但用户手动展开的意图要保留。
  4. 视觉统一走 `globals.css` 令牌：`--radius 0.75rem`、`--shadow-card/-hover/-float`、系统无衬线字体、靛蓝主色；按钮基类 `rounded-none → rounded-lg` 一处改全局生效。
  5. 双主题默认跟随系统，三档切换存 `localStorage("hdm.theme")`，首帧 class 由 `index.html` 内联脚本先落，避免闪白。
  6. 卡片新增「正在预览」态（淡描边），与 Ctrl/Shift 的「选中」（实描边 + 勾）区分。
- **后果**：三栏在 1440/1280/1000 三档实测正常；列表视图列宽收窄到 690px 后 `scrollWidth === clientWidth`，不再横向滚动。业务逻辑与接口零改动。
- **被否**：保留 `Sheet` 只在宽屏改成常驻（两套壳，状态与焦点管理翻倍）；详情栏拖拽调宽（本轮不做，见迭代 27 §5）；窄窗把详情做成覆盖式浮层（又回到遮罩遮挡的老问题）。

---

## D-083 去掉原生标题栏，自绘标题条 + 窗口按钮

- **日期**：2026-12-08
- **背景**：Windows 原生标题栏（浅色系统条 + 系统按钮）与改版后的界面割裂，且侧栏品牌与标题栏文字重复。用户要求去掉。
- **决策**：
  1. `tauri.conf.json` 主窗口设 `decorations: false` + `shadow: true`。**不要自己实现缩放边框**：tao 0.38 在 `WM_NCCALCSIZE` 里返回 0 去掉非客户区，并在 `WM_NCHITTEST` 里按 `SM_CXFRAME/SM_CYFRAME` 做边缘命中（带 shadow 时只额外补顶边），所以窗口仍可拖边缩放、保留 DWM 阴影，最大化时也按工作区避开任务栏。
  2. 标题条 `apps/web/src/features/desktop/TitleBar.tsx`：36px，`bg-sidebar` 与左栏同色，左侧应用图标 + 名称，右侧最小化 / 最大化-还原 / 关闭（46px 宽，关闭悬停红）。
  3. 拖拽用 `data-tauri-drag-region="deep"` 挂在整条 `<header>` 上：`deep` 让子树任意位置都能拖，`<button>` 属可点击元素会自动阻断拖拽，不必逐个元素加属性；双击由 Tauri 内部脚本转成 `internal_toggle_maximize`。
  4. 侧栏 60px 品牌块删除（品牌已上移），导航直接从顶部开始。
  5. `capabilities/default.json` 补 `core:window:allow-minimize / toggle-maximize / maximize / unmaximize / close / start-dragging`（`core:default` 只给了读状态和 `internal-toggle-maximize`）。
  6. 外壳 `DesktopFrame` 只在 `isTauri()` 为真时套「标题条 + 内容」的 `h-screen` 列；浏览器里原样返回 children。配套把 `html/body/#root` 高度设 100%、`LibraryShell` 的 `h-screen` 改 `h-full`，否则会多出 36px 溢出。
- **后果**：Windows 上无原生标题栏，标题条与左栏同色连成一片；按钮的 IPC 权限已实测（最大化 → `is_maximized` 为 true 且图标切成「向下还原」，还原、最小化同样生效）。代价是 Win11 悬停最大化的 Snap Layouts 弹层用不了（非原生按钮拿不到），以及窗口圆角由 DWM 决定。
- **被否**：只把 `titleBarStyle` 设成 overlay（仅 macOS 支持，Windows 无效）；保留原生栏只改标题文字/图标（改不动）；自绘窗口按钮但保留 `decorations: true`（原生栏还在，按钮重复）。

---

## D-084 任务中心：服务端聚合五类后台任务，只暴露「运行中 + 失败待处理」

- **日期**：2026-12-08
- **背景**：后台任务分散在五个互不统属的状态源里——`download_tasks`（可枚举）、内存 `ScanRegistry`（只能按 id 查）、`analysis_jobs`（无 list 接口）、`ModelManager`、`ToolManager`。用户在界面上感知不到后台在忙什么，卡住了也不知道。用户要求一个能看「所有在运行的任务」的页面。
- **决策**：
  1. **服务端聚合**，新增 `GET /api/tasks` 返回 `TaskSummaryDTO`。前端并发发五路请求会与采集页已有的 1s 轮询叠加成双倍请求，且每加一类任务就要改一遍页面；聚合后页面、侧栏角标、未来的标题栏指示器共用同一个 query key。
  2. **状态归一化成三态** `waiting` / `running` / `failed`：`queued`/`paused`/`pending` → waiting，`preparing`/`downloading`/`verifying`/`extracting` → running。新增任务类型只改聚合层，前端不动。
  3. **只返回运行中与失败，不返回已完成**（用户明确「只做正在运行」）。completed/cancelled/done 留在采集页与设置页。失败保留，因为它是「需要人处理」而不是「历史」。
  4. **分析任务摘要 + 截断**：计数走 `GROUP BY job_type, state`（真实总数），明细强制 `LIMIT 200` 并给 `truncated`。排序**必须**是「运行中 → 失败 → 排队」：第一版把 failed 排在 pending 后，几千条排队把失败任务挤出 200 条窗口，用户根本看不到失败（验收实测后修正）。`analysis_jobs` 没有 `updated_at`，排序只能用 `created_at`。
  5. **取消不能让状态机回退**：分析任务没有 per-job `CancellationToken`，所以 `mark_done` / `handle_failure` 的 UPDATE 都加 `AND state = 'running'`。用户取消后 worker 跑完影响 0 行，状态停在 `cancelled`。
  6. **重试只给能重试的**：下载（`resume`）、分析（`failed → pending`，`UPDATE OR IGNORE` 避开 `idx_jobs_active_unique`）。扫描失败要重新选路径（多路径已折叠进 label，无法原样重放），模型/工具重装要选版本与下载源，一律明确拒绝并提示回对应页面，不假装成功。
  7. **`ScanRegistry` 加内存回收**：原来只增不减，每次扫描留一条到进程结束。`prune_finished` 在每次新扫描开始时清理终态条目、只留最近 8 条；`list_active` 只返回 running + failed。
  8. **前端折叠**：默认展开 `failed > 0` 或（`running > 0` 且 `items ≤ 30`）；用户点开之后以 `overrides` 为准，轮询刷新不重置（实测 4 轮轮询 + 手动刷新仍保持展开）。
- **后果**：一个页面 + 侧栏角标覆盖全部后台任务；新增任务类型只改服务端聚合层。代价是 `/api/tasks` 每次要读五个来源（下载/分析各一次 SQL，扫描/模型/工具读内存），在 1s 轮询下实测无压力；分析任务仍无连续进度，只有「第 N/M 次尝试」。
- **被否**：前端聚合（请求数翻倍、扩展成本高）；把 `analysis_jobs` 逐条全量返回（上千条淹没有用信息）；为分析任务引入 per-job 取消令牌（侵入 worker 调度，收益不抵成本）；扫描状态落库做历史（用户明确不要历史）。

---

## D-085 拖拽入库：桌面端走 Tauri 事件、浏览器端明确拒绝，服务端零改动

- **日期**：2026-12-09
- **背景**：用户要求「拖拽到软件添加素材，文件/文件夹」。现有入口只有原生对话框（`AddAssetsButton` → `pickAssets` → `startScan`）。需要判断拖拽是否要新接口、是否要「复制进库」语义。
- **决策**：
  1. **不新增接口**：`POST /api/assets/scan` 的 `paths` 本就允许文件与目录混传，`collect_files` 已有 `is_file()` 分支。拖拽只是给同一条链路补入口，「拖入文件夹」与「添加文件夹」行为完全一致（原地索引、不复制）。
  2. **桌面端只能用 `onDragDropEvent`**：`dragDropEnabled` 为 true 时操作系统拖拽由 Rust 接管，网页收不到 HTML5 `drop`，`dataTransfer.files` 也没有真实路径。`enter` 阶段就带 `paths`，因此悬停时能预览「要加的是什么」，不必等松手。
  3. **浏览器端明确拒绝**：拿不到路径，服务端也没有通用上传接口。只出遮罩 + `drop` 时提示需要桌面端，不假装成功、不引入「先上传再入库」的第二套语义。判定用 `dataTransfer.types.includes("Files")`，与素材卡片内部拖拽（`HDM_ASSET_IDS_MIME`）互不干扰。
  4. **遮罩 `pointer-events-none`**：否则遮罩会吃掉 `drop`，浏览器端连提示都弹不出来。
  5. **扫描进行中拒绝再次拖入**：与「添加文件/文件夹」按钮在扫描时 disabled 保持一致。`useScan` 是单状态机，第二个 `scan_id` 会顶掉第一个，导致前一个扫描的进度与列表刷新丢失。
  6. **`tauri.conf.json` 显式声明 `dragDropEnabled: true`**：功能依赖它，默认值不该靠记忆。
  7. **顺带修 `devUrl`**：`localhost:5173` → `127.0.0.1:5173`。Vite 只绑 127.0.0.1，WebView2 把 `localhost` 解析到 `::1`，debug 构建会 `ERR_CONNECTION_REFUSED` 白屏。
- **后果**：拖拽与两个按钮共用一条链路，服务端与表结构零改动；桌面端能预览被拖入项；浏览器预览不会产生「看着能拖其实没入库」的错觉。代价是浏览器端不能拖（受限于拿不到路径），以及拖到具体虚拟文件夹归类还没做（`project_id` 未接）。
- **被否**：新增 `POST /api/assets/import/local`（重复 `scan` 已有能力）；把拖入的文件复制进 `imports_dir()`（会与「原地索引 + 监控目录」的既有模型冲突，同一文件出现两份）；浏览器端先上传再入库（新接口 + 新存储语义，收益只覆盖调试场景）。
- **附带修正（迭代 28 遗留）**：`useTasks` 空闲时 `refetchInterval` 返回 `false`，导致空闲启动后角标永不更新，用户必须手动刷新才知道后台在干活。改为空闲 5s 慢轮询 + `refetchIntervalInBackground: false`，并在 `startScan` 成功后立即 invalidate `["tasks"]`。

---

## D-086 用「画板」替代「智能合集」入口：手动装素材、画布为主、列表为辅

- **日期**：2026-12-10
- **背景**：`smart_collections` 存的是 `filter_json`，读取时实时求值——本质是「保存的搜索条件」。用户反馈它和标签、文件夹高度重合：文件夹也是归属、标签也是多维分组，合集夹在中间没有独立价值。于是决定换一个真正有增量的形态：**画板**——用户手动把素材放上去，用位置和连线表达关系。
- **决策**：
  1. **新建 `boards` 体系，不复用 `smart_collections`**：两者语义相反（一个是规则视图、一个是手动成员），硬塞进一张表会到处 if 分支。旧集合的 API 与页面暂不删除，先并存；是否下线留给后续决策。**→ 已于同日由 D-087 删除。**
  2. **画布为主、列表为辅**：列表视图不产生任何文件夹给不了的能力，做成与画布并列的主视图只会让用户纠结「我该用哪个」。画布是主入口，列表只承担快速定位与移出。
  3. **成员带坐标，位置在拖动结束时静默写回**：移动后**不回读详情**，否则 `fitView` 会把视口重置。只有结构变化（增删成员、连线）才重取。
  4. **一次返回素材摘要**：`BoardItemDTO` 直接带 `BoardAssetSummary`（文件名 / kind / 尺寸 / 是否有缩略图），避免前端按 id 逐个再查造成 N+1。
  5. **幂等写入**：加入成员、连线都用 `INSERT OR IGNORE`，重复操作不报 409；移出成员时连带删除它的连线，不留悬空 edge。可见性统一按 `assets.deleted_at IS NULL`，与列表一致。
  6. **连线暂不设语义类型**：MVP 只表达「两个成员相关」。关系类型（前置/衍生/引用）等验证用户真的会连线后再加，避免一上来就逼用户选类型。
  7. **前端用 React Flow 13**：其 API 已改为 Changeset（`useNodesState` / `useEdgesState` + `changes.applyTo`），不再导出 `applyNodeChanges` / `applyEdgeChanges`，按新接口写。
- **后果**：画板成为有独立价值的容器（空间 + 关系），与文件夹、标签形成「住址 / 特征 / 关系」三分；素材删除不影响画板成员行（外键级联只清 board_items / board_edges）。代价是新表 + 新契约 + 一套画布交互，且旧合集暂未下线，概念上并存一段时间。
- **被否**：直接改 `smart_collections` 加 `items_json`（规则语义与成员语义混在一张表，查询分支爆炸）；画布与列表做对等双主视图（列表无增量，还增加维护成本）；连线强制带类型（用户还没建立「要连什么」的心智，先给空白画布 + 简单连线）。

---

## D-087 彻底删除智能合集：契约、路由、页面、表一起下线

- **日期**：2026-12-10
- **背景**：D-086 用画板取代了合集入口，但旧 `/api/collections*`、`pages/assets/collections/[id].tsx`、`lib/api` 里的 `collectionsApi`、`smart_collections` 表都留在原地。前端已无任何调用点，服务端逻辑和表却还在编译、还在迁移，属于典型腐化：新读代码的人会以为这是活着的两套「合集」。
- **决策**：
  1. **删代码而不是留注释**：契约 `collection.rs`（含 DTO/请求体）、服务端 `assets/collection.rs`、3 条 path 常量、4 个 handler + 3 条路由、`ApiError::CollectionNotFound`、e2e 测试、前端 `collectionsApi` / `useCollections` / `CollectionRuleBar` / `collections/[id].tsx` / `describeFilter.ts`，全部删除。保留 `FilterCondition`（`/api/search` 仍在用）。
  2. **表也删**：新增 `0004_drop_smart_collections.sql`（`DROP TABLE IF EXISTS`）。旧表只存 `filter_json`，语义就是「一次搜索条件」，没有迁移价值；迁移前查过真实库 `smart_collections` 为 **0 行**，不存在数据损失。
  3. **前端「存为集合」入口一并去掉**：它唯一的产物就是合集，留着就是个必定报错的按钮。`filters.ts` 里只服务合集的 `conditionToFilter` / `mergeFilter` 同时删除。
  4. **历史文档不重写，加废弃标记**：`docs/项目整体需求与架构.md` 第 10 节加「已废弃」抬头；`docs/desgin/ui与功能.md` 改成画板口径。
- **后果**：`/api/collections*` 全部 404（空路由），`boards` 不受影响；新库从 `0001 → 0004` 迁移后只剩 `boards` / `board_items` / `board_edges`。代价是旧合集数据不可恢复——已确认无数据。
- **被否**：只删前端入口保留服务端 API「以防万一」（腐化源，且无调用方）；保留表只删代码（schema 也是代码，同样误导）；把合集的 0 行数据迁到画板（规则视图与手动成员语义不同，硬转只会产出一堆空画板）。

---

### D-088 画布改用「节点」模型，对齐 JSON Canvas（迭代 32）

**背景**：`board_items` 的主键是 `(board_id, asset_id)`——节点等于素材引用。于是「双击空白写一张卡片」根本做不了：要么先去素材库建一个 text 素材（污染素材库），要么永远只是「素材墙」。而 Obsidian Canvas 的杀伤力恰好全在「双击就能写」。

**决策**：
1. 新表 `board_nodes`，主键自己生成；`type` 只取 `text / file / link / group` 四值。`file`、`link` 通过 `asset_id` 引用素材，`text` 只活在画布里（不建素材），`group` 用 `text` 当标签。
2. `width/height` 显式存储，服务端**不做任何自动布局**——这正是它和「思维导图」的分界：没有树、没有自动排版，用户摆的就是唯一真相。
3. 序列化字段名用 `type`（`#[serde(rename)]`），与 JSON Canvas 一致，将来导出 `.canvas` 零转换。
4. 连线改为 `source_node_id / target_node_id` + `from_side / to_side / from_end / to_end / color`，前端四边 Handle 用 `ConnectionMode.Loose`，handle id 直接就是 side 值。
5. 前端写操作一律**不回读详情**（新建走 `addNode`、连线走 `addEdge`、导入走 `replaceGraph`），否则 `fitView` 会把用户摆好的视口重置。

**取舍**：素材库里的 `text` 摘录导入到画布时走 `file` 节点而不是 `text`，避免画布上随手写的卡片污染素材库；代价是「文本卡片」在两个地方语义不同，靠 UI 文案区分。

**未做**：撤销重做、group 拖动时的包含关系重算（几何包含而非 children）、连线 label/颜色编辑 UI。

---

## D-089 准入改为 default-allow：删掉扩展名白名单，只留一套导入过滤规则（迭代 35）

- **日期**：2026-12-11
- **背景**：用户导入 8.65 MB 的 `.sql`，界面只说「扫描完成，处理 0 个文件」。原因是 42 个扩展名的白名单里没有 `sql`，`collect_files` 的单文件分支直接跳过——**不是错误，是静默否决**。用户随后提出：迭代 34 已经有了可维护的黑名单，白名单就不必要了。
- **决策**：
  1. **准入的唯一控制是 `{data_dir}/scan-filter.txt`**（gitignore 语法）。白名单从「准入门槛」降级为「能力声明」：`thumbnail::*_EXTENSIONS` / `DOCUMENT_EXTENSIONS` 继续存在，但只决定缩略图、色彩、embedding、预览路由怎么处理，**不再决定能不能入库**。
  2. **代码里只留三条硬判定**：内置忽略（`.`/`~` 开头、`Thumbs.db`、临时后缀）、单文件 4 GB 上限、**无扩展名**（gitignore 表达不了这个条件，而这类文件在 Windows 上基本是可执行体/临时产物）。
  3. **默认规则必须播种**：default-allow 下「没有规则」等于全放行。`ensure_defaults` 在文件缺失时写默认规则；内容**逐字等于迭代 34 旧默认值**时升级（旧版缺系统/二进制噪音）；其余一律不动——空文件是「我就是要全收」的显式表达，不能被下次启动改回去。
  4. **默认规则是安全网而不是建议**：分组覆盖 Windows/Program Files/AppData、`*.exe`/`*.dll`/`*.sys`/`*.pyc`、`*.log`/`*.db`/`*.sqlite`、编译产物与系统垃圾。刻意不含 `*.sql`/`*.json`/`*.yaml`/`*.md`。
  5. **跳过原因必须可数**：`ScanStatusResponse` 拆出 `inserted` / `filtered`（规则拦的）/ `skipped`（无扩展名、超限、读失败），前端按这四项说话。原来只报 `scanned`，全重复时还会误报「入库 N 个」。
  6. **未知格式不生成占位图**：`has_thumbnail_source` 只让图片/视频/音频 + `psd`/文档类入 `thumbnail` 队列，其余只入 `hash_full`。准入放开后这类文件可能成批出现，每个三张 WebP 纯属浪费。
- **后果**：`.sql` 之类直接入库（`mime_type` 为 null，`/content` 兜底 `octet-stream`，双击走系统默认程序）。风险是「用户清空规则 + 扫系统盘」会把程序文件全收进来——由播种默认规则 + 设置页「扫描系统盘前先看一眼默认规则」的提示兜住。
- **被否**：只把 `sql` 加进白名单（下一个 `.log` 又要加，问题不变）；手动导入放开、目录扫描保留白名单（两套语义并存，用户更难理解）；黑名单 + 「未知扩展名遇到再问」的待确认表（体验最好但工作量最大，留待需要时再做）。

---

## D-090 清理一次性兼容逻辑：启动路径只保留仍在产生价值的回填（迭代 37）

- **日期**：2026-12-11
- **背景**：迭代 36b 为「文档类不再显示灰块」临时加了前端 `hasRealThumbnail` 能力判断，历史占位图还留在库里；启动路径同时堆着三处一次性历史回填（FTS 空库重建、剪藏配图补标、颜色任务入队）。用户要求「旧逻辑、兼容代码都删除掉，净化启动」，并确认 B2 逐项按需保留。
- **决策**：
  1. **删 A（迭代 34 默认值升级）**：`LEGACY_DEFAULT_RULES_34` / `legacy_default_rules_text()` 连同升级分支与测试一起删；`ensure_defaults()` 只在 `scan-filter.txt` 不存在时播种，文件一旦存在（包括用户主动清空的空文件）一律不动。
  2. **删 B1（前端能力兼容 + 服务端占位图）**：删 `hasRealThumbnail` 及所有 `has_thumbnail` 能力判断，恢复直接用素材字段；服务端删 `DOCUMENT_EXTENSIONS` / `is_document_extension` / `placeholder` / `placeholder_color`，`MediaKind::Other` 在 `generate_all` 里直接判 `UnsupportedFormat` fatal。`has_thumbnail_source` 只认图片/视频/音频。
  3. **B2 逐项评估后删三处**：`ensure_fts_backfill`、`backfill_attachment_marks` + `extract_asset_refs`、`enqueue_color_backfill` 都是「老版本遗留数据一次性迁移」，新库不会产生这类数据，旧库也已跑过；连同启动调用与单测一起删除。
  4. **B2 保留三处**：embed / embed_text / 媒体元数据回填不是历史包袱，而是模型启用或 ffmpeg 就绪后才生效的持续能力——用户后续启用模型、补装 ffmpeg 仍需要它们补齐索引/时长，因此保留。
  5. **历史占位图数据**：备份数据库与缩略图后，删除文档/psd/未知格式素材的 `thumbnails` 记录与 WebP 文件；`*.db` 本体保留（用户明确要求）。执行状态：2026-12-11 复核发现真实库有 6 个素材 / 18 条记录 / 18 个 WebP，用户选择**暂不清理**，未删除任何数据；此前备份 `D:\tmp-cleanup-backup\` 保留。
- **后果**：启动不再扫一遍全库做迁移；前端不再维护与服务端重复的格式清单。代价是若从极老版本库直接升级，FTS/颜色/附件标记不再自动补——由本次一次性数据清理覆盖，之后不再有兼容分支。
- **验证**：`cargo check -p server --lib` 通过；`cargo test -p server --lib` 除 11 条已知基线失败外全过；`tsc -b`、oxlint、web build 通过；真实库副本端到端确认无缩略图素材显示文件类型图标。

---

## 待办决策（尚未定）

| 编号 | 问题 | 触发条件 |
|---|---|---|
| T-01 | 中文搜索升级 trigram 还是短词 LIKE 兜底 | 用户反馈搜不到中间词 |
| T-02 | ~~ffmpeg 分发方式（内置 sidecar / 首次启动下载）~~ → 已定：按需在线安装 + 托管目录，见 D-060 | 已关闭 |
| T-03 | 多副本支持（`asset_locations` 表） | 出现“同一素材要保留多份”的需求 |
| T-04 | 远程部署鉴权方案 | 从本地工具转向多人/远程时 |
| T-05 | 缩略图 LRU 清理策略落地 | 缩略图目录超过 5GB |
| T-06 | 标签名是否需要大小写不敏感唯一（`COLLATE NOCASE`） | 用户反馈 `Food` / `food` 重复 |
| T-07 | FTS 改用 `assets.rowid` 作 `rowid`（现在按 `asset_id` 删要全表扫） | 素材量 > 10 万或删除明显变慢 |
| T-08 | 颜色筛选是否升级为“相近色”（ΔE / 色相区间） | 用户反馈按前缀找不到想找的图 |
| ~~T-09~~ | ~~批量操作是否支持“按筛选条件全选”~~ → 已由 D-050 定方案：`/api/search/ids` + 分批 batch | 迭代 08 |
| T-10 | 监控目录定时对账（每 10 分钟轻量比对磁盘与库），兜住丢事件 | 用户反馈“删了文件库里还在” |
| T-11 | 监控是否支持网络盘（轮询降级或平台专用 API） | 用户明确要在 NAS/SMB 上用 |
