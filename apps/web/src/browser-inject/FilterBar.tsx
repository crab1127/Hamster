import { translate } from "@/i18n";
import {
  DEFAULT_FILTER,
  TINY_EDGE,
  filterIsDirty,
  type MediaFilter,
  type OrientationFilter,
  type ResolutionFilter,
  type SizeFilter,
  type SniffKind,
  type SortKey,
} from "./types";

const KIND_TABS: { value: SniffKind | "all"; label: string }[] = [
  { value: "all", label: translate("全部") },
  { value: "img", label: translate("图片") },
  { value: "video", label: translate("视频") },
  { value: "audio", label: translate("音频") },
];

const RESOLUTION_OPTIONS: { value: ResolutionFilter; label: string }[] = [
  { value: "all", label: translate("不限") },
  { value: "720", label: "≥ 720p" },
  { value: "1080", label: "≥ 1080p" },
  { value: "2k", label: "≥ 2K" },
  { value: "custom", label: translate("自定义…") },
];

const SIZE_OPTIONS: { value: SizeFilter; label: string }[] = [
  { value: "all", label: translate("不限") },
  { value: "small", label: "< 100 KB" },
  { value: "medium", label: "100 KB–1 MB" },
  { value: "large", label: "1–10 MB" },
  { value: "xl", label: "> 10 MB" },
  { value: "custom", label: translate("自定义…") },
];

const ORIENTATION_OPTIONS: { value: OrientationFilter; label: string }[] = [
  { value: "all", label: translate("不限") },
  { value: "landscape", label: translate("横图") },
  { value: "portrait", label: translate("竖图") },
  { value: "square", label: translate("方图") },
];

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "default", label: translate("发现顺序") },
  { value: "size", label: translate("按大小") },
  { value: "dimensions", label: translate("按尺寸") },
];

interface FilterBarProps {
  filter: MediaFilter;
  onChange: (next: MediaFilter) => void;
  sort: SortKey;
  onSortChange: (next: SortKey) => void;
  counts: Record<SniffKind | "all", number>;
  tinyCount: number;
  shown: number;
  selectedCount: number;
  allVisibleSelected: boolean;
  batchBusy: boolean;
  drawerOpen: boolean;
  onDrawerOpenChange: (open: boolean) => void;
  onSelectAll: (checked: boolean) => void;
  onClearSelection: () => void;
  onImportSelected: () => void;
}

