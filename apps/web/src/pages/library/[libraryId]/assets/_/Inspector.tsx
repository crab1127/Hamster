import { translate } from "@/i18n";
import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Frame,
  Globe2,
  Inbox,
  LayoutGrid,
  MousePointerClick,
  Tags,
  Trash2,
} from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { assetsApi, tagsApi } from "@/api/assets";
import type { AssetDTO, TagDTO } from "@/api/types";
import { useApiBaseUrl } from "@/api/useApiBaseUrl";
import { AssetDetailDrawer } from "@assets/_/AssetDetailDrawer";
import { SelectionBar } from "@assets/_/SelectionBar";
import { findVirtualFolder } from "@assets/_/virtualFolderTree";
import { ColorSwatches } from "@assets/_/tags/ColorSwatches";
import { TagBatchActions } from "@assets/_/tags/TagBatchActions";
import { TagBatchPanel } from "@assets/_/tags/TagBatchPanel";
import { DEFAULT_COLOR } from "@assets/_/tags/tagColors";
import {
  queryKeys,
  useBoards,
  useTags,
  useVirtualFolderTree,
  useWatchRoots,
} from "@assets/_/hooks";
import { useAssetsPaths } from "@assets/_paths";
import { useAssetsUiStore } from "@assets/_/selectionStore";
import { formatBytes, formatDate } from "@/lib/format";
import { describeError } from "@/lib/errors";

/**
 * 素材模块右侧 Inspector：始终挂在三栏壳里，按「选中上下文 + 当前路由」决定内容。
 *
 * 分发顺序（有选中优先，否则回落到路由汇总）：
 *   assets → 详情 / 多选汇总；tags → 标签编辑 / 多选批量；trash → 回收站详情；
 *   none → 依据当前路由给库 / 标签 / 回收站 / 文件夹 / 画布的汇总。
 * 这样切菜单时面板不消失，选中态也保留。
 */
export function Inspector() {
  const target = useAssetsUiStore((state) => state.target);
  const { pathname } = useLocation();

  // `/library/:id/assets/...` → 素材段从 index 3 起。
  const assetSeg = assetPathSegments(pathname);
  const route: "tags" | "trash" | "board" | "library" =
    assetSeg[0] === "tags"
      ? "tags"
      : assetSeg[0] === "trash"
        ? "trash"
        : assetSeg[0] === "boards"
          ? "board"
          : "library";

  // 选中类型必须与当前路由匹配才显示详情；否则回落到视图汇总。
  // 这样切到标签/回收站/画布页面时，不会把另一页遗留的选中当成本页上下文。
  if (route === "tags" && target.kind === "tags") {
    return (
      <TagBranch
        ids={target.ids}
        primary={target.primary}
        filteredIds={target.filteredIds ?? target.ids}
      />
    );
  }
  if (route === "trash" && target.kind === "trash") {
    return <TrashInspector asset={target.asset} />;
  }
  if (route === "library" && target.kind === "assets") {
    // 批量选中（含 Ctrl/框选只选 1 项）都进右侧批量面板；单条详情仍走 AssetBranch。
    if (target.ids.length > 0 && !target.primary) {
      return <MultiSelectInspector ids={target.ids} />;
    }
    const primary = target.primary ?? (target.ids.length === 1 ? target.ids[0] : null);
    return <AssetBranch primary={primary} orderedIds={target.orderedIds} />;
  }
  return <ViewSummaryInspector />;
}

/** 素材详情分支：复用现有抽屉，把回调接到 store。 */
function AssetBranch({
  primary,
  orderedIds,
}: {
  primary: string | null;
  orderedIds: string[];
}) {
  const baseUrl = useApiBaseUrl();
  const navigate = useNavigate();
  const paths = useAssetsPaths();
  const tagsQuery = useTags();
  const seek = useAssetsUiStore((state) => state.seek);
  const setTarget = useAssetsUiStore((state) => state.setTarget);

  const tags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data]);

  return (
    <AssetDetailDrawer
      assetId={primary}
      orderedIds={orderedIds}
      onNavigate={(id) => setTarget({ kind: "assets", ids: [id], primary: id, orderedIds })}
      onClose={() => setTarget({ kind: "none" })}
      baseUrl={baseUrl}
      tags={tags}
      seek={seek}
      onFindSimilar={(id) => {
        setTarget({ kind: "none" });
        navigate(`${paths.root}?similar=${encodeURIComponent(id)}`);
      }}
    />
  );
}

