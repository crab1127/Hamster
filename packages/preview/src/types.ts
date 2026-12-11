/**
 * 预览器的输入契约。
 *
 * 故意**不**依赖 `AssetDTO`：包只认「一条可预览的东西长什么样」，
 * 由宿主（web 应用）把接口 DTO 转成这个窄结构。这样包可以脱离 api 层复用，
 * 也不会因为服务端字段增删而连带改动。
 */
export interface PreviewAsset {
  id: string;
  fileName: string;
  /** 原始字节直链（服务端 `/content`，支持 Range）。 */
  url: string;
  extension?: string;
  mimeType?: string;
  size?: number;
  /** 素材种类，缺省按 `file` 处理（老数据没有这个字段）。 */
  kind?: "file" | "link" | "text";
  /** 链接素材的原始网址（`kind = link` 时才有意义）。 */
  externalUrl?: string;
  /** 剪藏正文（`kind = link` 且抓到了正文）。 */
  content?: string;
  /** 摘录正文（`kind = text`）。 */
  description?: string;
}

/** 预览器种类。同一份文件只会落到一个分支。 */
export type PreviewKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "word"
  | "sheet"
  | "slide"
  | "markdown"
  | "text"
  | "link"
  | "unsupported";

export interface PreviewDescriptor {
  kind: PreviewKind;
  /**
   * 浏览器能否真正解码（只对 video / audio 有意义）。
   *
   * 按扩展名判「是不是视频」会把 mkv / avi / wmv 误判成可播，
   * 结果是一块黑屏。这里用 `canPlayType` 兜一层，播放不了就转「系统程序打开」。
   */
  playable: boolean;
  /** 探测失败时的原因文案，直接显示给用户。 */
  reason?: string;
}
