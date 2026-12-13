/** 文件夹树的两类来源：磁盘监控根（physical）/ 虚拟归类树（virtual）。 */
export type TreeKind = "physical" | "virtual";

/**
 * 拖拽虚拟夹节点时用的 MIME；值为单个节点 id。
 * 素材仍沿用 `HDM_ASSET_IDS_MIME`（JSON 字符串数组），两者在同一行上区分处理。
 */
export const FOLDER_MIME = "application/x-hdm-folder-id";