/** 多选汇总：把批量操作直接放进右侧信息面板。 */
function MultiSelectInspector({ ids }: { ids: string[] }) {
  const tags = useTags().data ?? [];
  const virtualFolders = useVirtualFolderTree().data?.tree ?? [];
  const { pathname } = useLocation();
  const setTarget = useAssetsUiStore((state) => state.setTarget);
  const clear = () => setTarget({ kind: "none" });

  return (
    <SelectionBar
      selectedIds={ids}
      tags={tags}
      virtualFolders={virtualFolders}
      currentVirtualFolderId={virtualFolderIdFromPath(pathname)}
      onClear={clear}
      onDone={clear}
    />
  );
}

/** 从路由路径取当前虚拟夹 id（Inspector 位于布局层，useParams 拿不到子路由参数）。 */
function virtualFolderIdFromPath(pathname: string): string | undefined {
  const segments = assetPathSegments(pathname);
  return segments[0] === "folders" && segments[1] === "v"
    ? segments[2]
    : undefined;
}

/** 标签分支：多选进批量面板，单选进可编辑详情。 */
function TagBranch({
  ids,
  primary,
  filteredIds,
}: {
  ids: string[];
  primary: string | null;
  filteredIds: string[];
}) {
  const tags = useTags().data ?? [];
  const setTarget = useAssetsUiStore((state) => state.setTarget);
  const clear = () => setTarget({ kind: "none" });

  if (ids.length > 0 && !primary) {
    return (
      <TagBatchPanel
        selectedIds={ids}
        tags={tags}
        filteredIds={filteredIds}
        onSelect={(next) => setTarget({ kind: "tags", ids: next, primary: null, filteredIds })}
        onClear={clear}
      />
    );
  }
  const tagId = primary ?? (ids.length === 1 ? ids[0] : null);
  return tagId ? <TagInspector tagId={tagId} /> : <ViewSummaryInspector />;
}

/** 标签详情：名称 / 颜色可编辑 + 关联数 + 跳到「全部素材」按该标签筛选。 */
function TagInspector({ tagId }: { tagId: string }) {
  const tagsQuery = useTags();
  const setTarget = useAssetsUiStore((state) => state.setTarget);
  const tag = (tagsQuery.data ?? []).find((item) => item.id === tagId);

  if (!tag) {
    return (
      <InspectorEmpty
        icon={<Tags className="size-5" aria-hidden />}
        title={translate("标签不存在")}
        description={translate("该标签可能已被删除。")}
        onClose={() => setTarget({ kind: "none" })}
      />
    );
  }

  // 切换标签或服务端改名后用 key 重建草稿，避免在 effect 里同步 setState。
  return (
    <TagInspectorForm
      key={`${tag.id}:${tag.name}:${tag.color}`}
      tag={tag}
      tags={tagsQuery.data ?? []}
    />
  );
}

