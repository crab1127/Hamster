# 多语言改造 — 开发 / 测试风险清单

> 范围：`packages/i18n`、`apps/web`（含桌面端与浏览器注入页）、`apps/browser-extension`、`apps/server` 的 `ui.locale`。
> 用法：P0 是**已知缺陷**，先修再测；P1 是**腐化风险**，作为开发规范与 Code Review 检查项；最后一节是测试执行清单与可落地的防腐化机制。
> 严重级别：**P0** 功能错误/加载失败；**P1** 后续改动极易静默踩坑；**P2** 体验与维护性问题。

---

## 0. 一句话结论

英文覆盖目前依赖三层彼此独立的东西：**语义命名空间**（`app` / `settings` / `panel` / `ext`）+ **以中文原文为 key 的扁平词典**（`auto-*.ts`，现约 1266 条）+ **扩展 manifest 的 `_locales`**。
zh-CN 能"天然正确"（找不到 key 就原样返回中文），所以**只测中文永远测不出漏翻**；测试必须以英文模式为主。

## 0.1 状态总览（2026-12-20 更新）

> 下方 §1–§2 是编写时的原始清单，保留作背景；**实际是否已修以本表为准**。

| 项 | 状态 | 说明 |
| --- | --- | --- |
| P0-1 manifest 缺 `default_locale` | ✅ 已修 | `manifest.config.ts:54` 已声明 `default_locale: "zh_CN"` |
| P0-2 英文残留中文标点（拆句） | ✅ 已修 | 改为整句 key + `{{p0}}` 占位符（如 `"从库中移除「{{p0}}」？"`） |
| P0-3 英文词典空值条目 | ✅ 已修 | `auto-*.ts` 已无空值条目；校验脚本会阻止复发 |
| P0-4 服务端文案直出 | ✅ 已修 | 任务引擎改按 `engine_code` 本地化；`item.detail` 仅用于搜索匹配、不渲染 |
| P1 §2.3 reload 与 LocaleRefresh 重叠 | ✅ 已收口 | 删除 `LocaleRefresh`，只保留 `window.location.reload()` |
| P1 §2.4 `ui.locale` 幽灵配置 | ✅ 已收口 | 删除服务端 key / 默认值 / PATCH 与前端写入，语言只存 localStorage |
| P1 §2.7 `preferredBrowserLocale` 重复 | ⬜ 未修 | `i18n/index.ts` 与 `i18n/core.ts` 仍各一份，改一处易漏另一处 |
| P1 §2.6 英文复数 `1 items` | ⬜ 未修 | `"{{p0}} 个": "{{p0}} items"`，需产品确认是否可接受无复数 |
| §4 防腐化校验脚本 | ✅ 已落地 | `scripts/check-i18n.mjs`（key/占位符/值/manifest），已挂 `pnpm check:i18n` 与 CI |

未修的两项保留在 §2 作为 Code Review 检查项，不阻塞当前上线。

---

## 1. P0：先修再测（已知缺陷）

### P0-1 扩展 manifest 缺 `default_locale`，加载即报错
- **现象**：`manifest.config.ts` 使用了 `__MSG_extName__` 等占位符，且 `public/_locales/zh_CN|en/messages.json` 存在，但 `manifest.config.ts` 与构建产物 `dist/manifest.json` 都**没有 `default_locale`**。Chrome 规定使用 `_locales` 时必须声明 `default_locale`，否则加载解压扩展会直接失败（"Localization used, but default_locale wasn't specified in the manifest."）。
- **开发**：`apps/browser-extension/manifest.config.ts` 增加 `default_locale: "zh_CN"`，重建后确认 `dist/manifest.json`；同步核对 4 条键（`extName` / `extShortName` / `extDescription` / `actionTitle`）在两个 `messages.json` 中一致。
- **测试**：`chrome://extensions` 加载 `apps/browser-extension/dist` 无报错；分别在中文、英文浏览器下检查扩展名、图标悬停标题、扩展详情描述。

### P0-2 英文界面残留中文标点（分句翻译的硬编码尾巴）
- **位置**：
  - `apps/web/src/pages/library/[libraryId]/assets/_/AssetDetailDrawer.tsx:795`
  - `apps/web/src/pages/library/[libraryId]/assets/_/FolderTree.tsx:1115`
  - `apps/web/src/pages/library/[libraryId]/assets/_/FolderTree.tsx:1146`
- **现象**：句子被拆成 `translate("从库中移除「")` + 文件名 + 硬编码 `」？`，英文模式显示为 `Remove from library "xxx」？`。
- **开发**：改为整句单 key + 占位符（如 `从库中移除「{{p0}}」？`），删掉 `从库中移除「` / `停止监控「` / `删除文件夹「` / `删除画布「` 等碎片 key，并全库搜同类 `translate("...「")` 的拆句写法。
- **测试**：英文模式分别触发「从库移除素材」「停止监控文件夹」「删除文件夹」「删除画板」确认框，检查标题标点与语序。

