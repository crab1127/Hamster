import {
  Grid2X2,
  Languages,
  List,
  Monitor,
  Moon,
  Rows3,
  Sun,
  WrapText,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";
import { useLocale, useTranslation } from "@hdm/i18n/react";
import { LOCALES, LOCALE_NAMES, type Locale } from "@hdm/i18n";
import { useTheme, MODES, type ThemeMode } from "@/theme/theme";
import { changeAppLocale } from "@/i18n";
import { writeLocalPreference } from "@/lib/localPreferences";
import { useAssetsSearchStore } from "@assets/_/search/assetsSearchStore";
import {
  SORT_OPTIONS,
  type LibraryViewMode,
} from "@assets/_/search/filters";
import { settingValue, type SettingKey } from "./defaults";
import { useSettings, useUpdateSettings } from "./useSettings";

const THEME_ICONS: Record<ThemeMode, LucideIcon> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
};

const VIEW_ICONS: Record<LibraryViewMode, LucideIcon> = {
  grid: Grid2X2,
  list: List,
  justified: WrapText,
  masonry: Rows3,
};

/** 排序预设 value → i18n key；未知预设回退为 `SORT_OPTIONS` 自带的 label。 */
const SORT_LABEL_KEYS: Record<string, string> = {
  "created_at:desc": "settings.appearance.sorts.newest",
  "created_at:asc": "settings.appearance.sorts.oldest",
  "file_name:asc": "settings.appearance.sorts.nameAsc",
  "file_size:desc": "settings.appearance.sorts.sizeDesc",
  "duration_ms:desc": "settings.appearance.sorts.durationDesc",
};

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
  options: ReadonlyArray<{ value: T; label: string; hint?: string; icon: LucideIcon }>;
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
              {option.hint && (
                <span className="text-[10px] leading-4 text-muted-foreground">{option.hint}</span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

/**
 * 设置页「外观」：语言、主题、素材页默认视图与排序。
 *
 * 主题与侧栏按钮共用 `useTheme().setMode`（内部同时写 localStorage 与服务端）；
 * 语言走 `changeAppLocale`（同样双写，并同步 `<html lang>`）；
 * 视图/排序除写服务端外还落一份到 localStorage——素材页 URL 解析是纯函数，
 * 必须在同一帧拿到默认值，且 keepAlive 下 store 不会重建，所以这里显式同步。
 */
export function AppearanceSettings() {
  const { t } = useTranslation("app");
  const { mode, setMode } = useTheme();
  const locale = useLocale();
  const settingsQuery = useSettings();
  const update = useUpdateSettings();
  const values = settingsQuery.data?.values;

  const rawView = settingValue(values, VIEW_KEY);
  const currentView: LibraryViewMode = (Object.keys(VIEW_ICONS) as LibraryViewMode[]).includes(
    rawView as LibraryViewMode,
  )
    ? (rawView as LibraryViewMode)
    : "grid";
  const currentSort = settingValue(values, SORT_KEY);

  const themeOptions = (Object.keys(THEME_ICONS) as ThemeMode[]).map((value) => ({
    value,
    label: t(`settings.appearance.themes.${value}.label`),
    hint: t(`settings.appearance.themes.${value}.hint`),
    icon: THEME_ICONS[value],
  }));

  const viewOptions = (Object.keys(VIEW_ICONS) as LibraryViewMode[]).map((value) => ({
    value,
    label: t(`settings.appearance.views.${value}.label`),
    hint: t(`settings.appearance.views.${value}.hint`),
    icon: VIEW_ICONS[value],
  }));

  const localeOptions = LOCALES.map((value) => ({
    value,
    label: LOCALE_NAMES[value],
    icon: Languages,
  }));

  const pickLocale = (next: Locale) => {
    if (next === locale) return;
    void changeAppLocale(next);
  };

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
        label={t("settings.appearance.languageLabel")}
        hint={t("settings.appearance.languageHint")}
        value={locale}
        options={localeOptions}
        onPick={pickLocale}
        busy={false}
      />

      <div className="border-t border-border/70 pt-5">
        <OptionGrid
          label={t("settings.appearance.themeLabel")}
          hint={t("settings.appearance.themeHint")}
          value={mode}
          options={themeOptions}
          onPick={pickTheme}
          busy={false}
        />
      </div>

      <div className="border-t border-border/70 pt-5">
        <OptionGrid
          label={t("settings.appearance.viewLabel")}
          hint={t("settings.appearance.viewHint")}
          value={currentView}
          options={viewOptions}
          onPick={pickView}
          busy={update.isPending}
        />
      </div>

      <div className="border-t border-border/70 pt-5 space-y-2.5">
        <div>
          <p className="text-xs font-medium text-foreground">
            {t("settings.appearance.sortLabel")}
          </p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {t("settings.appearance.sortHint")}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">
          {SORT_OPTIONS.map((option) => {
            const selected = option.value === currentSort;
            const labelKey = SORT_LABEL_KEYS[option.value];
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
                {labelKey ? t(labelKey) : option.label}
              </button>
            );
          })}
        </div>
      </div>

      {settingsQuery.isError && (
        <p className="text-[11px] text-destructive">
          {t("settings.appearance.loadError")}
        </p>
      )}
    </div>
  );
}

export default AppearanceSettings;
