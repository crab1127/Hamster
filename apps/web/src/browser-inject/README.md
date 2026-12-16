# browser-inject：嵌入页嗅探浮层

用 **React + TSX** 编写，打成单文件 IIFE；运行时挂到 **Shadow DOM**，样式与站点隔离。

页内专用工具窗（不是侧栏复刻）：可拖可缩放、类型视图与选中解耦、筛选抽屉支持自定义阈值。

## 开发

`pnpm dev:desktop`（或 `pnpm --filter web dev`）会：

1. 先跑一次 `build:inject`
2. 并行：**inject watch** + **Vite**
3. debug 桌面端在每次页面 `load` 结束时从磁盘读 `apps/desktop/generated/sniff-overlay.js` 再 `eval`

因此改本目录源码 → watch 自动重打 → **嵌入浏览器刷新**即可用新浮层（无需重编 Tauri）。

仅打一次：

```bash
pnpm --filter web build:inject
```

产物：

- `apps/web/dist-inject/sniff-overlay.js`
- 同步复制到 `apps/desktop/generated/sniff-overlay.js`

| 模式 | 注入方式 |
|------|----------|
| debug（`tauri dev`） | 页面加载结束时读 `generated/sniff-overlay.js` |
| release | `include_str!` 编进 `initialization_script` |

挂载入口：

```js
window.__HDM_MOUNT_SNIFF_OVERLAY__(label)
```

只要网页、不要 inject watch 时用：`pnpm --filter web dev:web-only`。

## 结构

| 文件 | 作用 |
|------|------|
| `main.ts` | IIFE 入口 |
| `mount.tsx` | Shadow Root + `createRoot` |
| `App.tsx` | 工具窗壳：拖拽缩放、模式、入库 |
| `panelGeometry.ts` | 位置/尺寸 clamp + localStorage |
| `FilterBar.tsx` | 类型视图 + 操作栏 + 筛选抽屉 |
| `MediaCard.tsx` | 网格卡片（单击选 / 双击入库） |
| `ProbePanel.tsx` | 链接解析（模块级 store） |
| `filter.ts` | 筛选与排序 |
| `styles.ts` | Shadow 内联 CSS |

## 交互要点

- **拖移**：按住顶栏空白拖动；**缩放**：右下角手柄；**⌂** 复位；位置写入 `localStorage`
- **类型 pill** = 换视图，并清空勾选（与全选不再打架）
- **筛选抽屉**：分辨率 / 大小可自定义短边与 KB；默认隐藏小图
- **单击**勾选，**双击**入库；主 CTA 仅「入库 n」
- **工具 ▾**：截图 / 剪藏；「采集本页」在解析里的「解析本页」

## 通信

| 方向 | 事件 / 通道 |
|------|-------------|
| 页 → 主窗 | `resource-sniffed`、`sniff-ingest-request`、`sniff-probe-request`、`capture-*-request`、`clip-request`、`capture-rpc-reply` |
| 主窗 → 页 | `eval_in_webview` → `__HDM_*_RESULT__` / `__HDM_CAPTURE_RPC__` / `__HDM_TOOL_RESULT__` |