### P0-3 英文词典存在空值条目
- **位置**：`apps/web/src/i18n/locales/en-US/auto-1.ts:92`（`"个": ""`）、`auto-2.ts:370`（`"条": ""`）、`auto-3.ts:266`（`"项": ""`）。
- **现象**：这些 fragment key 一旦被调用，英文界面会渲染成空字符串（标签/按钮直接消失）。
- **开发**：确认无调用后删除这三条（以及同类碎片 key），并给校验脚本加规则：**en 值不得为空串、不得含中文**。
- **测试**：英文模式检查列表计数、标签数、文件数等带量词的文本是否完整。

### P0-4 服务端中文/英文文案直出，未走前端翻译
- **位置**：
  - `apps/web/src/pages/tasks/_/TaskCenterView.tsx:113` 用 `item.engine === "图集"` 做业务分支（逻辑依赖中文值），`:121` 直接拼服务端 `item.detail`（中文）；
  - `apps/web/src/api/client.ts:123-124` 直接展示服务端 `error.message`（服务端 `error.rs` 常见文案为英文）。
- **现象**：英文模式下任务中心会出现中文 `detail` / 引擎名漏翻；中文界面报错 toast 会夹英文。
- **开发**：任务引擎/阶段改为稳定的枚举 code，由前端映射文案；`detail` 改为 `code + 参数` 或明确只展示非本地化诊断信息；错误展示决定"按 code 翻译"还是"接受原始 message"。
- **测试**：英文模式执行图集下载任务、语义分析任务、上传失败/网络失败，检查任务中心与错误提示。

---

## 2. P1：开发规范与 Code Review 检查项

### 2.1 三套取词机制并存，容易选错
- Web 组件同时存在：
  1. `useTranslation("app")` / `useTranslation("settings")` 语义 key；
  2. `useTranslation()` 或 `translate()` 的**中文原文 key**（走 `common` 的 auto 词典）；
  3. 扩展另有 `useTranslation("panel")`（React）与 `@/i18n/core` 的 `t()`（`ext` 命名空间，非 React）。
- **腐化风险**：
  - `i18n` 配了 `keySeparator: false`，在只有 `useTranslation()`（默认 `common`）的组件里写 `t("settings.xxx")` **不会报错**，而是原样显示 `settings.xxx`。
  - 同一句文案可能同时被写成语义 key 和中文 key，两份翻译日后不同步。
- **Review 检查**：
  - [ ] 新页面/组件统一选一种机制，不要混用；设置页语义 namespace 用 `useTranslation("settings")` 或 `"app"`。
  - [ ] 非 React 模块在 web 用 `translate()`，扩展用 `@/i18n/core` 的 `t()` / `coreI18n`，不要跨端复用错实例。
  - [ ] 搜一下新增的 `t(` 调用是否漏传 namespace。

### 2.2 中文原文当 key：改字 = 静默丢翻译
- `apps/web/src/i18n/locales/en-US/auto*.ts` 的 key 是组件里的中文原句。任何中文改动（错别字、标点、全角/半角、换行）都不会编译失败，英文静默回退成中文。
- 已有多条带 `\n` 的 key（如 `"删除这条通知？\n「{{p0}}」"`），还有模板字符串拼出来的 key，静态脚本也难完全扫到。
- **Review 检查**：
  - [ ] 改动已有中文文案时，**同一提交**内同步改 `auto-*.ts` 的 key。
  - [ ] 新增文案一律"中文 + 英文"成对提交；禁止只加中文。
  - [ ] 涉及换行/引号/标点的文案，优先改成整句 + 占位符，不要再拆片段。
  - [ ] 扁平 key 无上下文：同一中文词在不同场景含义不同时（"打开""移除""重试"），不要指望一个 key 通吃，必要时改用语义 key。

### 2.3 模块级静态翻译表 + 整页 reload
- `changeAppLocale`（`apps/web/src/i18n/index.ts:55-62`）写完 localStorage 与服务端后直接 `window.location.reload()`；`App.tsx:25-29` 的 `LocaleRefresh` 又按 locale 重挂载一次。
- 模块顶层调用 `translate()` 的表（`filters.ts`、`filterChips.ts`、排序选项、设置页选项等）在模块加载时就被冻结，只能靠 reload 刷新。
- **风险**：切换语言丢失未保存表单、滚动位置、keep-alive 缓存；若未来加"不刷新切换"或测试环境无 `window`，这些表不会更新；两套刷新机制职责重叠。
- **Review 检查**：
  - [ ] 新增模块级常量表时**禁止**在顶层调用 `translate()`/`t()`，改在组件内或函数内取值。
  - [ ] 明确保留 reload 还是 `LocaleRefresh` 其中一种，删除另一种。

