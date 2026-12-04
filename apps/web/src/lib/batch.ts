//! 批量分批公共逻辑：服务端单次 batch 上限 500，超了必须切成多批，不静默截断。

/** 服务端 `/api/assets/batch` 的 asset_ids 上限。 */
export const BATCH_LIMIT = 500;

/** 把 id 列表切成不超过 `BATCH_LIMIT` 的批次；空输入返回空数组。 */
export function chunkIds(ids: readonly string[], limit = BATCH_LIMIT): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += limit) {
    chunks.push(ids.slice(index, index + limit));
  }
  return chunks;
}
