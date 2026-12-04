/**
 * 迭代壳页通用空态：标明后续迭代，避免假装功能已就绪。
 */
export function PlaceholderView(props: {
  title: string;
  description: string;
  hint?: string;
}) {
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <h1 className="text-sm font-semibold">{props.title}</h1>
          <p className="text-[11px] text-muted-foreground">{props.description}</p>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center p-8">
        <div className="max-w-sm text-center">
          <p className="text-sm text-muted-foreground">{props.description}</p>
          {props.hint && (
            <p className="mt-2 text-[11px] leading-5 text-muted-foreground/80">{props.hint}</p>
          )}
        </div>
      </div>
    </main>
  );
}
