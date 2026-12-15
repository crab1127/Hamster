import { translate } from "@/i18n";
import { Link } from "react-router-dom";

export default function NotFound() {
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-5xl font-semibold tracking-tight">404</p>
      <p className="text-muted-foreground">{translate("页面不存在，或已经被移动。")}</p>
      <Link className="text-sm underline underline-offset-4" to="/">
        {" "}{translate("返回首页")}{" "}</Link>
    </main>
  );
}
