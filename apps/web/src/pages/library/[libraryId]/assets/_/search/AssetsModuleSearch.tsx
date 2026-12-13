import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTags } from "@assets/_/hooks";
import { useAssetsUiStore } from "@assets/_/selectionStore";
import { useAssetsPaths, useRouteLibraryId } from "@assets/_paths";
import {
  SearchBar,
  filterPatchForMode,
  modeFromFilter,
  type SearchMode,
} from "./SearchBar";
import { SearchPresets } from "./SearchPresets";
import { FilterPanel } from "./FilterPanel";
import { useAssetsSearchStore } from "./assetsSearchStore";
import { isFilterEmpty, urlStateToParams, type LibraryFilter } from "./filters";

function isTagsPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "").includes("/assets/tags");
}

/**
 * 素材模块顶栏全局搜索：各菜单共用同一套 store。
 * 标签管理页不落地筛选结果；一旦发起搜索/筛选，跳到「全部素材」。
 */
export function AssetsModuleSearch() {
  const location = useLocation();
  const navigate = useNavigate();
  const paths = useAssetsPaths();
  const libraryId = useRouteLibraryId();
  const tagsQuery = useTags();
  const tags = tagsQuery.data ?? [];
  const clearTarget = useAssetsUiStore((state) => state.clearTarget);

  const filter = useAssetsSearchStore((state) => state.filter);
  const sort = useAssetsSearchStore((state) => state.sort);
  const order = useAssetsSearchStore((state) => state.order);
  const keywordField = useAssetsSearchStore((state) => state.keywordField);
  const updateFilter = useAssetsSearchStore((state) => state.updateFilter);
  const resetFilter = useAssetsSearchStore((state) => state.resetFilter);
  const setKeywordField = useAssetsSearchStore((state) => state.setKeywordField);
  const applyPreset = useAssetsSearchStore((state) => state.applyPreset);
  const toUrlState = useAssetsSearchStore((state) => state.toUrlState);

  /** 标签页有有效搜索条件时，跳到全部素材并把条件写进 URL。 */
  const leaveTagsIfSearching = useCallback(
    (nextFilter?: LibraryFilter) => {
      if (!isTagsPath(location.pathname)) return;
      const snapshot = nextFilter ?? useAssetsSearchStore.getState().filter;
      if (isFilterEmpty(snapshot)) return;
      const params = urlStateToParams(toUrlState());
      const search = params.toString();
      void navigate({
        pathname: paths.root,
        search: search ? `?${search}` : "",
      });
    },
    [location.pathname, navigate, paths.root, toUrlState],
  );

  const patchFilter = useCallback(
    (patch: Partial<LibraryFilter>) => {
      clearTarget();
      updateFilter(patch);
      leaveTagsIfSearching(useAssetsSearchStore.getState().filter);
    },
    [clearTarget, leaveTagsIfSearching, updateFilter],
  );

  const handleModeChange = useCallback(
    (mode: SearchMode) => {
      if (mode.type === "keyword") {
        setKeywordField(mode.field);
      }
      clearTarget();
      updateFilter(filterPatchForMode(mode));
      leaveTagsIfSearching(useAssetsSearchStore.getState().filter);
    },
    [clearTarget, leaveTagsIfSearching, setKeywordField, updateFilter],
  );

  return (
    <SearchBar
      value={filter.query}
      onChange={(value) => patchFilter({ query: value, similarTo: "" })}
      mode={modeFromFilter(filter, keywordField)}
      onModeChange={handleModeChange}
      className="w-full max-w-2xl"
      trailing={
        <>
          <SearchPresets
            libraryId={libraryId}
            filter={filter}
            sort={sort}
            order={order}
            onApply={(preset) => {
              clearTarget();
              applyPreset(preset);
              leaveTagsIfSearching(useAssetsSearchStore.getState().filter);
            }}
          />
          <FilterPanel
            filter={filter}
            onChange={patchFilter}
            onReset={() => {
              clearTarget();
              resetFilter();
            }}
            tags={tags}
            tagsLoading={tagsQuery.isLoading}
            trigger="icon"
          />
        </>
      }
    />
  );
}
