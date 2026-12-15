import {
  Grid2X2,
  List,
  Monitor,
  Moon,
  Rows3,
  Sun,
  WrapText,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";
import { useTheme, MODES, type ThemeMode } from "@/theme/theme";
import { writeLocalPreference } from "@/lib/localPreferences";
import { useAssetsSearchStore } from "@assets/_/search/assetsSearchStore";
import {
  SORT_OPTIONS,
  type LibraryViewMode,
} from "@assets/_/search/filters";
import { settingValue, type SettingKey } from "./defaults";
import { useSettings, useUpdateSettings } from "./useSettings";

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
  hint: string;
  icon: LucideIcon;
}> = [
  { value: "system", label: "跟随系统", hint: "随系统明暗自动切换", icon: Monitor },
  { value: "light", label: "浅色", hint: "固定使用浅色主题", icon: Sun },
  { value: "dark", label: "深色", hint: "固定使用深色主题", icon: Moon },
];

const VIEW_OPTIONS: ReadonlyArray<{
  value: LibraryViewMode;
  label: string;
  hint: string;
  icon: LucideIcon;
}> = [
  { value: "grid", label: "网格", hint: "等宽卡片整齐排列", icon: Grid2X2 },
  { value: "list", label: "列表", hint: "一行一条，信息更密", icon: List },
  { value: "justified", label: "自适应行", hint: "行高浮动、宽度铺满", icon: WrapText },
  { value: "masonry", label: "瀑布流", hint: "高度不一、错落排列", icon: Rows3 },
];

const VIEW_KEY: SettingKey = "ui.assets_default_view";
const SORT_KEY: SettingKey = "ui.assets_default_sort";

/** 一组单选卡片：选中态由当前值派生，没有额外 state。 */
function OptionGrid<T extends string>({
  label,
  hint,
  value,
  options,
  onPick,
  busy,
}: {
  label: string;
  hint?: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; hint: string; icon: LucideIcon }>;
  onPick: (value: T) => void;
  busy: boolean;
}) {
  return (
    <section className="space-y-2.5">
      <div>
        <p className="text-xs font-medium text-foreground">{label}</p>
        {hint && <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{hint}</p>}
      </div>
      <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
        {options.map((option) => {
          const Icon = option.icon;
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              disabled={busy}
              aria-pressed={selected}
              onClick={() => onPick(option.value)}
              className={cn(
                "flex flex-col items-start gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:opacity-60",
                selected
                  ? "border-primary/60 bg-primary/10 text-primary"
                  : "border-border/70 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground",
              )}
            >
              <span className="flex items-center gap-2 text-xs font-medium">
                <Icon className="size-4 shrink-0" aria-hidden />
                {option.label}
              </span>
              <span className="text-[10px] leading-4 text-muted-foreground">{option.hint}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/**
 * 设置页「外观」：主题、素材页默认视图与排序。
 *
 * 主题与侧栏按钮共用 `useTheme().setMode`（内部同时写 localStorage 与服务端）；
 * 视图/排序除写服务端外还落一份到 localStorage——素材页 URL 解析是纯函数，
 * 必须在同一帧拿到默认值，且 keepAlive 下 store 不会重建，所以这里显式同步。
 */
export function AppearanceSettings() {
  const { mode, setMode } = useTheme();
  const settingsQuery = useSettings();
  const update = useUpdateSettings();
  const values = settingsQuery.data?.values;

  const rawView = settingValue(values, VIEW_KEY);
  const currentView = VIEW_OPTIONS.find((option) => option.value === rawView)?.value ?? "grid";
  const currentSort = settingValue(values, SORT_KEY);

  const pickTheme = (next: ThemeMode) => {
    if (MODES.includes(next)) setMode(next);
  };

  const pickView = (next: LibraryViewMode) => {
    writeLocalPreference("ui.assets_default_view", next);
    useAssetsSearchStore.getState().setView(next);
    update.mutate({ [VIEW_KEY]: next });
  };

  const pickSort = (next: string) => {
    const preset = SORT_OPTIONS.find((option) => option.value === next);
    if (!preset) return;
    writeLocalPreference("ui.assets_default_sort", next);
    useAssetsSearchStore.getState().setSort(preset.sort, preset.order);
    update.mutate({ [SORT_KEY]: next });
  };

  return (
    <div className="space-y-6 px-5 py-5">
      <OptionGrid
        label="主题"
        hint="两档固定明暗，或跟随系统。侧栏底部的主题按钮与这里效果一致。"
        value={mode}
        options={THEME_OPTIONS}
        onPick={pickTheme}
        busy={false}
      />

      <div className="border-t border-border/70 pt-5">
        <OptionGrid
          label="素材页默认视图"
          hint="只在链接没有指定 view 参数时生效；手动切换视图后仍以本次选择为准。"
          value={currentView}
          options={VIEW_OPTIONS}
          onPick={pickView}
          busy={update.isPending}
        />
      </div>

      <div className="border-t border-border/70 pt-5 space-y-2.5">
        <div>
          <p className="text-xs font-medium text-foreground">素材页默认排序</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            新打开素材库时的排序方式。手动改过排序后，本次选择记录在链接里，不受此偏好影响。
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">
          {SORT_OPTIONS.map((option) => {
            const selected = option.value === currentSort;
            return (
              <button
                key={option.value}
                type="button"
                disabled={update.isPending}
                aria-pressed={selected}
                onClick={() => pickSort(option.value)}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left text-xs transition-colors disabled:opacity-60",
                  selected
                    ? "border-primary/60 bg-primary/10 font-medium text-primary"
                    : "border-border/70 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {settingsQuery.isError && (
        <p className="text-[11px] text-destructive">读取偏好失败，当前显示的是内置默认值。</p>
      )}
    </div>
  );
}

export default AppearanceSettings;
