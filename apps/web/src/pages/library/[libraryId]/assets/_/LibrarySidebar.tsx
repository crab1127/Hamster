import { translate } from "@/i18n";
import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { NavLink, useLocation, useNavigate } from "react-router-dom"
import {
  Check,
  LayoutGrid,
  Pencil,
  Plus,
  Tags,
  Trash2,
  X,
  Frame,
  FileSearch,
} from "lucide-react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@hdm/ui/components/alert-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@hdm/ui/components/dialog"
import { Button } from "@hdm/ui/components/button"
import { boardsApi } from "@/api/assets"
import type { BoardDTO } from "@/api/types"
import { queryKeys } from "@assets/_/hooks"
import { useAssetsUiStore } from "@assets/_/selectionStore"
import { FolderTree } from "./FolderTree"
import { useAssetsPaths } from "@assets/_paths"
import { describeError } from "@/lib/errors"

/** 库导航行：选中态用强调色浅底 + 强调色文字，未选中只在悬停时浮起。 */
const navRowClass = (active: boolean) =>
  "group flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors duration-150 " +
  (active
    ? "bg-primary/10 font-medium text-primary"
    : "text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground")

const iconClass = (active: boolean) =>
  "size-4 shrink-0 transition-colors " +
  (active ? "text-primary" : "text-muted-foreground/80")

function SectionLabel({
  children,
  action,
}: {
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between px-3 pt-3 pb-1">
      <span className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground/75 uppercase">
        {children}
      </span>
      {action}
    </div>
  )
}

/**
 * 素材模块内的 Eagle 式库侧栏：全部 / 标签 / 回收站 → 文件夹树 → 画布。
 * 外层模块切换由 ModuleRail 负责，这里不再放采集 / 任务 / 设置。
 */
