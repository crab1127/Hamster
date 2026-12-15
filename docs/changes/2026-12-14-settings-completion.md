# 设置页补全（阶段 0–3）变更说明

- 日期：2026-12-14
- 范围：`apps/server`、`crates/api-contract`、`apps/web`
- 状态：代码已完成并通过验证，**未提交**；本文覆盖最近三轮改动，并简述其依赖的前置阶段

---

## 1. 三轮改了什么

| 轮次 | 主题 | 核心产出 |
|---|---|---|
| 第一轮 | 后台分析开关与并发 | 4 个功能开关 + 7 个并发闸门接入设置；热更新到运行中的 worker，无需重启 |
| 第二轮 | 扫描策略与转写偏好 | 默认导入方式、目录镜像、单文件上限；whisper 识别语言与线程数 |
| 第三轮 | 审查修复与回归 | 修复并发闸门「调低不生效、调回翻倍」的 P0 缺陷；补 P1/P2 问题与 3 个回归测试 |

三轮之前已完成的前置（本次一并交付）：全局设置 KV 接口（阶段 0）、设置页两栏布局、外观/采集/搜索接线（阶段 1）、资源库/监控目录/通知/关于（阶段 2）。没有这些，三轮的设置项无处落库、也无处展示。

**结论**：设置页从平铺长页 + 少量硬编码偏好，变成 14 个分组、22 个可持久化设置项的面板；分析与采集支持热更新，扫描上限对下一次扫描生效；期间修掉一个会让并发设置单调膨胀的闸门缺陷。

---

## 2. 用户可见的行为变化

### 2.1 设置页结构

- `/settings` 改为两栏：左侧 14 组导航（hash 切换），右侧只渲染当前分组。
- 分组：外观、搜索、采集默认、扫描策略、后台分析、资源库、监控目录、通知、关于、素材管理、模型管理、外部工具、导入过滤规则、重复文件。
- 深链 `/settings/<分组>`（如 `/settings/analysis`）直接打开对应分组；未知路径回落「素材管理」。

### 2.2 后台分析

- 「缩略图生成 / 主色提取 / 语义向量 / 语音转写」四个开关，保存即生效。
- 关掉某类后，**已排队和新产生的该类任务保持 pending，不执行也不丢失**；重新开启后自动续跑。完整哈希（去重必需）恒开，没有开关。
- 七个并发闸门（在途总数、图片、视频、完整哈希、图像向量、文本向量、语音转写）可分别调整，改动立即生效，正在跑的任务不被打断。
- 手动点「转写字幕」时，若「语音转写」已关闭，接口直接返回 `status: "disabled"` 并提示去设置页开启，不再把任务塞进队列让前端一直显示「排队中」。
- 「转写偏好」并入同一分组：识别语言（自动/中/粤/英/日/韩/法/德/西/俄）与 whisper 线程数（1–16，默认 4）。每次转写现读，保存后对下一个任务生效。

### 2.3 扫描策略

- 「默认导入方式」只允许 `index`（原地索引）与 `copy`（复制进库），**刻意不提供 `move`**：默认策略会在用户没留意时删源文件。
- 该偏好只作用于**没有给用户选择机会的入口**：目前只有托盘「添加素材」（`startScan(paths)` 不传 mode）。侧栏的「添加文件夹索引 / 复制到资源库」显式传 mode；拖拽走 `auto`（服务端按文件/目录分流）；监控目录重扫显式 `index`——都不受影响。
- 「按源目录层级建虚拟文件夹」仅在默认方式为 `copy` 时可用。
- 「单文件上限」（100–8192 MB，默认 4096）保存后对下一次扫描与 watcher 生效；正在进行的扫描按开始时的值跑完。
- 监控目录的「重新扫描」**固定按 `index`**：源文件本就在原地，若跟随 `copy` 偏好会把整棵目录重复拷进库。

### 2.4 前置阶段的界面补齐

