export function LazyLoading({ message }: { message?: string }) {
  return (
    <div className="flex min-h-[200px] items-center justify-center p-5 text-sm text-muted-foreground">
      {message || "loading..."}
    </div>
  );
}
