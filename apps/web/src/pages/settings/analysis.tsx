import { useEffect, useRef, useState } from "react";
import { Check, Cpu, Info } from "lucide-react";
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
  { key: "analysis.max_total", label: "在途任务总数", hint: "所有类型的总闸门，最外层限流", min: 1, max: 64 },
  { key: "analysis.max_image", label: "图片处理", hint: "图片缩略图 / 抽色等轻任务", min: 1, max: 64 },
  { key: "analysis.max_video", label: "视频处理", hint: "视频 / 音频抽帧，最吃 CPU", min: 1, max: 16 },
  { key: "analysis.max_hash", label: "完整哈希", hint: "重复文件检测的内容哈希", min: 1, max: 32 },
  { key: "analysis.max_embed", label: "图像向量", hint: "CLIP 推理；ONNX 会话较重，默认 1", min: 1, max: 8 },
  { key: "analysis.max_text", label: "文本向量", hint: "标题 / 描述编码，比图像轻", min: 1, max: 16 },
  { key: "analysis.max_asr", label: "语音转写", hint: "whisper 转写，默认 1", min: 1, max: 8 },
];

const TOGGLES: Array<{ key: SettingKey; label: string; hint: string }> = [
  {
    key: "analysis.thumbnail_enabled",
    label: "缩略图生成",
    hint: "为图片 / 视频生成预览。关掉后新素材没有缩略图。",
  },
  {
    key: "analysis.color_enabled",
    label: "主色提取",
    hint: "提取素材主色用于占位背景。",
  },
  {
    key: "analysis.embed_enabled",
    label: "语义向量",
    hint: "图像 / 文本 / 字幕向量，供语义搜索使用。关掉后语义搜索无新数据。",
  },
  {
    key: "analysis.asr_enabled",
    label: "语音转写",
    hint: "为视频抽语音转文字。关闭后新任务仍会排队但不执行，重新开启后自动继续。",
  },
];

/**
 * whisper 可显式指定的语言。值域与后端 `settings_api.rs` 的 `ASR_LANGUAGES` 一致。
 *
 * `auto` 之外都是常用语种：显式指定能避免短音频、中英混说、带 BGM 的素材
 * 被自动检测判错语种（判错会把整段字幕转成无意义的同音字）。
 */
const ASR_LANGUAGES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "auto", label: "自动检测" },
  { value: "zh", label: "中文" },
  { value: "yue", label: "粤语" },
  { value: "en", label: "英语" },
  { value: "ja", label: "日语" },
  { value: "ko", label: "韩语" },
  { value: "fr", label: "法语" },
  { value: "de", label: "德语" },
  { value: "es", label: "西班牙语" },
  { value: "ru", label: "俄语" },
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
        toast.add({ title: "并发设置已生效", description: "正在运行的任务不会被打断", type: "success" }),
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
        title: "线程数无效",
        description: "请输入 1 到 16 之间的整数",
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
            title: "转写偏好已保存",
            description: "对下一个转写任务生效，正在跑的任务不受影响",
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
          <p className="text-xs font-medium text-foreground">分析功能开关</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            关闭某类分析后，已排队和以后产生的该类任务会保持待处理，不会消耗资源；重新开启后自动继续。完整哈希用于去重，始终启用。
          </p>
        </div>
        <ul className="space-y-2">
          {TOGGLES.map((item) => {
            const on = settingBool(values, item.key);
            return (
              <li
                key={item.key}
                className="flex items-center gap-3 rounded-xl border border-border/70 bg-card px-3.5 py-2.5 shadow-sm"
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={item.label}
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
                  <p className="text-xs font-medium text-foreground">{item.label}</p>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{item.hint}</p>
                </div>
                <span className={cn("shrink-0 text-[10px]", on ? "text-primary" : "text-muted-foreground")}>
                  {on ? "已启用" : "已关闭"}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="space-y-3 border-t border-border/70 pt-5">
        <div>
          <p className="text-xs font-medium text-foreground">并发上限</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            控制同时跑多少分析任务。改动立即生效，正在运行的任务不会被打断。数值越大越快，但 CPU / 内存占用也越高。
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {LIMITS.map((item) => (
            <label
              key={item.key}
              className="block rounded-xl border border-border/70 bg-card px-3 py-2.5 shadow-sm"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">{item.label}</span>
                <input
                  type="number"
                  min={item.min}
                  max={item.max}
                  value={draft[item.key] ?? settingNumber(values, item.key)}
                  onChange={(event) => editDraft(item.key, event.target.value)}
                  className="h-7 w-16 rounded-md border border-input bg-background px-2 text-right text-xs tabular-nums outline-none focus-visible:border-ring"
                />
              </div>
              <p className="mt-1 text-[10px] leading-4 text-muted-foreground">{item.hint}</p>
              <p className="mt-0.5 text-[10px] text-muted-foreground/70">
                范围 {item.min}–{item.max}
              </p>
            </label>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={!dirty || update.isPending} onClick={applyLimits}>
            应用并发设置
          </Button>
          {dirty && (
            <button
              type="button"
              className="text-[11px] text-muted-foreground hover:text-foreground"
              onClick={resetDraft}
            >
              放弃修改
            </button>
          )}
        </div>
      </section>

      <section className="space-y-3 border-t border-border/70 pt-5">
        <div>
          <p className="text-xs font-medium text-foreground">转写偏好</p>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            只作用于「语音转写」任务，每次转写时现读，保存后对下一个任务生效。
            转写模型由「模型管理」里的 Whisper 启用状态决定。
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block rounded-xl border border-border/70 bg-card px-3 py-2.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">识别语言</span>
              <select
                value={lang}
                disabled={update.isPending}
                onChange={(event) => setLangDraft(event.target.value)}
                className="h-7 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring disabled:opacity-60"
                aria-label="识别语言"
              >
                {ASR_LANGUAGES.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
              已知素材语种时显式指定更准；不确定就用自动检测。
            </p>
          </label>
          <label className="block rounded-xl border border-border/70 bg-card px-3 py-2.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">whisper 线程数</span>
              <input
                type="number"
                min={1}
                max={16}
                step={1}
                value={threads}
                disabled={update.isPending}
                onChange={(event) => setThreadsDraft(event.target.value)}
                className="h-7 w-16 rounded-md border border-input bg-background px-2 text-right text-xs tabular-nums outline-none focus-visible:border-ring disabled:opacity-60"
                aria-label="whisper 线程数"
              />
            </div>
            <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
              1–16，默认 4。给 ffmpeg 与界面留出一两个核通常更稳。
            </p>
          </label>
        </div>
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={!asrDirty || update.isPending} onClick={saveAsr}>
            保存转写偏好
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
              放弃修改
            </button>
          )}
        </div>
      </section>

      <div className="flex items-start gap-2 rounded-xl border border-border/70 bg-muted/30 px-4 py-3">
        <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="text-[11px] leading-5 text-muted-foreground">
          这些都是全局设置，对所有资源库生效。语义向量功能需要已安装 CLIP / 文本编码模型；
          语音转写需要 whisper 模型，未安装时相关任务会失败并提示。
        </p>
      </div>

      {settings.isError && (
        <p className="text-[11px] text-destructive">读取设置失败，当前显示的是默认值。</p>
      )}
      <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground/70">
        <Cpu className="size-3" aria-hidden />
        关闭高开销分析、调低并发，可显著降低后台 CPU 占用。
      </p>
    </div>
  );
}

export default AnalysisSettings;
