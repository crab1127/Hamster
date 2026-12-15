import { translate } from "@/i18n";
import { useState, type FormEvent } from "react";
import { Check, Pencil, Plus, RotateCcw, Star, Trash2 } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import { cn } from "cn";
import {
  BUILTIN_SEARCH_ENGINES,
  useSearchEngineStore,
  type EngineDraft,
} from "@/pages/browser/_/searchEngineStore";
import { writeLocalPreference } from "@/lib/localPreferences";
import {
  SEMANTIC_ENGINES,
  type LibraryFilter,
} from "@assets/_/search/filters";
import { useAssetsSearchStore } from "@assets/_/search/assetsSearchStore";
import type { SemanticEngine } from "@/api/types";
import { settingValue, type SettingKey } from "./defaults";
import { useSettings, useUpdateSettings } from "./useSettings";

const ENGINE_KEY: SettingKey = "search.default_engine";

function EngineForm({
  initial,
  submitLabel,
  onSave,
  onCancel,
}: {
  initial: EngineDraft;
  submitLabel: string;
  /** 返回错误文案表示失败，null 表示保存成功。 */
  onSave: (draft: EngineDraft) => string | null;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<EngineDraft>(initial);
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const message = onSave(draft);
    setError(message);
  };

  return (
    <form onSubmit={submit} className="mt-3 space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
      <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
        <label className="space-y-1">
          <span className="text-[10px] text-muted-foreground">{translate("名称")}</span>
          <input
            value={draft.name}
            autoFocus
            onChange={(event) => setDraft((d) => ({ ...d, name: event.target.value }))}
            placeholder={translate("例如：3120AI")}
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] text-muted-foreground">{translate("快捷关键字")}</span>
          <input
            value={draft.keyword}
            onChange={(event) => setDraft((d) => ({ ...d, keyword: event.target.value }))}
            placeholder="ai"
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      </div>
      <label className="block space-y-1">
        <span className="text-[10px] text-muted-foreground">{translate("地址模板（%s 会被替换为查询词）")}</span>
        <input
          value={draft.urlTemplate}
          spellCheck={false}
          onChange={(event) => setDraft((d) => ({ ...d, urlTemplate: event.target.value }))}
          placeholder="https://example.com/search?q=%s"
          className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      {error && <p className="text-[11px] text-destructive">{error}</p>}
      <div className="flex items-center gap-2">
        <Button size="sm" type="submit">
          {submitLabel}
        </Button>
        <Button size="sm" variant="outline" type="button" onClick={onCancel}>
          {" "}{translate("取消")}{" "}</Button>
      </div>
    </form>
  );
}

/**
 * 设置页「搜索」：素材语义检索的默认引擎 + 地址栏搜索引擎管理。
 *
 * 语义引擎写服务端并在设置页同步 store / localStorage（URL 解析是纯函数）；
 * 搜索引擎是浏览器本地偏好（zustand persist），与服务端设置无关。
 */
