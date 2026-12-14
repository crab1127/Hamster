import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react"
import { useLocation, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Columns3, Folder, LayoutGrid, List, Rows3 } from "lucide-react"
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
import { PreviewHost } from "@hdm/preview"
import { assetsApi, searchApi, virtualFoldersApi } from "@/api/assets"
import { ApiError } from "@/api/client"
import { useApiBaseUrl } from "@/api/useApiBaseUrl"
import type { AssetDTO, SearchRequest } from "@/api/types"
import { SubtitleHits } from "@assets/_/SubtitleHits"
import { toPreviewAsset } from "@assets/_/previewAsset"
import { openPath, revealPath } from "@/lib/desktop"
import { chunkIds } from "@/lib/batch"
import { useAssetsUiStore } from "@assets/_/selectionStore"
import { AssetGrid } from "@assets/_/AssetGrid"
import { AssetFluidGrid } from "@assets/_/AssetFluidGrid"
import { AssetList } from "@assets/_/AssetList"
import { SelectionBar } from "@assets/_/SelectionBar"
import {
  AssetContextMenu,
  type AssetMenuAction,
} from "@assets/_/AssetContextMenu"
import {
  useLibraryAssets,
  useTags,
  useVirtualFolderTree,
  useWatchRoots,
  useWatchSubfolders,
  queryKeys,
  type LibrarySource,
} from "@assets/_/hooks"
import { joinFolderPrefix } from "@assets/_/folderPath"
import { folderDisplayName, useAssetsPaths } from "@assets/_paths"
import { virtualFolderBreadcrumb } from "@assets/_/virtualFolderTree"
import { FilterChips } from "@assets/_/search/FilterChips"
import { useAssetsSearchStore } from "@assets/_/search/assetsSearchStore"
import {
  defaultUrlState,
  SORT_OPTIONS,
  buildSearchRequest,
  isFilterEmpty,
  readUrlState,
  urlStateToParams,
  type LibraryFilter,
} from "@assets/_/search/filters"
import { describeError } from "@/lib/errors"
import { useKeepAliveActive } from "@/router/keepAlive"
import { toast } from "@hdm/ui/components/toast"

/** URL 是否带了浏览筛选/排序/视图参数（忽略文件夹 sub/deep）。 */
function browseSearchMeaningful(search: string): boolean {
  const params = new URLSearchParams(search)
  params.delete("sub")
  params.delete("deep")
  return [...params.keys()].length > 0
}

/**
 * 整个页面生命周期里只允许 **一次** 从 URL 灌 store（深链 / 刷新）。
 *
 * 之前每个 LibraryView 实例挂载时都 hydrate 一次，各页 URL 又各自残留着
 * 不同时刻的快照；切到一个首次访问的页时，它那份旧快照就会把共用的
 * `useAssetsSearchStore` 覆盖掉——表现就是「切个菜单，排序/视图/搜索就变一下」。
 * 用模块级闸门后：store 是唯一真相源，URL 只是它的投影。
 */
let moduleHydrated = false

export type LibraryScope = "all" | "unclassified" | "folder" | "virtualFolder"

interface LibraryViewProps {
  scope: LibraryScope
}

/**
 * 素材库内容区：工具条 + 条件条 + 虚拟网格 + 选择条 + 详情抽屉。
 *
 * 视图（全部/未使用/已使用/文件夹/虚拟夹）由**路由**决定；
 * 搜索/筛选由模块级 `useAssetsSearchStore` 维护（布局顶栏写入），本页同步到 URL。
 * 物理文件夹 path_prefix 由路由 id + `sub` 决定；虚拟夹用 virtual_folder_id。
 */