### 2.4 `ui.locale` 只写不读（幽灵配置）
- `persistLocale` 会 `PATCH /api/settings` 写 `ui.locale`；`apps/server/src/settings_api.rs:71` 注册了该 key；`apps/web/src/pages/settings/defaults.ts:10` 有默认值。
- 但 web **启动时没有任何地方读取 `ui.locale`** 来回填语言，只有 `localStorage` 生效。
- **风险**：清 localStorage / 换设备 / 隐私模式下语言丢回浏览器探测，服务端值成为死配置，且与 `SETTINGS_DEFAULTS` 两处默认值构成第三处真相。
- **决策项**（开发确认其一）：
  - [ ] 启动时读取 `ui.locale` 参与探测（注意首屏同步问题）；或
  - [ ] 删除服务端 `ui.locale` 的定义、默认值与 PATCH，只保留 localStorage。
- **测试**：手动切到 English → 清掉 `localStorage.hdm.locale` → 刷新，确认回落浏览器语言（当前已知行为）；查 `app_settings` 表里残留的 `ui.locale` 行。

### 2.5 key 与占位符无编译期校验
- `ResourceNode` 是宽松 map，`t(key: string)` / `translate(key: string)` 对 key 存在性、占位符数量/名称**都不检查**。
- 动态 key 共 14 处（`theme.${mode}`、`settings.appearance.*.${value}`、`analysis.${item.label}`、`analysis.${item.hint}`、`analysis.${option.label}` 等），静态 grep 覆盖不到。
- 占位符统一是位置参数 `{{p0}}`/`{{p1}}`，缺参会原样显示 `{{p0}}`；英文语序不同时句子容易别扭。
- **Review 检查**：
  - [ ] 新增/修改带参数文案时核对参数个数与名称，中英同改。
  - [ ] 动态 key 的取值来源必须是受约束的联合类型（枚举），不能是自由字符串。
  - [ ] 接入自动校验（见 §4）。

### 2.6 英文复数与机器翻译质量
- 未使用 i18next 复数 key，已有 `"{{p0}} 个": "{{p0}} items"`，1 个时会出现 `1 items`。
- `auto-*.ts` 1168 条为批量意译，未经人工审校，存在生硬/术语不统一（"素材/资源""库/素材库"等）。
- **Review 检查**：
  - [ ] 关键路径（按钮、确认框、错误、空态）英文人工过一遍。
  - [ ] 数量文案是否能接受无复数（需产品确认）。

### 2.7 扩展侧的结构性重复与限制
- `preferredBrowserLocale()` 在 `apps/browser-extension/src/i18n/index.ts:12-27` 与 `i18n/core.ts:11-26` **各写了一遍**，浏览器语言探测逻辑改一处漏一处。
- 面板（`panel` 命名空间，React 实例）与后台/内容脚本/工具（`ext` 命名空间，`coreI18n`）是两套资源和两个实例，文案容易只改一边。
- 扩展不持久化、不提供手动切换；实例在模块加载时创建，**面板打开期间改浏览器语言不会即时生效**。
- manifest 的 4 条 `_locales` 文案与运行时代码完全独立维护。
- **Review 检查**：
  - [ ] 把 `preferredBrowserLocale` 收敛到一处（例如 `@hdm/i18n` 或 `src/i18n/locale.ts`）。
  - [ ] 改侧栏文案查 `panel.ts`，改后台/内容脚本/toast 查 `ext.ts`；manifest 文案查两份 `messages.json`。
  - [ ] `fallbackLng` 固定为 `zh-CN`，未支持语言（ja/fr 等）按设计回落中文，需在需求里明确接受。

### 2.8 其他小项（P2）
- `apps/web/index.html` 的 `<html lang="zh-CN">` 是静态的，运行时由 `syncDocumentLang` 改写；无 JS 或首帧前仍是 zh-CN。
- `apps/web/src/i18n/index.ts` 资源全量内联进主包，英文词典 1168 条无法按路由拆包，体积随文案线性增长。
- 扩展 `sidepanel/main.tsx` 的 `throw new Error("[MediaForge] 侧栏缺少 #root 挂载点")` 是开发者报错，可保留但需知悉。
- `packages/i18n` 的 `fallbackLng` 默认 `zh-CN`，所有 app 一致；新增语言时需同时改 `LOCALES`、`SHARED_RESOURCES`（类型会兜底）、各 app resources 与 `_locales`。

---

## 3. 测试执行清单