- 外观：主题三档、素材页默认视图四档、默认排序五档；侧栏主题按钮与设置页共用同一入口，双写 localStorage 与服务端。
- 搜索：语义检索默认引擎（CLIP / 文本 / 字幕）+ 地址栏搜索引擎增删改（内置可改不可删，关键字唯一，模板必须含 `%s`）。
- 采集默认：解析画质四档、同时下载数（1–32，热更新）。
- 资源库：新建、导入、改名、设默认、移除登记、备份（桌面端）。
- 监控目录：按库选择器跨库增删 watch root。
- 通知：扫描/分析失败收件箱，标已读、全部已读、删除，与顶栏铃铛共享查询缓存。
- 关于：服务端连接状态、版本、健康详情、运行模式。

---

## 3. 接口与契约

### 3.1 新增 HTTP 接口

| 方法 | 路径 | 请求 | 响应 | 错误 |
|---|---|---|---|---|
| `GET` | `/api/settings` | — | `AppSettingsDTO { values: Record<string,string> }` | — |
| `PATCH` | `/api/settings` | `UpdateSettingsRequest { values }` | 合并后的全量 `AppSettingsDTO` | `400 INVALID_SETTING` |

约定：

- 响应返回「默认值 + 用户覆盖」的合并结果，前端不必内置默认值（但仍保留一份首屏镜像）。
- `PATCH` 只提交要改的 key；**任一项 key 未知或值非法则整批拒绝**，不会出现半截写入。
- 值传空串（或等于默认值）= 删除覆盖行，恢复服务端默认值。
- 该路径是**全局路径**：无库前缀。前端 `GLOBAL_PATHS` 必须包含 `/api/settings`，否则会被拼成 `/{lib}/api/settings` 而 404。

契约文件：`crates/api-contract/src/settings.rs`；路径常量 `SETTINGS_PATH` 在 `paths.rs`；服务端路由在 `settings_api.rs`，merge 进全局段（不放 `library_routes`）。

### 3.2 未新增的接口

- 「默认库」没有单独接口：`POST /api/libraries/{id}/default` 写的就是 `collect.default_library_id`，它同时决定裸 `/api/...` 落点与采集落库位置。设置 API **刻意不收这个 key**，避免绕过 `library_ctx` 的三态缓存（`Unknown ≠ Configured(None)`）。
- 监控目录的跨库管理没有新接口，前端新增 `watchRootsApi.forLibrary(id)` 封装，复用现有 `GET/POST/DELETE /api/watch-roots`，每个请求显式带库 id。

### 3.3 请求层变化

`withLibrary(path, libraryIdOverride?)` 支持三态：

| 传值 | 行为 |
|---|---|
| 省略 | 走地址栏 / 上次打开的库（`libraryPrefix()`） |
| 字符串 | 强制使用该库（设置页库选择器） |
| `null` | 强制无前缀，落默认库 |

`apiFetch` 的 `ApiRequestOptions` 增加 `libraryId?: string | null`。全局路径不受覆盖影响。

---

## 4. 设置项清单

权威注册表：`apps/server/src/settings_api.rs` 的 `DEFINITIONS`。前端镜像：`apps/web/src/pages/settings/_/defaults.ts` 的 `SETTINGS_DEFAULTS`。**两处必须同步**，新增 key 只加一行、不改 API 形状。

