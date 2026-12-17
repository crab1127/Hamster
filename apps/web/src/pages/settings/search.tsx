import { translate } from "@/i18n";
import { useState, type FormEvent } from "react";
import { Pencil, Plus, RotateCcw, Star, Trash2 } from "lucide-react";
import { Button } from "@hdm/ui/components/button";
import { toast } from "@hdm/ui/components/toast";
import {
  BUILTIN_SEARCH_ENGINES,
  useSearchEngineStore,
  type EngineDraft,
} from "@/pages/browser/_/searchEngineStore";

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
 * 设置页「搜索」：地址栏搜索引擎管理。
 *
 * 素材智能搜索语义兜底已固定为描述向量（BGE）；字幕走「字幕 RAG」档，不再在此选引擎。
 */
export function SearchSettings() {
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
          <p className="text-xs font-medium text-foreground">{translate("素材智能搜索")}</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            {" "}
            {translate(
              "同时匹配标题与描述；没命中时用 BGE 按描述语义兜底。字幕请用素材页「字幕 RAG」。以图搜图在详情里点「找相似」。",
            )}{" "}
          </p>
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
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    className="mt-0.5 text-muted-foreground hover:text-amber-500"
                    onClick={() => setDefault(engine.id)}
                    title={translate("设为默认")}
                    aria-label={translate("设为默认")}
                  >
                    <Star
                      className={"size-3.5 " + (isDefault ? "fill-amber-500 text-amber-500" : "")}
                      aria-hidden
                    />
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-foreground">{engine.name}</span>
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        {engine.keyword}
                      </span>
                      {engine.builtin && (
                        <span className="text-[10px] text-muted-foreground">{translate("内置")}</span>
                      )}
                    </div>
                    <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                      {engine.urlTemplate}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2"
                      onClick={() => setForm({ mode: "edit", id: engine.id })}
                      disabled={form !== null}
                    >
                      <Pencil className="size-3.5" aria-hidden />
                    </Button>
                    {!engine.builtin && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-destructive"
                        onClick={() => remove(engine.id, engine.name)}
                        disabled={form !== null}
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
    </div>
  );
}
