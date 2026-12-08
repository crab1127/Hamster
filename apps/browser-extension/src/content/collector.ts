import { canonicalUrl, isStreamSegment, kindFromResource } from "@/shared/media";
import type { MediaResourceHint } from "@/shared/media";
import { MESSAGE } from "@/shared/messages";

/**
 * 页面资源持续采集（D-074）。
 *
 * 为什么需要第三个内容脚本、而且必须在 `document_start`：
 * - `webRequest` 事件**唤不醒**已终止的 service worker，首屏请求全发生在 worker 还没醒的时候，
 *   只靠它就只能记录「侧栏打开之后」的请求（D-069 实测记录）；
 * - `performance` 是浏览器自己记的账，`document_start` 就存在，缓存命中也有条目；
 * - 这条通道用 `runtime.sendMessage` 上报，**消息会唤醒 worker**，等于顺手把 webRequest 也点亮了。
 *
 * 采集方式是增量读：浏览器把新条目追加到 buffer 末尾，用下标游标往后走，
 * 只把「看起来是媒体」的新 URL 批量送出去（图片按体积、音视频按 initiatorType / 后缀 / 清单特征）。
 *
 * 两个必须处理的坑：
 * 1. resource timing 的 buffer 默认只有 250 条，满了就**停止记录**——先调大，满了就清空重来；
 * 2. 图片型条目只从顶层框架上报，iframe 广告位的图不该占列表；音视频与清单全帧上报，
 *    否则把播放器放进 iframe 的站一条都收不到。
 */

/** 轮询间隔：够快（播放后 1 秒内出现清单），又不至于让每个标签页都在空转。 */
const POLL_MS = 700;

/** resource timing buffer 上限：一页几百个分片 + 几百张图，5000 足够。 */
const TIMING_BUFFER = 5000;

/** 单条消息最多塞多少条：再多会让 service worker 的消息体变重。 */
const MAX_PER_MESSAGE = 40;

/** 一页最多记多少条，防止长驻页面把 `seen` 撑爆。 */
const MAX_SEEN = 4000;

const seen = new Set<string>();
const pending = new Map<string, MediaResourceHint>();
let cursor = 0;
let sending = false;
let stopped = false;

function flush(): void {
  if (sending || pending.size === 0) {
    return;
  }
  const hints = [...pending.values()].slice(0, MAX_PER_MESSAGE);
  for (const hint of hints) {
    pending.delete(canonicalUrl(hint.url));
  }
  sending = true;
  try {
    void chrome.runtime
      .sendMessage({ type: MESSAGE.resourceHints, hints, subframe: window.top !== window })
      // worker 被回收 / 扩展刚重载时这里会抛：把这一批放回队列，下一轮再发。
      .then(
        () => {
          sending = false;
        },
        () => {
          sending = false;
          for (const hint of hints) {
            pending.set(canonicalUrl(hint.url), hint);
          }
        },
      );
  } catch {
    sending = false;
    for (const hint of hints) {
      pending.set(canonicalUrl(hint.url), hint);
    }
  }
}

function scan(): void {
  if (stopped) {
    return;
  }
  let entries: PerformanceEntry[];
  try {
    entries = performance.getEntriesByType("resource");
  } catch {
    return;
  }

  for (; cursor < entries.length; cursor += 1) {
    const entry = entries[cursor];
    const url = entry.name;
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      continue;
    }
    const key = canonicalUrl(url);
    if (seen.has(key)) {
      continue;
    }
    if (seen.size >= MAX_SEEN) {
      break;
    }

    const timing = entry as PerformanceResourceTiming;
    const initiatorType = timing.initiatorType ?? "";
    const kind = kindFromResource(key, initiatorType);
    const segment = isStreamSegment(key, null);
    if (kind === null && !segment) {
      continue;
    }
    seen.add(key);
    // 子框架只收音视频与清单：iframe 广告位的图不该进列表（D-074）。
    if (kind === "image" && window.top !== window) {
      continue;
    }
    // 分片只让后台计数，不必带体积；其余把 transferSize 当参考（缓存命中会是 0）。
    pending.set(key, {
      url: key,
      size: segment ? null : timing.transferSize > 0 ? timing.transferSize : null,
      initiatorType,
    });
  }

  flush();
}

/** buffer 满时浏览器会停记，先取走再清空，游标归零重新读。 */
function onBufferFull(): void {
  scan();
  try {
    performance.clearResourceTimings();
  } catch {
    // 清不掉就退化成「只记前 5000 条」，不影响已上报的部分。
  }
  cursor = 0;
}

function start(): void {
  try {
    performance.setResourceTimingBufferSize(TIMING_BUFFER);
  } catch {
    // 老浏览器没有这个方法：只影响超大页面的覆盖度。
  }
  window.addEventListener("resourcetimingbufferfull", onBufferFull);
  scan();
  window.setInterval(scan, POLL_MS);
}

// 扩展被重载 / 页面进入 bfcache 时停掉轮询，别让一个已失效的脚本周转。
window.addEventListener("pagehide", () => {
  stopped = true;
});

start();