function TagInspectorForm({ tag, tags }: { tag: TagDTO; tags: TagDTO[] }) {
  const navigate = useNavigate();
  const paths = useAssetsPaths();
  const queryClient = useQueryClient();
  const setTarget = useAssetsUiStore((state) => state.setTarget);
  const [draftName, setDraftName] = useState(tag.name);
  const [draftColor, setDraftColor] = useState(tag.color || DEFAULT_COLOR);

  const updateMutation = useMutation({
    mutationFn: (payload: { id: string; name: string; color: string }) =>
      tagsApi.update(payload.id, { name: payload.name, color: payload.color }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.tags() });
      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      toast.add({ title: translate("标签已保存"), type: "success" });
    },
    onError: (cause) => {
      toast.add({ title: translate("更新失败"), description: describeError(cause), type: "error" });
    },
  });

  const dirty = draftName.trim() !== tag.name || draftColor.toLowerCase() !== tag.color.toLowerCase();

  return (
    <aside className="flex h-full min-h-0 w-full flex-col bg-card">
      <header className="flex h-[60px] shrink-0 items-center gap-2 border-b border-border px-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold leading-tight">{tag.name}</p>
          <p className="mt-0.5 text-[10px] leading-tight text-muted-foreground">{translate("标签详情")}</p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={translate("关闭详情")}
          onClick={() => setTarget({ kind: "none" })}
        >
          <MousePointerClick className="size-4" aria-hidden />
        </Button>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 text-xs">
        <dl className="space-y-1 text-[11px] leading-5">
          <div className="flex gap-3">
            <dt className="w-[68px] shrink-0 text-muted-foreground/80">{translate("关联素材")}</dt>
            <dd className="min-w-0 flex-1">{translate("{{p0}} 个", { p0: tag.asset_count ?? 0 })}</dd>
          </div>
        </dl>

        <section className="space-y-1.5 border-t border-border/70 pt-3">
          <p className="text-[11px] font-medium text-muted-foreground">{translate("标签名称")}</p>
          <input
            value={draftName}
            aria-label={translate("标签名称")}
            onChange={(event) => setDraftName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && draftName.trim() && dirty) {
                updateMutation.mutate({ id: tag.id, name: draftName.trim(), color: draftColor });
              }
            }}
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring"
          />
        </section>

        <section className="space-y-1.5">
          <p className="text-[11px] font-medium text-muted-foreground">{translate("颜色")}</p>
          <ColorSwatches
            value={draftColor}
            onChange={setDraftColor}
            label={translate("编辑 {{p0}} 颜色", { p0: tag.name })}
          />
        </section>

        <div className="flex items-center gap-2 border-t border-border/70 pt-3">
          <Button
            size="sm"
            disabled={!draftName.trim() || !dirty || updateMutation.isPending}
            onClick={() =>
              updateMutation.mutate({ id: tag.id, name: draftName.trim(), color: draftColor })
            }
          >
            {updateMutation.isPending ? translate("保存中…") : translate("保存")}</Button>
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              disabled={updateMutation.isPending}
              onClick={() => {
                setDraftName(tag.name);
                setDraftColor(tag.color || DEFAULT_COLOR);
              }}
            >
              {" "}{translate("取消")}{" "}</Button>
            )}
        </div>

        <div className="border-t border-border/70 pt-3">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setTarget({ kind: "none" });
              const params = new URLSearchParams();
              params.append("tag", tag.name);
              navigate(`${paths.root}?${params.toString()}`);
            }}
          >
            {" "}{translate("查看该标签下的素材")}{" "}</Button>
        </div>

        <div className="space-y-4 border-t border-border/70 pt-3">
          <TagBatchActions
            selectedIds={[tag.id]}
            tags={tags}
            onDone={() => setTarget({ kind: "none" })}
          />
        </div>
      </div>
    </aside>
  );
}

