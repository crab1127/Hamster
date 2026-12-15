/** Shadow DOM 内联样式（页内工具窗：可拖可缩放）。 */
export const OVERLAY_CSS = `
:host {
  all: initial;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  color-scheme: dark;
}
* { box-sizing: border-box; }

.fab {
  position: fixed;
  right: 20px;
  bottom: 24px;
  z-index: 2147483646;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border: 2px solid transparent;
  border-radius: 999px;
  background: #2563eb;
  color: #fff;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(37, 99, 235, 0.45);
  transition: border-color .15s, box-shadow .15s, transform .15s;
}
.fab:hover { background: #1d4ed8; }
.fab.drag-over {
  border-color: #93c5fd;
  box-shadow: 0 0 0 4px rgba(147, 197, 253, 0.35), 0 8px 24px rgba(37, 99, 235, 0.45);
  transform: scale(1.06);
}
.fab .badge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: #ef4444;
  color: #fff;
  font-size: 10px;
  line-height: 18px;
  font-weight: 700;
}

.panel {
  position: fixed;
  z-index: 2147483646;
  display: none;
  flex-direction: column;
  overflow: hidden;
  border-radius: 12px;
  background: #0f1115;
  color: #e8eaed;
  border: 1px solid rgba(255,255,255,0.1);
  box-shadow: 0 16px 48px rgba(0,0,0,0.5);
}
.panel.open { display: flex; }
.panel.drag-over {
  outline: 2px dashed #60a5fa;
  outline-offset: -4px;
}
.panel.dragging, .panel.resizing {
  user-select: none;
  box-shadow: 0 20px 56px rgba(0,0,0,0.55);
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px 10px 12px;
  border-bottom: 1px solid rgba(255,255,255,0.08);
  cursor: grab;
  touch-action: none;
}
.head:active { cursor: grabbing; }
.head-main { min-width: 0; flex: 1; pointer-events: none; }
.head-title { display: flex; align-items: center; gap: 6px; }
.logo-mark { width: 16px; height: 16px; flex-shrink: 0; display: block; }
.head h1 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
}
.head .page {
  margin: 2px 0 0;
  font-size: 11px;
  color: #9aa0a6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.head-actions {
  display: flex;
  shrink: 0;
  align-items: center;
  gap: 2px;
  cursor: default;
}
.head-actions button {
  border: none;
  background: transparent;
  color: #9aa0a6;
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
  padding: 4px 6px;
  border-radius: 6px;
}
.head-actions button:hover { background: rgba(255,255,255,0.06); color: #e8eaed; }
.head-actions button:disabled { opacity: 0.45; cursor: default; }

.tabs {
  display: flex;
  gap: 4px;
  padding: 6px 12px;
  border-bottom: 1px solid rgba(255,255,255,0.08);
}
.tabs button {
  flex: 1;
  border: none;
  border-radius: 8px;
  padding: 6px 8px;
  font-size: 11px;
  cursor: pointer;
  background: transparent;
  color: #9aa0a6;
}
.tabs button:hover { background: rgba(255,255,255,0.04); }
.tabs button.active {
  background: rgba(37,99,235,0.15);
  color: #93c5fd;
  font-weight: 600;
}

.chrome-sniff {
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid rgba(255,255,255,0.06);
  position: relative;
}
.kind-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 8px 12px 4px;
}
.kind-row button {
  border: none;
  border-radius: 999px;
  padding: 3px 9px;
  font-size: 11px;
  cursor: pointer;
  background: rgba(255,255,255,0.06);
  color: #9aa0a6;
}
.kind-row button.active {
  background: #2563eb;
  color: #fff;
}
.kind-row .count {
  margin-left: 4px;
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}

.action-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 4px 12px 8px;
  font-size: 11px;
}
.filter-trigger {
  border: 1px solid rgba(255,255,255,0.14);
  background: transparent;
  color: #d1d5db;
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 11px;
  cursor: pointer;
}
.filter-trigger:hover, .filter-trigger.open {
  background: rgba(255,255,255,0.05);
}
.filter-trigger.dirty {
  border-color: rgba(37,99,235,0.55);
  color: #93c5fd;
}
.action-row .sel-count {
  color: #9aa0a6;
  font-variant-numeric: tabular-nums;
  margin-right: auto;
  padding: 0 4px;
}
.action-row .sel-count .muted { color: #6b7280; }
.action-row .ingest-btn {
  margin-left: 0;
}

.btn {
  border: none;
  border-radius: 6px;
  padding: 5px 10px;
  font-size: 11px;
  cursor: pointer;
  background: #2563eb;
  color: #fff;
}
.btn:disabled { opacity: 0.5; cursor: default; }
.btn-outline {
  background: transparent;
  border: 1px solid rgba(255,255,255,0.14);
  color: #d1d5db;
}
.btn-outline:hover { background: rgba(255,255,255,0.05); }
.btn-ghost {
  background: transparent;
  border: none;
  color: #9aa0a6;
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 11px;
  cursor: pointer;
}
.btn-ghost:hover { background: rgba(255,255,255,0.05); color: #e8eaed; }
.btn-ghost:disabled { opacity: 0.4; cursor: default; }
.btn-secondary {
  background: rgba(37,99,235,0.18);
  color: #93c5fd;
  border: none;
}

.filter-drawer {
  margin: 0 10px 10px;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid rgba(255,255,255,0.1);
  background: rgba(0,0,0,0.35);
}
.drawer-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.drawer-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 10px;
  color: #9aa0a6;
}
.drawer-field select, .drawer-field input[type="number"] {
  border: 1px solid rgba(255,255,255,0.12);
  border-radius: 6px;
  background: #0f1115;
  color: #e8eaed;
  font-size: 11px;
  padding: 5px 6px;
  outline: none;
}
.drawer-field select:focus, .drawer-field input:focus { border-color: #2563eb; }
.inline-num {
  display: flex;
  align-items: center;
  gap: 4px;
}
.inline-num input { width: 100%; min-width: 0; }
.drawer-check {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  font-size: 11px;
  color: #d1d5db;
  cursor: pointer;
}
.drawer-check input { accent-color: #2563eb; width: 12px; height: 12px; }
.drawer-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 10px;
}

.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 6px;
  padding: 6px;
  list-style: none;
  margin: 0;
}
.card {
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid rgba(255,255,255,0.1);
  background: rgba(255,255,255,0.02);
  transition: border-color .12s;
}
.card:hover { border-color: rgba(37,99,235,0.45); }
.card.selected {
  border-color: #2563eb;
  box-shadow: 0 0 0 1px rgba(37,99,235,0.4);
}
.card-btn {
  display: flex;
  flex-direction: column;
  width: 100%;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  padding: 0;
  cursor: pointer;
}
.card-btn:disabled { cursor: not-allowed; opacity: 0.7; }
.thumb-wrap {
  position: relative;
  aspect-ratio: 4 / 3;
  width: 100%;
  overflow: hidden;
  background: #1a1d24;
  border-radius: 7px 7px 0 0;
}
.thumb-wrap img, .thumb-wrap video {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.thumb-ph {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  font-size: 11px;
  color: #6b7280;
  text-transform: uppercase;
}
.chip-row {
  position: absolute;
  inset: auto 4px 4px 4px;
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  pointer-events: none;
}
.chip {
  border-radius: 3px;
  background: rgba(0,0,0,0.6);
  color: #fff;
  font-size: 10px;
  line-height: 16px;
  padding: 0 4px;
  font-variant-numeric: tabular-nums;
}
.check {
  position: absolute;
  left: 4px;
  top: 4px;
  width: 16px;
  height: 16px;
  display: grid;
  place-items: center;
  border-radius: 4px;
  border: 1px solid rgba(255,255,255,0.7);
  background: rgba(0,0,0,0.3);
  color: transparent;
  font-size: 10px;
  pointer-events: none;
}
.card.selected .check {
  border-color: #2563eb;
  background: #2563eb;
  color: #fff;
}
.card-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  min-width: 0;
}
.card-meta .name {
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-meta .sub {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-size: 10px;
  color: #6b7280;
}
.card-meta .sub .host {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.badge-status {
  margin-left: auto;
  shrink: 0;
  border-radius: 3px;
  padding: 0 4px;
  font-size: 10px;
}
.badge-status.running { background: rgba(14,165,233,0.18); color: #7dd3fc; }
.badge-status.done { background: rgba(16,185,129,0.18); color: #6ee7b7; }
.badge-status.error { background: rgba(239,68,68,0.18); color: #fca5a5; }
.card-meta .err-msg {
  margin: 2px 0 0;
  font-size: 10px;
  line-height: 1.35;
  color: #fca5a5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 40px 24px;
  text-align: center;
}
.empty .title {
  font-size: 12px;
  font-weight: 600;
  color: #e8eaed;
}
.empty .desc {
  font-size: 11px;
  line-height: 1.5;
  color: #6b7280;
}

.probe {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.probe-drop-mask {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: grid;
  place-items: center;
  background: rgba(37,99,235,0.12);
  backdrop-filter: blur(1px);
  pointer-events: none;
}
.probe-drop-mask .box {
  border: 2px dashed #2563eb;
  border-radius: 10px;
  padding: 20px 24px;
  text-align: center;
  color: #93c5fd;
  font-size: 12px;
  font-weight: 600;
}
.probe-input {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid rgba(255,255,255,0.08);
}
.probe-input-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.probe-input-row input {
  min-width: 0;
  flex: 1;
  border: 1px solid rgba(255,255,255,0.12);
  border-radius: 6px;
  background: #0f1115;
  color: #e8eaed;
  font-size: 11px;
  padding: 6px 8px;
  outline: none;
}
.probe-input-row input:focus { border-color: #2563eb; }
.probe-actions-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.probe-hint {
  font-size: 10px;
  color: #6b7280;
  line-height: 1.4;
}
.probe-notice {
  margin: 10px 12px 0;
  padding: 8px;
  border-radius: 8px;
  border: 1px solid rgba(248,113,113,0.3);
  background: rgba(239,68,68,0.08);
  color: #fca5a5;
  font-size: 11px;
  line-height: 1.4;
}
.probe-list {
  list-style: none;
  margin: 0;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.probe-entry {
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid rgba(255,255,255,0.1);
}
.probe-entry-head {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 8px;
  padding: 6px;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.probe-entry-head:hover { background: rgba(255,255,255,0.04); }
.probe-thumb {
  width: 64px;
  height: 40px;
  shrink: 0;
  border-radius: 4px;
  object-fit: cover;
  border: 1px solid rgba(255,255,255,0.08);
  background: #1a1d24;
}
.probe-thumb.ph {
  display: grid;
  place-items: center;
  font-size: 10px;
  color: #6b7280;
}
.probe-entry-meta { min-width: 0; flex: 1; }
.probe-entry-meta .name {
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.probe-entry-meta .sub {
  margin-top: 2px;
  font-size: 10px;
  color: #6b7280;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.probe-entry-meta .sub.err { color: #f87171; }
.probe-chevron {
  margin-top: 4px;
  font-size: 10px;
  color: #6b7280;
  transition: transform .15s;
}
.probe-chevron.open { transform: rotate(180deg); }
.probe-body {
  padding: 8px;
  border-top: 1px solid rgba(255,255,255,0.08);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.probe-body .meta-line {
  font-size: 10px;
  color: #6b7280;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.format-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 200px;
  overflow: auto;
}
.format-list label {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 6px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 11px;
  color: #d1d5db;
  cursor: pointer;
}
.format-list label:hover { background: rgba(255,255,255,0.04); }
.format-list label.active {
  border-color: #2563eb;
  background: rgba(37,99,235,0.1);
}
.format-list input { accent-color: #2563eb; width: 12px; height: 12px; }
.probe-dl {
  display: flex;
  align-items: center;
  gap: 6px;
}
.probe-dl .btn { flex: 1; }

.foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid rgba(255,255,255,0.08);
  position: relative;
}
.foot-stats {
  min-width: 0;
  font-size: 11px;
  color: #6b7280;
  font-variant-numeric: tabular-nums;
}
.foot-right {
  display: flex;
  align-items: center;
  gap: 4px;
  position: relative;
}
.tools-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  min-width: 140px;
  padding: 4px;
  border-radius: 8px;
  border: 1px solid rgba(255,255,255,0.12);
  background: #161920;
  box-shadow: 0 10px 28px rgba(0,0,0,0.45);
  z-index: 5;
}
.tools-menu button {
  display: block;
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  color: #d1d5db;
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 11px;
  cursor: pointer;
}
.tools-menu button:hover {
  background: rgba(37,99,235,0.2);
  color: #93c5fd;
}
.tools-menu button:disabled { opacity: 0.45; cursor: default; }

.resize-handle {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 14px;
  height: 14px;
  cursor: nwse-resize;
  touch-action: none;
  z-index: 6;
}
.resize-handle::before {
  content: "";
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 8px;
  height: 8px;
  border-right: 2px solid rgba(255,255,255,0.35);
  border-bottom: 2px solid rgba(255,255,255,0.35);
  border-radius: 0 0 2px 0;
}
.resize-handle:hover::before {
  border-color: #93c5fd;
}

.toast {
  position: fixed;
  right: 20px;
  bottom: 84px;
  z-index: 2147483647;
  max-width: min(320px, calc(100vw - 40px));
  padding: 10px 14px;
  border-radius: 10px;
  background: rgba(15,17,21,0.94);
  color: #e8eaed;
  font-size: 12px;
  line-height: 1.4;
  border: 1px solid rgba(255,255,255,0.1);
  box-shadow: 0 10px 28px rgba(0,0,0,0.4);
  pointer-events: none;
}
.toast.err { border-color: rgba(248,113,113,0.45); color: #fecaca; }
.toast.ok { border-color: rgba(52,211,153,0.4); }

.sel-bubble {
  position: fixed;
  z-index: 2147483647;
  transform: translate(-50%, -100%);
  margin-top: -8px;
  border: none;
  border-radius: 999px;
  padding: 6px 12px;
  background: #2563eb;
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 8px 20px rgba(37, 99, 235, 0.4);
  white-space: nowrap;
}
.sel-bubble:hover { background: #1d4ed8; }
.sel-bubble:disabled { opacity: 0.55; cursor: default; }

:host(.host-hidden) .fab,
:host(.host-hidden) .panel,
:host(.host-hidden) .toast,
:host(.host-hidden) .sel-bubble {
  visibility: hidden !important;
  pointer-events: none !important;
}
`;
