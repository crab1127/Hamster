/**
 * 进程内唯一的 SSE 连接。
 *
 * keepAlive 会复制多份素材布局；若每份各自 `new EventSource`，WebView 的
 * HTTP/1.1 连接池（约 6 条）会被长连接占满，后续 `fetch`（画布 / 打标）一直挂起。
 * 这里用引用计数保证全局只有一条 EventSource。
 */

export type LiveStatus = "connecting" | "open" | "error";

/** 服务端推的事件名（`apps/server/src/assets/events.rs` 是唯一事实源）。 */
export const LIVE_EVENT_NAMES = [
  "analysis://done",
  "analysis://failed",
  "watch://changed",
  "notification://created",
  "collect://task-changed",
] as const;

export type LiveEventName = (typeof LIVE_EVENT_NAMES)[number];

export type LiveEventPayload = {
  name: LiveEventName;
  /** 原始 JSON 字符串；解析失败时为空串。 */
  data: string;
};

type LiveListener = {
  onEvent: (payload: LiveEventPayload) => void;
  onStatus: (status: LiveStatus) => void;
};

type SessionState = {
  source: EventSource | null;
  url: string | null;
  status: LiveStatus;
  listeners: Set<LiveListener>;
  /** 绑在当前 EventSource 上的 DOM 监听，关闭时成对移除。 */
  bindings: Array<{ name: LiveEventName; handler: (event: MessageEvent) => void }>;
};

const session: SessionState = {
  source: null,
  url: null,
  status: "connecting",
  listeners: new Set(),
  bindings: [],
};

function emitStatus(status: LiveStatus) {
  session.status = status;
  for (const listener of session.listeners) {
    listener.onStatus(status);
  }
}

function teardownSource() {
  if (!session.source) {
    session.url = null;
    session.bindings = [];
    return;
  }
  for (const { name, handler } of session.bindings) {
    session.source.removeEventListener(name, handler as EventListener);
  }
  session.source.onopen = null;
  session.source.onerror = null;
  session.source.close();
  session.source = null;
  session.url = null;
  session.bindings = [];
}

function ensureSource(url: string) {
  if (session.source && session.url === url) {
    return;
  }
  teardownSource();
  session.url = url;
  session.status = "connecting";
  const source = new EventSource(url);
  session.source = source;

  source.onopen = () => emitStatus("open");
  // EventSource 会自行重连；这里只把状态显性化。
  source.onerror = () => emitStatus("error");

  for (const name of LIVE_EVENT_NAMES) {
    const handler = (event: MessageEvent) => {
      const data = typeof event.data === "string" ? event.data : "";
      const payload: LiveEventPayload = { name, data };
      for (const listener of session.listeners) {
        listener.onEvent(payload);
      }
    };
    source.addEventListener(name, handler as EventListener);
    session.bindings.push({ name, handler });
  }

  emitStatus(source.readyState === EventSource.OPEN ? "open" : "connecting");
}

/**
 * 订阅全局 SSE。同一 `url` 上多订户共享一条连接；订户清零后关闭。
 * `url` 变化（例如换了服务端口）会重建连接。
 */
export function subscribeLiveEvents(url: string, listener: LiveListener): () => void {
  session.listeners.add(listener);
  ensureSource(url);
  listener.onStatus(session.status);

  return () => {
    session.listeners.delete(listener);
    if (session.listeners.size === 0) {
      teardownSource();
      session.status = "connecting";
    }
  };
}

/** 测试用：查看单例内部状态。 */
export function liveSessionSnapshot(): {
  listenerCount: number;
  url: string | null;
  hasSource: boolean;
  status: LiveStatus;
} {
  return {
    listenerCount: session.listeners.size,
    url: session.url,
    hasSource: session.source !== null,
    status: session.status,
  };
}

/** 测试用：强制拆掉连接与订户。 */
export function resetLiveSessionForTests() {
  session.listeners.clear();
  teardownSource();
  session.status = "connecting";
}
