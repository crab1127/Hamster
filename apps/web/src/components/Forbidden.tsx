import { Link } from "react-router-dom";

export type ForbiddenProps = {
  reason?: string;
};

export default function Forbidden({ reason }: ForbiddenProps) {
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-5xl font-semibold tracking-tight">403</p>
      <p className="text-muted-foreground">
        {reason || "你没有访问这个页面的权限。"}
      </p>
      <Link className="text-sm underline underline-offset-4" to="/">
        返回首页
      </Link>
    </main>
  );
}
