# 迭代 22（阶段 G0-素材）：本地 ASR 转写与字幕语义检索

> **状态**：✅ 完成（批次 1–6，2026-12-06）
> **前置**：迭代 21（字幕 sidecar + cue 片段表 + trigram 检索，D-067）、17（外部工具托管安装，D-060）、16（文本向量 `bge-small-zh-v1.5`，D-059）
> **预计产出**：没有原站字幕的视频也能**本地转写**出带时间轴的字幕；字幕可以按**意思**搜（不只按字面），命中仍能跳到那句话
> **ADR**：D-069

---

## 1. 目标

1. 无字幕的**视频 / 音频**，本地 whisper.cpp 转写出 VTT + cue 片段，走迭代 21 同一套落盘 / 入库 / 检索 / 播放器链路（`asset_subtitles.source = 'asr'`）。
2. whisper.cpp 二进制与 ggml 模型都走**应用内按需安装**（复用 D-060 工具框架与 D-013 模型管理），不要求用户手工下二进制。
3. 转写作为**分析任务**（`analysis_jobs` 新 kind）排队执行，有进度、可取消、失败可诊断；重启后未完成的转写能续跑或标失败。
4. 字幕**窗口向量**：把相邻 cue 合成长度适中的窗口后编码存 BLOB，支持**语义检索**字幕。
5. `POST /api/subtitles/search` 增加 `semantic` 开关；`/api/search` 增加 `semantic_engine = subtitle`（按窗口向量给素材级排序）。
6. 前端：详情面板「本地转写」入口 + 状态；字幕命中区支持字面 / 语义切换。

## 2. 不在本轮范围

- 词级时间戳（`-dtw` / `--output-words`）、说话人分离（`-di`）、流式转写
- GPU 加速（CUDA / Vulkan 包，体积 700MB+）：只发 CPU 包
- 多语言模型自动选型、模型量化调参 UI
- 转写结果的**人工校正** UI（改错别字 / 合并拆分 cue）
- 弹幕（`danmaku`）当字幕；B 站登录态拉 CC（需 cookie，单独设计）
- 跨语言检索（中文 query 搜英文台词）

## 3. 现状与根因（开工前）

| 事实 | 影响 |
|---|---|
| 迭代 21 只处理「原站有字幕」的情况，B 站匿名只有弹幕、YouTube 本机不可达 | 真实库里绝大多数视频**没有字幕**，字幕检索实际不可用 → ASR 是必经之路 |
| `analysis_jobs` 目前只认 `thumbnail` / `hash_full` / `color` / `embed` / `text_embed` 五种 kind | 转写要新 kind，且要能长跑（几分钟级）而不堵住缩略图队列 |
| `ToolId` 只有 `Ffmpeg` / `YtDlp`，`install_release` 只从 zip 里抽出**单个 exe** | whisper 的 `whisper-cli.exe` 依赖同目录 `whisper.dll` / `ggml*.dll`，单个 exe 抽出来跑不起来 |
| 模型清单 `builtin_catalog()` 只有 CLIP / BGE / LLM 三个角色 | ggml 模型虽是「模型」，但不是 ONNX embedding，需要新 `ModelRole` |
| `subtitle_segments` 是 cue 级、无向量 | 语义检索需要更粗的窗口单位（cue 太碎，一问一答会被切散） |

## 4. 实测结论（决定方案的依据，2026-12-06）

### 4.1 whisper.cpp 的发布资产

- 仓库已迁到 **`ggml-org/whisper.cpp`**（`ggerganov/whisper.cpp` 返回 301 重定向）。
- `releases/latest` 指向 `v1.9.6`，但**该 tag 的 assets 为空**（0 个）；带二进制的 release 是 build 号 tag（如 `b5907`）和 `v1.9.0`–`v1.9.3`。
- Windows CPU 包统一叫 **`whisper-bin-x64.zip`**（9.17 MB，sha256 `ecca07b2…`）；包内结构是 `Release/whisper-cli.exe` + `whisper.dll` + `ggml*.dll`（含 `ggml-cpu-haswell.dll` 等 12 个 CPU 变体 DLL）+ 一堆无关 exe。
- 结论：解析「最新可用」不能只看 `releases/latest`，要**列出最近若干个 release，取第一个带 `whisper-bin-x64.zip` 的**；解压必须保留 exe + 全部 DLL。

### 4.2 模型

`hf-mirror.com/ggerganov/whisper.cpp` 的 `ggml-small-q5_1.bin`：190,085,487 B，LFS oid（= 内容 sha256）`ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb`，实测本机 9 MB/s，21 秒下完，sha256 与 oid 一致。中文效果好于 `base`，体积又是 `small` 的 40%。

### 4.3 whisper-cli 的调用契约

```
whisper-cli.exe -m <model.bin> -f <audio> -l auto -osrt -ovtt -of <prefix> -t 4
```

