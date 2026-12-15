import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";

import type { ClipExtractReply, ClipImageRef } from "@/shared/messages";
import { t } from "@/i18n/core";

/**
 * 网页正文提取（迭代 24）。
 *
 * 为什么放在 content script 而不是服务端：
 * 用户此刻已经登录、页面已经渲染完，`document` 就是最终形态——服务端用 HTTP 抓
 * 只能拿到未登录 / 未执行的 HTML。代价是要把 Readability 与 turndown 打进内容脚本，
 * 但换来的是「登录后的文章也能剪」。
 */

/** 正文短于这个长度就当提取失败：首页、列表页、纯图片墙都过不了这一关。 */
const MIN_BODY_CHARS = 120;

function absoluteUrl(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  try {
    const url = new URL(raw, location.href);
    // data: / blob: 没有下载价值，留着只会把 markdown 撑成一大坨 base64。
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** 把正文里的图片换成绝对地址并收集起来，交给服务端逐张下载。 */
function normalizeImages(html: string): { html: string; images: ClipImageRef[] } {
  // 独立文档：不碰真实页面，也不会触发图片加载。
  const holder = document.implementation.createHTMLDocument("");
  holder.body.innerHTML = html;

  const images: ClipImageRef[] = [];
  const seen = new Set<string>();

  for (const img of Array.from(holder.body.querySelectorAll("img"))) {
    // 懒加载图：src 常是占位图，真地址在 data-src / data-original。
    const raw =
      img.getAttribute("src") ??
      img.getAttribute("data-src") ??
      img.getAttribute("data-original");
    const absolute = absoluteUrl(raw);
    if (!absolute) {
      img.remove();
      continue;
    }
    img.setAttribute("src", absolute);
    // srcset 里是「地址 + 空格 + 描述」，turndown 会原样塞进 markdown，直接丢掉；
    // 懒加载属性同理，地址已经落到 src 上了。
    img.removeAttribute("srcset");
    img.removeAttribute("data-src");
    img.removeAttribute("data-original");

    if (!seen.has(absolute)) {
      seen.add(absolute);
      const alt = img.getAttribute("alt")?.trim();
      images.push(alt ? { url: absolute, alt } : { url: absolute });
    }
  }

  return { html: holder.body.innerHTML, images };
}

export function extractClip(): ClipExtractReply {
  try {
    // Readability 会改动传入的文档，必须用副本。
    const article = new Readability(document.cloneNode(true) as Document, {
      charThreshold: MIN_BODY_CHARS,
    }).parse();
    if (!article?.content) {
      return { ok: false, error: t("clip.noContent") };
    }

    const { html, images } = normalizeImages(article.content);
    const turndown = new TurndownService({
      // atx：「## 标题」而不是下划线式；fenced：``` 代码块。
      headingStyle: "atx",
      codeBlockStyle: "fenced",
      bulletListMarker: "-",
    });
    turndown.remove(["script", "style", "noscript", "iframe"]);

    const markdown = turndown.turndown(html).trim();
    if (markdown.length < MIN_BODY_CHARS) {
      return { ok: false, error: t("clip.tooShort") };
    }

    return {
      ok: true,
      result: {
        title: (article.title ?? document.title ?? "").trim(),
        markdown,
        images,
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