### 3.1 环境矩阵（每轮至少覆盖标 ★ 的组合）
- [ ] ★ Web 中文首次访问（空 localStorage，浏览器 zh）
- [ ] ★ Web 英文首次访问（空 localStorage，浏览器 en）
- [ ] ★ Web 已选语言后刷新（localStorage 有值，与服务端值不同）
- [ ] 清 localStorage 后访问（已知回落浏览器语言）
- [ ] 服务端不可达 / 离线时切换语言
- [ ] 桌面端（Tauri）中/英：路由为 hash，重点验证 `window.location.reload()` 后页面与路径保留
- [ ] 扩展：中文浏览器 / 英文浏览器，各重新加载一次解压包
- [ ] 未支持语言浏览器（ja / fr）访问 Web 与扩展

### 3.2 Web 通用检查
- [ ] 首屏无 `app.` / `settings.` 明文 key，无英文模式中文闪烁；`<html lang>` 与当前语言一致
- [ ] 设置 → 外观：语言下拉显示「简体中文 / English」；切换后生效并整页刷新；`localStorage.hdm.locale` 更新；Network 中 `PATCH /api/settings` 成功
- [ ] 切换语言时未保存的表单/滚动/筛选/播放状态丢失属已知副作用，与产品确认可接受
- [ ] 英文模式逐页走查（中文泄漏、空字符串、`{{p0}}` 未替换、截断/溢出）：
  - [ ] 侧栏导航、窗口控制、主题切换无障碍标签
  - [ ] 设置全部子页（通用、外观、库、扫描、分析、模型、搜索、采集、通知、导入、重复项、工具、关于、监控）
  - [ ] 素材库：网格/列表/瀑布流/看板、筛选栏与搜索预设、排序选项、文件夹树、标签、回收站、详情抽屉、批量操作栏
  - [ ] 采集页、浏览器页（地址栏、标签页、新标签页、右键菜单）、通知、任务中心
- [ ] 动态 key 覆盖：主题切换文案、外观视图/主题选项、分析限制项的名称与提示
- [ ] 分句/带参数场景：删除、移除、停止监控确认框（P0-2 回归）；数量文案 `1 items`
- [ ] 错误路径：接口失败 toast、服务端 `error.message`（P0-4 回归）、表单校验错误
- [ ] 窄窗口：英文长文案在侧栏、按钮、卡片、筛选项内不溢出/不遮挡

### 3.3 扩展检查
- [ ] 解压加载 `dist` 无报错（P0-1 回归）；扩展名/悬停标题/描述随浏览器语言变化
- [ ] 侧栏：标题、空态、筛选栏、媒体卡片、探针面板、按钮、tooltip 全英文/全中文
- [ ] 后台：右键菜单（`background/context-menu.ts`）、通知与错误提示、截图提示
- [ ] 内容脚本：采集悬浮按钮/提示、捕获失败文案
- [ ] 未支持语言回落 zh-CN，不出现空白或原始 key
- [ ] 浏览器语言 zh/en 下，manifest 文案与侧栏运行时语言一致
- [ ] 打开侧栏后切换浏览器语言：确认不即时生效，重开侧栏/重载扩展后生效（预期行为）

---

## 4. 防腐化机制（建议排期，不随本次上线阻塞）

1. **入库校验脚本**（当前 parity 检查是一次性脚本，未留仓库）：
   - 语义命名空间 zh/en key 集合完全一致（`app`、`settings`、`panel`、`ext`、`common`）；
   - en 值非空、不含中文；zh/en 占位符集合一致；
   - 源码中静态 `translate("...")` / `t("...")` 的 key 在 en 资源命中；
   - `_locales` 两文件 key 一致且 `manifest` 的 `__MSG_*__` 均有定义、`default_locale` 存在；
   - 挂到 `pnpm lint` / CI，PR 必过。
2. **给 key 加类型**：为 `t`/`translate` 生成 key 联合类型（或引入 typesafe-i18n / i18next-resources-for-ts），把"key 拼错"从运行时变成编译错误；`auto` 词典不要再扩张。
3. **新功能只用语义 key**：中文原文 key 仅作历史存量迁移，不再新增；迁移时顺手把拆句与空值条目清掉。
4. **英文人工审校 gate**：机器翻译词典上线前由产品/测试过一遍关键路径；后续加文案需同时提供英文。
5. **二选一收口**：删掉 `LocaleRefresh` 或 `reload` 其中一个；对 `ui.locale` 做出"服务端回填"或"删除"的决策并清理三处定义。
6. **扩展侧去重**：合并两份 `preferredBrowserLocale`；如后续需要运行时换语言，再考虑监听语言变化，否则在文档里写明"需重开面板"。

---

## 5. 已知不处理（记录在案，避免重复报 bug）
- 注释、日志、`console.*`、`data-testid` 中的中文不翻译。
- `formatBytes` 等单位后缀与 `—` 占位符不随语言变化。
- 扩展 `shared/errors.ts` 未知错误码会原样展示服务端 `message`（有意保留信息便于反馈）。