- 支持的输入格式：`flac / mp3 / ogg / wav`（**不含 mp4**）→ 必须先用 ffmpeg 抽 16k 单声道 PCM wav。
- `-of` 是**前缀**（不带扩展名），输出 `<prefix>.srt` / `<prefix>.vtt`。
- 语言检测：`-l auto` 时日志打 `whisper_full_with_state: auto-detected language: en (p = 0.964400)`；**`-np` 会把这行一起吞掉**，所以不能加 `-np`。
- 实测性能：11 秒英文音频、small-q5_1、4 线程 → **8.7 秒**（约 0.8× 实时）。
- `--version` → `whisper.cpp version: 1.9.6`（可直接用 `probe_version`）。

### 4.4 ffmpeg 抽轨

`ffmpeg -i in.mp4 -vn -ac 1 -ar 16000 -c:a pcm_s16le out.wav` 实测可行（`pcm_s16le / 16000 Hz / mono`），11 秒音频产出 352 KB wav（≈32 KB/s，10 分钟视频约 19 MB，可接受；转写完即删）。

## 5. 技术要点（D-069）

| 项 | 选择 |
|---|---|
| 二进制来源 | `ggml-org/whisper.cpp` releases，资产 `whisper-bin-x64.zip`；"最新版" = 最近 15 个 release 里第一个带该资产的 |
| 校验 | release asset 的 `digest`（`sha256:…`），无 digest 时下载后自算并记录 |
| 解压 | 新增 `extract_bundle`：把包内 `Release/` 下的 `whisper-cli.exe` + 所有 `*.dll` **平铺**到 `tools/whisper/<version>/` |
| 模型 | `builtin_catalog()` 新增 `ModelRole::AsrWhisper` + `whisper-small-q5_1`（ggml 单文件，190MB） |
| 转写任务 | `analysis_jobs.job_type = 'transcribe'`，优先级 6（低于缩略图 10），并发 1；`embed_subtitle` 优先级 4 |
| 音频准备 | `{data_dir}/tmp/asr/{job_id}.wav`，完成后删除；失败也删 |
| 语言 | `-l auto`，从日志抓 `auto-detected language: (\w+)`；抓不到用 `und` |
| 落库 | 走迭代 21 的 `subtitle::ingest_file(..., source = "asr")`，`lang` 用检测结果 |
| 无字幕判定 | 转写结果为空（静音 / 纯音乐）→ 任务 `done` + `skipped: "empty_transcript"`，不写空字幕轨 |
| 窗口合并 | 相邻 cue 合并到 **≤ 12 秒且 ≤ 120 字**（先拼到超限前的最后一条），窗口文本 = cue 文本用空格连 |
| 窗口表 | `subtitle_windows(asset_id, lang, start_ms, end_ms, text, model_id, dim, embedding, updated_at)`，UNIQUE(asset_id, lang, start_ms, model_id) |
| 编码任务 | `analysis_jobs.job_type = 'embed_subtitle'`，转写/字幕 ingest 后自动入队；模型 = 当前启用的文本模型 |
| 字幕语义检索 | `POST /api/subtitles/search` 加 `semantic: bool`；`true` 时 encode_query → 对窗口余弦 → 命中窗口 → 回填 cue 上下文 |
| 素材级语义 | `/api/search` 的 `semantic_engine = 'subtitle'`：窗口分数按 `asset_id` 取 **max** 作为素材分 |
| 模型缺省 | 文本模型未启用时语义分支返回 503 `MODEL_NOT_READY`（与 CLIP 同约定） |

### 5.1 为什么转写不复用 `embed` 任务

`embed` 是「读缩略图算 CLIP 向量」，`transcribe` 是「跑几分钟的子进程」，失败原因、并发、超时语义完全不同；混在一个 kind 里会让 `recover_stale_jobs` 与重试策略互相干扰。

### 5.2 为什么窗口粗于 cue

一句台词 2–5 秒，语义编码后区分度低、召回碎。12 秒窗口大致是「一个人说完一段话」的粒度，既能表达语义又不会跨太多话题。跳转精度不因此下降：窗口只是**召回单位**，命中后仍回填该窗口内**最相关的 cue**（语义模式取窗口起点，字面模式保持 cue 级）。

### 5.3 为什么要单独一张窗口表而不给 `subtitle_segments` 加列

cue 与窗口是 1:N；给 cue 加 `embedding` 会要求「每个 cue 一条向量」（数量 5–10 倍、编码时间同倍数），而且改窗口策略时要重算全表。窗口独立成表，策略变了直接重建，cue 表不动。

## 6. 批次

