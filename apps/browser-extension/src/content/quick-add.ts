import { t } from "@/i18n/core";
import { requestCollectCreate } from "@/shared/client";
import { fileNameOf } from "@/shared/media";
import type { MediaItem } from "@/shared/media";
import type { CollectCreateRequest, RecentItem } from "@/shared/messages";
import { readMediaElement } from "./sniff";

/**
 * 网页媒体 hover「添加」按钮。
 *
 * 页面里的图片 / 视频悬停时在右上角浮一个按钮，点击直接建采集任务（走 service worker，
 * 自动带原站 Cookie / Referer）：
 * - 图片 → `direct` 任务（地址优先级与侧栏嗅探一致：原图链接 > srcset 最大候选 > 懒加载地址 > 当前显示）；
 * - 视频 http(s) 直链 → `direct` 任务；
 * - 视频是 `blob:` / 无直链（MSE 播放器）→ `ytdlp` 任务，用页面地址交给服务端解析。
 *
 * 交互约束：
 * - 事件委托，不给每个 `<img>` 绑监听；
 * - 只在渲染尺寸短边 ≥ `MIN_SHORT_EDGE` 的元素上出现（小图标 / 头像不打扰）；
 * - UI 挂在 Shadow DOM 单例里，样式不受页面 CSS 影响；
 * - 离开元素后延迟隐藏，鼠标能顺利移到按钮上点击。
 */

const HOST_ID = "mediaforge-quick-add";

/** 渲染尺寸短边门槛（CSS 像素）：太小的图不显示按钮。 */
const MIN_SHORT_EDGE = 100;

/** 离开元素 / 按钮后多久隐藏：留出鼠标从元素移到按钮的时间。 */
const HIDE_DELAY_MS = 180;

/** 成功 / 失败反馈保留多久再恢复成「添加」。 */
const FEEDBACK_MS = 1_600;

interface Overlay {
  host: HTMLDivElement;
  button: HTMLButtonElement;
}

interface AddTarget {
  request: CollectCreateRequest;
  /** 浏览器实际加载该资源的地址：service worker 按它查原站请求头。 */
  requestUrl: string;
  /** 写「最近入库」用。 */
  url: string;
  label: string;
  recentKind: RecentItem["kind"];
}

type ButtonState = "idle" | "adding" | "done" | "error";

let overlay: Overlay | null = null;
let active: Element | null = null;
let hideTimer = 0;
let feedbackTimer = 0;
let placeRaf = 0;
let adding = false;

