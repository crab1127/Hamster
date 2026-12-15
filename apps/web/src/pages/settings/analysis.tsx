import { useEffect, useRef, useState } from "react";
import { Check, Cpu, Info } from "lucide-react";
import { useTranslation } from "@hdm/i18n/react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { cn } from "cn";
import type { SettingKey } from "./defaults";
import { SETTINGS_DEFAULTS, settingBool, settingNumber, settingValue } from "./defaults";
import { useSettings, useUpdateSettings } from "./useSettings";

/**
 * 一组闸门布局：key、标签、说明、可调范围。
 * 与后端 `settings_api.rs` 的 UInt 约束 / `analysis.rs` 的 limit_range() 一致。
 */
const LIMITS: Array<{
  key: SettingKey;
  label: string;
  hint: string;
  min: number;
  max: number;
}> = [
  { key: "analysis.max_total", label: "limits.total.label", hint: "limits.total.hint", min: 1, max: 64 },
  { key: "analysis.max_image", label: "limits.image.label", hint: "limits.image.hint", min: 1, max: 64 },
  { key: "analysis.max_video", label: "limits.video.label", hint: "limits.video.hint", min: 1, max: 16 },
  { key: "analysis.max_hash", label: "limits.hash.label", hint: "limits.hash.hint", min: 1, max: 32 },
  { key: "analysis.max_embed", label: "limits.embed.label", hint: "limits.embed.hint", min: 1, max: 8 },
  { key: "analysis.max_text", label: "limits.text.label", hint: "limits.text.hint", min: 1, max: 16 },
  { key: "analysis.max_asr", label: "limits.asr.label", hint: "limits.asr.hint", min: 1, max: 8 },
];

const TOGGLES: Array<{ key: SettingKey; label: string; hint: string }> = [
  {
    key: "analysis.thumbnail_enabled",
    label: "toggles.thumbnail.label",
    hint: "toggles.thumbnail.hint",
  },
  {
    key: "analysis.color_enabled",
    label: "toggles.color.label",
    hint: "toggles.color.hint",
  },
  {
    key: "analysis.embed_enabled",
    label: "toggles.embed.label",
    hint: "toggles.embed.hint",
  },
  {
    key: "analysis.asr_enabled",
    label: "toggles.asr.label",
    hint: "toggles.asr.hint",
  },
];

/**
 * whisper 可显式指定的语言。值域与后端 `settings_api.rs` 的 `ASR_LANGUAGES` 一致。
 *
 * `auto` 之外都是常用语种：显式指定能避免短音频、中英混说、带 BGM 的素材
 * 被自动检测判错语种（判错会把整段字幕转成无意义的同音字）。
 */
const ASR_LANGUAGES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "auto", label: "asrLanguages.auto" },
  { value: "zh", label: "asrLanguages.zh" },
  { value: "yue", label: "asrLanguages.yue" },
  { value: "en", label: "asrLanguages.en" },
  { value: "ja", label: "asrLanguages.ja" },
  { value: "ko", label: "asrLanguages.ko" },
  { value: "fr", label: "asrLanguages.fr" },
  { value: "de", label: "asrLanguages.de" },
  { value: "es", label: "asrLanguages.es" },
  { value: "ru", label: "asrLanguages.ru" },
];

/**
 * 设置页「后台分析」：功能开关 + 并发闸门 + 转写偏好。
 *
 * 两者都是全局设置，写服务端后**热更新到运行中的 worker**，无需重启：
 * - 开关：worker 取任务时读，被关掉的类型保持 pending，重开后自动继续，不丢任务；
 * - 并发：用 semaphore 调整，正在跑的任务不打断，调低后等其自然收敛。
 * 完整哈希是去重必需，恒开，没有开关。
 */