export function LibraryView({ scope }: LibraryViewProps) {
  const baseUrl = useApiBaseUrl()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const paths = useAssetsPaths()
  const location = useLocation()
  const params = useParams<{ id?: string }>()
  // 被 keepAlive 藏到后台时仍然挂载：快捷键与 URL 回写必须让位给前台页。
  const keepAliveActive = useKeepAliveActive()

  const filter = useAssetsSearchStore((state) => state.filter)
  const sort = useAssetsSearchStore((state) => state.sort)
  const order = useAssetsSearchStore((state) => state.order)
  const view = useAssetsSearchStore((state) => state.view)
  const storeUpdateFilter = useAssetsSearchStore((state) => state.updateFilter)
  const storeResetFilter = useAssetsSearchStore((state) => state.resetFilter)
  const storeSetSort = useAssetsSearchStore((state) => state.setSort)
  const storeSetView = useAssetsSearchStore((state) => state.setView)
  const replaceFromUrl = useAssetsSearchStore((state) => state.replaceFromUrl)
  const toUrlState = useAssetsSearchStore((state) => state.toUrlState)

  const folderId = scope === "folder" ? params.id : undefined
  const virtualFolderId = scope === "virtualFolder" ? params.id : undefined
  const watchRootsQuery = useWatchRoots()
  const virtualTreeQuery = useVirtualFolderTree()
  const tagsQuery = useTags()
  const watchRoots = useMemo(
    () => watchRootsQuery.data ?? [],
    [watchRootsQuery.data]
  )
  const virtualTree = useMemo(
    () => virtualTreeQuery.data ?? [],
    [virtualTreeQuery.data]
  )
  const tags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data])
  const folderRoot = useMemo(
    () =>
      folderId ? watchRoots.find((item) => item.id === folderId) : undefined,
    [folderId, watchRoots]
  )
  const virtualTrail = useMemo(
    () =>
      virtualFolderId
        ? virtualFolderBreadcrumb(virtualTree, virtualFolderId)
        : [],
    [virtualFolderId, virtualTree]
  )
  const virtualFolder = virtualTrail[virtualTrail.length - 1]
  const folderSub = useMemo(() => {
    const value = new URLSearchParams(location.search).get("sub")
    return value?.trim() || ""
  }, [location.search])
  const folderPathPrefix = useMemo(() => {
    if (!folderRoot) {
      return undefined
    }
    return joinFolderPrefix(folderRoot.path, folderSub || undefined)
  }, [folderRoot, folderSub])
  /**
   * 文件夹页不再有「含子文件夹」开关：列表固定只看**当前层直接素材**，
   * 子文件夹改为上方卡片区单独呈现（见 childFolders），点卡片下钻。
   */
  const subfoldersQuery = useWatchSubfolders(
    scope === "folder" ? folderRoot?.id : undefined,
    scope === "folder" ? folderSub || undefined : undefined
  )

  /** 子文件夹卡片：物理夹按已入库子目录，虚拟夹按树上的 children。 */
  const childFolders = useMemo(() => {
    if (scope === "folder" && folderRoot) {
      return (subfoldersQuery.data ?? []).map((item) => {
        const childRel = folderSub
          ? `${folderSub}/${item.name}`
          : item.name
        return {
          key: item.path_prefix,
          name: item.name,
          count: item.asset_count,
          to: paths.folder(folderRoot.id, childRel),
        }
      })
    }
    if (scope === "virtualFolder") {
      return (virtualFolder?.children ?? []).map((node) => ({
        key: node.id,
        name: node.name,
        count: node.asset_count,
        to: paths.virtualFolder(node.id),
      }))
    }
    return []
  }, [scope, folderRoot, folderSub, paths, subfoldersQuery.data, virtualFolder])

  /** 标题用的面包屑：最后一段是当前目录，前面的可点回上级。 */
  const breadcrumb = useMemo(() => {
    if (scope === "folder" && folderRoot) {
      const segments = folderSub.split(/[\\/]/).filter(Boolean)
      return [
        {
          label: folderDisplayName(folderRoot.path),
          to: paths.folder(folderRoot.id),
        },
        ...segments.map((segment, index) => ({
          label: segment,
          to: paths.folder(folderRoot.id, segments.slice(0, index + 1).join("/")),
        })),
      ]
    }
    if (scope === "virtualFolder" && virtualTrail.length > 0) {
      return virtualTrail.map((node) => ({
        label: node.name,
        to: paths.virtualFolder(node.id),
      }))
    }
    return []
  }, [scope, folderRoot, folderSub, paths, virtualTrail])

  const searchRef = useRef(location.search)
  /**
   * 深链灌进 store 后，store → URL 的回写 effect 会立刻再跑一次 replace：
   * URL 本来就是它要写的样子，这次跳转纯属多渲染一轮（可见的重排）。
   * 用一次性闸门挡掉。
   */
  const skipUrlWriteRef = useRef(false)

  // 深链 / 刷新：只有整页第一次挂载才用 URL 灌 store；后续页面只对齐基准。
  useEffect(() => {
    if (moduleHydrated) {
      searchRef.current = location.search
      return
    }
    moduleHydrated = true
    if (browseSearchMeaningful(location.search)) {
      replaceFromUrl(readUrlState(location.search))
      skipUrlWriteRef.current = true
    }
    searchRef.current = location.search
  }, [location.search, replaceFromUrl])

  /**
   * keepAlive 激活瞬间：location 从「离开时的冻结快照」切回实时，search 会变回
   * 本页自己的干净值。这不是用户导航，绝不能拿它回填共用 store —— 否则切回
   * 任一菜单页都会把排序/视图/搜索重置。这里先把基准对齐，让下面的 effect 跳过。
   */
  const wasActiveRef = useRef(keepAliveActive)
  useEffect(() => {
    if (!wasActiveRef.current && keepAliveActive) {
      searchRef.current = location.search
    }
    wasActiveRef.current = keepAliveActive
  }, [keepAliveActive, location.search])

  // 浏览器前进/后退：外部改了 search 才回填 store（激活瞬间已由上面挡掉）。
  useEffect(() => {
    if (location.search === searchRef.current) {
      return
    }
    searchRef.current = location.search
    replaceFromUrl(readUrlState(location.search))
  }, [location.search, replaceFromUrl])

  // store → URL（文件夹 sub/deep 与筛选共存）。
  useEffect(() => {
    // 后台页（被 keepAlive 隐藏）不能改写 URL：useNavigate 指向真实 router，
    // 一改就会把用户从当前页踢走。
    if (!keepAliveActive) return
    if (skipUrlWriteRef.current) {
      skipUrlWriteRef.current = false
      return
    }
    const paramsOut = urlStateToParams(toUrlState())
    if (scope === "folder" && folderSub) {
      paramsOut.set("sub", folderSub)
    }
    const next = `?${paramsOut.toString()}`.replace(/\?$/, "")
    if (next === searchRef.current) {
      return
    }
    searchRef.current = next
    void navigate(`${location.pathname}${next}`, { replace: true })
  }, [
    filter,
    folderSub,
    keepAliveActive,
    location.pathname,
    navigate,
    order,
    scope,
    sort,
    toUrlState,
    view,
  ])

  const forcedUnclassified = scope === "unclassified"
  // 「是否偏离默认排序」按用户偏好判定：偏好改了之后，裸 URL 仍算默认，不必走 search 接口。
  const urlDefaults = defaultUrlState()
  const defaultSort = sort === urlDefaults.sort && order === urlDefaults.order

  const source = useMemo<LibrarySource>(() => {
    const needsSearch =
      scope === "folder" ||
      scope === "virtualFolder" ||
      forcedUnclassified ||
      !isFilterEmpty(filter) ||
      !defaultSort ||
      Boolean(folderPathPrefix)

    if (!needsSearch) {
      return { kind: "all" }
    }
    const request = buildSearchRequest(filter, sort, order)
    if (forcedUnclassified) {
      request.unclassified = true
    }
    if (folderPathPrefix) {
      request.path_prefix = folderPathPrefix
      // 固定只看当前层：子文件夹由上方卡片区呈现，避免与列表重复。
      request.include_subfolders = false
    }
    if (scope === "virtualFolder" && virtualFolderId) {
      request.virtual_folder_id = virtualFolderId
    }
    return { kind: "search", request }
  }, [
    defaultSort,
    filter,
    folderPathPrefix,
    forcedUnclassified,
    scope,
    order,
    sort,
    virtualFolderId,
  ])

  const query = useLibraryAssets(source)
  const assets: AssetDTO[] = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data]
  )
  const total = query.data?.pages[0]?.total ?? 0

  const setTarget = useAssetsUiStore((state) => state.setTarget)
  const setSeek = useAssetsUiStore((state) => state.setSeek)
  const target = useAssetsUiStore((state) => state.target)
  const setInspectorOpen = useAssetsUiStore((state) => state.setInspectorOpen)

  /** 统一选中态：ids=批量选中集合，primary=详情聚焦项。两者都从 store 派生，切视图不丢。 */
  const selectedIds = useMemo<ReadonlySet<string>>(
    () => (target.kind === "assets" ? new Set(target.ids) : new Set<string>()),
    [target]
  )
  const detailId = target.kind === "assets" ? target.primary : null
  const [selectAllOpen, setSelectAllOpen] = useState(false)
  /**
   * 双击打开的主区预览。刻意放**局部**而不是统一 store：
   * 预览是「当前页面的临时模式」，切到标签/回收站时随 LibraryView 一起卸载才对。
   */
  const [previewId, setPreviewId] = useState<string | null>(null)

  const previewIndex = previewId
    ? assets.findIndex((asset) => asset.id === previewId)
    : -1
  const previewAssets = useMemo(
    () =>
      baseUrl ? assets.map((asset) => toPreviewAsset(asset, baseUrl)) : [],
    [assets, baseUrl]
  )

  const anchorRef = useRef<string | null>(null)
  const assetsRef = useRef<AssetDTO[]>(assets)
  useEffect(() => {
    assetsRef.current = assets
  }, [assets])

  /** 把一组选中 id + 聚焦项写回统一 store；orderedIds 用当前列表顺序。 */
  const commitSelection = useCallback(
    (ids: Iterable<string>, primary: string | null) => {
      const nextIds = [...ids]
      setTarget({
        kind: "assets",
        ids: nextIds,
        primary,
        orderedIds: assetsRef.current.map((asset) => asset.id),
      })
    },
    [setTarget]
  )

  const clearSelection = useCallback(() => {
    anchorRef.current = null
    setTarget({ kind: "none" })
  }, [setTarget])

  /** 单击 = 开详情；Ctrl/Cmd = 切换选中；Shift = 区间选中。 */
  const handleSelect = useCallback(
    (id: string, event: MouseEvent) => {
      const current =
        target.kind === "assets" ? new Set(target.ids) : new Set<string>()
      if (event.shiftKey) {
        const ids = assetsRef.current.map((asset) => asset.id)
        const anchor = anchorRef.current ?? id
        const from = ids.indexOf(anchor)
        const to = ids.indexOf(id)
        if (from >= 0 && to >= 0) {
          for (
            let index = Math.min(from, to);
            index <= Math.max(from, to);
            index += 1
          ) {
            current.add(ids[index])
          }
        } else {
          current.add(id)
        }
        // 区间选完后若只剩一条则聚焦它，否则显示多选汇总。
        commitSelection(current, current.size === 1 ? id : null)
        return
      }

      if (event.metaKey || event.ctrlKey) {
        if (current.has(id)) {
          current.delete(id)
        } else {
          current.add(id)
        }
        anchorRef.current = id
        const primary = current.size === 1 ? [...current][0] : null
        commitSelection(current, primary)
        return
      }

      anchorRef.current = id
      // 单击只开详情，不进入批量选中：ids 留空，避免每点一张就弹出批量条。
      setTarget({
        kind: "assets",
        ids: [],
        primary: id,
        orderedIds: assetsRef.current.map((asset) => asset.id),
      })
      setInspectorOpen(true)
    },
    [commitSelection, setInspectorOpen, setTarget, target]
  )

  /** 列表复选框：只切选中，不动 anchor，也不开详情。 */
  const handleToggle = useCallback(
    (id: string) => {
      const current =
        target.kind === "assets" ? new Set(target.ids) : new Set<string>()
      if (current.has(id)) {
        current.delete(id)
      } else {
        current.add(id)
      }
      const primary = current.size === 1 ? [...current][0] : null
      commitSelection(current, primary)
    },
    [commitSelection, target]
  )

  /**
   * 网格框选：命中 ids 直接写回选中。
   * 按住 Ctrl/Cmd/Shift 时与已有选择取并集，否则替换（与应用其他多选手势一致）。
   */
  const handleMarqueeSelect = useCallback(
    (ids: string[], additive: boolean) => {
      const current = target.kind === "assets" ? target.ids : []
      const next = additive ? [...new Set([...current, ...ids])] : ids
      anchorRef.current = null
      commitSelection(next, next.length === 1 ? next[0] : null)
    },
    [commitSelection, target]
  )

  const selectAllLoaded = useCallback(() => {
    const ids = assetsRef.current.map((asset) => asset.id)
    commitSelection(ids, null)
  }, [commitSelection])

  useEffect(() => {
    // 后台页不抢键：否则在「标签」页按 Ctrl+A，后台的「全部」页也会被全选。
    if (!keepAliveActive) return
    function onKeyDown(event: KeyboardEvent) {
      // 预览打开时键盘归预览器管：Esc 只关预览，不清选中。
      if (previewId) {
        return
      }
      const el = event.target as HTMLElement | null
      const typing = el?.tagName === "INPUT" || el?.tagName === "TEXTAREA"
      if (event.key === "Escape") {
        clearSelection()
      }
      if (
        !typing &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "a"
      ) {
        event.preventDefault()
        selectAllLoaded()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [clearSelection, keepAliveActive, previewId, selectAllLoaded])

  const updateFilter = useCallback(
    (patch: Partial<LibraryFilter>) => {
      anchorRef.current = null
      setTarget({ kind: "none" })
      storeUpdateFilter(patch)
    },
    [setTarget, storeUpdateFilter]
  )

  const resetFilter = useCallback(() => {
    storeResetFilter()
  }, [storeResetFilter])

  const changeSort = useCallback(
    (value: string) => {
      const option = SORT_OPTIONS.find((item) => item.value === value)
      if (!option) {
        return
      }
      storeSetSort(option.sort, option.order)
    },
    [storeSetSort]
  )

  /** 全选当前筛选结果：取 id 后交给 SelectionBar 分批批量；选择由 500 分批逻辑兜底。 */
  const selectAllResults = useMutation({
    mutationFn: () => {
      const request: SearchRequest =
        source.kind === "search" ? { ...source.request } : {}
      if (forcedUnclassified) {
        request.unclassified = true
      }
      // 排序/分页对“选哪些”无影响，去掉以免和 ids 接口的稳定顺序混淆。
      delete request.sort
      delete request.order
      delete request.page
      delete request.page_size
      return searchApi.ids(request)
    },
    onSuccess: (response) => {
      anchorRef.current = null
      commitSelection(response.ids, null)
      setSelectAllOpen(false)
      toast.add({
        title: "已选择全部结果",
        description: `已选中 ${response.total} 项，批量操作会按 500 条分批执行`,
        type: "success",
      })
    },
    onError: (cause) => {
      setSelectAllOpen(false)
      toast.add({
        title: "全选失败",
        description: describeError(cause),
        type: "error",
      })
    },
  })

  /** 右键菜单动作：即时动作直接做，批量动作按 500 分批，成功后统一失效列表。 */
  const executeMenuAction = useCallback(
    async (action: AssetMenuAction, ids: string[], asset: AssetDTO) => {
      try {
        switch (action.type) {
          case "preview":
            setPreviewId(asset.id)
            return
          case "detail":
            commitSelection([asset.id], asset.id)
            setInspectorOpen(true)
            return
          case "openExternal": {
            const opened = await openPath(asset.file_path)
            if (!opened) {
              window.open(asset.file_path, "_blank", "noreferrer")
            }
            return
          }
          case "reveal":
            await revealPath(asset.file_path)
            return
          case "openSource":
            window.open(
              asset.source_url || asset.file_path,
              "_blank",
              "noreferrer"
            )
            return
          case "copyPath":
          case "copySource": {
            const text =
              action.type === "copyPath"
                ? asset.file_path
                : asset.source_url || asset.file_path
            await navigator.clipboard.writeText(text)
            toast.add({ title: "已复制", description: text, type: "success" })
            return
          }
          case "addToFolder":
          case "removeFromFolder": {
            const folderId =
              action.type === "removeFromFolder"
                ? virtualFolderId
                : action.folderId
            if (!folderId) {
              return
            }
            let affected = 0
            for (const chunk of chunkIds(ids)) {
              const res =
                action.type === "addToFolder"
                  ? await virtualFoldersApi.addMembers(folderId, chunk)
                  : await virtualFoldersApi.removeMembers(folderId, chunk)
              affected += res.affected
            }
            await queryClient.invalidateQueries({
              queryKey: queryKeys.virtualFolders(),
            })
            await queryClient.invalidateQueries({ queryKey: ["assets"] })
            toast.add({
              title:
                action.type === "addToFolder" ? "已加入虚拟夹" : "已移出虚拟夹",
              description: `${affected} 项`,
              type: "success",
            })
            clearSelection()
            return
          }
          case "attachTag": {
            let affected = 0
            for (const chunk of chunkIds(ids)) {
              const res = await assetsApi.batch({
                action: "add_tags",
                asset_ids: chunk,
                tag_ids: [action.tagId],
              })
              affected += res.affected
            }
            await queryClient.invalidateQueries({ queryKey: ["assets"] })
            toast.add({
              title: "已打标签",
              description: `${affected} 项`,
              type: "success",
            })
            clearSelection()
            return
          }
          case "setStatus": {
            let affected = 0
            for (const chunk of chunkIds(ids)) {
              const res = await assetsApi.batch({
                action: "update",
                asset_ids: chunk,
                usage_status: action.status,
              })
              affected += res.affected
            }
            await queryClient.invalidateQueries({ queryKey: ["assets"] })
            toast.add({
              title: "已更新使用状态",
              description: `${affected} 项`,
              type: "success",
            })
            clearSelection()
            return
          }
          case "setRating": {
            await assetsApi.update(asset.id, { rating: action.rating })
            await queryClient.invalidateQueries({ queryKey: ["assets"] })
            toast.add({
              title: action.rating === 0 ? "已清除评分" : "已评分",
              type: "success",
            })
            return
          }
          case "delete": {
            let affected = 0
            for (const chunk of chunkIds(ids)) {
              const res = await assetsApi.batch({
                action: "delete",
                asset_ids: chunk,
                delete_file: action.deleteFile,
              })
              affected += res.affected
            }
            await queryClient.invalidateQueries({ queryKey: ["assets"] })
            toast.add({
              title: action.deleteFile ? "已删除素材与文件" : "已移到回收站",
              description: `${affected} 项`,
              type: "success",
            })
            clearSelection()
            return
          }
          case "ignoreExt":
            break // 需要二次确认，走 confirmMenuAction。
        }
      } catch (cause) {
        toast.add({
          title: "操作失败",
          description: describeError(cause),
          type: "error",
        })
      }
    },
    [
      setPreviewId,
      commitSelection,
      setInspectorOpen,
      virtualFolderId,
      queryClient,
      clearSelection,
    ]
  )

  /** 需要二次确认的动作：磁盘删除、全局忽略规则。 */
  const [menuConfirm, setMenuConfirm] = useState<
    | { kind: "delete"; ids: string[]; deleteFile: boolean; asset: AssetDTO }
    | { kind: "ignore"; ext: string }
    | null
  >(null)

  const onMenuAction = useCallback(
    (action: AssetMenuAction, ids: string[], asset: AssetDTO) => {
      if (action.type === "delete" && action.deleteFile) {
        setMenuConfirm({ kind: "delete", ids, deleteFile: true, asset })
        return
      }
      if (action.type === "ignoreExt") {
        setMenuConfirm({ kind: "ignore", ext: asset.extension ?? "" })
        return
      }
      void executeMenuAction(action, ids, asset)
    },
    [executeMenuAction]
  )

  const confirmMenuAction = useCallback(async () => {
    const pending = menuConfirm
    setMenuConfirm(null)
    if (!pending) {
      return
    }
    if (pending.kind === "delete") {
      await executeMenuAction(
        { type: "delete", deleteFile: pending.deleteFile },
        pending.ids,
        pending.asset
      )
      return
    }
    if (!pending.ext) {
      return
    }
    try {
      const current = await assetsApi.scanFilter()
      const rule = `*.${pending.ext}`
      const hasRule = current.content
        .split(/\r?\n/)
        .some((line) => line.trim() === rule)
      if (!hasRule) {
        const next = `${current.content.replace(/\s*$/, "")}\n${rule}\n`
        await assetsApi.updateScanFilter(next)
        await queryClient.invalidateQueries({ queryKey: ["assets"] })
        toast.add({
          title: "已加入忽略规则",
          description: rule,
          type: "success",
        })
      } else {
        toast.add({ title: "规则已存在", description: rule, type: "success" })
      }
    } catch (cause) {
      toast.add({
        title: "更新规则失败",
        description: describeError(cause),
        type: "error",
      })
    }
  }, [menuConfirm, executeMenuAction, queryClient])

  /** 把每张卡片包进右键菜单；onAction 稳定引用，避免菜单每次渲染都重建。 */
  const wrapAssetMenu = useCallback(
    (asset: AssetDTO, child: ReactNode) => (
      <AssetContextMenu
        asset={asset}
        selectedIds={selectedIds}
        tags={tags}
        virtualFolders={virtualTree}
        currentVirtualFolderId={virtualFolderId}
        onAction={onMenuAction}
      >
        {child}
      </AssetContextMenu>
    ),
    [selectedIds, tags, virtualTree, virtualFolderId, onMenuAction]
  )

  const title =
    scope === "virtualFolder"
      ? (virtualFolder?.name ?? "虚拟文件夹")
      : scope === "folder"
        ? folderRoot
          ? folderSub
            ? folderSub.split(/[\\/]/).filter(Boolean).slice(-1)[0]
            : folderDisplayName(folderRoot.path)
          : "文件夹"
        : scope === "unclassified"
          ? "未分类"
          : "全部素材"
  /** 空态是否走「筛选无结果」：只看真实筛选条件，不含文件夹范围本身。 */
  const filteredEmpty = !isFilterEmpty(filter)
  /** 语义检索固定按相似度排序，服务端不看 sort/order，所以不给可切换的排序下拉。 */
  const semanticRanked =
    source.kind === "search" && Boolean(source.request.semantic_query)
  const sortValue = `${sort}:${order}`
  const knownSort = SORT_OPTIONS.some((option) => option.value === sortValue)
  const allLoadedSelected =
    assets.length > 0 && selectedIds.size === assets.length
  const hasResults = total > 0 || assets.length > 0
  /** 文件夹页只有子文件夹、没有直接素材时，别提示"去添加监控文件夹"。 */
  const emptyAction =
    childFolders.length > 0 ? (
      <p className="text-xs text-muted-foreground">
        当前文件夹下没有直接素材，可从上方进入子文件夹
      </p>
    ) : (
      <p className="text-xs text-muted-foreground">
        在左侧边栏添加监控文件夹开始扫描
      </p>
    )

  const semantic = filter.semantic
  const engine = filter.engine
  /** 引擎选中的模型没就绪时服务端返 503 MODEL_NOT_READY，要直接说清该装哪个 / 怎么绕。 */
  const modelNotReady =
    semantic &&
    query.error instanceof ApiError &&
    query.error.code === "MODEL_NOT_READY"
  const queryError = query.error ? describeError(query.error) : null
  const errorText =
    queryError && modelNotReady
      ? engine === "text"
        ? `${queryError}。到「设置 → 模型」安装并启用 bge-small-zh-v1.5，或切到「视觉」引擎。`
        : `${queryError}。到「设置 → 模型」安装并启用 Chinese-CLIP，或切到「描述」引擎。`
      : queryError

  const headerStatus =
    scope === "folder" && !folderRoot && !watchRootsQuery.isLoading
      ? "找不到该文件夹（可能已停止监控）"
      : scope === "virtualFolder" &&
          !virtualFolder &&
          !virtualTreeQuery.isLoading
        ? "找不到该虚拟文件夹"
        : query.isLoading
          ? "加载中…"
          : query.error
            ? "查询失败"
            : total > 0
              ? `共 ${total} 个素材`
              : query.isFetching
                ? "查询中…"
                : ""

  return (
    <main className="relative flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex shrink-0 flex-col gap-2.5 px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-[180px] flex-1">
            {breadcrumb.length > 0 ? (
              /* 文件夹 / 虚拟夹：标题本身就是面包屑，逐段可点回上级。 */
              <h1 className="flex flex-wrap items-center gap-1 text-[15px] font-semibold tracking-tight">
                {breadcrumb.map((crumb, index) => {
                  const last = index === breadcrumb.length - 1
                  return (
                    <span
                      key={`${crumb.to}-${index}`}
                      className="flex min-w-0 items-center gap-1"
                    >
                      {index > 0 && (
                        <span
                          aria-hidden
                          className="text-muted-foreground/50"
                        >
                          /
                        </span>
                      )}
                      {last ? (
                        <span className="truncate text-foreground">
                          {crumb.label}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="truncate text-muted-foreground transition-colors hover:text-foreground hover:underline"
                          onClick={() => navigate(crumb.to)}
                        >
                          {crumb.label}
                        </button>
                      )}
                    </span>
                  )
                })}
              </h1>
            ) : (
              <h1 className="truncate text-[15px] font-semibold tracking-tight">
                {title}
              </h1>
            )}
            {headerStatus ? (
              <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                {headerStatus}
              </p>
            ) : null}
          </div>
          <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
            <div
              className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-muted/60 p-0.5"
              role="group"
              aria-label="视图模式"
            >
              <button
                type="button"
                aria-label="网格视图"
                aria-pressed={view === "grid"}
                title="网格视图"
                onClick={() => storeSetView("grid")}
                className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                  view === "grid"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <LayoutGrid className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="列表视图"
                aria-pressed={view === "list"}
                title="列表视图"
                onClick={() => storeSetView("list")}
                className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                  view === "list"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <List className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="自适应视图"
                aria-pressed={view === "justified"}
                title="自适应视图（行高固定，宽度按原图比例）"
                onClick={() => storeSetView("justified")}
                className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                  view === "justified"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Rows3 className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="瀑布流视图"
                aria-pressed={view === "masonry"}
                title="瀑布流视图"
                onClick={() => storeSetView("masonry")}
                className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                  view === "masonry"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Columns3 className="size-3.5" aria-hidden />
              </button>
            </div>
            {hasResults && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={assets.length === 0}
                  onClick={allLoadedSelected ? clearSelection : selectAllLoaded}
                >
                  {allLoadedSelected ? "取消全选" : "全选已加载"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={total === 0 || selectAllResults.isPending}
                  onClick={() => setSelectAllOpen(true)}
                  title="选中当前筛选条件下的全部结果（跨页）"
                >
                  {selectAllResults.isPending
                    ? "选择中…"
                    : `选择全部结果（${total}）`}
                </Button>
              </>
            )}
            {semanticRanked ? (
              <span
                title="语义检索按相似度排序，排序方式对结果无效"
                className="flex h-8 shrink-0 items-center rounded-lg border border-border/70 bg-muted/60 px-2.5 text-xs text-muted-foreground"
              >
                按相似度
              </span>
            ) : (
              <select
                value={sortValue}
                aria-label="排序方式"
                onChange={(event) => changeSort(event.target.value)}
                className="h-8 shrink-0 rounded-lg border border-input bg-card px-2.5 text-xs shadow-sm transition-colors outline-none hover:border-muted-foreground/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
              >
                {!knownSort && <option value={sortValue}>自定义排序</option>}
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </header>

      {/*
        保留上一屏（keepPreviousData）时列表非空，AssetGrid 的错误空态不会出现，
        错误就被“上一批结果”盖住了 —— 换引擎最容易踩这个，所以这里补一条横幅。
        列表为空时由 AssetGrid/AssetList 的空态负责，不重复显示。
      */}
      {queryError && assets.length > 0 && (
        <div className="flex shrink-0 items-start gap-2 border-b border-destructive/40 bg-destructive/5 px-4 py-2 text-[11px] text-destructive">
          <span className="min-w-0 flex-1">{errorText}</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-[11px]"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            重试
          </Button>
        </div>
      )}

      <SubtitleHits
        query={filter.query}
        onPick={(assetId, startMs) => {
          commitSelection([assetId], assetId)
          setSeek({ assetId, ms: startMs, token: Date.now() })
          setInspectorOpen(true)
        }}
      />

      <FilterChips
        filter={filter}
        onChange={updateFilter}
        onClearAll={() => {
          anchorRef.current = null
          setTarget({ kind: "none" })
          resetFilter()
        }}
      />

      {/*
        文件夹页上方固定一条子文件夹卡片区：点卡片下钻，下方列表只显示当前层
        直接素材（不再有「含子文件夹」递归开关）。搜索/筛选生效时隐藏，
        避免卡片和筛选结果混在一起。
      */}
      {childFolders.length > 0 && !filteredEmpty && (
        <div className="flex shrink-0 flex-wrap gap-2 border-b border-border/50 px-5 pb-3">
          {childFolders.map((folder) => (
            <button
              key={folder.key}
              type="button"
              onClick={() => navigate(folder.to)}
              title={folder.name}
              className="group flex w-[172px] items-center gap-2 rounded-lg border border-border/70 bg-card px-3 py-2 text-left shadow-sm transition-colors hover:border-muted-foreground/30 hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 focus-visible:outline-none"
            >
              <Folder
                className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium">
                  {folder.name}
                </span>
                <span className="block text-[10px] text-muted-foreground">
                  {folder.count} 项
                </span>
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1">
        {view === "list" ? (
          <AssetList
            assets={assets}
            total={total}
            isLoading={query.isLoading}
            isFetchingNextPage={query.isFetchingNextPage}
            hasNextPage={Boolean(query.hasNextPage)}
            onLoadMore={() => void query.fetchNextPage()}
            onRetry={() => void query.refetch()}
            error={errorText}
            baseUrl={baseUrl}
            selectedIds={selectedIds}
            onSelect={handleSelect}
            onToggle={handleToggle}
            onOpen={setPreviewId}
            emptyAction={emptyAction}
            filtered={filteredEmpty}
            onClearFilter={resetFilter}
          />
        ) : view === "justified" || view === "masonry" ? (
          // 两种流体视图复用同一个组件实例，仅 mode 变化：切视图时不卸载重建，
          // 已解码的图片、滚动位置都保留，避免闪图标与首帧空布局抖动。
          <AssetFluidGrid
            mode={view}
            assets={assets}
            total={total}
            isLoading={query.isLoading}
            isFetchingNextPage={query.isFetchingNextPage}
            hasNextPage={Boolean(query.hasNextPage)}
            onLoadMore={() => void query.fetchNextPage()}
            baseUrl={baseUrl}
            selectedIds={selectedIds}
            activeId={detailId}
            wrapAssetMenu={wrapAssetMenu}
            onMarqueeSelect={handleMarqueeSelect}
            onClearSelection={clearSelection}
            onSelect={handleSelect}
            onOpen={setPreviewId}
            emptyAction={emptyAction}
            filtered={filteredEmpty}
            onClearFilter={resetFilter}
          />
        ) : (
          <AssetGrid
            assets={assets}
            total={total}
            isLoading={query.isLoading}
            isFetchingNextPage={query.isFetchingNextPage}
            hasNextPage={Boolean(query.hasNextPage)}
            onLoadMore={() => void query.fetchNextPage()}
            onRetry={() => void query.refetch()}
            error={errorText}
            baseUrl={baseUrl}
            selectedIds={selectedIds}
            activeId={detailId}
            wrapAssetMenu={wrapAssetMenu}
            onMarqueeSelect={handleMarqueeSelect}
            onClearSelection={clearSelection}
            onSelect={handleSelect}
            onOpen={setPreviewId}
            emptyAction={emptyAction}
            filtered={filteredEmpty}
            onClearFilter={resetFilter}
          />
        )}
      </div>

      {selectedIds.size > 0 && (
        <SelectionBar
          selectedIds={[...selectedIds]}
          tags={tags}
          virtualFolders={virtualTree}
          currentVirtualFolderId={virtualFolderId}
          onClear={clearSelection}
          onDone={clearSelection}
        />
      )}

      <Dialog open={selectAllOpen} onOpenChange={setSelectAllOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>选择全部结果？</DialogTitle>
            <DialogDescription>
              将选择当前条件下的 {total} 项（跨页）；批量操作会按 500
              条分批执行。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelectAllOpen(false)}
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={selectAllResults.isPending}
              onClick={() => selectAllResults.mutate()}
            >
              选择全部
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={menuConfirm !== null}
        onOpenChange={(open) => !open && setMenuConfirm(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {menuConfirm?.kind === "ignore"
                ? `忽略所有 *.${menuConfirm.ext} 文件？`
                : menuConfirm?.deleteFile
                  ? `从磁盘删除 ${menuConfirm.ids.length} 项？`
                  : `删除 ${menuConfirm?.ids.length ?? 0} 项？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {menuConfirm?.kind === "ignore"
                ? "会把这条规则加入全局扫描过滤，之后扫描时所有目录里的此类文件都跳过（已入库的不受影响）。可在「设置 → 导入过滤」里撤销。"
                : menuConfirm?.deleteFile
                  ? "会同时删除磁盘上的源文件，不可恢复。请确认这些文件不再需要。"
                  : "默认只从库里移除，磁盘文件保留（可在回收站还原）。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setMenuConfirm(null)}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              variant={
                menuConfirm?.kind === "delete" && menuConfirm.deleteFile
                  ? "destructive"
                  : "default"
              }
              onClick={() => void confirmMenuAction()}
            >
              确认
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/*
        预览是主区上的一层覆盖，不是替换：网格保持在下面继续挂载，
        关掉预览后滚动位置、虚拟滚动窗口都还在。
      */}
      {baseUrl && previewIndex >= 0 && (
        <div className="absolute inset-0 z-20">
          <PreviewHost
            assets={previewAssets}
            index={previewIndex}
            onIndexChange={(next) => setPreviewId(assets[next]?.id ?? null)}
            onClose={() => setPreviewId(null)}
            onOpenExternal={(preview) => {
              const found = assetsRef.current.find(
                (item) => item.id === preview.id
              )
              if (!found) {
                return
              }
              // 链接素材没有本地文件，直接开原页。
              if ((found.kind ?? "file") === "link") {
                window.open(found.file_path, "_blank", "noreferrer")
                return
              }
              void openPath(found.file_path).then((opened) => {
                if (!opened) {
                  window.open(preview.url, "_blank", "noreferrer")
                }
              })
            }}
          />
        </div>
      )}
    </main>
  )
}