function createOverlay(): Overlay {
  const host = document.createElement("div");
  host.id = HOST_ID;
  Object.assign(host.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "0",
    height: "0",
    pointerEvents: "none",
    zIndex: "2147483647",
  } satisfies Partial<CSSStyleDeclaration>);

  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; }
    button {
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 6px 10px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 6px;
      background: rgba(17, 24, 39, 0.9);
      color: #fff;
      font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
        "Microsoft YaHei", sans-serif;
      white-space: nowrap;
      cursor: pointer;
      user-select: none;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
      transition: background-color 120ms ease;
    }
    button:hover { background: #2563eb; }
    button:disabled { cursor: default; opacity: 0.85; }
    button[data-state="done"] { background: #16a34a; }
    button[data-state="error"] { background: #dc2626; }
  `;

  const button = document.createElement("button");
  button.type = "button";
  button.dataset.state = "idle";
  button.textContent = t("quickAdd.add");
  button.setAttribute("aria-label", t("quickAdd.aria"));
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    void submit();
  });
  button.addEventListener("pointerenter", cancelHide);
  button.addEventListener("pointerleave", scheduleHide);

  shadow.append(style, button);
  document.documentElement.appendChild(host);
  return { host, button };
}

function ensureOverlay(): Overlay {
  if (overlay === null || !overlay.host.isConnected) {
    overlay = createOverlay();
  }
  return overlay;
}

function setButtonState(state: ButtonState): void {
  if (overlay === null) {
    return;
  }
  const { button } = overlay;
  button.dataset.state = state;
  button.disabled = state === "adding";
  button.textContent =
    state === "adding"
      ? t("quickAdd.adding")
      : state === "done"
        ? t("quickAdd.added")
        : state === "error"
          ? t("quickAdd.failed")
          : t("quickAdd.add");
  button.setAttribute("aria-label", t("quickAdd.aria"));
}

function qualifies(element: Element): boolean {
  if (!(element instanceof HTMLImageElement || element instanceof HTMLVideoElement)) {
    return false;
  }
  if (!element.isConnected) {
    return false;
  }
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  if (Math.min(rect.width, rect.height) < MIN_SHORT_EDGE) {
    return false;
  }
  // 完全滚出视口的元素不显示。
  return (
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  );
}

function place(): void {
  if (active === null || overlay === null) {
    return;
  }
  const rect = active.getBoundingClientRect();
  const width = overlay.button.offsetWidth || 68;
  const height = overlay.button.offsetHeight || 28;
  const left = Math.min(
    Math.max(4, rect.right - width - 8),
    Math.max(4, window.innerWidth - width - 4),
  );
  const top = Math.min(
    Math.max(4, rect.top + 8),
    Math.max(4, window.innerHeight - height - 4),
  );
  overlay.host.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

function cancelHide(): void {
  if (hideTimer !== 0) {
    window.clearTimeout(hideTimer);
    hideTimer = 0;
  }
}

function hide(): void {
  cancelHide();
  active = null;
  if (overlay !== null) {
    overlay.host.style.visibility = "hidden";
  }
}

function scheduleHide(): void {
  cancelHide();
  hideTimer = window.setTimeout(hide, HIDE_DELAY_MS);
}

function schedulePlace(): void {
  if (active === null || placeRaf !== 0) {
    return;
  }
  placeRaf = window.requestAnimationFrame(() => {
    placeRaf = 0;
    if (active === null) {
      return;
    }
    if (!qualifies(active)) {
      hide();
      return;
    }
    place();
  });
}

function activate(element: Element): void {
  if (!qualifies(element)) {
    scheduleHide();
    return;
  }
  cancelHide();
  const changed = active !== element;
  active = element;
  const { host } = ensureOverlay();
  host.style.visibility = "visible";
  if (changed) {
    if (feedbackTimer !== 0) {
      window.clearTimeout(feedbackTimer);
      feedbackTimer = 0;
    }
    if (!adding) {
      setButtonState("idle");
    }
  }
  place();
  // 首次显示时按钮宽度还没量过，下一帧再摆一次。
  schedulePlace();
}

/** 把 hover 的元素解析成建任务请求；解析不出返回 null。 */
function resolveTarget(element: Element): AddTarget | null {
  const item: MediaItem | null = readMediaElement(element);

  if (element instanceof HTMLImageElement) {
    if (item === null) {
      return null;
    }
    const loaded = element.currentSrc || element.src || item.thumbnailUrl || item.url;
    return {
      request: {
        kind: "direct",
        selection: {
          url: item.url,
          referer: location.href,
          file_name: fileNameOf(item.url),
          file_type: "image",
        },
      },
      requestUrl: loaded,
      url: item.url,
      label: item.label || fileNameOf(item.url),
      recentKind: "image",
    };
  }

  if (!(element instanceof HTMLVideoElement)) {
    return null;
  }

  if (item !== null) {
    const loaded = element.currentSrc || element.src || item.url;
    return {
      request: {
        kind: "direct",
        selection: {
          url: item.url,
          referer: location.href,
          file_name: fileNameOf(item.url),
          file_type: "video",
        },
      },
      requestUrl: loaded,
      url: item.url,
      label: item.label || fileNameOf(item.url),
      recentKind: "video",
    };
  }

  // blob: / MSE 播放器没有可下载地址：把页面地址交给 yt-dlp 解析。
  const pageUrl = location.href;
  if (!pageUrl.startsWith("http://") && !pageUrl.startsWith("https://")) {
    return null;
  }
  return {
    request: {
      kind: "ytdlp",
      selection: { url: pageUrl, title: document.title || undefined },
    },
    requestUrl: pageUrl,
    url: pageUrl,
    label: document.title || fileNameOf(pageUrl),
    recentKind: "video",
  };
}

async function submit(): Promise<void> {
  if (adding || active === null) {
    return;
  }
  const target = resolveTarget(active);
  if (target === null) {
    setButtonState("error");
    feedbackTimer = window.setTimeout(() => setButtonState("idle"), FEEDBACK_MS);
    return;
  }

  adding = true;
  if (feedbackTimer !== 0) {
    window.clearTimeout(feedbackTimer);
    feedbackTimer = 0;
  }
  setButtonState("adding");
  try {
    // 把「最近入库」条目随建任务一起交给后台：建任务成功即写 collecting，
    // 并由后台轮询任务终态后回写成 done / deduped / error。
    const recent: RecentItem = {
      key: `${target.recentKind}|${target.url}`,
      kind: target.recentKind,
      label: target.label,
      url: target.url,
      status: "collecting",
      detail: "",
      at: Date.now(),
    };
    const reply = await requestCollectCreate(target.request, target.requestUrl, recent);
    setButtonState(reply.ok ? "done" : "error");
  } finally {
    adding = false;
    feedbackTimer = window.setTimeout(() => {
      feedbackTimer = 0;
      if (!adding) {
        setButtonState("idle");
      }
    }, FEEDBACK_MS);
  }
}

function mediaOf(event: MouseEvent): Element | null {
  const path = event.composedPath();
  const first = path[0];
  if (first instanceof Element) {
    if (first instanceof HTMLImageElement || first instanceof HTMLVideoElement) {
      return first;
    }
    const closest = first.closest("img, video");
    if (closest !== null) {
      return closest;
    }
  }
  const target = event.target;
  return target instanceof Element ? target.closest("img, video") : null;
}

/** 安装 hover 快捷添加。重复调用无副作用。 */
export function installQuickAdd(): void {
  if (document.getElementById(HOST_ID)) {
    return;
  }

  document.addEventListener(
    "mouseover",
    (event: MouseEvent) => {
      const path = event.composedPath();
      // 鼠标移到我们自己的按钮上（shadow 事件会 retarget 到 host）：保持显示。
      if (overlay !== null && path.includes(overlay.host)) {
        cancelHide();
        return;
      }
      const media = mediaOf(event);
      if (media !== null && qualifies(media)) {
        activate(media);
        return;
      }
      // 正在显示且鼠标还在同一个媒体元素内：不急着隐藏。
      if (active !== null && media === active) {
        return;
      }
      if (active !== null) {
        scheduleHide();
      }
    },
    true,
  );

  document.addEventListener(
    "mouseout",
    (event: MouseEvent) => {
      if (active === null) {
        return;
      }
      const related = event.relatedTarget;
      if (related instanceof Node) {
        if (related === active || active.contains(related)) {
          return;
        }
        if (overlay !== null && (related === overlay.host || overlay.host.contains(related))) {
          return;
        }
      }
      scheduleHide();
    },
    true,
  );

  window.addEventListener("scroll", schedulePlace, true);
  window.addEventListener("resize", schedulePlace, true);
}

// 独立内容脚本入口（manifest 里 `all_frames: true`）：顶层页面与 iframe 各自注入一份，
// 这样嵌在 iframe 里的播放器 / 图片也能出现 hover 按钮。重复执行有幂等守卫。
if (typeof document !== "undefined" && document.documentElement) {
  installQuickAdd();
}