/** 回收站条目详情：只读信息，还原/彻底删除仍在列表里操作。 */
function TrashInspector({ asset }: { asset: AssetDTO }) {
  const baseUrl = useApiBaseUrl();
  const setTarget = useAssetsUiStore((state) => state.setTarget);

  return (
    <aside className="flex h-full min-h-0 w-full flex-col bg-card">
      <header className="flex h-[60px] shrink-0 items-center gap-2 border-b border-border px-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold leading-tight">{asset.file_name}</p>
          <p className="mt-0.5 text-[10px] leading-tight text-muted-foreground">{translate("回收站 · 可还原")}</p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={translate("关闭详情")}
          onClick={() => setTarget({ kind: "none" })}
        >
          <MousePointerClick className="size-4" aria-hidden />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="flex h-52 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-muted/50">
          {asset.has_thumbnail && baseUrl ? (
            <img
              src={assetsApi.thumbnailUrl(baseUrl, asset.id, "large")}
              alt={asset.file_name}
              className="h-full w-full object-contain"
            />
          ) : (
            <Trash2 className="size-8 text-muted-foreground" aria-hidden />
          )}
        </div>

        <dl className="mt-4 space-y-1 text-[11px] leading-5">
          <div className="flex gap-3">
            <dt className="w-[68px] shrink-0 text-muted-foreground/80">{translate("路径")}</dt>
            <dd className="min-w-0 flex-1 break-all">{asset.file_path || "—"}</dd>
          </div>
          <div className="flex gap-3">
            <dt className="w-[68px] shrink-0 text-muted-foreground/80">{translate("大小")}</dt>
            <dd className="min-w-0 flex-1">{formatBytes(asset.file_size)}</dd>
          </div>
          <div className="flex gap-3">
            <dt className="w-[68px] shrink-0 text-muted-foreground/80">{translate("删除于")}</dt>
            <dd className="min-w-0 flex-1">
              {asset.deleted_at ? formatDate(asset.deleted_at) : "—"}
            </dd>
          </div>
        </dl>

        <p className="mt-4 text-[11px] leading-4 text-muted-foreground">
          {" "}{translate("还原与彻底删除请回到回收站列表操作；彻底删除默认只清库记录，勾选后才删磁盘文件。")}{" "}</p>
      </div>
    </aside>
  );
}

function InspectorEmpty({
  icon,
  title,
  description,
  onClose,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  onClose: () => void;
}) {
  return (
    <aside className="flex h-full min-h-0 w-full flex-col bg-card">
      <header className="flex h-[60px] shrink-0 items-center justify-end border-b border-border px-3">
        <Button variant="ghost" size="icon-sm" aria-label={translate("关闭详情")} onClick={onClose}>
          <MousePointerClick className="size-4" aria-hidden />
        </Button>
      </header>
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
        <div className="grid size-12 place-items-center rounded-full bg-muted text-muted-foreground/50">
          {icon}
        </div>
        <div className="space-y-1">
          <p className="text-xs font-medium">{title}</p>
          <p className="text-[11px] leading-4 text-muted-foreground">{description}</p>
        </div>
      </div>
    </aside>
  );
}