export function AnalysisSettings() {
  const { t } = useTranslation("settings");
  const settings = useSettings();
  const update = useUpdateSettings();
  const values = settings.data?.values;

  // 闸门草稿：初值直接取本地默认镜像，避免服务端还没回来时是空对象。
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(LIMITS.map((item) => [item.key, SETTINGS_DEFAULTS[item.key]])),
  );
  // 用户正在编辑时不要被服务端值覆盖：同页任何其它保存（开关、转写）
  // 都会刷新 settings 查询，无脑同步会把没提交的数字冲掉。
  const editingRef = useRef(false);
  useEffect(() => {
    if (!values || editingRef.current) {
      return;
    }
    setDraft(
      Object.fromEntries(
        LIMITS.map((item) => [item.key, String(settingNumber(values, item.key))]),
      ),
    );
  }, [values]);

  const editDraft = (key: string, value: string) => {
    editingRef.current = true;
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  /** 放弃草稿并重新跟随服务端值。 */
  const resetDraft = () => {
    editingRef.current = false;
    setDraft(
      Object.fromEntries(
        LIMITS.map((item) => [item.key, String(settingNumber(values, item.key))]),
      ),
    );
  };

  const toggle = (key: SettingKey, next: boolean) => {
    update.mutate({ [key]: String(next) });
  };

  const dirty =
    Object.keys(draft).length === LIMITS.length &&
    LIMITS.some((item) => settingNumber(values, item.key) !== Number(draft[item.key]));

  const applyLimits = () => {
    const payload: Record<string, string> = {};
    const next: Record<string, string> = {};
    for (const item of LIMITS) {
      const raw = Number(draft[item.key]);
      const clamped = Math.min(item.max, Math.max(item.min, Number.isFinite(raw) ? raw : item.min));
      payload[item.key] = String(clamped);
      next[item.key] = String(clamped);
    }
    setDraft(next);
    editingRef.current = false;
    update.mutate(payload, {
      onSuccess: () =>
        toast.add({
          title: t("analysis.toasts.concurrencySaved"),
          description: t("analysis.toasts.concurrencySavedDesc"),
          type: "success",
        }),
    });
  };

  // 转写偏好：语言与线程一起提交。两者都是每次转写现读，保存后对下一个任务生效。
  const serverLang = settingValue(values, "asr.language");
  const serverThreads = settingValue(values, "asr.threads");
  const [langDraft, setLangDraft] = useState<string | null>(null);
  const [threadsDraft, setThreadsDraft] = useState<string | null>(null);
  const lang = langDraft ?? serverLang;
  const threads = threadsDraft ?? serverThreads;
  const asrDirty =
    (langDraft !== null && langDraft !== serverLang) ||
    (threadsDraft !== null && threadsDraft.trim() !== serverThreads);

  const saveAsr = () => {
    const trimmed = threads.trim();
    const count = Number(trimmed);
    if (!/^\d+$/.test(trimmed) || !Number.isInteger(count) || count < 1 || count > 16) {
      toast.add({
        title: t("analysis.toasts.invalidThreads"),
        description: t("analysis.toasts.invalidThreadsDesc"),
        type: "error",
      });
      return;
    }
    update.mutate(
      { "asr.language": lang, "asr.threads": String(count) },
      {
        onSuccess: () => {
          setLangDraft(null);
          setThreadsDraft(null);
          toast.add({
            title: t("analysis.toasts.asrSaved"),
            description: t("analysis.toasts.asrSavedDesc"),
            type: "success",
          });
        },
      },
    );
  };

  return (
    <div className="space-y-6 px-5 py-5">
      <section className="space-y-2.5">
        <div>
          <p className="text-xs font-medium text-foreground">{t("analysis.togglesTitle")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {t("analysis.togglesDesc")}
          </p>
        </div>
        <ul className="space-y-2">
          {TOGGLES.map((item) => {
            const on = settingBool(values, item.key);
            const label = t(`analysis.${item.label}`);
            const hint = t(`analysis.${item.hint}`);
            return (
              <li
                key={item.key}
                className="flex items-center gap-3 rounded-xl border border-border/70 bg-card px-3.5 py-2.5 shadow-sm"
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={label}
                  disabled={update.isPending}
                  onClick={() => toggle(item.key, !on)}
                  className={cn(
                    "flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors disabled:opacity-60",
                    on ? "justify-end bg-primary" : "justify-start bg-muted-foreground/30",
                  )}
                >
                  <span className="flex size-4 items-center justify-center rounded-full bg-background text-primary shadow-sm">
                    {on && <Check className="size-2.5" aria-hidden />}
                  </span>
                </button>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-foreground">{label}</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{hint}</p>
                </div>
                <span className={cn("shrink-0 text-[10px]", on ? "text-primary" : "text-muted-foreground")}>
                  {on ? t("analysis.enabled") : t("analysis.disabled")}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="space-y-3 border-t border-border/70 pt-5">
        <div>
          <p className="text-xs font-medium text-foreground">{t("analysis.limitsTitle")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {t("analysis.limitsDesc")}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {LIMITS.map((item) => (
            <label
              key={item.key}
              className="block rounded-xl border border-border/70 bg-card px-3 py-2.5 shadow-sm"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  {t(`analysis.${item.label}`)}
                </span>
                <input
                  type="number"
                  min={item.min}
                  max={item.max}
                  value={draft[item.key] ?? settingNumber(values, item.key)}
                  onChange={(event) => editDraft(item.key, event.target.value)}
                  className="h-7 w-16 rounded-md border border-input bg-background px-2 text-right text-xs tabular-nums outline-none focus-visible:border-ring"
                />
              </div>
              <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
                {t(`analysis.${item.hint}`)}
              </p>
              <p className="mt-0.5 text-[10px] text-muted-foreground/70">
                {t("analysis.range", { min: item.min, max: item.max })}
              </p>
            </label>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={!dirty || update.isPending} onClick={applyLimits}>
            {t("analysis.apply")}
          </Button>
          {dirty && (
            <button
              type="button"
              className="text-[11px] text-muted-foreground hover:text-foreground"
              onClick={resetDraft}
            >
              {t("analysis.discard")}
            </button>
          )}
        </div>
      </section>

      <section className="space-y-3 border-t border-border/70 pt-5">
        <div>
          <p className="text-xs font-medium text-foreground">{t("analysis.asrTitle")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {t("analysis.asrDesc")}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block rounded-xl border border-border/70 bg-card px-3 py-2.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                {t("analysis.languageLabel")}
              </span>
              <select
                value={lang}
                disabled={update.isPending}
                onChange={(event) => setLangDraft(event.target.value)}
                className="h-7 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring disabled:opacity-60"
                aria-label={t("analysis.languageLabel")}
              >
                {ASR_LANGUAGES.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(`analysis.${option.label}`)}
                  </option>
                ))}
              </select>
            </div>
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
              {t("analysis.languageHint")}
            </p>
          </label>
          <label className="block rounded-xl border border-border/70 bg-card px-3 py-2.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                {t("analysis.threadsLabel")}
              </span>
              <input
                type="number"
                min={1}
                max={16}
                step={1}
                value={threads}
                disabled={update.isPending}
                onChange={(event) => setThreadsDraft(event.target.value)}
                className="h-7 w-16 rounded-md border border-input bg-background px-2 text-right text-xs tabular-nums outline-none focus-visible:border-ring disabled:opacity-60"
                aria-label={t("analysis.threadsLabel")}
              />
            </div>
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
              {t("analysis.threadsHint")}
            </p>
          </label>
        </div>
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={!asrDirty || update.isPending} onClick={saveAsr}>
            {t("analysis.saveAsr")}
          </Button>
          {asrDirty && (
            <button
              type="button"
              className="text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => {
                setLangDraft(null);
                setThreadsDraft(null);
              }}
            >
              {t("analysis.discard")}
            </button>
          )}
        </div>
      </section>

      <div className="flex items-start gap-2 rounded-xl border border-border/70 bg-muted/30 px-4 py-3">
        <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="text-[11px] leading-5 text-muted-foreground">
          {t("analysis.info")}
        </p>
      </div>

      {settings.isError && (
        <p className="text-[11px] text-destructive">{t("analysis.loadError")}</p>
      )}
      <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground/70">
        <Cpu className="size-3" aria-hidden />
        {t("analysis.cpuHint")}
      </p>
    </div>
  );
}

export default AnalysisSettings;
