# browser-inject：嵌入页嗅探浮层

用 **React + TSX** 编写，打成单文件 IIFE；运行时挂到 **Shadow DOM**，样式与站点隔离。

## 开发

```bash
pnpm --filter web build:inject
```

产物：

- `apps/web/dist-inject/sniff-overlay.js`
- 同步复制到 `apps/desktop/generated/sniff-overlay.js`（Rust `include_str!`）

桌面端 `webview_cmd::build_init_script` 会拼上该 IIFE，并调用：

```js
window.__HDM_MOUNT_SNIFF_OVERLAY__(label)
```

## 结构

| 文件 | 作用 |
|------|------|
| `main.ts` | IIFE 入口，挂载全局 `__HDM_MOUNT_SNIFF_OVERLAY__` |
| `mount.tsx` | Shadow Root + `createRoot` |
| `App.tsx` | FAB / 嗅探 / 解析 UI |
| `sniff.ts` | 页内资源嗅探 |
| `bridge.ts` | emit、拖放 URL 解析等 |
| `styles.ts` | Shadow 内联 CSS |

## 功能

- **嗅探**：页内媒体列表，一键入库
- **解析**：拖链接到 FAB / 面板，或剪贴板解析 → `POST /api/collect/probe`，再选格式下载
- **工具条**：整页截图 / 区域截图 / 保存页面（剪藏） / 保存选中（摘录）
- **选区气泡**：划选文字后出现「摘录」，走 `POST /api/assets/texts`

## 通信

| 方向 | 事件 / 通道 |
|------|-------------|
| 页 → 主窗 | `resource-sniffed`、`sniff-ingest-request`、`sniff-probe-request`、`capture-*-request`、`clip-request`、`capture-rpc-reply` |
| 主窗 → 页 | `eval_in_webview` → `__HDM_*_RESULT__` / `__HDM_CAPTURE_RPC__` / `__HDM_TOOL_RESULT__` |

图片 / `route=import` → `POST /api/import/url`；其余 → `POST /api/collect/tasks`（可带 `format_id`）。  
截图 → `POST /api/assets/screenshots`；剪藏 → `POST /api/assets/clips`。