/** 未选中任何对象时：按当前路由给一个视图级汇总，保证面板永远不空。 */
function ViewSummaryInspector() {
  const { pathname } = useLocation();
  const boardsQuery = useBoards();
  const rootsQuery = useWatchRoots();
  const virtualQuery = useVirtualFolderTree();
  const tagsQuery = useTags();

  const assetSeg = assetPathSegments(pathname);

  // .../assets/boards/:id
  if (assetSeg[0] === "boards" && assetSeg[1]) {
    const board = (boardsQuery.data ?? []).find((item) => item.id === assetSeg[1]);
    return (
      <SummaryShell
        icon={<Frame className="size-5" aria-hidden />}
        title={board?.name ?? translate("画布")}
        subtitle={translate("画布")}
        rows={[
          [translate("节点数"), board ? translate("{{p0}} 个", { p0: board.item_count }) : "—"],
          [translate("更新"), board ? formatDate(board.updated_at) : "—"],
        ]}
        hint={translate("画布是自由摆放的节点板：双击空白写卡片、把素材放上来、拖节点连线。")}
      />
    );
  }

  // .../assets/folders/v/:id
  if (assetSeg[0] === "folders" && assetSeg[1] === "v" && assetSeg[2]) {
    const node = findVirtualFolder(virtualQuery.data?.tree ?? [], assetSeg[2]);
    return (
      <SummaryShell
        icon={<LayoutGrid className="size-5" aria-hidden />}
        title={node?.name ?? translate("虚拟文件夹")}
        subtitle={translate("虚拟文件夹 · 不改磁盘路径")}
        rows={[
          [translate("素材"), node ? translate("{{p0}} 个", { p0: node.asset_count }) : "—"],
          [translate("子夹"), node ? translate("{{p0}} 个", { p0: node.children.length }) : "—"],
        ]}
        hint={translate("虚拟夹只做归类映射；把素材拖进侧栏的虚拟夹即可加入。")}
      />
    );
  }

  // .../assets/folders/:id
  if (assetSeg[0] === "folders" && assetSeg[1] && assetSeg[1] !== "v") {
    const root = (rootsQuery.data ?? []).find((item) => item.id === assetSeg[1]);
    return (
      <SummaryShell
        icon={<LayoutGrid className="size-5" aria-hidden />}
        title={root ? lastSegment(root.path) : translate("文件夹")}
        subtitle={translate("物理文件夹 · 监控中")}
        rows={[[translate("路径"), root?.path ?? "—"]]}
        hint={translate("物理目录会被监控并自动扫描入库；侧栏可停止监控或重新扫描。")}
      />
    );
  }

  // .../assets/tags
  if (assetSeg[0] === "tags") {
    return (
      <SummaryShell
        icon={<Tags className="size-5" aria-hidden />}
        title={translate("标签管理")}
        subtitle={translate("全部标签")}
        rows={[[translate("标签数"), translate("{{p0}} 个", { p0: (tagsQuery.data ?? []).length })]]}
        hint={translate("单击标签在右侧编辑，Ctrl 点击或框选多选后批量操作；双击跳转筛选。")}
      />
    );
  }

  // .../assets/trash
  if (assetSeg[0] === "trash") {
    return (
      <SummaryShell
        icon={<Trash2 className="size-5" aria-hidden />}
        title={translate("回收站")}
        subtitle={translate("软删除素材")}
        rows={[]}
        hint={translate("软删除可还原；彻底删除默认只清库记录，勾选后才删磁盘文件。")}
      />
    );
  }

  // .../assets、.../unclassified、.../folders
  const title =
    assetSeg[0] === "unclassified"
      ? translate("未分类")
      : assetSeg[0] === "folders"
        ? translate("文件夹")
        : translate("素材库");
  return (
    <SummaryShell
      icon={assetSeg[0] === "unclassified" ? <Globe2 className="size-5" aria-hidden /> : <Inbox className="size-5" aria-hidden />}
      title={title}
      subtitle={translate("概览")}
      rows={[
        [translate("物理文件夹"), translate("{{p0}} 个", { p0: (rootsQuery.data ?? []).length })],
        [translate("虚拟文件夹"), translate("{{p0}} 个", { p0: (virtualQuery.data?.tree ?? []).length })],
        [translate("标签"), translate("{{p0}} 个", { p0: (tagsQuery.data ?? []).length })],
        [translate("画布"), translate("{{p0}} 个", { p0: (boardsQuery.data ?? []).length })],
      ]}
      hint={translate("单击素材查看大图与元数据；选中后可用 ← → 连续切换。")}
    />
  );
}

function SummaryShell({
  icon,
  title,
  subtitle,
  rows,
  hint,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  rows: Array<[string, string]>;
  hint: string;
}) {
  return (
    <aside className="flex h-full min-h-0 w-full flex-col bg-card">
      <header className="flex h-[60px] shrink-0 items-center gap-2 border-b border-border px-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold leading-tight">{title}</p>
          <p className="mt-0.5 truncate text-[10px] leading-tight text-muted-foreground">{subtitle}</p>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {rows.length > 0 && (
          <dl className="space-y-1 text-[11px] leading-5">
            {rows.map(([label, value]) => (
              <div key={label} className="flex gap-3">
                <dt className="w-[68px] shrink-0 text-muted-foreground/80">{label}</dt>
                <dd className="min-w-0 flex-1 break-all">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="mt-4 text-[11px] leading-4 text-muted-foreground">{hint}</p>
      </div>
    </aside>
  );
}

/** `/library/:libraryId/assets/...` 里「assets 之后」的路径段。 */
function assetPathSegments(pathname: string): string[] {
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] === "library" && segments[2] === "assets") {
    return segments.slice(3);
  }
  return [];
}

function lastSegment(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
