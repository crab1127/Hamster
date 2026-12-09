export interface WebviewSpine {
  urls: string[];
  index: number;
}

export function createSpine(initialUrl: string): WebviewSpine {
  return { urls: [initialUrl], index: 0 };
}

export function spineCanGoBack(spine: WebviewSpine): boolean {
  return spine.index > 0;
}

export function spineCanGoForward(spine: WebviewSpine): boolean {
  return spine.index < spine.urls.length - 1;
}

export function spineCurrentUrl(spine: WebviewSpine): string | undefined {
  return spine.urls[spine.index];
}

export function spinePush(spine: WebviewSpine, url: string): WebviewSpine {
  if (spine.urls[spine.index] === url) return spine;
  const urls = spine.urls.slice(0, spine.index + 1);
  urls.push(url);
  return { urls, index: urls.length - 1 };
}

export function spineGoTo(spine: WebviewSpine, index: number): WebviewSpine {
  if (index < 0 || index >= spine.urls.length) return spine;
  return { ...spine, index };
}

export function spineBack(spine: WebviewSpine): WebviewSpine {
  return spineGoTo(spine, spine.index - 1);
}

export function spineForward(spine: WebviewSpine): WebviewSpine {
  return spineGoTo(spine, spine.index + 1);
}

export function spineReplaceCurrent(spine: WebviewSpine, url: string): WebviewSpine {
  const urls = [...spine.urls];
  urls[spine.index] = url;
  return { urls, index: spine.index };
}
