/**
 * 侧栏打开期间保活 service worker（D-069）。
 *
 * 为什么必须保活：MV3 的 worker 空闲约 30 秒就被回收，而 `webRequest` 事件
 * **不能唤醒已终止的 worker**（实测：页面加载时 worker 已死 → 首屏请求一条都记录不到，
 * 消息把它唤醒之后的新请求才进得来）。侧栏是长期打开的界面，用一条长连接把它拴住，
 * 用户滚动画廊 / 播放器加载分片时才真的能被观察到。
 *
 * 侧栏卸载即断开（port 断开后 worker 恢复正常的空闲回收），不做全局常驻。
 * MV3 对 worker 存活有硬上限，所以 ping 失败要重连——重连本身也会重新唤醒它。
 */
const KEEPALIVE_PORT = "mediaforge-keepalive";
const PING_INTERVAL_MS = 20_000;

let port: chrome.runtime.Port | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

function ping(): void {
  try {
    port?.postMessage({ type: "ping" });
  } catch {
    // worker 被强制回收 / 端口被浏览器关闭：重连一次即可再唤醒。
    reconnect();
  }
}

function reconnect(): void {
  stopKeepalive();
  startKeepalive();
}

export function startKeepalive(): void {
  if (port !== null) {
    return;
  }
  try {
    port = chrome.runtime.connect({ name: KEEPALIVE_PORT });
  } catch {
    // 极早期（扩展刚装好）连不上就下次再试，不影响嗅探本身。
    return;
  }
  timer = setInterval(ping, PING_INTERVAL_MS);
  ping();
}

export function stopKeepalive(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  try {
    port?.disconnect();
  } catch {
    // 端口已经没了，忽略。
  }
  port = null;
}
