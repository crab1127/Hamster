import { translate } from "@/i18n";
import { librariesApi } from "@/api/assets";
import type { LibraryDTO } from "@/api/types";
import { isDesktop, pickAssets } from "@/lib/desktop";
import { rootQueryClient } from "@/lib/queryClient";

/**
 * 建库 / 导入库的共用流程（首次引导页与库切换器对话框共用）。
 *
 * 两者是**同一个接口**：`POST /api/libraries { name, root }`。
 * 目录里已经有 `library.db` 时服务端 `ensure_meta` 会读回原库，按「打开已有库」
 * 处理——不覆盖、也不改名。所以「导入」只是不要求用户填名称，接口没有分叉。
 */

/** 目录尾名当默认库名：`D:\media\素材` → `素材`，`/srv/a/b/` → `b`。 */
export function folderName(path: string): string {
  const normalized = path.trim().replace(/[\\/]+$/, "");
  const segments = normalized.split(/[\\/]/);
  return segments[segments.length - 1]?.trim() || translate("资源库");
}

/**
 * 弹目录选择框。用户取消、非桌面端都返回 `null`——调用方只判断「有没有路径」。
 * 浏览器模式请用手填路径（见各建库对话框的 path 输入框）。
 */
export async function pickLibraryRoot(): Promise<string | null> {
  if (!isDesktop()) {
    return null;
  }
  const picked = await pickAssets("folders");
  return picked[0] ?? null;
}

/**
 * 解析建库根目录：桌面优先系统选目录；浏览器（或桌面已填路径）用手填绝对路径。
 */
export async function resolveLibraryRoot(typedPath?: string): Promise<string | null> {
  const typed = typedPath?.trim() ?? "";
  if (isDesktop()) {
    if (typed) {
      return typed;
    }
    return pickLibraryRoot();
  }
  return typed || null;
}

/**
 * 在目录上建库并打开，然后刷新全局库列表。
 *
 * **不需要单独设默认库**：服务端在建库时如果还没有默认库，会自动把新库设为默认
 * （第一个库即默认库）。默认库决定裸 `/api/...`（扩展截图 / 剪藏）的落点。
 */
export async function createLibrary(root: string, name: string): Promise<LibraryDTO> {
  const created = await librariesApi.create({
    name: name.trim() || folderName(root),
    root,
  });

  // 库列表是全局查询，落在 rootQueryClient 上；刷新后侧栏与切换器才会看到新库。
  await rootQueryClient.invalidateQueries({ queryKey: ["libraries"] });
  return created.library;
}
