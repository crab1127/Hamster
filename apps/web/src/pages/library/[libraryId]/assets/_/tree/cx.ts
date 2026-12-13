/** 轻量 className 拼接：只丢弃 false / null / undefined。 */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
