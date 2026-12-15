import { translate } from "@/i18n";
import { useState, type ReactNode } from "react";
import {
  AppWindow,
  Ban,
  CircleDot,
  Copy,
  Eye,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  Globe2,
  HardDrive,
  Link2,
  PanelRight,
  Sparkles,
  Star,
  Tags,
  Trash2,
} from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@hdm/ui/components/context-menu";
import type { AssetDTO, TagDTO, VirtualFolderNodeDTO } from "@/api/types";
import { isDesktop } from "@/lib/desktop";
import { flattenVirtualFolders } from "@assets/_/virtualFolderTree";

/**
 * 右键菜单动作。UI 层只产出「意图 + 目标 ids」，真正的批量 / 单条请求
 * 全部上行到 LibraryView 的 runAssetAction，避免每张卡片挂一堆 mutation。
 */
export type AssetMenuAction =
  | { type: "preview" }
  | { type: "detail" }
  | { type: "openExternal" }
  | { type: "reveal" }
  | { type: "openSource" }
  | { type: "copyPath" }
  | { type: "copySource" }
  | { type: "addToFolder"; folderId: string }
  | { type: "removeFromFolder" }
  | { type: "attachTag"; tagId: string }
  | { type: "setStatus"; status: number }
  | { type: "setRating"; rating: number }
  | { type: "ignoreExt" }
  | { type: "delete"; deleteFile: boolean };

interface AssetContextMenuProps {
  asset: AssetDTO;
  selectedIds: ReadonlySet<string>;
  tags: TagDTO[];
  virtualFolders: VirtualFolderNodeDTO[];
  currentVirtualFolderId?: string;
  onAction: (action: AssetMenuAction, ids: string[], asset: AssetDTO) => void;
  children: ReactNode;
}

/**
 * 素材右键菜单（网格 / 列表共用）。
 *
 * 目标 ids 在「菜单打开那一刻」锁定：右键已选中的素材 → 作用于整个选择，
 * 右键未选中的素材 → 只作用于它自己。菜单项点击时用这份快照，不重新读 props。
 */
export function AssetContextMenu({
  asset,
  selectedIds,
  tags,
  virtualFolders,
  currentVirtualFolderId,
  onAction,
  children,
}: AssetContextMenuProps) {
  const [targetIds, setTargetIds] = useState<string[]>([asset.id]);

  const kind = asset.kind ?? "file";
  const isFile = kind === "file";
  const folderOptions = flattenVirtualFolders(virtualFolders);
  const source = asset.source_url || (isFile ? "" : asset.file_path);
  const single = targetIds.length === 1;

  const act = (action: AssetMenuAction) => onAction(action, targetIds, asset);

  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (open) {
          setTargetIds(
            selectedIds.has(asset.id) && selectedIds.size > 0
              ? [...selectedIds]
              : [asset.id],
          );
        }
      }}
    >
      <ContextMenuTrigger className="block h-full w-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuGroup>
          <ContextMenuLabel>{translate("已选 {{p0}} 项", { p0: targetIds.length })}</ContextMenuLabel>
        </ContextMenuGroup>
        <ContextMenuSeparator />

        <ContextMenuItem onClick={() => act({ type: "preview" })}>
          <Eye />
          {" "}{translate("打开预览")}{" "}<ContextMenuShortcut>Enter</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onClick={() => act({ type: "detail" })}>
          <PanelRight />
          {" "}{translate("查看详情")}{" "}</ContextMenuItem>

        {isDesktop() && isFile && (
          <>
            <ContextMenuItem onClick={() => act({ type: "openExternal" })}>
              <AppWindow />
              {" "}{translate("用默认应用打开")}{" "}<ContextMenuShortcut>Ctrl+O</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem onClick={() => act({ type: "reveal" })}>
              <FolderOpen />
              {" "}{translate("在文件管理器中显示")}{" "}<ContextMenuShortcut>Ctrl+B</ContextMenuShortcut>
            </ContextMenuItem>
          </>
        )}
        {!isFile && source && (
          <ContextMenuItem onClick={() => act({ type: "openSource" })}>
            <Globe2 />
            {" "}{translate("在浏览器打开原链接")}{" "}</ContextMenuItem>
        )}

        <ContextMenuSeparator />

        {folderOptions.length > 0 && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <FolderPlus />
              {" "}{translate("添加到虚拟文件夹")}{" "}</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {folderOptions.map((folder) => (
                <ContextMenuItem
                  key={folder.id}
                  onClick={() => act({ type: "addToFolder", folderId: folder.id })}
                >
                  <span aria-hidden>{"··".repeat(folder.depth)}</span>
                  {folder.name}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
        {currentVirtualFolderId && (
          <ContextMenuItem onClick={() => act({ type: "removeFromFolder" })}>
            <FolderMinus />
            {" "}{translate("移出当前夹")}{" "}</ContextMenuItem>
        )}
        {tags.length > 0 && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <Tags />
              {" "}{translate("添加标签")}{" "}</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {tags.map((tag) => (
                <ContextMenuItem
                  key={tag.id}
                  onClick={() => act({ type: "attachTag", tagId: tag.id })}
                >
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag.color }}
                    aria-hidden
                  />
                  {tag.name}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
        {isFile && (
          <ContextMenuItem onClick={() => act({ type: "copyPath" })}>
            <Copy />
            {" "}{translate("复制文件路径")}{" "}</ContextMenuItem>
        )}
        {source && (
          <ContextMenuItem onClick={() => act({ type: "copySource" })}>
            <Link2 />
            {" "}{translate("复制原链接")}{" "}</ContextMenuItem>
        )}

        <ContextMenuSeparator />

        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <CircleDot />
            {" "}{translate("标记为")}{" "}</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuItem onClick={() => act({ type: "setStatus", status: 0 })}>
              {" "}{translate("未使用")}{" "}</ContextMenuItem>
            <ContextMenuItem onClick={() => act({ type: "setStatus", status: 1 })}>
              {" "}{translate("已使用")}{" "}</ContextMenuItem>
            <ContextMenuItem onClick={() => act({ type: "setStatus", status: 2 })}>
              {" "}{translate("已导出")}{" "}</ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={!single}>
            <Star />
            {" "}{translate("评分")}{" "}</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {[5, 4, 3, 2, 1].map((rating) => (
              <ContextMenuItem
                key={rating}
                disabled={!single}
                onClick={() => act({ type: "setRating", rating })}
              >
                {"★".repeat(rating)}
                <span className="text-muted-foreground">{rating} {" "}{translate("星")}</span>
              </ContextMenuItem>
            ))}
            <ContextMenuSeparator />
            <ContextMenuItem disabled={!single} onClick={() => act({ type: "setRating", rating: 0 })}>
              {" "}{translate("清除评分")}{" "}</ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>

        {isFile && asset.extension && (
          <ContextMenuItem onClick={() => act({ type: "ignoreExt" })}>
            <Ban />
            {" "}{translate("忽略 *.")}{asset.extension}
          </ContextMenuItem>
        )}

        <ContextMenuItem disabled>
          <Sparkles />
          {" "}{translate("AI 分析（暂未开放）")}{" "}</ContextMenuItem>

        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => act({ type: "delete", deleteFile: false })}>
          <Trash2 />
          {" "}{translate("移到回收站")}{" "}<ContextMenuShortcut>Delete</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem
          variant="destructive"
          onClick={() => act({ type: "delete", deleteFile: true })}
        >
          <HardDrive />
          {" "}{translate("从磁盘删除…")}{" "}<ContextMenuShortcut>Shift+Delete</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
