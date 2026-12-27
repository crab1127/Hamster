/**
 * 极简外部 store：给非 React 事件源（扩展消息、页面注入脚本）与组件共享状态用。
 *
 * 纯通用实现，不含业务语义；组件侧配合 React 的 `useSyncExternalStore` 订阅。
 */
export function createExternalStore<T>(initialState: T) {
  let state = initialState;
  const listeners = new Set<() => void>();

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const getSnapshot = (): T => state;

  const update = (next: T | ((prev: T) => T)): void => {
    state = typeof next === "function" ? (next as (prev: T) => T)(state) : next;
    for (const listener of listeners) {
      listener();
    }
  };

  return { subscribe, getSnapshot, update };
}