| key | 默认 | 取值 | 生效点 |
|---|---|---|---|
| `ui.theme_mode` | `system` | `system` / `light` / `dark` | 主题（本地 + 服务端双写） |
| `ui.assets_default_view` | `grid` | `grid` / `list` / `justified` / `masonry` | 素材页 URL 缺省视图 |
| `ui.assets_default_sort` | `created_at:desc` | 5 个排序预设（`字段:方向`） | 素材页 URL 缺省排序 |
| `search.default_engine` | `clip` | `clip` / `text` / `subtitle` | 语义检索缺省引擎 |
| `collect.default_quality` | `best` | `best` / `p1080` / `p720` / `audio` | 链接解析画质 |
| `collect.max_concurrent` | `8` | 1–32 | 采集泵并发闸门（热更新） |
| `analysis.thumbnail_enabled` | `true` | bool | 缩略图任务准入 |
| `analysis.color_enabled` | `true` | bool | 抽色任务准入 |
| `analysis.embed_enabled` | `true` | bool | 图像/文本/字幕向量任务准入 |
| `analysis.asr_enabled` | `true` | bool | 转写任务准入 + 手动转写接口 |
| `analysis.max_total` | `16` | 1–64 | 在途任务总闸门 |
| `analysis.max_image` | `8` | 1–64 | 图片类闸门 |
| `analysis.max_video` | `2` | 1–16 | 视频/音频抽帧闸门 |
| `analysis.max_hash` | `4` | 1–32 | 完整哈希闸门 |
| `analysis.max_embed` | `1` | 1–8 | CLIP 推理闸门 |
| `analysis.max_text` | `2` | 1–16 | 文本向量闸门 |
| `analysis.max_asr` | `1` | 1–8 | whisper 闸门 |
| `scan.default_mode` | `index` | `index` / `copy` | 无显式选择的导入入口 |
| `scan.mirror_folders` | `false` | bool | `copy` 时镜像源目录为虚拟夹 |
| `scan.max_file_size_mb` | `4096` | 100–8192 | scanner 4 处 + watcher 1 处准入 |
| `asr.language` | `auto` | 10 个语种 + `auto` | whisper `-l` |
| `asr.threads` | `4` | 1–16 | whisper `-t` |

值域校验在服务端 `SettingKind::{Bool, OneOf, UInt}`；`UInt` 的上下界与 `analysis.rs` 的 `limit_range()`、前端输入框的 `min/max` 三处保持一致。

---

## 5. 运行时机制

### 5.1 分析闸门与开关（`analysis.rs`）

- `AppState` 持有唯一的 `Arc<WorkerLimits>`，worker 只拿引用；设置 API 与手动转写接口都能读到同一份。
- 7 个 `Semaphore` + `Mutex<LimitState>`（`limit[7]` / `debt[7]`，下标由 `enum Gate { Total=0..Asr }` 决定，**顺序不可改**）。
- 4 个 `AtomicBool` 开关。`fetch_next_job()` 根据关闭项动态拼 `AND job_type NOT IN (...)`；全部关闭时直接返回 `None`，调度循环休眠而非忙等。
- 启动时 `apply_stored(&global)` 读回 `analysis.%` 覆盖值，再启动 worker。
- `PATCH` 成功后 `apply_all()`：开关直接 store；闸门走 `adjust_gate()`，`add_permits` / `forget_permits` 只改可用许可，不打断在跑任务。

### 5.2 并发调低的欠账（第三轮 P0 修复）

`Semaphore::forget_permits(n)` 只收得回「当前可用」的许可。worker 循环会一直取到取不到为止，闸门几乎总被借满，因此：

- 旧行为：调低时实际收回 0 个，差额被丢掉 → 界面显示已调低，实际并发不变；调回时又按新旧差 `add_permits`，许可凭空翻倍，越调越大，只能重启复位。
- 现行为：差额记进 `debt`；调高时先抵扣 `debt` 再补真正缺的许可；acquire 侧「拿到就 `permit.forget()`」逐个还债。等借出的任务自然结束，实际并发收敛到新上限。
- 采集泵（`CollectService`）与分析闸门（`WorkerLimits`）是同一缺陷的两处实现，均已按同一账本模型修复。

### 5.3 单文件上限（`scanner.rs`）

- `DEFAULT_MAX_FILE_SIZE`（4 GB）+ 进程级 `AtomicU64`，对外 `max_file_size()` / `set_max_file_size()`。
- 用原子变量而非逐层传参：上限在 scanner 的 4 处和 watcher 的 1 处判定都要用，传参会污染整条调用链。
- `set_max_file_size` 拒绝小于 1 MB 的值，防止一次误设让扫描全军覆没；`PATCH` 的 100 MB 下限是更外层的用户侧约束。
- 启动时 `apply_stored_max_file_size(&global)` 读回；日志从写死的「超过 4GB」改为输出实际 `limit`。

### 5.4 转写偏好（`asr.rs`）

