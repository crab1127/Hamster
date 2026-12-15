import { translate } from "@/i18n";
/** 轻量剪藏：提取 article/main 正文为 markdown + 图片列表。 */

export interface ClipImageRef {
  url: string;
  alt?: string;
}

export interface ClipExtractOk {
  ok: true;
  title: string;
  markdown: string;
  images: ClipImageRef[];
}

export interface ClipExtractErr {
  ok: false;
  error: string;
}

const MIN_BODY_CHARS = 80;

function absoluteUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, location.href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function pickRoot(): HTMLElement {
  return (
    document.querySelector("article") ||
    document.querySelector("main") ||
    document.querySelector('[role="main"]') ||
    document.body
  );
}

function htmlToMarkdown(root: HTMLElement): { markdown: string; images: ClipImageRef[] } {
  const clone = root.cloneNode(true) as HTMLElement;
  for (const el of Array.from(
    clone.querySelectorAll("script,style,noscript,iframe,nav,footer,aside"),
  )) {
    el.remove();
  }

  const images: ClipImageRef[] = [];
  const seen = new Set<string>();
  for (const img of Array.from(clone.querySelectorAll("img"))) {
    const raw =
      img.getAttribute("src") ||
      img.getAttribute("data-src") ||
      img.getAttribute("data-original");
    const abs = absoluteUrl(raw);
    if (!abs) {
      img.remove();
      continue;
    }
    const alt = img.getAttribute("alt")?.trim() || "";
    img.replaceWith(document.createTextNode(`\n![${alt}](${abs})\n`));
    if (!seen.has(abs)) {
      seen.add(abs);
      images.push(alt ? { url: abs, alt } : { url: abs });
    }
  }

  for (const a of Array.from(clone.querySelectorAll("a"))) {
    const href = absoluteUrl(a.getAttribute("href"));
    const text = (a.textContent || "").trim() || href || "";
    a.replaceWith(document.createTextNode(href ? `[${text}](${href})` : text));
  }

  for (const h of Array.from(clone.querySelectorAll("h1,h2,h3,h4,h5,h6"))) {
    const level = Number(h.tagName.slice(1));
    const text = (h.textContent || "").trim();
    h.replaceWith(document.createTextNode(`\n${"#".repeat(level)} ${text}\n\n`));
  }

  for (const p of Array.from(clone.querySelectorAll("p,div,section,li,br"))) {
    if (p.tagName === "BR") {
      p.replaceWith(document.createTextNode("\n"));
      continue;
    }
    if (p.tagName === "LI") {
      const text = (p.textContent || "").trim();
      p.replaceWith(document.createTextNode(`\n- ${text}`));
      continue;
    }
    const text = (p.textContent || "").trim();
    if (text) p.replaceWith(document.createTextNode(`\n\n${text}\n\n`));
    else p.remove();
  }

  const markdown = (clone.textContent || "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { markdown, images };
}

export function extractClip(): ClipExtractOk | ClipExtractErr {
  try {
    const root = pickRoot();
    if (!root) return { ok: false, error: translate("页面没有可提取内容") };
    const { markdown, images } = htmlToMarkdown(root);
    if (markdown.length < MIN_BODY_CHARS) {
      return { ok: false, error: translate("正文太短，不像一篇文章") };
    }
    return {
      ok: true,
      title: (document.title || "").trim(),
      markdown,
      images,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