| # | 内容 | 状态 |
|---|---|---|
| 1 | 迭代文档 + ADR D-069 + 契约（`SubtitleSearchRequest.semantic` / `SubtitleHitDTO.score` / `semantic_engine = subtitle` / 转写状态 DTO）+ `types.ts` 镜像 | ✅ |
| 2 | 工具：`ToolId::Whisper`（多文件解压 `extract_bundle`、release 选择、进度）+ 模型 catalog `AsrWhisper` + 单测 | ✅ |
| 3 | 转写任务：`JOB_TRANSCRIBE` + ffmpeg 抽轨 + whisper-cli 调用与语言解析 + `ingest(source=asr)` + `POST /api/assets/{id}/subtitles/transcribe` + 启动回填 | ✅ |
| 4 | 窗口向量：`0009_subtitle_windows.sql` + 窗口合并 + `JOB_EMBED_SUBTITLE` + 字幕语义检索 + `/api/search` `engine=subtitle` | ✅ |
| 5 | 前端：详情面板「本地转写」（状态/进度/错误）+ 命中区字面/语义切换 + 引擎选项 + 工具与模型未就绪提示 | ✅ |
| 6 | 门禁 + 真实端到端（合成语音视频 + 真实 whisper 跑通）+ 报告 + PROGRESS/README/记忆回填 | ✅ |

## 7. 验收

- [x] 设置页能看到 whisper 工具与 ggml 模型，能从零装好（真实下载 + sha256 校验通过）
- [x] 装好后 `whisper-cli --version` 被识别，状态 `ready` + 版本号
- [x] 无字幕视频手动触发转写 → 任务 `transcribe` 跑完 → `asset_subtitles` 出现 `source='asr'` 的轨，片段数与 VTT 一致
- [x] 转写产出的字幕能被迭代 21 的字面检索命中，点击仍能 seek 到时间点
- [x] 静音视频转写 → 任务 done 且不写空字幕轨（`skipped=silent_audio`；whisper 真输出 0 cue 时另有 `empty_transcript`）
- [x] 缺工具 / 缺模型时触发转写 → 200 + `status=no_tool/no_model` 且 `message` 明确（不 500、不入队）
- [x] `semantic: true` 的字幕检索用同义改写命中字面搜不到的台词
- [x] `/api/search` `semantic_engine=subtitle` 返回素材 + 分数，且未装文本模型时 503
- [x] 窗口合并遵守 ≤12s / ≤120 字，边界处不断句
- [x] 软删素材后窗口向量与窗口检索结果同步消失
- [x] 重启服务后残留 running 的 transcribe 任务不重复写字幕（幂等）
- [x] 门禁：`cargo test` / `clippy` / `web build` / `web lint` 全绿

## 8. 验证记录（2026-12-06）

完整报告：`docs/reports/2026-12-06-迭代22-本地ASR与字幕语义检索验证.md`（11 节）。

- **真实安装**：whisper 工具 `1.9.6` / `b5907` / sha256 校验 / 16 个 DLL 平铺；ggml 模型 190,085,487 B sha256 一致。GitHub release-assets 直连不通 → 沿用 `tool_mirror.py` 本地加速镜像（4399 被残留服务占用，换 4401）。
- **转写闭环**：11s JFK 语音视频 16s 完成 → `source=asr` / `lang=en` / 1 cue / VTT 落盘 / 1 个 512 维窗口 / `embed_subtitle` done。
- **检索**：字面 6 组（trigram / LIKE / 空串 400）、语义 5 组（同义改写 0.665、间接问句 0.464）、`/api/search engine=subtitle` 与 clip 对照、非法引擎回落。
- **错误路径**：`no_tool` / `no_model` 200 + 文案；禁用文本模型 → 两处 503；字面检索不受影响。
- **静音保护**：修复前 whisper 在 -91dB 静音上幻觉出 "you"；修复后 `skipped=silent_audio`，零轨零窗口。
- **软删 / 重启幂等**：软删后轨/片段/FTS/窗口 1→0、语义 total 2→1；残留 running 任务重启后 attempts 0→1 重跑，字幕仍各 1 条。
- **CDP 18/18**（`mf-demo/verify_asr22.py`）：字面 0 条 → 点语义命中 0.665、转写按钮走完整状态机、台词引擎选中。
- **门禁**：`cargo test` 4 / 41 / 265 全绿，clippy 0 warning，web build 通过，lint 0 error（8 条既有 warning）。

实测补充（已并入 D-069 第 13 条）：BGE 对极短文本余弦虚高（"you" 0.527），抬高阈值会误杀 0.464 的有效查询，所以不调阈值、从源头防幻觉字幕入库；`normalize_version` 不认 `whisper.cpp version: 1.9.6` 的冒号格式，已修并加单测。

## 9. 后续

- GPU 包（CUDA / Vulkan）与「按硬件自动选包」
- 词级时间戳 → 卡拉 OK 式高亮 / 按词跳转
- 转写结果的校正 UI（改错字、合并/拆分 cue、调时间轴）
- 跨语言检索（中文 query → 英文台词）：需要多语言文本模型或翻译层
- `assets_fts.transcript` 目前只索引 `analysis_jobs.result_json`（JSON 元数据），把台词文本灌进素材级 FTS 才能「按台词搜素材」
- 静音阈值固定 64（-54 dBFS），极轻语音的误判评估
- 迭代 20 剩余两路（网络嗅探入库 / 右键菜单与 popup 收尾）