- `TranscribeOptions { lang, threads }`，默认 `auto` / 4。
- `transcribe(..., &options)` 与 `run_whisper` 的 `-l` / `-t` 不再写死。
- `analysis.rs` 的 `read_asr_options(global)` 在每次转写前读一次 KV，读失败或值损坏退回默认，不让一条脏设置堵死整条链路。

---

## 6. 前端接线要点

### 6.1 默认值的两个读者

- 设置页与普通组件读 React Query（`["app-settings"]`，`placeholderData` 为空对象 + `defaults.ts` 回退，首屏不闪）。
- 素材页 URL 解析（`filters.ts`）是**纯函数**，深链与前进后退要在同一帧拿到默认视图/排序/引擎，因此另存一份 localStorage 镜像（`lib/localPreferences.ts`，5 个 key）。设置页保存成功后同时写服务端、镜像与 store。

`defaultUrlState()` / `defaultEngine()` 是这些默认值的唯一来源：

- `readUrlState` 在 URL 缺省时套偏好；只给了 `sort` 没给 `order` 时保持旧的 `desc` 语义。
- `urlStateToParams` **省略的是「当前用户默认值」**，不是写死的 `grid` / `created_at`，否则用户手动切回默认视图后 URL 不带参数，刷新又被偏好覆盖。
- store 初值、`resetFilter`、`searchPresetStore` 回退、`LibraryView.defaultSort` 判定全部改用它。

### 6.2 keepAlive 下的同步

素材页 store 是模块级单例，keepAlive 下不会重建。设置页改偏好时必须显式 `setView` / `setSort` / `setFilter`，否则旧值会残留在已挂载的页面里。

### 6.3 主题

`ThemeProvider` 在 `QueryClientProvider` 之外，走裸 `fetch` + `await getApiBaseUrl()`（桌面端端口由壳进程分配，不能用空 base 或编译期变量）。失败不影响本地切换：localStorage 已写入，离线时本地仍是权威。

### 6.4 草稿保护

「后台分析」的并发输入是受控草稿。`editingRef` 防止同页其它保存（开关、转写）刷新查询时把未提交的数字冲掉；`dirty` 要求 7 项齐全，避免 values 未就绪时 `Number(undefined) = NaN` 让「应用」把 7 个闸门一次性写成各自下限。

---

## 7. 审查修复明细（第三轮）

| 级别 | 问题 | 处理 |
|---|---|---|
| P0 | 并发调低不生效、调回翻倍（采集 + 分析同源） | `debt` 记账 + 调高抵扣 + acquire 时作废还债；新增 3 个回归测试 |
| P1 | 并发草稿被同页保存冲掉 | `editingRef` + 初值取 `SETTINGS_DEFAULTS` + 7 项齐全才允许提交 |
| P2 | 转写关闭后手动转写仍入队，永远「排队中」 | 接口先查 `job_enabled`，直接返回 `status:"disabled"` + 提示；`LibState` 增加 `analysis_limits` |
| P2 | 开关文案暗示「关闭后不再入队」 | 改为「新任务仍会排队但不执行，重开后自动继续」，与实现对齐 |

---

## 8. 文件清单

### 新增

- `crates/api-contract/src/settings.rs`
- `apps/server/src/settings_api.rs`
- `apps/web/src/lib/localPreferences.ts`
- `apps/web/src/pages/settings/_/defaults.ts`
- `apps/web/src/pages/settings/_/useSettings.ts`
- `apps/web/src/pages/settings/_/{Appearance,Search,Collect,Scan,Analysis,Libraries,WatchRoots,Notifications,About}Settings.tsx`

### 修改（主要）

- 服务端：`settings` 路由与错误码（`router.rs`、`error.rs`、`lib.rs`）、`analysis.rs`、`collect/mod.rs`、`scanner.rs`、`watcher.rs`、`asr.rs`、`assets/routes.rs`
- 契约：`api-contract/src/{lib,paths}.rs`
- 前端：`api/{client,assets,types}.ts`、`pages/settings/{_layout.tsx,_paths.ts,_/SettingsView.tsx}`、`theme/{theme.ts,ThemeProvider.tsx}`、素材页 `filters.ts` / `assetsSearchStore.ts` / `searchPresetStore.ts` / `useScan.ts` / `ScanProvider.tsx` / `LibraryView.tsx` / `FolderTree.tsx`、`collect/_/CollectView.tsx`、`browser/_/searchEngineStore.ts`

