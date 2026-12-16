import { BrowserRouter, HashRouter } from "react-router-dom";
import { Fragment, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@hdm/ui/components/toast";
import { TooltipProvider } from "@hdm/ui/components/tooltip";
import { AppRouter } from "@/router/appRouter.tsx";
import { KeepAliveProvider } from "@/router/keepAlive";
import { AuthGate } from "@/components/AuthGate";
import { rootQueryClient } from "@/lib/queryClient";
import { ThemeProvider } from "@/theme/ThemeProvider";
import { isTauri } from "@/lib/env";
import { I18nProvider, useLocale } from "@hdm/i18n/react";
import { i18n } from "@/i18n";

const pages = import.meta.glob("./pages/**/*.tsx", { eager: false });

// Tauri 的自定义协议不保证把未知路径回退到 index.html，桌面端用 hash 路由更稳。
const Router = isTauri() ? HashRouter : BrowserRouter;

// `/library` 会挑「上次打开的库 / 默认库」再跳到 `/library/:id/assets`（迭代 43 / D-094）。
// 这里不能写死某个库的路径：库 id 是运行期才知道的。
const defaultPage = {
  index: "/library",
};

/** 语言切换时重挂载路由树，保证使用静态 translate() 的组件也立即刷新。 */
function LocaleRefresh({ children }: { children: ReactNode }) {
  const locale = useLocale();
  return <Fragment key={locale}>{children}</Fragment>;
}

function App() {
  return (
    <ThemeProvider>
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={rootQueryClient}>
          <TooltipProvider>
            <Toaster>
              <AuthGate>
                <Router>
                  <KeepAliveProvider>
                    <LocaleRefresh>
                      <AppRouter pages={pages} defaultPage={defaultPage} />
                    </LocaleRefresh>
                  </KeepAliveProvider>
                </Router>
              </AuthGate>
            </Toaster>
          </TooltipProvider>
        </QueryClientProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}

export default App;