export function LibrarySidebar() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const paths = useAssetsPaths()
  const clearTarget = useAssetsUiStore((state) => state.clearTarget)

  const boards = useQuery({
    queryKey: queryKeys.boards(),
    queryFn: boardsApi.list,
    staleTime: 30_000,
  })

  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftName, setDraftName] = useState("")
  const [pendingDelete, setPendingDelete] = useState<BoardDTO | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState("")
  const [error, setError] = useState<string | null>(null)

  const refreshBoards = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.boards() })

  const renameMutation = useMutation({
    mutationFn: (payload: { id: string; name: string }) =>
      boardsApi.update(payload.id, { name: payload.name }),
    onSuccess: () => {
      setEditingId(null)
      setError(null)
      void refreshBoards()
    },
    onError: (cause) => setError(describeError(cause)),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => boardsApi.remove(id),
    onSuccess: (_data, id) => {
      setPendingDelete(null)
      setError(null)
      void refreshBoards()
      if (location.pathname === paths.board(id)) {
        navigate(paths.root, { replace: true })
      }
    },
    onError: (cause) => {
      setPendingDelete(null)
      setError(describeError(cause))
    },
  })

  const createMutation = useMutation({
    mutationFn: (name: string) => boardsApi.create({ name }),
    onSuccess: (created) => {
      setCreateOpen(false)
      setCreateName("")
      setError(null)
      void refreshBoards()
      navigate(paths.board(created.id))
    },
    onError: (cause) => setError(describeError(cause)),
  })

  const submitRename = () => {
    const name = draftName.trim()
    if (!editingId || !name) {
      setEditingId(null)
      return
    }
    renameMutation.mutate({ id: editingId, name })
  }

  const items = boards.data ?? []

  return (
    <aside className="flex h-full min-h-0 w-full flex-col bg-sidebar">
      <nav className="flex shrink-0 flex-col gap-0.5 px-2.5 pt-2 pb-1">
        <NavLink
          to={paths.root}
          end
          className={({ isActive }) => navRowClass(isActive)}
        >
          {({ isActive }) => (
            <>
              <LayoutGrid className={iconClass(isActive)} aria-hidden />
              {" "}{translate("全部")}{" "}{isActive && <span className="sr-only">{translate("（当前）")}</span>}
            </>
          )}
        </NavLink>
        <NavLink
          to={paths.unclassified}
          end
          className={({ isActive }) => navRowClass(isActive)}
        >
          {({ isActive }) => (
            <>
              <FileSearch className={iconClass(isActive)} aria-hidden />
              {" "}{translate("未分类")}{" "}{isActive && <span className="sr-only">{translate("（当前）")}</span>}
            </>
          )}
        </NavLink>
        <NavLink
          to={paths.tags}
          end
          className={({ isActive }) => navRowClass(isActive)}
        >
          {({ isActive }) => (
            <>
              <Tags className={iconClass(isActive)} aria-hidden />
              {" "}{translate("标签管理")}{" "}{isActive && <span className="sr-only">{translate("（当前）")}</span>}
            </>
          )}
        </NavLink>
        <NavLink
          to={paths.trash}
          end
          className={({ isActive }) => navRowClass(isActive)}
        >
          {({ isActive }) => (
            <>
              <Trash2 className={iconClass(isActive)} aria-hidden />
              {" "}{translate("回收站")}{" "}{isActive && <span className="sr-only">{translate("（当前）")}</span>}
            </>
          )}
        </NavLink>
      </nav>

      <div className="mx-3 my-2 h-px shrink-0 bg-sidebar-border" />

      <div className="shrink-0">
        <FolderTree />
      </div>

      <SectionLabel
        action={
          <button
            type="button"
            aria-label={translate("新建画布")}
            title={translate("新建画布")}
            onClick={() => {
              setCreateName("")
              setCreateOpen(true)
              setError(null)
            }}
            className="flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        }
      >
        {" "}{translate("画布")}{" "}</SectionLabel>

      {error && (
        <p className="shrink-0 px-3 pb-1 text-[11px] text-destructive">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2">
        {boards.isLoading && (
          <p className="px-2 py-1 text-[11px] text-muted-foreground">
            {" "}{translate("加载画布…")}{" "}</p>
        )}
        {!boards.isLoading && items.length === 0 && (
          <p className="px-2 py-1 text-[11px] leading-4 text-muted-foreground">
            {" "}{translate("还没有画布。点「+」新建，把素材摆上来，双击空白写卡片、拖节点圆点连线。")}{" "}</p>
        )}

        {items.map((board) => {
          if (editingId === board.id) {
            return (
              <div key={board.id} className="flex items-center gap-1 py-0.5">
                <input
                  autoFocus
                  value={draftName}
                  aria-label={translate("画布新名称")}
                  onChange={(event) => setDraftName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      submitRename()
                    }
                    if (event.key === "Escape") {
                      setEditingId(null)
                    }
                  }}
                  className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
                />
                <button
                  type="button"
                  aria-label={translate("确认重命名")}
                  onClick={submitRename}
                  className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                >
                  <Check className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label={translate("取消重命名")}
                  onClick={() => setEditingId(null)}
                  className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </div>
            )
          }

          return (
            <div key={board.id} className="group flex items-center gap-0.5">
              <NavLink
                to={paths.board(board.id)}
                title={board.name}
                onClick={() => clearTarget()}
                className={({ isActive }) => `${navRowClass(isActive)} min-w-0`}
              >
                {({ isActive }) => (
                  <>
                    <Frame className={iconClass(isActive)} aria-hidden />
                    <span className="truncate">{board.name}</span>
                    {board.item_count > 0 && (
                      <span className="ml-auto shrink-0 text-[10px] text-muted-foreground/70">
                        {board.item_count}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
              <button
                type="button"
                aria-label={translate("重命名画布 {{p0}}", { p0: board.name })}
                onClick={() => {
                  setEditingId(board.id)
                  setDraftName(board.name)
                  setError(null)
                }}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition group-hover:opacity-100 hover:bg-sidebar-accent hover:text-foreground"
              >
                <Pencil className="size-3" aria-hidden />
              </button>
              <button
                type="button"
                aria-label={translate("删除画布 {{p0}}", { p0: board.name })}
                onClick={() => setPendingDelete(board)}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="size-3" aria-hidden />
              </button>
            </div>
          )
        })}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{translate("新建画布")}</DialogTitle>
            <DialogDescription>
              {" "}{translate("画布是自由摆放的节点板：双击空白写卡片、把素材放上来、拖节点连线，让关系看得见。")}{" "}</DialogDescription>
          </DialogHeader>
          <input
            autoFocus
            value={createName}
            placeholder={translate("画布名称")}
            aria-label={translate("画布名称")}
            onChange={(event) => setCreateName(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                createName.trim() &&
                !createMutation.isPending
              ) {
                createMutation.mutate(createName.trim())
              }
            }}
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
          />
          {error && <p className="text-[11px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCreateOpen(false)}
            >
              {" "}{translate("取消")}{" "}</Button>
            <Button
              size="sm"
              disabled={!createName.trim() || createMutation.isPending}
              onClick={() => createMutation.mutate(createName.trim())}
            >
              {" "}{translate("创建")}{" "}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDelete(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {translate("删除画布「{{p0}}」？", { p0: pendingDelete?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {" "}{translate("只删除画布本身和上面的连线，画布里的素材不会从库里删除。")}{" "}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{translate("取消")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (pendingDelete) {
                  deleteMutation.mutate(pendingDelete.id)
                }
              }}
            >
              {" "}{translate("删除")}{" "}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  )
}
