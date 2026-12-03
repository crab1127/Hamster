import { ApiError } from "@/api/client";

/** 把任意异常转成能直接给用户看的一行文字：有错误码就带上，便于对照文档查。 */
export function describeError(cause: unknown): string {
  if (cause instanceof ApiError) {
    const suffix = cause.details ? `${cause.code}：${cause.details}` : cause.code;
    return `${cause.message}（${suffix}）`;
  }
  return cause instanceof Error ? cause.message : String(cause);
}
