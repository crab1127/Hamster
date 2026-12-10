import { BrowserRouter, HashRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@hdm/ui/components/toast";
import { TooltipProvider } from "@hdm/ui/components/tooltip";
import { AppRouter } from "@/router/appRouter.tsx";
import { KeepAliveProvider } from "@/router/keepAlive";
import { ThemeProvider } from "@/theme/ThemeProvider";
import { isTauri } from "@/lib/env";

const pages = import.meta.glob("./pages/**/*.tsx", { eager: false });
const queryClient = new QueryClient();

// Tauri 的自定义协议不保证把未知路径回退到 index.html，桌面端用 hash 路由更稳。
const Router = isTauri() ? HashRouter : BrowserRouter;

const defaultPage = {
  index: "/assets",
  login: "/login",
  403: "/403",
  404: "/404",
};

function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster>
            <Router>
              <KeepAliveProvider>
                <AppRouter pages={pages} defaultPage={defaultPage} />
              </KeepAliveProvider>
            </Router>
          </Toaster>
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

export default App;
