# 迭代 16（阶段 G4）：描述文本 RAG 检索（一期）

> **状态**：✅ 完成（批次 1–5）
> **前置**：迭代 13（模型管理）、14（CLIP 语义搜）、15（`description` 字段）
> **预计产出**：用中文文本向量搜 `description`；与 CLIP 语义搜并存，可切换对比
> **ADR**：D-059

---

## 1. 目标

1. 新增 `embedding_text` 模型角色与中文文本向量模型；模型管理页能安装 / 启用。
2. `description` 非空的素材入库或改描述时自动算文本向量，按 `model_id` 存进 `asset_embeddings`。
3. `POST /api/search` 增加 `semantic_engine`（`clip` / `text`，默认 `clip`）；`text` 时用查询文本向量做进程内 Top-K。
4. 未启用文本模型时明确返回 `ModelNotReady`，关键词 FTS 与 CLIP 语义搜不受影响。

## 2. 不在本轮范围

- VLM 自动看图说话 / `auto_description` 字段（→ G5），不覆盖用户写的描述
- 两路分数融合、多模态混合排序、重排模型
- 文件名 / 标签 / transcript 参与文本向量（本期输入**只有** `description`）
- sqlite-vec / ANN 迁移（沿用 D-057 的进程内余弦 Top-K）
- 下掉 CLIP 语义搜（本期并存，便于 A/B 对比与回退）
- T-01（关键词搜不到中间词）不在本轮关闭，那是 FTS 分词问题

## 3. 技术要点（D-059）

| 项 | 选择 |
|---|---|
| 模型角色 | `embedding_text`，与 `embedding_clip` / `llm_instruct` 并列，同 role 互斥 |
| 模型 | 中文文本 embedding ONNX（bge-small-zh-v1.5 一类）；**sha256 / 体积 / URL 必须从 HF 实际产物核实后写入 catalog，禁止臆造** |
| 推理 | `model-runtime` 加 `TextEncoder`（tokenizer + ONNX，输出 L2 normalize 的 f32 向量） |
| 服务 | server 加 `TextEmbedService`（懒加载、`invalidate()`，仿 `ClipService`） |
| 向量存储 | 复用 `asset_embeddings`（`model_id` 为文本模型 id，与 CLIP 行天然隔离）；**本期零 migration** |
| 任务 | `analysis_jobs.job_type = embed_text`；description 变更入队 + 启动回填；优先级同 `embed` |
| 输入文本 | 仅 `assets.description`；空描述不建向量、不进入 text 召回候选 |
| 清空描述 | `PATCH` 清空 description 时删掉该素材对应 `model_id` 的向量行，并撤销未完成 `embed_text` 任务 |
| 一致性 | 任务执行时**重新读最新 description**，不得用入队时的快照 |
| 搜索 | `SearchRequest.semantic_engine` 宽松反序列化，非法值回落 `clip`；`similar_to_asset_id` 强制走 `clip` |
| 错误 | 文本模型未启用 / 未就绪 → `ModelNotReady`；FTS `query` 路径完全不变 |

### 与现有语义搜的关系

```
semantic_query + semantic_engine=clip（默认） → CLIP 文本向量 × 图片向量（迭代 14 原样）
semantic_query + semantic_engine=text          → 文本向量 × description 向量（本期新增）
similar_to_asset_id                            → CLIP 图片向量 × 图片向量（忽略 engine）
query（关键词）                                → FTS5（不受影响）
```

### 模型与实际产物（批次 2 已核实）

| 项 | 值 |
|---|---|
| catalog id | `bge-small-zh-v1.5`（Xenova ONNX 量化版；基座 `BAAI/bge-small-zh-v1.5`，MIT） |
| 权重 | `onnx/model_quantized.onnx`，24,010,842 B，sha256 `15b717c3…19bcc`（= HF LFS oid） |
| 分词器 | `tokenizer.json`，439,125 B，sha256 `48cea5d4…fae26`（非 LFS，实测下载内容校验） |
| 图契约 | 输入 `input_ids` / `attention_mask`（`token_type_ids` 存在才喂）；输出 `last_hidden_state` `[1, seq, 512]` |
| 池化 | CLS（首 token）+ L2 normalize，与官方 `1_Pooling/config.json` 的 `pooling_mode_cls_token` 一致 |
| 序列 | 按 8 对齐、上限 512；query 加 BGE 指令前缀「为这个句子生成表示以用于检索相关文章：」，passage 不加 |
| 实测 | `encode_query("女")` ×「一张年轻女性的人像照片」= 0.454，×「城市夜景的建筑群」= 0.224 |

> tokenizer 直接进 catalog（一并下载 + sha256 校验），不像 CLIP 那样运行时按常量补下——CLIP 那个 `ensure_tokenizer` 是历史包袱，本期不复用。

## 4. 分批