export function FilterBar({
  filter,
  onChange,
  sort,
  onSortChange,
  counts,
  tinyCount,
  shown,
  selectedCount,
  allVisibleSelected,
  batchBusy,
  drawerOpen,
  onDrawerOpenChange,
  onSelectAll,
  onClearSelection,
  onImportSelected,
}: FilterBarProps) {
  const patch = (part: Partial<MediaFilter>) => onChange({ ...filter, ...part });
  const dirty = filterIsDirty(filter, sort);

  return (
    <div className="chrome-sniff">
      <div className="kind-row">
        {KIND_TABS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className={filter.kind === opt.value ? "active" : undefined}
            onClick={() => patch({ kind: opt.value })}
            aria-pressed={filter.kind === opt.value}
          >
            {opt.label}
            <span className="count">{counts[opt.value]}</span>
          </button>
        ))}
      </div>

      <div className="action-row">
        <button
          type="button"
          className={`filter-trigger${dirty ? " dirty" : ""}${drawerOpen ? " open" : ""}`}
          onClick={() => onDrawerOpenChange(!drawerOpen)}
          aria-expanded={drawerOpen}
        >
          {" "}{translate("筛选")}{dirty ? " ·" : ""}
        </button>
        <button
          type="button"
          className="btn-ghost"
          onClick={() => onSelectAll(!allVisibleSelected)}
          disabled={shown === 0}
        >
          {allVisibleSelected ? translate("取消全选") : translate("全选当前")}
        </button>
        {selectedCount > 0 && (
          <button type="button" className="btn-ghost" onClick={onClearSelection}>
            {" "}{translate("清除")}{" "}</button>
        )}
        <span className="sel-count">
          {" "}{translate("已选")}{" "}{selectedCount}
          <span className="muted"> {" "}{translate("· 显示")}{" "}{shown}</span>
        </span>
        <button
          type="button"
          className="btn ingest-btn"
          disabled={selectedCount === 0 || batchBusy}
          onClick={onImportSelected}
        >
          {batchBusy
            ? translate("入库中…")
            : selectedCount > 0
              ? translate("入库 {{p0}}", { p0: selectedCount })
              : translate("入库")}
        </button>
      </div>

      {drawerOpen && (
        <div className="filter-drawer" role="dialog" aria-label={translate("筛选条件")}>
          <div className="drawer-grid">
            <label className="drawer-field">
              <span>{translate("分辨率")}</span>
              <select
                value={filter.resolution}
                onChange={(e) =>
                  patch({ resolution: e.target.value as ResolutionFilter })
                }
              >
                {RESOLUTION_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>

            {filter.resolution === "custom" && (
              <label className="drawer-field">
                <span>{translate("短边 ≥")}</span>
                <div className="inline-num">
                  <input
                    type="number"
                    min={16}
                    max={8192}
                    step={16}
                    value={filter.minEdge}
                    onChange={(e) =>
                      patch({
                        minEdge: Number.parseInt(e.target.value, 10) || 0,
                      })
                    }
                  />
                  <span>px</span>
                </div>
              </label>
            )}

            <label className="drawer-field">
              <span>{translate("大小")}</span>
              <select
                value={filter.size}
                onChange={(e) => patch({ size: e.target.value as SizeFilter })}
              >
                {SIZE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>

            {filter.size === "custom" && (
              <label className="drawer-field">
                <span>{translate("大小 ≥")}</span>
                <div className="inline-num">
                  <input
                    type="number"
                    min={0}
                    step={64}
                    value={Math.round(filter.minSize / 1024)}
                    onChange={(e) =>
                      patch({
                        minSize:
                          (Number.parseInt(e.target.value, 10) || 0) * 1024,
                      })
                    }
                  />
                  <span>KB</span>
                </div>
              </label>
            )}

            <label className="drawer-field">
              <span>{translate("方向")}</span>
              <select
                value={filter.orientation}
                onChange={(e) =>
                  patch({ orientation: e.target.value as OrientationFilter })
                }
              >
                {ORIENTATION_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="drawer-field">
              <span>{translate("排序")}</span>
              <select
                value={sort}
                onChange={(e) => onSortChange(e.target.value as SortKey)}
              >
                {SORT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="drawer-check">
            <input
              type="checkbox"
              checked={filter.hideTiny}
              onChange={(e) => patch({ hideTiny: e.target.checked })}
            />
            {" "}{translate("隐藏小图（短边 &lt;")}{" "}{TINY_EDGE}px
            {tinyCount > 0 ? translate("，{{p0}} 个", { p0: tinyCount }) : ""}）
          </label>

          <div className="drawer-actions">
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                onChange({ ...DEFAULT_FILTER, kind: filter.kind });
                onSortChange("default");
              }}
            >
              {" "}{translate("清除条件")}{" "}</button>
            <button
              type="button"
              className="btn"
              onClick={() => onDrawerOpenChange(false)}
            >
              {" "}{translate("完成")}{" "}</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function FilterEmpty({ onClear }: { onClear: () => void }) {
  return (
    <div className="empty">
      <div className="title">{translate("当前筛选下没有素材")}</div>
      <p className="desc">
        {" "}{translate("尺寸 / 大小未知的条目不会被筛掉；空列表通常意味着阈值定得太高。")}{" "}</p>
      <button type="button" className="btn btn-outline" onClick={onClear}>
        {" "}{translate("清除筛选")}{" "}</button>
    </div>
  );
}
