/** Shadow DOM 内联样式（与站点 CSS 隔离）。 */
export const OVERLAY_CSS = `
:host {
  all: initial;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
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
  right: 20px;
  bottom: 84px;
  z-index: 2147483646;
  width: min(380px, calc(100vw - 32px));
  max-height: min(560px, calc(100vh - 120px));
  display: none;
  flex-direction: column;
  overflow: hidden;
  border-radius: 14px;
  background: #0f1115;
  color: #e8eaed;
  border: 1px solid rgba(255,255,255,0.08);
  box-shadow: 0 16px 48px rgba(0,0,0,0.45);
}
.panel.open { display: flex; }
.panel.drag-over {
  outline: 2px dashed #60a5fa;
  outline-offset: -4px;
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid rgba(255,255,255,0.08);
}
.head h1 {
  margin: 0;
  flex: 1;
  font-size: 13px;
  font-weight: 600;
}
.head button {
  border: none;
  background: transparent;
  color: #9aa0a6;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  padding: 4px;
}
.tabs {
  display: flex;
  gap: 4px;
  padding: 8px 10px 0;
}
.tabs button {
  flex: 1;
  border: none;
  border-radius: 8px 8px 0 0;
  padding: 8px 10px;
  font-size: 12px;
  cursor: pointer;
  background: transparent;
  color: #9aa0a6;
}
.tabs button.active {
  background: rgba(255,255,255,0.06);
  color: #e8eaed;
  font-weight: 600;
}
.filters {
  display: flex;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid rgba(255,255,255,0.06);
}
.filters button {
  border: 1px solid rgba(255,255,255,0.1);
  background: transparent;
  color: #9aa0a6;
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 11px;
  cursor: pointer;
}
.filters button.active {
  background: rgba(37,99,235,0.2);
  border-color: rgba(37,99,235,0.5);
  color: #93c5fd;
}
.drop-hint {
  margin: 8px 12px 0;
  padding: 10px 12px;
  border: 1px dashed rgba(255,255,255,0.14);
  border-radius: 10px;
  color: #9aa0a6;
  font-size: 11px;
  line-height: 1.45;
  text-align: center;
}
.drop-hint strong { color: #93c5fd; font-weight: 600; }
.list {
  flex: 1;
  overflow: auto;
  padding: 8px;
}
.empty {
  padding: 28px 16px;
  text-align: center;
  color: #6b7280;
  font-size: 12px;
  line-height: 1.5;
}
.item {
  display: grid;
  grid-template-columns: 48px 1fr auto;
  gap: 10px;
  align-items: center;
  padding: 8px;
  border-radius: 10px;
}
.item:hover { background: rgba(255,255,255,0.04); }
.item.probe {
  grid-template-columns: 48px 1fr;
  align-items: start;
}
.thumb {
  width: 48px;
  height: 48px;
  border-radius: 8px;
  object-fit: cover;
  background: #1a1d24;
}
.thumb.ph {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  color: #9aa0a6;
  text-transform: uppercase;
}
.meta { min-width: 0; }
.meta .name {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.meta .sub {
  margin-top: 2px;
  font-size: 10px;
  color: #6b7280;
}
.meta .err {
  margin-top: 4px;
  font-size: 11px;
  color: #f87171;
}
.actions { display: flex; flex-direction: column; gap: 4px; }
.actions button, .probe-actions button {
  border: none;
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 11px;
  cursor: pointer;
  background: #2563eb;
  color: #fff;
}
.actions button:disabled, .probe-actions button:disabled {
  opacity: 0.5;
  cursor: default;
}
.actions button.done, .probe-actions button.done { background: #059669; }
.actions button.err, .probe-actions button.err { background: #dc2626; }
.probe-body { min-width: 0; }
.probe-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.format-list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 140px;
  overflow: auto;
}
.format-list label {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(255,255,255,0.03);
  font-size: 11px;
  color: #d1d5db;
  cursor: pointer;
}
.format-list label:hover { background: rgba(255,255,255,0.06); }
.format-list input { accent-color: #2563eb; }
.tools {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 12px 10px;
  border-top: 1px solid rgba(255,255,255,0.06);
}
.tools button {
  border: 1px solid rgba(255,255,255,0.12);
  background: rgba(255,255,255,0.04);
  color: #d1d5db;
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 11px;
  cursor: pointer;
}
.tools button:hover { background: rgba(37,99,235,0.2); border-color: rgba(37,99,235,0.45); color: #93c5fd; }
.tools button:disabled { opacity: 0.45; cursor: default; }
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
:host(.host-hidden) .fab,
:host(.host-hidden) .panel,
:host(.host-hidden) .toast,
:host(.host-hidden) .sel-bubble {
  visibility: hidden !important;
  pointer-events: none !important;
}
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
`;
