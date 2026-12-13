/**
 * 单例 SSE 会话：不依赖 DOM 的引用计数行为。
 * 运行：`node --experimental-strip-types --test src/live/session.test.ts`
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private readonly listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, handler: (event: MessageEvent) => void) {
    const set = this.listeners.get(name) ?? new Set();
    set.add(handler);
    this.listeners.set(name, set);
  }

  removeEventListener(name: string, handler: (event: MessageEvent) => void) {
    this.listeners.get(name)?.delete(handler);
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }

  emit(name: string, data: string) {
    for (const handler of this.listeners.get(name) ?? []) {
      handler({ data } as MessageEvent);
    }
  }
}

(globalThis as typeof globalThis & { EventSource: typeof FakeEventSource }).EventSource =
  FakeEventSource;

const {
  liveSessionSnapshot,
  resetLiveSessionForTests,
  subscribeLiveEvents,
} = await import("./session.ts");

afterEach(() => {
  resetLiveSessionForTests();
  FakeEventSource.instances = [];
});

test("多个订户共享一条 EventSource", () => {
  const eventsA: string[] = [];
  const eventsB: string[] = [];

  const unsubA = subscribeLiveEvents("http://127.0.0.1:18321/api/events", {
    onEvent: (payload) => eventsA.push(payload.name),
    onStatus: () => {},
  });
  const unsubB = subscribeLiveEvents("http://127.0.0.1:18321/api/events", {
    onEvent: (payload) => eventsB.push(payload.name),
    onStatus: () => {},
  });

  assert.equal(FakeEventSource.instances.length, 1);
  assert.equal(liveSessionSnapshot().listenerCount, 2);

  FakeEventSource.instances[0]?.emit("analysis://done", '{"library_id":"lib1"}');
  assert.deepEqual(eventsA, ["analysis://done"]);
  assert.deepEqual(eventsB, ["analysis://done"]);

  unsubA();
  assert.equal(liveSessionSnapshot().hasSource, true);
  assert.equal(FakeEventSource.instances[0]?.closed, false);

  unsubB();
  assert.equal(liveSessionSnapshot().hasSource, false);
  assert.equal(FakeEventSource.instances[0]?.closed, true);
});

test("url 变化时重建连接", () => {
  const unsub = subscribeLiveEvents("http://127.0.0.1:18321/api/events", {
    onEvent: () => {},
    onStatus: () => {},
  });
  assert.equal(FakeEventSource.instances.length, 1);

  const unsub2 = subscribeLiveEvents("http://127.0.0.1:18322/api/events", {
    onEvent: () => {},
    onStatus: () => {},
  });
  assert.equal(FakeEventSource.instances.length, 2);
  assert.equal(FakeEventSource.instances[0]?.closed, true);
  assert.equal(liveSessionSnapshot().url, "http://127.0.0.1:18322/api/events");

  unsub();
  unsub2();
});