### 未触碰

`AssetCard.tsx`、`AssetImmersiveCard.tsx`、`packages/ui/src/styles/globals.css` 在本次会话开始前已有在途改动，不属于这三轮。

### 8.1 建议 review 顺序

1. `settings_api.rs`：注册表、整批校验、单事务写入、提交后摘值热应用
2. `analysis.rs`：`WorkerLimits` 的 `debt` / `acquire_gate`、`fetch_next_job` 的开关过滤
3. `collect/mod.rs`：`GateBook`（与分析闸门同源的修复）
4. `scanner.rs`：原子变量与 5 处准入判定；`asr.rs` + `read_asr_options`
5. 前端：`filters.ts` 的 `defaultUrlState`、`useScan` 的默认策略解析、`SettingsView` 分组渲染

---

## 9. 验证

| 检查 | 结果 |
|---|---|
| `cargo check -p server` | 通过 |
| `cargo test -p server --lib` | **355 passed / 0 failed** |
| 前端 `tsc -b` | 仅 2 个既有报错（`browser/_/tabContextMenu.ts:43` 的 `MenuTarget.tabId`、`packages/ui/.../scroll-area.tsx:1` 未使用 `React`），均非本次引入 |
| `vite build` | 通过（输出到临时目录，避开沙箱对默认 `dist` 的批量清理拦截） |

新增回归测试：

- `lowering_while_saturated_records_debt_and_never_inflates`（分析闸门借满时调低，差额进 debt，不膨胀）
- `debt_is_repaid_by_subsequent_acquisitions`（后续 acquire 逐次还债直到清零）
- `lowering_concurrency_while_saturated_converges_without_inflating`（采集闸门同场景，还清后可用许可正好等于目标上限）

设置 API 另有 11 个测试：默认合并、写与恢复、整批拒未知 key、非法值、并发就地更新、重启读回、分析设置热应用、扫描上限热应用、值域与前端对齐、默认值自洽等。

---

## 10. 兼容性与回滚

- **无数据库迁移**：`app_settings` 表原本就存在；只是新增 key，旧库直接可读。
- **旧值兼容**：未设置的 key 回落注册表默认值；历史脏 key 在 GET 时被忽略，不会回给前端。
- **回滚**：把设置项改回默认值（或 PATCH 空串）即可恢复旧行为；不需要重启。若回滚代码，已写入的新 key 会被旧版本忽略（旧版只按 key 读，不会因此报错）。
- **风险点**：新增设置项必须同时改服务端 `DEFINITIONS` 与前端 `SETTINGS_DEFAULTS`；闸门范围还要同步 `limit_range()` 与 UI 的 `min/max`。漏改的表现是保存被 400 拒绝或 UI 允许输入但服务端 clamp。

---

## 11. 已知遗留

以下 S 编号沿用需求表中的条目：

- **S15 部署与桌面参数**：ffmpeg 覆盖路径、端口/CORS、托盘与自启尚未做成设置项。
- **S16 回收站策略**：保留天数 / 容量上限未做。
- **S17 诊断**：缓存清理、日志级别需要新的后端能力，未做。
- **P3 队头阻塞**：worker 先占 `analysis.max_total` 再抢分类许可。分类上限设得过小（如 image=1、total=16）时，16 个任务会全卡在等分类许可上，饿死其它类型。彻底修要把 total 的 acquire 挪到分类之后。
- **两份任务清单**：`ALL_JOBS` 与 `toggle_key_for_job` 需要手工保持同步，待合并为一份映射。
- **搜索引擎是纯本地偏好**：存在 zustand persist 的 localStorage 里，不随应用设置跨设备；与 `search.default_engine`（服务端）是两套存储，属有意为之。