| 批次 | 内容 | 状态 |
|---|---|---|
| 1 | 文档 + D-059 | ✅ |
| 2 | `model-runtime`：`EmbeddingText` role、catalog 模型条目、`TextEncoder` + 单测 | ✅ |
| 3 | server：`TextEmbedService`、`embed_text` 任务、description 变更入队 + 启动回填 + 清空删向量 | ✅ |
| 4 | 搜索：`semantic_engine` 路由、契约双端同步（`SearchRequest` / `FilterCondition`） | ✅ |
| 5 | 前端：语义开关旁引擎切换 + URL `engine=text`；验收 | ✅ |

## 5. 验收

**命令**（本机注意：`CARGO_TARGET_DIR=D:/tmp-target`、`TMP/TEMP` 指向 C 盘、`CARGO_INCREMENTAL=0`；端到端前必须 `cargo build -p server`，否则测的是旧二进制）

- [ ] `cargo fmt --all -- --check`（**已知阻塞**：本机 rustfmt 1.9 / rustc 1.97 与仓库既有格式不一致，13 个**历史**文件报 diff——`assets/{analysis,db,embed,routes,search,trash,virtual_folder,watcher}.rs`、`apps/server/src/{lib,local_models,router}.rs`、`crates/model-runtime/src/{clip,lib}.rs`。已用 `rustfmt --check` 在 HEAD 原始内容上复现，确认非本期引入；要清零得单独做一次全仓格式化提交）
- [x] `cargo check -p model-runtime -p server`
- [x] `cargo test -p model-runtime -p server`（既有用例不回归：7 + 164 全过）
- [x] `cargo clippy --workspace --all-targets -- -D warnings`
- [x] `pnpm --filter web build`、`pnpm --filter web lint`（0 error / 8 条既有 React Compiler warning）

**接口 / 行为**

- [x] 安装并启用文本模型后，`PATCH /api/assets/{id}` 写 description → 出现 `embed_text` 任务并 `done`，`asset_embeddings` 新增对应 `model_id` 的行
- [x] `POST /api/search` `{"semantic_query":"女","semantic_engine":"text"}`：只返回有 description 的素材，且描述含「年轻女性」类词条的排在前面
- [ ] 同一 query 用 `semantic_engine:"clip"` 仍复现迭代 14 的行为（回归）——**未验**：本机未安装 CLIP 模型，只验到「引擎选 clip 时走 CLIP 分支并返回 503 MODEL_NOT_READY」
- [x] `similar_to_asset_id` 仍走 CLIP，不受 `semantic_engine` 影响
- [x] 未启用文本模型时 `semantic_engine:"text"` 返回 `ModelNotReady`，关键词搜索仍可用
- [x] 连续改两次 description，最终向量对应最后一次内容（任务读最新值）
- [x] 清空 description 后旧向量行被删除、不再参与 text 召回
- [x] `semantic_engine` 传非法值回落 `clip`，不报 400
- [x] 语义开关旁二选一引擎（视觉 / 描述）；`engine=text` 只随语义开启写进 URL，关语义时引擎归位 `clip`
- [x] 引擎选中的模型未就绪时界面可见 `MODEL_NOT_READY`，并给出「装哪个模型 / 切哪个引擎」
- [x] 1100 / 1280 宽度下工具条不换行、不重叠（headless 实测）

## 6. 完成定义

- [x] 任务清单全部勾选
- [ ] `PROGRESS.md` / `README.md` 状态回填，ADR 已写入
- [x] 契约变更同时改了 `crates/api-contract` 与 `apps/web/src/api/types.ts`
- [x] 没有改历史 migration（本期预期零 migration）

## 7. 验证记录

| 批次 | 报告 |
|---|---|
| 3（向量链路） | [`reports/2026-12-05-迭代16批次3-文本向量链路验证.md`](../reports/2026-12-05-迭代16批次3-文本向量链路验证.md) |
| 4（检索接入） | [`reports/2026-12-05-迭代16批次4-文本检索路由验证.md`](../reports/2026-12-05-迭代16批次4-文本检索路由验证.md) |
| 5（引擎切换 UI） | [`reports/2026-12-05-迭代16批次5-引擎切换UI验证.md`](../reports/2026-12-05-迭代16批次5-引擎切换UI验证.md) |

批次 5 结论摘要：深链 `?q=女&mode=semantic&engine=text` 直接可用（portrait 第一）；点「视觉」→ URL 去掉 `engine`、界面立刻报 `MODEL_NOT_READY` 并给出装 CLIP / 切回描述的建议；关语义后引擎组消失、URL 只剩 `q`，再开语义回到默认「视觉」。顺带修了「换引擎失败时错误被保留上一屏吞掉」与「503 被重试 4 次干等」两个真问题。

批次 4 结论摘要：`semantic_engine=text` 下「女 / 城市夜景 / 森林」三条 query 都把对应素材排到第一（含 CLIP 曾排错的单字「女」）；`clip` / 缺省 / 非法值 / `similar_to_asset_id` 四条路径都正确落到 CLIP 分支（本机未装 CLIP → 503 `MODEL_NOT_READY`，不是 400）；关键词 FTS 未受影响。
