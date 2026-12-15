import { translate } from "@/i18n";
/** 库解析/打开过程中的占位。库列表只有一次 `GET /api/libraries` 的时间。 */
export function LibrarySplash({ message = translate("正在打开资源库…") }: { message?: string }) {
  return (
    <div className="flex h-full items-center justify-center text-[12px] text-muted-foreground">
      {message}
    </div>
  );
}
