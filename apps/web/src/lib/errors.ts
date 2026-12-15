import { ApiError } from "@/api/client";
import { i18n } from "@/i18n";

/** 把任意异常转成能直接给用户看的一行文字：有错误码就带上，便于对照文档查。 */
export function describeError(cause: unknown): string {
  if (cause instanceof ApiError) {
    const suffix = cause.details
      ? i18n.t("errors.detail", { ns: "app", p0: cause.code, p1: cause.details })
      : cause.code;
    return i18n.t("errors.wrapper", { ns: "app", p0: cause.message, p1: suffix });
  }
  return cause instanceof Error ? cause.message : String(cause);
}
