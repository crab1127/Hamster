/** 前端拼接路径前缀：跟服务端 normalize 不必完全一致，search 会再 normalize。 */

export function joinFolderPrefix(rootPath: string, rel: string | null | undefined): string {
  const sub = (rel ?? "").trim().replace(/^[\\/]+/, "").replace(/[\\/]+/g, (match) =>
    rootPath.includes("\\") ? "\\" : match.includes("\\") ? "\\" : "/",
  );
  if (!sub) {
    return rootPath;
  }
  const sep = rootPath.includes("\\") ? "\\" : "/";
  const base = rootPath.replace(/[\\/]+$/, "");
  return `${base}${sep}${sub.split(/[\\/]/).filter(Boolean).join(sep)}`;
}