export function SearchSettings() {
  const settingsQuery = useSettings();
  const update = useUpdateSettings();
  const engines = useSearchEngineStore((state) => state.engines);
  const defaultId = useSearchEngineStore((state) => state.defaultId);
  const setDefault = useSearchEngineStore((state) => state.setDefault);
  const addEngine = useSearchEngineStore((state) => state.add);
  const updateEngine = useSearchEngineStore((state) => state.update);
  const removeEngine = useSearchEngineStore((state) => state.remove);
  const resetEngines = useSearchEngineStore((state) => state.reset);

  const [form, setForm] = useState<
    { mode: "add" } | { mode: "edit"; id: string } | null
  >(null);

  const rawEngine = settingValue(settingsQuery.data?.values, ENGINE_KEY);
  const currentEngine =
    SEMANTIC_ENGINES.find((option) => option.value === rawEngine)?.value ?? "clip";

  const pickEngine = (engine: SemanticEngine) => {
    writeLocalPreference("search.default_engine", engine);
    // 只改引擎不触发筛选：这里直接改 store 里的值，URL 会在下一次回写时省略默认引擎。
    const filter: LibraryFilter = useAssetsSearchStore.getState().filter;
    useAssetsSearchStore.getState().setFilter({ ...filter, engine });
    update.mutate({ [ENGINE_KEY]: engine });
  };

  const saveForm = (draft: EngineDraft): string | null => {
    if (!form) return null;
    const error =
      form.mode === "add" ? addEngine(draft) : updateEngine(form.id, draft);
    if (error) return error;
    toast.add({
      title: form.mode === "add" ? translate("已添加搜索引擎") : translate("已保存搜索引擎"),
      description: translate("地址栏输入「关键字 空格 查询词」即可指定引擎"),
      type: "success",
    });
    setForm(null);
    return null;
  };

  const remove = (id: string, name: string) => {
    if (!window.confirm(translate("删除搜索引擎「{{p0}}」？内置引擎不受影响。", { p0: name }))) return;
    const error = removeEngine(id);
    if (error) {
      toast.add({ title: translate("删除失败"), description: error, type: "error" });
    }
  };

  const reset = () => {
    if (
      !window.confirm(
        translate("恢复为 {{p0}} 个内置引擎？自定义引擎与默认引擎选择都会丢失。", { p0: BUILTIN_SEARCH_ENGINES.length }),
      )
    ) {
      return;
    }
    resetEngines();
    setForm(null);
    toast.add({ title: translate("已恢复内置搜索引擎"), type: "success" });
  };

  return (
    <div className="space-y-6 px-5 py-5">
      <section className="space-y-2.5">
        <div>
          <p className="text-xs font-medium text-foreground">{translate("语义检索默认引擎")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {" "}{translate("素材页「智能搜索」在文件名没有命中时，会用这里的引擎做语义兜底。三路向量空间不可比， 只能选一路；字幕搜索已独立为「字幕 RAG」档。")}{" "}</p>
        </div>
        <div className="grid grid-cols-1 gap-2 xl:grid-cols-3">
          {SEMANTIC_ENGINES.map((option) => {
            const selected = option.value === currentEngine;
            return (
              <button
                key={option.value}
                type="button"
                disabled={update.isPending}
                aria-pressed={selected}
                onClick={() => pickEngine(option.value)}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:opacity-60",
                  selected
                    ? "border-primary/60 bg-primary/10 text-primary"
                    : "border-border/70 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground",
                )}
              >
                <span className="flex items-center gap-1.5 text-xs font-medium">
                  {option.label}
                  {selected && <Check className="size-3.5" aria-hidden />}
                </span>
                <span className="text-[10px] leading-4 text-muted-foreground">{option.hint}</span>
              </button>
            );
          })}
        </div>
      </section>

      <div className="border-t border-border/70 pt-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-medium text-foreground">{translate("地址栏搜索引擎")}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {" "}{translate("输入「关键字 空格 查询词」指定引擎，否则用下面标星的那个。")}{" "}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setForm({ mode: "add" })}
              disabled={form !== null}
            >
              <Plus className="size-3.5" aria-hidden />
              {" "}{translate("新增引擎")}{" "}</Button>
            <Button size="sm" variant="outline" onClick={reset} disabled={form !== null}>
              <RotateCcw className="size-3.5" aria-hidden />
              {" "}{translate("恢复内置")}{" "}</Button>
          </div>
        </div>

        {form?.mode === "add" && (
          <EngineForm
            key="add"
            initial={{ name: "", keyword: "", urlTemplate: "" }}
            submitLabel={translate("添加")}
            onSave={saveForm}
            onCancel={() => setForm(null)}
          />
        )}

        <ul className="space-y-2">
          {engines.map((engine) => {
            const isDefault = engine.id === defaultId;
            return (
              <li key={engine.id} className="rounded-lg border border-border/70 bg-card px-3 py-2.5">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setDefault(engine.id)}
                    title={isDefault ? translate("当前默认引擎") : translate("设为默认引擎")}
                    aria-pressed={isDefault}
                    className={cn(
                      "flex size-7 shrink-0 items-center justify-center rounded-md transition-colors",
                      isDefault
                        ? "bg-primary/10 text-primary"
                        : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                    )}
                  >
                    <Star className={cn("size-4", isDefault && "fill-current")} aria-hidden />
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-foreground">{engine.name}</span>
                      <code className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {engine.keyword}
                      </code>
                      {engine.builtin && (
                        <span className="text-[10px] text-muted-foreground">{translate("内置")}</span>
                      )}
                      {isDefault && <span className="text-[10px] text-primary">{translate("默认")}</span>}
                    </div>
                    <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                      {engine.urlTemplate}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setForm({ mode: "edit", id: engine.id })}
                      disabled={form !== null}
                      title={translate("编辑")}
                    >
                      <Pencil className="size-3.5" aria-hidden />
                    </Button>
                    {!engine.builtin && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => remove(engine.id, engine.name)}
                        disabled={form !== null}
                        title={translate("删除")}
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </Button>
                    )}
                  </div>
                </div>
                {form?.mode === "edit" && form.id === engine.id && (
                  <EngineForm
                    key={engine.id}
                    initial={{
                      name: engine.name,
                      keyword: engine.keyword,
                      urlTemplate: engine.urlTemplate,
                    }}
                    submitLabel={translate("保存")}
                    onSave={saveForm}
                    onCancel={() => setForm(null)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {settingsQuery.isError && (
        <p className="text-[11px] text-destructive">{translate("读取偏好失败，当前显示的是内置默认值。")}</p>
      )}
    </div>
  );
}

export default SearchSettings;
