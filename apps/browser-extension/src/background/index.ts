import { createCollect, importUrl, listCollect, probeUrl } from "./api";
import { clearBadge, onContextClicked, registerContextMenus } from "./context-menu";
import { getNetworkSnapshot, noteResourceHints } from "./network";
import { listRecent, pushRecent } from "./recent";
import { resumeTaskWatch, TASK_WATCH_ALARM, trackTask } from "./task-watch";
import { connectServer } from "@/shared/server";
import { t } from "@/i18n/core";
import { MESSAGE } from "@/shared/messages";
import type {
  ApiReply,
  CollectCreateReply,
  CollectListReply,
  CollectTaskView,
  ExtensionMessage,
  HealthReply,
  ImportReply,
  ImportUrlResult,
  NetworkReply,
  ProbeReply,
  ProbeResponse,
  RecentItem,
  RecentReply,
} from "@/shared/messages";

/**
 * MV3 service worker：随扩展加载而启动，空闲会被回收。
 * 这里只做消息处理，不放常驻状态（要持久化用 chrome.storage）。
 *
 * `./network` 在模块顶层订阅 `webRequest` 与 `tabs` 事件——import 即生效，
 * 不能挪进监听器里，否则第一次唤醒前加载的页面会一条记录都没有。
 *
 * 所有入库 HTTP 都在这里发（唯一有服务端 host_permissions 的地方，D-071）：
 * 侧栏只通过 `runtime.sendMessage` 把请求递过来。
 */
/**
 * 点扩展图标直接开侧栏（D-075）。
 *
 * 这个开关是「点击行为」的唯一来源：设了它、且 action 没有 `default_popup`，
 * Chrome 才会把点击转成 `sidePanel.open`。没设之前点击是没反应的，所以要在
 * worker 启动的第一时间设，而不是等用户先点一次。
 * 设置本身按 profile 持久化，`onInstalled` / `onStartup` / 模块顶层都调一遍只是兜底。
 */
function openPanelOnActionClick(): void {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
    // Chrome <116 没有该方法（manifest 的 minimum_chrome_version 已挡掉），失败不影响手动开侧栏。
  });
}

openPanelOnActionClick();

/**
 * 任务终态回写的兜底唤醒：service worker 会被回收，`setInterval` 随之消失；
 * 每分钟拉一次 alarm 把 SW 叫醒，继续跟踪后台建出的任务（右键 / hover / 截图）。
 */
function ensureTaskWatchAlarm(): void {
  void chrome.alarms
    .get(TASK_WATCH_ALARM)
    .then((existing) => {
      if (!existing) {
        return chrome.alarms.create(TASK_WATCH_ALARM, { periodInMinutes: 1 });
      }
      return undefined;
    })
    .catch(() => {
      // alarms 不可用不影响 SW 存活期间的轮询。
    });
}

ensureTaskWatchAlarm();
resumeTaskWatch();

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TASK_WATCH_ALARM) {
    resumeTaskWatch();
  }
});

chrome.runtime.onInstalled.addListener((details) => {
  console.info("[MediaForge] 扩展已安装/更新", details.reason);
  openPanelOnActionClick();
  registerContextMenus();
  ensureTaskWatchAlarm();
  resumeTaskWatch();
});

chrome.runtime.onStartup.addListener(() => {
  openPanelOnActionClick();
  ensureTaskWatchAlarm();
  resumeTaskWatch();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  onContextClicked(info, tab);
});

/**
 * 侧栏的保活长连接（`shared/keepalive.ts`）。
 *
 * 收到 ping 本身不重要，重要的是「有消息在端口上流动」会把 worker 的空闲计时器推后，
 * 页面里的新请求（懒加载 / 播放器分片）才有机会被 `webRequest` 观察到。
 * 不要在端口上做任何业务，侧栏关闭时端口自然断开。
 */
chrome.runtime.onConnect.addListener((connection) => {
  if (connection.name !== "mediaforge-keepalive") {
    return;
  }
  connection.onMessage.addListener(() => {
    // 空实现：维持消息通道即可。
  });
});

/** 统一兜底：某个分支抛异常时也不能让消息通道悬着。 */
function offline<T>(error: unknown): ApiReply<T> {
  return {
    ok: false,
    code: "CLIENT_EXCEPTION",
    message: error instanceof Error ? error.message : String(error),
    status: null,
  };
}

chrome.runtime.onMessage.addListener((message: ExtensionMessage, sender, sendResponse) => {
  const type = message?.type;

  if (type === MESSAGE.health) {
    connectServer(message.force === true)
      .then((reply): HealthReply => reply)
      .catch(
        (error: unknown): HealthReply => ({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          tried: [],
        }),
      )
      .then(sendResponse);
    // 返回 true 保持消息通道打开，等异步结果回来再回包。
    return true;
  }

  if (type === MESSAGE.network) {
    if (typeof message.tabId !== "number") {
      sendResponse({ ok: false, error: t("background.missingTabId") } satisfies NetworkReply);
      return;
    }
    getNetworkSnapshot(message.tabId)
      .then((snapshot): NetworkReply => ({ ok: true, snapshot }))
      .catch(
        (error: unknown): NetworkReply => ({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      )
      .then(sendResponse);
    return true;
  }

  if (type === MESSAGE.resourceHints) {
    // 内容脚本持续上报的资源（D-074）。同步落表即可，不必回包——
    // 这条通道更重要的价值是「有消息流动」本身：它会唤醒被回收的 worker。
    const tabId = sender.tab?.id;
    if (tabId !== undefined && message.hints) {
      noteResourceHints(tabId, message.hints, message.subframe === true);
    }
    return;
  }

  if (type === MESSAGE.importUrl) {
    const request = message.import;
    if (!request?.url) {
      sendResponse({
        ok: false,
        code: "INVALID_REQUEST",
        message: t("background.missingImageUrl"),
        status: null,
      } satisfies ImportReply);
      return;
    }
    importUrl(request, message.requestUrl)
      .then((reply): ImportReply => reply)
      .catch((error: unknown): ApiReply<ImportUrlResult> => offline<ImportUrlResult>(error))
      .then(sendResponse);
    return true;
  }

  if (type === MESSAGE.collectCreate) {
    const request = message.collect;
    const selection = request?.selection as
      | { url?: unknown; token?: unknown; base64?: unknown }
      | undefined;
    const missing =
      !request?.kind ||
      !selection ||
      (request.kind === "torrent"
        ? !selection.token
        : request.kind === "screenshot"
          ? !selection.base64
          : !selection.url);
    if (missing) {
      sendResponse({
        ok: false,
        code: "INVALID_REQUEST",
        message: t("background.missingCollectUrl"),
        status: null,
      } satisfies CollectCreateReply);
      return;
    }
    createCollect(request, message.requestUrl)
      .then((reply): CollectCreateReply => {
        // 调用方带了「最近入库」条目（hover 快捷添加等）：建任务成功即写 collecting，
        // 并登记后台跟踪，任务到终态后回写 done / deduped / error。
        if (reply.ok && message.recentItem) {
          const entry: RecentItem = {
            ...message.recentItem,
            status: "collecting",
            detail: reply.data.id,
            at: Date.now(),
          };
          void pushRecent(entry);
          void trackTask(reply.data.id, entry.key);
        }
        return reply;
      })
      .catch((error: unknown): ApiReply<CollectTaskView> => offline<CollectTaskView>(error))
      .then(sendResponse);
    return true;
  }

  if (type === MESSAGE.collectList) {
    listCollect()
      .then((reply): CollectListReply => reply)
      .catch((error: unknown): ApiReply<CollectTaskView[]> => offline<CollectTaskView[]>(error))
      .then(sendResponse);
    return true;
  }

  if (type === MESSAGE.probe) {
    const request = message.probe;
    if (!request?.url) {
      sendResponse({
        ok: false,
        code: "INVALID_REQUEST",
        message: t("background.missingProbeUrl"),
        status: null,
      } satisfies ProbeReply);
      return;
    }
    probeUrl(request)
      .then((reply): ProbeReply => reply)
      .catch((error: unknown): ApiReply<ProbeResponse> => offline<ProbeResponse>(error))
      .then(sendResponse);
    return true;
  }

  if (type === MESSAGE.recent) {
    // 侧栏一打开就调这个：顺手把右键收藏累计的徽标清掉（原本是 popup 的职责，D-075 之后归侧栏）。
    void clearBadge();
    listRecent()
      .then((reply): RecentReply => reply)
      .catch((error: unknown): ApiReply<RecentItem[]> => offline<RecentItem[]>(error))
      .then(sendResponse);
    return true;
  }

  if (type === MESSAGE.recentPush) {
    // 侧栏批量入库完成后补一条记录；fire-and-forget，不阻塞侧栏队列。
    if (message.recentItem) {
      void pushRecent(message.recentItem);
    }
    sendResponse({ ok: true });
    return;
  }

  return;
});
